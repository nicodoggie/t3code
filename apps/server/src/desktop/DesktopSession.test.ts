import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";

import * as DesktopSession from "./DesktopSession.ts";

it.effect("arbitrates agents and human takeover without undoing desktop changes", () =>
  Effect.gen(function* () {
    const desktop = yield* DesktopSession.DesktopSession;
    const text: string[] = [];
    const type = (value: string) => Effect.sync(() => text.push(value));
    yield* desktop.agent("job-a", type("before"));
    expect(yield* desktop.agent("job-b", type("wrong")).pipe(Effect.flip)).toMatchObject({
      reason: "agent_control",
    });
    yield* desktop.releaseAgent("job-a");
    yield* desktop.agent("job-b", type("second"));
    yield* desktop.takeHuman("operator");
    expect(yield* desktop.status("operator")).toMatchObject({ owner: "human", canOperate: true });
    expect(yield* desktop.status("another-client")).toMatchObject({ canOperate: false });
    expect(yield* desktop.agent("job-b", type("wrong")).pipe(Effect.flip)).toMatchObject({
      reason: "human_control",
    });
    expect(yield* desktop.human("another-client", type("wrong")).pipe(Effect.flip)).toMatchObject({
      reason: "not_controller",
    });
    yield* desktop.human("operator", type("human edit"));
    yield* desktop.releaseHuman("operator");
    yield* desktop.agent("job-c", type("after"));
    expect(text).toEqual(["before", "second", "human edit", "after"]);
    expect(yield* desktop.releaseAgent("job-b").pipe(Effect.flip)).toMatchObject({
      reason: "not_controller",
    });
    expect(yield* desktop.status()).toMatchObject({ owner: "agent" });
  }).pipe(Effect.provide(DesktopSession.layer)),
);

it.effect("reserves human control before draining in-flight and queued automation", () =>
  Effect.gen(function* () {
    const desktop = yield* DesktopSession.DesktopSession;
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const work: string[] = [];
    const agent = yield* desktop
      .agent(
        "job",
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
          work.push("agent finished");
        }),
      )
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    const changes = yield* desktop.changes;
    let taken = false;
    const human = yield* desktop.takeHuman("operator").pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          taken = true;
        }),
      ),
      Effect.forkChild,
    );
    expect(yield* PubSub.take(changes)).toMatchObject({ owner: "human" });
    expect(taken).toBe(false);
    const queued = yield* desktop
      .agent(
        "job",
        Effect.sync(() => work.push("wrong")),
      )
      .pipe(Effect.flip, Effect.forkChild);
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(agent);
    yield* Fiber.join(human);
    expect(yield* Fiber.join(queued)).toMatchObject({ reason: "human_control" });
    yield* desktop.human(
      "operator",
      Effect.sync(() => work.push("human")),
    );
    expect(work).toEqual(["agent finished", "human"]);
  }).pipe(Effect.scoped, Effect.provide(DesktopSession.layer)),
);

it.effect("a fresh takeover invalidates queued release and input from the earlier generation", () =>
  Effect.gen(function* () {
    const desktop = yield* DesktopSession.DesktopSession;
    yield* desktop.takeHuman("operator");
    const original = yield* desktop.status("operator");
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    let staleInputs = 0;
    const running = yield* desktop
      .human(
        "operator",
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
        }),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(started);
    const releasing = yield* desktop
      .releaseHuman("operator")
      .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    const stale = yield* desktop
      .human(
        "operator",
        Effect.sync(() => {
          staleInputs++;
        }),
      )
      .pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));
    const takeover = yield* desktop
      .takeHuman("operator")
      .pipe(Effect.forkChild({ startImmediately: true }));
    expect((yield* desktop.status("operator")).generation).toBeGreaterThan(original.generation);
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(running);
    expect(yield* Fiber.join(releasing)).toMatchObject({ reason: "control_changed" });
    expect(yield* Fiber.join(stale)).toMatchObject({ reason: "control_changed" });
    yield* Fiber.join(takeover);
    expect(staleInputs).toBe(0);
    expect(yield* desktop.status("operator")).toMatchObject({ owner: "human", canOperate: true });
  }).pipe(Effect.provide(DesktopSession.layer)),
);
