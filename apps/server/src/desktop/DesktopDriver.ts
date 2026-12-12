import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { truncate } from "@t3tools/shared/String";
import type { DesktopControlError } from "@t3tools/contracts";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopSession from "./DesktopSession.ts";

const encodeArguments = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

export class DesktopDriverError extends Schema.TaggedError<DesktopDriverError>()(
  "DesktopDriverError",
  {
    reason: Schema.Literals([
      "not_configured",
      "driver_failed",
      "session_ended",
      "timed_out",
      "invalid_response",
    ]),
    /** The driver's own refusal: CuaDriver prints a structured code, hint and next call. */
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_configured":
        return "This environment has no desktop driver configured.";
      case "driver_failed":
      case "session_ended":
        return this.detail
          ? `The desktop driver refused the command: ${this.detail}`
          : "The configured desktop driver could not complete the command.";
      case "timed_out":
        return "The desktop driver did not answer within 30 seconds.";
      case "invalid_response":
        return "The desktop driver returned an invalid JSON response.";
    }
  }
}

/** How a screenshot maps back to the screen, as CuaDriver reports it. */
export interface DesktopCapture {
  readonly captureId: string;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly scaleFactor?: number;
}
const decodeCapture = Schema.decodeUnknownOption(
  Schema.Struct({
    capture_id: Schema.String,
    screen_width: Schema.Number,
    screen_height: Schema.Number,
    scale_factor: Schema.optional(Schema.Number),
  }),
);

// "session has ended" (Linux 0.37, macOS 0.48) or {"refusal":{"code":"session_ended"}} (Windows 0.73).
const SESSION_ENDED = /"session_ended"|session (?:'[^']*' )?has ended/u;

