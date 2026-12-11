import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PeerLinkStatus } from "./peerLink.ts";

const DesktopName = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const HostPath = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
const ImageReference = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const Capability = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{0,39}$/));
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }));
const HostAddress = Schema.String.check(
  Schema.isPattern(
    /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/,
  ),
);
const NetworkName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/));
export const ManagedDesktopPort = Schema.Struct({
  /** A host IPv4 address, `127.0.0.1` for this computer only or `0.0.0.0` for every interface. */
  hostAddress: HostAddress,
  hostPort: Port,
  containerPort: Port,
  protocol: Schema.Literals(["tcp", "udp"]),
});
export type ManagedDesktopPort = typeof ManagedDesktopPort.Type;
export const ManagedDesktopConfiguration = Schema.Struct({
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("default") }),
    Schema.Struct({ kind: Schema.Literal("local"), reference: ImageReference }),
    Schema.Struct({ kind: Schema.Literal("registry"), reference: ImageReference }),
    Schema.Struct({ kind: Schema.Literal("dockerfile"), path: HostPath, context: HostPath }),
  ]),
  mounts: Schema.Array(
    Schema.Struct({ source: HostPath, target: HostPath, readOnly: Schema.Boolean }),
  ).check(Schema.isMaxLength(16)),
  devices: Schema.Array(
    Schema.Struct({
      source: HostPath,
      target: HostPath,
      permissions: Schema.Literals(["r", "w", "m", "rw", "rm", "wm", "rwm"]),
    }),
  ).check(Schema.isMaxLength(16)),
  groups: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4294967294 })),
  ).check(Schema.isMaxLength(16)),
  capabilities: Schema.Array(Capability).check(Schema.isMaxLength(16)),
  ports: Schema.optionalKey(Schema.Array(ManagedDesktopPort).check(Schema.isMaxLength(16))),
  /** Existing Docker networks on the host joined beside the desktop's private network. */
  networks: Schema.optionalKey(Schema.Array(NetworkName).check(Schema.isMaxLength(4))),
});
export type ManagedDesktopConfiguration = typeof ManagedDesktopConfiguration.Type;
export const DEFAULT_MANAGED_DESKTOP_CONFIGURATION: ManagedDesktopConfiguration = {
  source: { kind: "default" },
  mounts: [],
  devices: [],
  groups: [],
  capabilities: [],
};
export const ManagedDesktopCreateInput = Schema.Struct({
  name: Schema.optionalKey(DesktopName),
  configuration: Schema.optionalKey(ManagedDesktopConfiguration),
});
export const ManagedDesktopOptions = Schema.Struct({
  localImages: Schema.Array(ImageReference),
  capabilities: Schema.Array(Capability),
  /** The host's IPv4 addresses a published port can listen on. */
  hostAddresses: Schema.optionalKey(Schema.Array(HostAddress)),
  networks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: NetworkName, driver: Schema.String })),
  ),
});
export const ManagedDesktopBrowseInput = Schema.Struct({ directory: Schema.optionalKey(HostPath) });
export const ManagedDesktopBrowseResult = Schema.Struct({
  directory: HostPath,
  parent: Schema.NullOr(HostPath),
  entries: Schema.Array(
    Schema.Struct({ path: HostPath, name: HostPath, kind: Schema.Literals(["directory", "file"]) }),
  ),
});

export const ManagedDesktopResourceId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/),
);
export const ManagedDesktopInput = Schema.Struct({ resourceId: ManagedDesktopResourceId });
export const ManagedDesktopRenameInput = Schema.Struct({
  ...ManagedDesktopInput.fields,
  name: DesktopName,
});
export const ManagedDesktopUpdateInput = Schema.Struct({
  ...ManagedDesktopInput.fields,
  configuration: Schema.optionalKey(ManagedDesktopConfiguration),
});
export const ManagedDesktopDeleteConfirmation = Schema.Struct({
  resourceId: ManagedDesktopResourceId,
  requestId: ManagedDesktopResourceId,
  deleteHomeData: Schema.Boolean,
});
export const ManagedDesktopRecord = Schema.Struct({
  resourceId: ManagedDesktopResourceId,
  ownerEnvironmentId: Schema.String,
  generation: Schema.Int,
  containerId: Schema.NullOr(Schema.String),
  volumeName: Schema.String,
  childEnvironmentId: Schema.String,
  name: Schema.optionalKey(DesktopName),
  configuration: Schema.optionalKey(ManagedDesktopConfiguration),
  image: Schema.String,
  imageDigest: Schema.String,
  state: Schema.Literals([
    "creating",
    "running",
    "stopped",
    "updating",
    "deleting",
    "failed",
    "retained",
    "deleted",
  ]),
  pendingDelete: Schema.NullOr(
    Schema.Struct({ requestId: ManagedDesktopResourceId, generation: Schema.Int }),
  ),
});
export const ManagedDesktopSnapshot = Schema.Struct({
  ...ManagedDesktopRecord.fields,
  containerState: Schema.Literals(["running", "stopped", "missing", "unknown"]),
  linkStatus: Schema.Union([PeerLinkStatus, Schema.Literals(["unlinked", "unknown"])]),
  linkLabel: Schema.optionalKey(Schema.String),
});
export type ManagedDesktopSnapshot = typeof ManagedDesktopSnapshot.Type;
export type ManagedDesktopRecord = typeof ManagedDesktopRecord.Type;
export const ManagedDesktopAvailabilityInput = Schema.Struct({
  customImage: Schema.optionalKey(Schema.Boolean),
});
export const ManagedDesktopAvailability = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.Literals([
    "ready",
    "disabled",
    "unsupported-platform",
    "docker-unavailable",
    "image-unavailable",
    "assets-unavailable",
    "links-disabled",
  ]),
});
export type ManagedDesktopAvailability = typeof ManagedDesktopAvailability.Type;
export class ManagedDesktopError extends Schema.TaggedError<ManagedDesktopError>()(
  "ManagedDesktopError",
  {
    reason: Schema.Literals([
      "prerequisite",
      "storage",
      "docker",
      "identity",
      "input",
      "name-conflict",
      "configuration",
      "image",
      "confirmation",
      "readiness",
    ]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "name-conflict":
        return "A desktop on this host already has that name.";
      case "configuration":
        return "This host cannot apply the selected mounts, devices, groups, capabilities, or build context.";
      case "image":
        return "Use an image that provides the T3 desktop runtime and matches the host architecture.";
      default:
        return "Managed desktop operation could not be completed.";
    }
  }
}
