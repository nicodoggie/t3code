import * as Schema from "effect/Schema";
import { PeerLinkStatus } from "./peerLink.ts";

export const ManagedDesktopResourceId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/),
);
export const ManagedDesktopInput = Schema.Struct({ resourceId: ManagedDesktopResourceId });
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
      "confirmation",
      "readiness",
    ]),
  },
) {
  override get message() {
    return "Managed desktop operation could not be completed.";
  }
}
