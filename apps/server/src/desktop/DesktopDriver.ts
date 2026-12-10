import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { DesktopControlError } from "@t3tools/contracts";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopSession from "./DesktopSession.ts";

const encodeArguments = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

export class DesktopDriverError extends Schema.TaggedError<DesktopDriverError>()(
  "DesktopDriverError",
  {
    reason: Schema.Literals(["not_configured", "driver_failed", "invalid_response"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_configured":
        return "This environment has no desktop driver configured.";
      case "driver_failed":
        return "The configured desktop driver could not complete the command.";
      case "invalid_response":
        return "The desktop driver returned an invalid JSON response.";
    }
  }
}

export class DesktopDriver extends Context.Service<
  DesktopDriver,
  {
    readonly describe: (tool?: string) => Effect.Effect<string, DesktopDriverError>;
    readonly call: (
      tool: string,
      args: Readonly<Record<string, Schema.Json>>,
      agentId: string,
    ) => Effect.Effect<Schema.Json, DesktopDriverError | DesktopControlError>;
    readonly screenshot: () => Effect.Effect<
      {
        readonly screenshot: {
          readonly mimeType: "image/png";
          readonly data: string;
          readonly width: number;
          readonly height: number;
        };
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
      .pipe(Effect.mapError((cause) => new DesktopDriverError({ reason: "driver_failed", cause })));
    if (result.code !== 0) {
      return yield* new DesktopDriverError({ reason: "driver_failed" });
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
    const text = yield* run(["call", tool, encoded]);
    return yield* decodeResult(text).pipe(
      Effect.mapError((cause) => new DesktopDriverError({ reason: "invalid_response", cause })),
    );
  });
  const call = Effect.fn("DesktopDriver.call")(
    (tool: string, args: Readonly<Record<string, Schema.Json>>, agentId: string) =>
      session.agent(agentId, invoke(tool, args)),
  );
  const screenshot = Effect.fn("DesktopDriver.screenshot")(function* () {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* fs
          .makeTempFileScoped({ suffix: ".png" })
          .pipe(
            Effect.mapError((cause) => new DesktopDriverError({ reason: "driver_failed", cause })),
          );
        yield* invoke("get_desktop_state", { screenshot_out_file: path });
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
        };
      }),
    );
  });
  return DesktopDriver.of({ describe, call, screenshot });
});

export const layer = Layer.effect(DesktopDriver, make);
