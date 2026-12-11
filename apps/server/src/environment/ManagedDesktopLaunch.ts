import { ManagedDesktopError, type ManagedDesktopConfiguration } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

const inputError = () => new ManagedDesktopError({ reason: "configuration" });
const contains = (parent: string, child: string) =>
  parent === child || child.startsWith(parent === "/" ? "/" : `${parent}/`);
const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);
// T3's child server and the loopback-only viewer chain inside every desktop.
const RUNTIME_TCP_PORTS = new Set([3773, 5901, 6901]);

export const isAbsoluteDesktopPath = (value: string) =>
  value.startsWith("/") &&
  (value === "/" ||
    value
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")) &&
  !/[:",\p{Cc}]/u.test(value);

export function desktopImageReference(value: string, registry = false) {
  const ref = registry ? value.replace(/^https:\/\//, "") : value;
  if (ref.includes("://")) return null;
  // Docker interprets references, not URLs: no credentials, flags, query strings, or fragments.
  return /^[a-z0-9][a-z0-9._:/-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]*)?(?:@sha256:[a-f0-9]{64})?$/u.test(
    ref,
  )
    ? ref
    : null;
}

export const managedCapabilityAllowlist = (value: string | undefined) =>
  [...new Set((value ?? "IPC_LOCK,NET_RAW").split(",").map((entry) => entry.trim()))]
    .filter(
      (entry) => /^[A-Z][A-Z0-9_]{0,39}$/u.test(entry) && entry !== "ALL" && entry !== "CAP_ALL",
    )
    .sort();

export const validateManagedDesktopLaunch = Effect.fn("ManagedDesktopLaunch.validate")(function* (
  configuration: ManagedDesktopConfiguration,
  fs: FileSystem.FileSystem,
  options: {
    readonly capabilities: ReadonlyArray<string>;
    readonly stateDirectory: string;
    readonly homeDirectory: string;
    readonly hostAddresses?: ReadonlyArray<string>;
    readonly networks?: ReadonlyArray<string>;
  },
) {
  const { mounts, devices, groups, capabilities, ports = [], networks = [] } = configuration;
  if (capabilities.some((capability) => !options.capabilities.includes(capability)))
    return yield* inputError();
  const listening = new Set(["127.0.0.1", "0.0.0.0", ...(options.hostAddresses ?? [])]);
  for (const [index, port] of ports.entries()) {
    if (
      !listening.has(port.hostAddress) ||
      (port.protocol === "tcp" && RUNTIME_TCP_PORTS.has(port.containerPort)) ||
      ports
        .slice(0, index)
        .some(
          (other) =>
            other.protocol === port.protocol &&
            other.hostPort === port.hostPort &&
            (other.hostAddress === port.hostAddress ||
              other.hostAddress === "0.0.0.0" ||
              port.hostAddress === "0.0.0.0"),
        )
    )
      return yield* inputError();
  }
  if (
    new Set(networks).size !== networks.length ||
    networks.some((network) => !(options.networks ?? []).includes(network))
  )
    return yield* inputError();
  const targets: string[] = [];
  const realPath = (source: string) => fs.realPath(source).pipe(Effect.mapError(inputError));
  const stat = (source: string) => fs.stat(source).pipe(Effect.mapError(inputError));
  const checkedMounts = [];
  for (const mount of mounts) {
    const { source, target } = mount;
    if (
      !isAbsoluteDesktopPath(source) ||
      !isAbsoluteDesktopPath(target) ||
      target === "/" ||
      targets.some((previous) => overlaps(previous, target)) ||
      [
        "/dev",
        "/proc",
        "/sys",
        "/run",
        "/etc",
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/opt/t3",
        "/root",
      ].some((path) => overlaps(path, target)) ||
      (overlaps("/home/cua", target) && !contains("/home/cua/workspace", target))
    )
      return yield* inputError();
    const canonical = yield* realPath(source);
    if (
      !isAbsoluteDesktopPath(canonical) ||
      canonical === "/" ||
      ["/dev", "/proc", "/sys", "/run", "/var/run", "/etc", options.stateDirectory].some((path) =>
        overlaps(path, canonical),
      ) ||
      contains(canonical, options.homeDirectory) ||
      canonical.endsWith("/docker.sock")
    )
      return yield* inputError();
    const { type } = yield* stat(canonical);
    if (type !== "File" && type !== "Directory") return yield* inputError();
    targets.push(target);
    checkedMounts.push({ ...mount, source: canonical });
  }
  const checkedDevices = [];
  for (const device of devices) {
    const { source, target } = device;
    if (
      !isAbsoluteDesktopPath(source) ||
      !isAbsoluteDesktopPath(target) ||
      !source.startsWith("/dev/") ||
      !target.startsWith("/dev/") ||
      [
        "/dev/pts",
        "/dev/shm",
        "/dev/fd",
        "/dev/console",
        "/dev/ptmx",
        "/dev/null",
        "/dev/zero",
        "/dev/full",
        "/dev/random",
        "/dev/urandom",
        "/dev/tty",
      ].some((path) => overlaps(path, target)) ||
      targets.some((previous) => overlaps(previous, target))
    )
      return yield* inputError();
    const canonical = yield* realPath(source);
    if (!isAbsoluteDesktopPath(canonical) || !canonical.startsWith("/dev/"))
      return yield* inputError();
    const { type } = yield* stat(canonical);
    if (type !== "CharacterDevice" && type !== "BlockDevice") return yield* inputError();
    targets.push(target);
    checkedDevices.push({ ...device, source: canonical });
  }
  return {
    ...configuration,
    mounts: checkedMounts,
    devices: checkedDevices,
    groups: [...new Set(groups)],
    capabilities: [...new Set(capabilities)],
  };
});

/** Joined networks reuse Docker drivers that cannot coexist with the desktop's own network. */
export const joinableNetwork = (name: string, driver: string) =>
  !["bridge", "host", "none"].includes(name) && driver !== "host" && driver !== "null";

export function desktopLaunchArguments(configuration: ManagedDesktopConfiguration) {
  const { mounts, devices, groups, capabilities } = configuration;
  return [
    ...mounts.flatMap(({ source, target, readOnly }) => [
      "--mount",
      `type=bind,source=${source},target=${target}${readOnly ? ",readonly,bind-propagation=rprivate,bind-recursive=readonly" : ""}`,
    ]),
    ...devices.flatMap(({ source, target, permissions }) => [
      "--device",
      `${source}:${target}:${permissions}`,
    ]),
    ...groups.flatMap((group) => ["--group-add", String(group)]),
    ...(groups.length ? ["--env", `T3CODE_MANAGED_SUPPLEMENTARY_GROUPS=${groups.join(",")}`] : []),
    ...capabilities.flatMap((capability) => ["--cap-add", capability]),
    ...(configuration.ports ?? []).flatMap(({ hostAddress, hostPort, containerPort, protocol }) => [
      "--publish",
      `${hostAddress}:${hostPort}:${containerPort}/${protocol}`,
    ]),
  ];
}
