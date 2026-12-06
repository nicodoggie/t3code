import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { DesktopControlError } from "@t3tools/contracts";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopSession from "./DesktopSession.ts";

const encodeRequest = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: Schema.Literal("private-fill"),
      method: Schema.Literal("tools/call"),
      params: Schema.Struct({
        name: Schema.Literal("private_fill"),
        arguments: Schema.Struct({ grantRef: Schema.String }),
      }),
    }),
  ),
);
const decodeResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: Schema.Literal("private-fill"),
      result: Schema.Struct({
        isError: Schema.Boolean,
        structuredContent: Schema.Union([
          Schema.Struct({
            status: Schema.Literal("filled"),
            reason: Schema.Literals(["value_readback", "write_confirmed"]),
          }),
          Schema.Struct({
            status: Schema.Literal("refused"),
            reason: Schema.Literals([
              "not_authorized",
              "already_used",
              "revoked",
              "expired",
              "unexpected_arguments",
              "wrong_window",
              "origin_or_route_mismatch",
              "not_writable_password_field",
              "hidden_field",
              "changed_during_fill",
              "browser_unavailable",
            ]),
          }),
        ]),
      }),
    }),
  ),
);

export class DesktopPrivateInputError extends Schema.TaggedError<DesktopPrivateInputError>()(
  "DesktopPrivateInputError",
  {
    reason: Schema.Literals([
      "not_configured",
      "broker_unavailable",
      "invalid_response",
      "grant_refused",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_configured":
        return "This environment has no private-input broker configured.";
      case "broker_unavailable":
        return "The private-input broker is unavailable; the fill was not retried.";
      case "invalid_response":
        return "The private-input broker did not return a valid fill receipt.";
      case "grant_refused":
        return "The credential grant did not authorize this private fill.";
    }
  }
}

export class DesktopPrivateInput extends Context.Service<
  DesktopPrivateInput,
  {
    readonly fill: (
      grantRef: string,
      agentId: string,
    ) => Effect.Effect<
      { readonly status: "filled" },
      DesktopPrivateInputError | DesktopControlError
    >;
  }
>()("t3/desktop/DesktopPrivateInput") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const env = yield* HostProcess.Environment;
  const session = yield* DesktopSession.DesktopSession;
  const fillValue = Effect.fn("DesktopPrivateInput.fillValue")(function* (grantRef: string) {
    const command = env.T3CODE_POC_PRIVATE_INPUT_CLIENT;
    if (!command || !env.T3CODE_POC_PRIVATE_INPUT_SOCKET) {
      return yield* new DesktopPrivateInputError({ reason: "not_configured" });
    }
    const stdin = yield* encodeRequest({
      jsonrpc: "2.0",
      id: "private-fill",
      method: "tools/call",
      params: { name: "private_fill", arguments: { grantRef } },
    }).pipe(Effect.mapError(() => new DesktopPrivateInputError({ reason: "invalid_response" })));
    const result = yield* runner
      .run({
        command,
        args: [],
        env,
        stdin: stdin + "\n",
        timeout: "25 seconds",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(
        Effect.mapError(
          (cause) => new DesktopPrivateInputError({ reason: "broker_unavailable", cause }),
        ),
      );
    if (result.code !== 0)
      return yield* new DesktopPrivateInputError({ reason: "broker_unavailable" });
    const response = decodeResponse(result.stdout);
    if (Option.isNone(response))
      return yield* new DesktopPrivateInputError({ reason: "invalid_response" });
    const receipt = response.value.result;
    if (receipt.structuredContent.status === "refused")
      return yield* new DesktopPrivateInputError({ reason: "grant_refused" });
    if (receipt.isError) return yield* new DesktopPrivateInputError({ reason: "invalid_response" });
    return { status: "filled" as const };
  });
  return DesktopPrivateInput.of({
    fill: Effect.fn("DesktopPrivateInput.fill")((grantRef: string, agentId: string) =>
      session.agent(agentId, fillValue(grantRef)),
    ),
  });
});

export const layer = Layer.effect(DesktopPrivateInput, make);
