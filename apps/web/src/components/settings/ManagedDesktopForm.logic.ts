import { ManagedDesktopConfiguration } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isConfiguration = Schema.is(ManagedDesktopConfiguration);

export function desktopConfiguration(configuration: ManagedDesktopConfiguration, groups: string) {
  const parts = groups.trim() ? groups.trim().split(/[\s,]+/) : [];
  if (parts.some((part) => !/^\d+$/.test(part))) return null;
  const value = { ...configuration, groups: parts.map(Number) };
  return isConfiguration(value) ? value : null;
}

export function desktopPermissionSummary(configuration: ManagedDesktopConfiguration) {
  return [
    JSON.stringify(configuration.source),
    ...configuration.mounts.map(
      (mount) => `${mount.source} → ${mount.target} (${mount.readOnly ? "ro" : "rw"})`,
    ),
    ...configuration.devices.map(
      (device) => `${device.source} → ${device.target} (${device.permissions})`,
    ),
    JSON.stringify({ groups: configuration.groups, capabilities: configuration.capabilities }),
    ...(configuration.ports ?? []).map(
      (port) => `${port.hostAddress}:${port.hostPort} → ${port.containerPort}/${port.protocol}`,
    ),
    ...(configuration.networks?.length
      ? [JSON.stringify({ networks: configuration.networks })]
      : []),
  ].join("\n");
}
