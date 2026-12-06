import {
  createManagedDesktopEnvironmentAtoms,
  isDesktopContainerHost,
} from "@t3tools/client-runtime/state/managedDesktop";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { peerLinkEnvironment } from "./peerLinks";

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
