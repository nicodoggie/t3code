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
  peerLinkEnvironment,
);

export function useDesktopContainerHosts() {
  const { environments } = useEnvironments();
  const hosts = environments.filter(isDesktopContainerHost);
  const writable = useEnvironmentsWithScope(hosts, AuthAccessWriteScope);
  return hosts.filter((host) => writable.has(host.environmentId));
}

/** Desktop containers and other linked machines whose desktop the user can open here. */
export function useLinkedDesktops(enabled: boolean) {
  const relays = usePeerLinkHosts().filter(
    (host) => enabled && host.serverConfig?.environment.capabilities.desktopRelay,
  );
  const writable = useEnvironmentsWithScope(relays, AuthAccessWriteScope);
  const hosts = relays.filter((host) => writable.has(host.environmentId));
  const desktops = useAtomValue(
    managedDesktopEnvironment.linkedDesktops(
      hosts.filter(isDesktopContainerHost).map((host) => host.environmentId),
      hosts.map((host) => host.environmentId),
    ),
  );
  return { desktops, hosts };
}