// CuaDriver refuses with JSON on stdout (macOS, Windows), plain text on stdout (older Linux
// builds), or text on stderr (unknown tools, ended sessions). Keep whichever it gave.
const refusal = (stdout: string, stderr: string) => {
  const parsed = decodeRefusal(stdout);
  const text =
    parsed._tag === "Some" && typeof parsed.value === "object"
      ? JSON.stringify(parsed.value)
      : [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
  return text ? truncate(text, 4000) : undefined;
};

export class DesktopDriver extends Context.Service<
  DesktopDriver,
  {
    readonly describe: (tool?: string) => Effect.Effect<string, DesktopDriverError>;
    readonly call: (
      tool: string,
      args: Readonly<Record<string, Schema.Json>>,
      agentId: string,
    ) => Effect.Effect<Schema.Json, DesktopDriverError | DesktopControlError>;
    readonly screenshot: (options?: {
      readonly session?: string | undefined;
      readonly maxImageDimension?: number | undefined;
    }) => Effect.Effect<
      {
        readonly screenshot: {
          readonly mimeType: "image/png";
          readonly data: string;
          readonly width: number;
          readonly height: number;
        };
        readonly capture?: DesktopCapture;
      },
      DesktopDriverError
    >;
  }
>()("t3/desktop/DesktopDriver") {}

/** Whether this process drives its own desktop, as a managed desktop container's server does. */
export const isConfigured = (env: Readonly<Record<string, string | undefined>>): boolean =>
  Boolean(env.T3CODE_POC_DESKTOP_DRIVER && env.T3CODE_POC_DESKTOP_SOCKET);

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const env = yield* HostProcess.Environment;
  const fs = yield* FileSystem.FileSystem;
  const session = yield* DesktopSession.DesktopSession;
  const run = Effect.fn("DesktopDriver.run")(function* (args: ReadonlyArray<string>) {
    const command = env.T3CODE_POC_DESKTOP_DRIVER;
    const socket = env.T3CODE_POC_DESKTOP_SOCKET;
    if (!command || !socket) {
      return yield* new DesktopDriverError({ reason: "not_configured" });
    }
    const result = yield* runner
      .run({
        command,
        args: [...args, "--socket", socket],
        env,
        timeout: "30 seconds",
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new DesktopDriverError({
              reason: cause._tag === "ProcessTimeoutError" ? "timed_out" : "driver_failed",
              cause,
            }),
        ),
      );
    if (result.code !== 0) {
      const detail = refusal(result.stdout, result.stderr);
      return yield* new DesktopDriverError({
        reason:
          detail !== undefined && SESSION_ENDED.test(detail) ? "session_ended" : "driver_failed",
        ...(detail === undefined ? {} : { detail }),
      });
    }
    return result.stdout;
  });
  const describe = Effect.fn("DesktopDriver.describe")(function* (tool?: string) {
    return yield* run(tool === undefined ? ["list-tools"] : ["describe", tool]);
  });
  const invoke = Effect.fn("DesktopDriver.invoke")(function* (
    tool: string,
    args: Readonly<Record<string, Schema.Json>>,
  ) {
    const encoded = yield* encodeArguments(args).pipe(
      Effect.mapError((cause) => new DesktopDriverError({ reason: "invalid_response", cause })),
    );
    const label = args.session;
    const text = yield* run(["call", tool, encoded]).pipe(
      // Sessions end on their own between calls. The rejected call never ran, so reviving the
      // same label and retrying once is what CuaDriver itself asks for.
      Effect.catchIf(
        (error) =>
          error.reason === "session_ended" &&
          typeof label === "string" &&
          tool !== "start_session" &&
          tool !== "end_session",
        (error) =>
          encodeArguments({ session: label as string }).pipe(
            Effect.mapError(() => error),
            Effect.flatMap((revive) => run(["call", "start_session", revive])),
            Effect.andThen(run(["call", tool, encoded])),
          ),
      ),
    );
    return yield* decodeResult(text).pipe(
      Effect.mapError((cause) => new DesktopDriverError({ reason: "invalid_response", cause })),
    );
  });
  const call = Effect.fn("DesktopDriver.call")(
    (tool: string, args: Readonly<Record<string, Schema.Json>>, agentId: string) =>
      session.agent(agentId, invoke(tool, args)),
  );
  const screenshot = Effect.fn("DesktopDriver.screenshot")(function* (
    options: {
      readonly session?: string | undefined;
      readonly maxImageDimension?: number | undefined;
    } = {},
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* fs
          .makeTempFileScoped({ suffix: ".png" })
          .pipe(
            Effect.mapError((cause) => new DesktopDriverError({ reason: "driver_failed", cause })),
          );
        const state = yield* invoke("get_desktop_state", {
          screenshot_out_file: path,
          ...(options.session === undefined ? {} : { session: options.session }),
          ...(options.maxImageDimension === undefined
            ? {}
            : { max_image_dimension: options.maxImageDimension }),
        });
        const capture = decodeCapture(state);
        const png = yield* fs
          .readFile(path)
          .pipe(
            Effect.mapError((cause) => new DesktopDriverError({ reason: "driver_failed", cause })),
          );
        if (png.length < 24 || png[0] !== 137 || png[1] !== 80 || png[2] !== 78 || png[3] !== 71) {
          return yield* new DesktopDriverError({ reason: "invalid_response" });
        }
        const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
        return {
          screenshot: {
            mimeType: "image/png" as const,
            data: Buffer.from(png).toString("base64"),
            width: view.getUint32(16),
            height: view.getUint32(20),
          },
          ...(capture._tag === "Some"
            ? {
                capture: {
                  captureId: capture.value.capture_id,
                  screenWidth: capture.value.screen_width,
                  screenHeight: capture.value.screen_height,
                  ...(capture.value.scale_factor === undefined
                    ? {}
                    : { scaleFactor: capture.value.scale_factor }),
                },
              }
            : {}),
        };
      }),
    );
  });
  return DesktopDriver.of({ describe, call, screenshot });
});

export const layer = Layer.effect(DesktopDriver, make);
