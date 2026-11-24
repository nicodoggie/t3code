import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
export function createManagedDesktopEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    availability: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:managed-desktop:availability",
      tag: WS_METHODS.managedDesktopAvailability,
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:managed-desktop:list",
      tag: WS_METHODS.managedDesktopList,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:create",
      tag: WS_METHODS.managedDesktopCreate,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:start",
      tag: WS_METHODS.managedDesktopStart,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:stop",
      tag: WS_METHODS.managedDesktopStop,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:update",
      tag: WS_METHODS.managedDesktopUpdate,
    }),
    requestDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:requestDelete",
      tag: WS_METHODS.managedDesktopRequestDelete,
    }),
    cancelDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:cancelDelete",
      tag: WS_METHODS.managedDesktopCancelDelete,
    }),
    confirmDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:confirmDelete",
      tag: WS_METHODS.managedDesktopConfirmDelete,
    }),
  };
}
