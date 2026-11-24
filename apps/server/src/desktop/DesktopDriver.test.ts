import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopDriver from "./DesktopDriver.ts";
import * as DesktopSession from "./DesktopSession.ts";

const fixture = (options: { configured?: boolean; stdout?: string; code?: number } = {}) => {
  const invocations: ProcessRunner.ProcessRunInput[] = [];
  const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => {
      invocations.push(input);
      return Effect.succeed({
        stdout: options.stdout ?? '{"windows":[]}',
        stderr: "",
        code: ChildProcessSpawner.ExitCode(options.code ?? 0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      });
    },
  });
  const layer = DesktopDriver.layer.pipe(
    Layer.provideMerge(DesktopSession.layer),
    Layer.provide(FileSystem.layerNoop({})),
    Layer.provide(runner),
    Layer.provide(
      Layer.succeed(
        HostProcess.Environment,
        options.configured === false
          ? {}
          : {
              T3CODE_POC_DESKTOP_DRIVER: "/opt/driver/cua-driver",
              T3CODE_POC_DESKTOP_SOCKET: "/run/desktop.sock",
            },
      ),
    ),
  );
  return { invocations, layer };
};

it.effect("addresses only the configured desktop and keeps arguments out of the shell", () => {
  const { invocations, layer } = fixture();
  return Effect.gen(function* () {
    const desktop = yield* DesktopDriver.DesktopDriver;
    const args = { text: "a '; $(touch /not-a-command)", session: "demo" };
    const control = yield* DesktopSession.DesktopSession;
    yield* control.takeHuman("operator");
    expect((yield* desktop.call("type_text", args, "job").pipe(Effect.flip)).reason).toBe(
      "human_control",
    );
    expect(invocations).toEqual([]);
    yield* control.releaseHuman("operator");
    expect(yield* desktop.call("type_text", args, "job")).toEqual({ windows: [] });
    expect(invocations[0]).toMatchObject({
      command: "/opt/driver/cua-driver",
      args: ["call", "type_text", JSON.stringify(args), "--socket", "/run/desktop.sock"],
      timeout: "30 seconds",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("refuses an unconfigured desktop without starting a driver on the host", () => {
  const { invocations, layer } = fixture({ configured: false });
  return Effect.gen(function* () {
    const desktop = yield* DesktopDriver.DesktopDriver;
    const error = yield* desktop.call("list_windows", {}, "job").pipe(Effect.flip);
    expect(error.reason).toBe("not_configured");
    expect(invocations).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("reports failed commands and malformed driver results instead of success", () =>
  Effect.gen(function* () {
    for (const scenario of [
      { code: 1, stdout: "", reason: "driver_failed" },
      { stdout: "not json", reason: "invalid_response" },
    ]) {
      const { layer } = fixture(scenario);
      const error = yield* Effect.gen(function* () {
        const desktop = yield* DesktopDriver.DesktopDriver;
        return yield* desktop.call("list_windows", {}, "job").pipe(Effect.flip);
      }).pipe(Effect.provide(layer));
      expect(error.reason).toBe(scenario.reason);
    }
  }),
);
