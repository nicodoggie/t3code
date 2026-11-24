import { DesktopControlError, type DesktopControlState } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export class DesktopSession extends Context.Service<
  DesktopSession,
  {
    readonly status: (operatorId?: string) => Effect.Effect<DesktopControlState>;
    readonly takeHuman: (
      operatorId: string,
    ) => Effect.Effect<DesktopControlState, DesktopControlError>;
    readonly releaseHuman: (
      operatorId: string,
    ) => Effect.Effect<DesktopControlState, DesktopControlError>;
    readonly releaseAgent: (
      agentId: string,
    ) => Effect.Effect<DesktopControlState, DesktopControlError>;
    readonly agent: <A, E, R>(
      agentId: string,
      action: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | DesktopControlError, R>;
    readonly human: <A, E, R>(
      operatorId: string,
      action: Effect.Effect<A, E, R>,
      generation?: number,
    ) => Effect.Effect<A, E | DesktopControlError, R>;
    readonly changes: Effect.Effect<PubSub.Subscription<DesktopControlState>, never, Scope.Scope>;
  }
>()("t3/desktop/DesktopSession") {}

type Owner = { readonly kind: "agent" | "human"; readonly id: string } | null;
type State = { readonly owner: Owner; readonly generation: number };
type Transition = {
  readonly state: State;
  readonly changed: boolean;
  readonly error?: DesktopControlError;
};

const snapshot = (state: State, operatorId?: string): DesktopControlState => ({
  owner: state.owner?.kind ?? "none",
  generation: state.generation,
  canOperate: state.owner !== null && state.owner.id === operatorId,
});

const make = Effect.gen(function* () {
  const state = yield* Ref.make<State>({ owner: null, generation: 0 });
  const permit = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<DesktopControlState>(1);
  yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

  const transition = Effect.fn("DesktopSession.transition")(function* (
    owner: Owner,
    denied: (current: State) => DesktopControlError["reason"] | undefined,
    force = false,
  ) {
    const result = yield* Ref.modify(state, (current): readonly [Transition, State] => {
      const reason = denied(current);
      if (reason)
        return [
          { state: current, changed: false, error: new DesktopControlError({ reason }) },
          current,
        ];
      if (!force && current.owner?.kind === owner?.kind && current.owner?.id === owner?.id) {
        return [{ state: current, changed: false }, current];
      }
      const next = { owner, generation: current.generation + 1 };
      return [{ state: next, changed: true }, next];
    });
    if (result.error) return yield* result.error;
    if (result.changed) yield* PubSub.publish(changes, snapshot(result.state));
    return result.state;
  });

  const status = Effect.fn("DesktopSession.status")(function* (operatorId?: string) {
    return snapshot(yield* Ref.get(state), operatorId);
  });

  const takeHuman = Effect.fn("DesktopSession.takeHuman")(function* (operatorId: string) {
    // Reserve before draining: queued automation must see the takeover, not run first.
    yield* transition({ kind: "human", id: operatorId }, () => undefined, true);
    yield* permit.withPermit(Effect.void);
    return yield* status(operatorId);
  });

  const release = Effect.fn("DesktopSession.release")(function* (
    kind: "agent" | "human",
    id: string,
  ) {
    const generation = (yield* Ref.get(state)).generation;
    yield* permit.withPermit(
      transition(null, (current) => {
        if (current.generation !== generation) return "control_changed";
        return current.owner === null || (current.owner.kind === kind && current.owner.id === id)
          ? undefined
          : "not_controller";
      }),
    );
    return yield* status(kind === "human" ? id : undefined);
  });

  const agent: DesktopSession["Service"]["agent"] = Effect.fn("DesktopSession.agent")(function* <
    A,
    E,
    R,
  >(agentId: string, action: Effect.Effect<A, E, R>) {
    const admitted = yield* Ref.get(state);
    if (admitted.owner?.kind === "human")
      return yield* new DesktopControlError({ reason: "human_control" });
    if (admitted.owner?.kind === "agent" && admitted.owner.id !== agentId)
      return yield* new DesktopControlError({ reason: "agent_control" });
    return yield* permit.withPermit(
      Effect.gen(function* () {
        yield* transition({ kind: "agent", id: agentId }, (current) => {
          if (current.owner?.kind === "human") return "human_control";
          if (current.owner?.kind === "agent" && current.owner.id !== agentId)
            return "agent_control";
          const firstClaim =
            admitted.owner === null &&
            current.owner?.kind === "agent" &&
            current.owner.id === agentId &&
            current.generation === admitted.generation + 1;
          if (current.generation !== admitted.generation && !firstClaim) return "control_changed";
          return undefined;
        });
        return yield* action;
      }),
    );
  });

  const human: DesktopSession["Service"]["human"] = Effect.fn("DesktopSession.human")(function* <
    A,
    E,
    R,
  >(operatorId: string, action: Effect.Effect<A, E, R>, generation?: number) {
    const admitted = yield* Ref.get(state);
    if (admitted.owner?.kind !== "human" || admitted.owner.id !== operatorId) {
      return yield* new DesktopControlError({ reason: "not_controller" });
    }
    const expected = generation ?? admitted.generation;
    return yield* permit.withPermit(
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (current.generation !== expected)
          return yield* new DesktopControlError({ reason: "control_changed" });
        if (current.owner?.kind !== "human" || current.owner.id !== operatorId) {
          return yield* new DesktopControlError({ reason: "not_controller" });
        }
        return yield* action;
      }),
    );
  });

  return DesktopSession.of({
    status,
    takeHuman,
    releaseHuman: Effect.fn("DesktopSession.releaseHuman")((id: string) => release("human", id)),
    releaseAgent: Effect.fn("DesktopSession.releaseAgent")((id: string) => release("agent", id)),
    agent,
    human,
    changes: PubSub.subscribe(changes),
  });
});

export const layer = Layer.effect(DesktopSession, make);
