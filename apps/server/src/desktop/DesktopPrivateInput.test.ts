import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopPrivateInput from "./DesktopPrivateInput.ts";
import * as DesktopSession from "./DesktopSession.ts";

const receipt = (status: string, reason: string, isError = false) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: "private-fill",
    result: { structuredContent: { status, reason }, isError },
  });
const fixture = (options: { configured?: boolean; stdout?: string; code?: number } = {}) => {
  const invocations: ProcessRunner.ProcessRunInput[] = [];
  const layer = DesktopPrivateInput.layer.pipe(
    Layer.provideMerge(DesktopSession.layer),
    Layer.provide(
      Layer.succeed(ProcessRunner.ProcessRunner, {
        run: (input) => {
          invocations.push(input);
          return Effect.succeed({
            stdout: options.stdout ?? receipt("filled", "value_readback"),
            stderr: "untrusted stderr",
            code: ChildProcessSpawner.ExitCode(options.code ?? 0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          });
        },
      }),
    ),
    Layer.provide(
      Layer.succeed(
        HostProcess.Environment,
        options.configured === false
          ? {}
          : {
              T3CODE_POC_PRIVATE_INPUT_CLIENT: "/opt/desktop/private-input-client",
              T3CODE_POC_PRIVATE_INPUT_SOCKET: "/run/desktop/private-input.sock",
            },
      ),
    ),
  );
  return { layer, invocations };
};

it.effect(
  "sends only an opaque grant over stdin and returns only a normalized fill receipt",
  () => {
    const { layer, invocations } = fixture();
    return Effect.gen(function* () {
      const input = yield* DesktopPrivateInput.DesktopPrivateInput;
      const control = yield* DesktopSession.DesktopSession;
      yield* control.takeHuman("operator");
      expect((yield* input.fill("grant:operator-approved", "job").pipe(Effect.flip)).reason).toBe(
        "human_control",
      );
      expect(invocations).toEqual([]);
      yield* control.releaseHuman("operator");
      expect(yield* input.fill("grant:operator-approved", "job")).toEqual({ status: "filled" });
      expect(invocations[0]).toMatchObject({
        command: "/opt/desktop/private-input-client",
        args: [],
      });
      expect(JSON.parse(invocations[0]!.stdin!)).toEqual({
        jsonrpc: "2.0",
        id: "private-fill",
        method: "tools/call",
        params: { name: "private_fill", arguments: { grantRef: "grant:operator-approved" } },
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect("normalizes the write confirmation from a protected native field", () => {
  const { layer } = fixture({ stdout: receipt("filled", "write_confirmed") });
  return Effect.gen(function* () {
    const input = yield* DesktopPrivateInput.DesktopPrivateInput;
    expect(yield* input.fill("grant", "job")).toEqual({ status: "filled" });
  }).pipe(Effect.provide(layer));
});

it.effect("fails closed without explicit environment-local configuration", () => {
  const { layer, invocations } = fixture({ configured: false });
  return Effect.gen(function* () {
    const input = yield* DesktopPrivateInput.DesktopPrivateInput;
    expect((yield* input.fill("grant", "job").pipe(Effect.flip)).reason).toBe("not_configured");
    expect(invocations).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "refuses denied, conflicting, malformed and failed broker responses without reflecting output",
  () =>
    Effect.gen(function* () {
      for (const scenario of [
        { stdout: receipt("refused", "expired", true), reason: "grant_refused" },
        { stdout: receipt("filled", "value_readback", true), reason: "invalid_response" },
        { stdout: receipt("filled", "DO_NOT_REFLECT"), reason: "invalid_response" },
        { stdout: "DO_NOT_REFLECT", reason: "invalid_response" },
        { code: 1, stdout: "DO_NOT_REFLECT", reason: "broker_unavailable" },
      ]) {
        const { layer } = fixture(scenario);
        const error = yield* Effect.gen(function* () {
          const input = yield* DesktopPrivateInput.DesktopPrivateInput;
          return yield* input.fill("grant", "job").pipe(Effect.flip);
        }).pipe(Effect.provide(layer));
        expect(error.reason).toBe(scenario.reason);
        expect(JSON.stringify(error)).not.toContain("DO_NOT_REFLECT");
        expect(error.message).not.toContain("untrusted stderr");
      }
    }),
);
