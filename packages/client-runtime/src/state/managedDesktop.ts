import {
  EnvironmentId,
  type ManagedDesktopAvailability,
  type ManagedDesktopSnapshot,
  type ServerSettings,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { createPeerLinkEnvironmentAtoms } from "./peerLinks.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export const desktopContainerUnavailable = {
  disabled: msg("Turn on Containerized Desktops in Settings → Labs on this host."),
  "links-disabled": msg("Turn on Linked environments in Settings → Labs on this host."),
  "unsupported-platform": msg("Desktop containers require a Linux host."),
  "docker-unavailable": msg("Docker is not available on this host."),
  "image-unavailable": msg("Build the T3 desktop container image on this host first."),
  "assets-unavailable": msg("The desktop container files are missing from this T3 installation."),
} satisfies Record<Exclude<ManagedDesktopAvailability["reason"], "ready">, string>;

export function isDesktopContainerHost(environment: EnvironmentPresentation): boolean {
  return (
    environment.connection.phase === "connected" &&
    environment.serverConfig?.environment.capabilities.containerizedDesktops === true &&
    environment.serverConfig.settings.containerizedDesktopsEnabled === true
  );
}

export function selectDesktopContainerHost<Host extends { readonly environmentId: EnvironmentId }>(
  hosts: ReadonlyArray<Host>,
  selectedId: EnvironmentId | null,
): Host | undefined {
  return selectedId === null && hosts.length === 1
    ? hosts[0]
    : hosts.find((candidate) => candidate.environmentId === selectedId);
}

export function linkedDesktopContainers(
  environmentId: EnvironmentId,
  records: ReadonlyArray<ManagedDesktopSnapshot>,
) {
  return records.flatMap((record) => {
    if (
      record.state === "deleted" ||
      record.state === "retained" ||
      record.state === "deleting" ||
      record.linkStatus === "unlinked" ||
      record.linkStatus === "unknown"
    ) {
      return [];
    }
    return [
      {
        environmentId,
        linkedId: EnvironmentId.make(record.childEnvironmentId),
        // Docker's default hostname is the container ID prefix, not a reusable name.
        label:
          record.name ??
          (record.linkLabel === record.containerId?.slice(0, 12) ? undefined : record.linkLabel),
        canOpen: record.containerState === "running" && record.linkStatus !== "expired",
      },
    ];
  });
}

export function createManagedDesktopEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  settingsValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerSettings | null>,
  refreshLinks: ReturnType<typeof createPeerLinkEnvironmentAtoms>["refreshLinks"],
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:managed-desktop:list",
    tag: WS_METHODS.managedDesktopList,
  });
  const linkedContainers = Atom.family((key: string) =>
    Atom.make((get) => {
      const ids = key === "" ? [] : (key.split("\n") as EnvironmentId[]);
      return ids.flatMap((environmentId) => {
        const result = get(list({ environmentId, input: {} }));
        return AsyncResult.isSuccess(result)
          ? linkedDesktopContainers(environmentId, result.value)
          : [];
      });
    }).pipe(Atom.withLabel(`environment-data:managed-desktop:linked:${key}`)),
  );
  return {
    availability: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:managed-desktop:availability",
      tag: WS_METHODS.managedDesktopAvailability,
      refreshTrigger: ({ environmentId }) =>
        Atom.make((get) => {
          const settings = get(settingsValueAtom(environmentId));
          return `${settings?.containerizedDesktopsEnabled}:${settings?.linkedEnvironmentsEnabled}`;
        }),
    }),
    list,
    options: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:managed-desktop:options",
      tag: WS_METHODS.managedDesktopOptions,
    }),
    browse: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:managed-desktop:browse",
      tag: WS_METHODS.managedDesktopBrowse,
    }),
    rename: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:rename",
      tag: WS_METHODS.managedDesktopRename,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(list({ environmentId, input: {} }))).pipe(
          Effect.andThen(refreshLinks(registry, environmentId)),
        ),
    }),
    linkedContainers: (hosts: ReadonlyArray<EnvironmentId>) => linkedContainers(hosts.join("\n")),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:managed-desktop:create",
      tag: WS_METHODS.managedDesktopCreate,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
      onSettled: ({ environmentId }, registry) =>
        Effect.sync(() => registry.refresh(list({ environmentId, input: {} }))),
      onSuccess: ({ environmentId }, registry) => refreshLinks(registry, environmentId),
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
