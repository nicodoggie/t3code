import type { ManagedDesktopConfiguration } from "@t3tools/contracts";

type DevicePermissions = ManagedDesktopConfiguration["devices"][number]["permissions"];

export function parseDesktopGroups(value: string): number[] | null {
  if (!value.trim()) return [];
  const values = value.trim().split(/[\s,]+/);
  if (values.some((group) => !/^\d+$/.test(group))) return null;
  const groups = [...new Set(values.map(Number))];
  return groups.length <= 16 && groups.every((group) => group >= 1 && group <= 4294967294)
    ? groups
    : null;
}

export function toggleDevicePermission(
  current: DevicePermissions,
  permission: "r" | "w" | "m",
): DevicePermissions {
  const next = ("rwm".split("") as Array<"r" | "w" | "m">)
    .filter((value) => (value === permission ? !current.includes(value) : current.includes(value)))
    .join("");
  return (next || current) as DevicePermissions;
}
