import { WS_METHODS } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export type DesktopView<A> =
  | { readonly reconnecting: false; readonly state: A }
  | { readonly reconnecting: true };

const RECONNECT_ATTEMPTS = 40;
const reconnectDelay = (attempt: number) =>
  Duration.millis(Math.min(500 * 2 ** (attempt - 1), 5_000));

/**
 * Resubscribes when a stream that delivered state ends or fails, as a linked desktop's does
 * while it restarts or is recreated. A subscription that never delivered fails as before, so
 * access failures still surface; reconnecting gives up after about three minutes.
 */
export function reconnectingDesktopState<A, E, R>(
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<DesktopView<A>, E, R> {
  const follow = (connected: boolean, attempt: number): Stream.Stream<DesktopView<A>, E, R> =>
    Stream.suspend(() => {
      let delivered = false;
      let failure: Cause.Cause<E> | undefined;
      const live = stream.pipe(
        Stream.map((state): DesktopView<A> => {
          delivered = true;
          return { reconnecting: false, state };
        }),
        Stream.catchCause((cause) => {
          failure = cause;
          return Stream.empty;
        }),
      );
      const next = Stream.suspend((): Stream.Stream<DesktopView<A>, E, R> => {
        const nextAttempt = delivered ? 1 : attempt + 1;
        if (!(connected || delivered) || nextAttempt > RECONNECT_ATTEMPTS) {
          return failure === undefined ? Stream.empty : Stream.failCause(failure);
        }
        return Stream.succeed<DesktopView<A>>({ reconnecting: true }).pipe(
          Stream.concat(
            Stream.fromEffect(Effect.sleep(reconnectDelay(nextAttempt))).pipe(Stream.drain),
          ),
          Stream.concat(follow(true, nextAttempt)),
        );
      });
      return Stream.concat(live, next);
    });
  return follow(false, 0);
}

export function createDesktopEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:desktop:state",
      tag: WS_METHODS.subscribeDesktop,
      idleTtlMs: 0,
      transform: reconnectingDesktopState,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop:open",
      tag: WS_METHODS.desktopOpen,
    }),
    takeControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop:take-control",
      tag: WS_METHODS.desktopTakeControl,
    }),
    releaseControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop:release-control",
      tag: WS_METHODS.desktopReleaseControl,
    }),
  };
}
