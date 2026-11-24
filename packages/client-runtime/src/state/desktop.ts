import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createDesktopEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:desktop:state",
      tag: WS_METHODS.subscribeDesktop,
      idleTtlMs: 0,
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
