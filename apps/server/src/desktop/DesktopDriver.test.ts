import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import * as DesktopDriver from "./DesktopDriver.ts";
import * as DesktopSession from "./DesktopSession.ts";

type Reply = { stdout?: string; stderr?: string; code?: number };

const fixture = (
  options: {
    configured?: boolean;
    stdout?: string;
    code?: number;
    respond?: (args: ReadonlyArray<string>, index: number) => Reply;
  } = {},
) => {
  const invocations: ProcessRunner.ProcessRunInput[] = [];
  const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => {
      invocations.push(input);
      const reply = options.respond?.(input.args ?? [], invocations.length - 1) ?? {};
      return Effect.succeed({
        stdout: reply.stdout ?? (reply.code ? "" : (options.stdout ?? '{"windows":[]}')),
        stderr: reply.stderr ?? "",
        code: ChildProcessSpawner.ExitCode(reply.code ?? options.code ?? 0),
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

it.effect("passes CuaDriver's own refusal to the agent, whichever stream it used", () =>
  Effect.gen(function* () {
    for (const reply of [
      {
        code: 1,
        stdout: '{\n  "code": "window_id_not_found",\n  "next_call": {"tool": "list_windows"}\n}',
        expected: '{"code":"window_id_not_found","next_call":{"tool":"list_windows"}}',
      },
      {
        code: 1,
        stdout:
          "Window target pid 1, window_id 1 is stale or no longer running; refresh list_windows.",
        expected: "stale or no longer running",
      },
      {
        code: 64,
        stderr: "Unknown tool: nonexistent_tool",
        expected: "Unknown tool: nonexistent_tool",
      },
    ]) {
      const { layer } = fixture({ respond: () => reply });
      const error = yield* Effect.gen(function* () {
        const desktop = yield* DesktopDriver.DesktopDriver;
        return yield* desktop.call("get_window_state", { pid: 1 }, "job").pipe(Effect.flip);
      }).pipe(Effect.provide(layer));
      expect(error._tag === "DesktopDriverError" && error.reason).toBe("driver_failed");
      expect(error.message).toContain(reply.expected);
    }
  }),
);

it.effect("revives an ended session label once and retries the rejected call", () =>
  Effect.gen(function* () {
    for (const ended of [
      {
        code: 1,
        stderr:
          "session has ended; tool call 'list_windows' was rejected. Call start_session with session 'qa' to start it again, or use a new session label.",
      },
      {
        code: 1,
        stdout:
          '{"refusal":{"code":"session_ended","message":"session \'qa\' has ended; call start_session with session \'qa\' to start it again"},"status":"refused"}',
      },
    ]) {
      const { invocations, layer } = fixture({
        respond: (_, index) => (index === 0 ? ended : {}),
      });
      yield* Effect.gen(function* () {
        const desktop = yield* DesktopDriver.DesktopDriver;
        expect(yield* desktop.call("list_windows", { session: "qa" }, "job")).toEqual({
          windows: [],
        });
      }).pipe(Effect.provide(layer));
      expect(invocations.map((input) => input.args?.slice(0, 3))).toEqual([
        ["call", "list_windows", '{"session":"qa"}'],
        ["call", "start_session", '{"session":"qa"}'],
        ["call", "list_windows", '{"session":"qa"}'],
      ]);
    }
  }),
);

it.effect("does not loop when a revived session ends again, or revive an unlabeled call", () =>
  Effect.gen(function* () {
    const ended = { code: 1, stderr: "session has ended; tool call 'click' was rejected." };
    for (const [args, calls] of [
      [{ session: "qa" }, 3],
      [{}, 1],
    ] as const) {
      const { invocations, layer } = fixture({
        respond: (argv) => (argv[1] === "start_session" ? {} : ended),
      });
      const error = yield* Effect.gen(function* () {
        const desktop = yield* DesktopDriver.DesktopDriver;
        return yield* desktop.call("click", args, "job").pipe(Effect.flip);
      }).pipe(Effect.provide(layer));
      expect(error._tag === "DesktopDriverError" && error.reason).toBe("session_ended");
      expect(invocations).toHaveLength(calls);
    }
  }),
);
