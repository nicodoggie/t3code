import { useAtomValue } from "@effect/atom-react";
import {
  createManagedDesktopEnvironmentAtoms,
  isDesktopContainerHost,
} from "@t3tools/client-runtime/state/managedDesktop";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { peerLinkEnvironment, usePeerLinkHosts } from "./peerLinks";

export const managedDesktopEnvironment = createManagedDesktopEnvironmentAtoms(
  connectionAtomRuntime,
  serverEnvironment.settingsValueAtom,
  peerLinkEnvironment.refreshLinks,
);

export function useDesktopContainerHosts() {
  const { environments } = useEnvironments();
  const hosts = environments.filter(isDesktopContainerHost);
  const writable = useEnvironmentsWithScope(hosts, AuthAccessWriteScope);
  return hosts.filter((host) => writable.has(host.environmentId));
}

export function useLinkedDesktopContainers(enabled: boolean) {
  const hosts = usePeerLinkHosts().filter(
    (host) =>
      enabled &&
      isDesktopContainerHost(host) &&
      host.serverConfig?.environment.capabilities.desktopRelay,
  );
  const writable = useEnvironmentsWithScope(hosts, AuthAccessWriteScope);
  const containers = useAtomValue(
    managedDesktopEnvironment.linkedContainers(
      hosts.filter((host) => writable.has(host.environmentId)).map((host) => host.environmentId),
    ),
  );
  return { containers, hosts };
}
