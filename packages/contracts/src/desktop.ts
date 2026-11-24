import { EnvironmentId } from "./baseSchemas.ts";
import * as Schema from "effect/Schema";

export const DesktopControlState = Schema.Struct({
  owner: Schema.Literals(["none", "agent", "human"]),
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  canOperate: Schema.Boolean,
});
export type DesktopControlState = typeof DesktopControlState.Type;

export class DesktopControlError extends Schema.TaggedError<DesktopControlError>()(
  "DesktopControlError",
  {
    reason: Schema.Literals([
      "human_control",
      "agent_control",
      "not_controller",
      "control_changed",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "human_control":
        return "A human controls this environment's desktop. Wait for release; do not use another input route.";
      case "agent_control":
        return "Another agent controls this environment's desktop. Wait for that agent to release it.";
      case "not_controller":
        return "Only the current controller can release this desktop.";
      case "control_changed":
        return "Desktop control changed before this action could start. Refresh its state before trying again.";
    }
  }
}

export const DesktopTargetInput = Schema.Struct({ environmentId: Schema.optional(EnvironmentId) });
export type DesktopTargetInput = typeof DesktopTargetInput.Type;
export const DesktopViewState = Schema.Struct({
  environmentId: EnvironmentId,
  available: Schema.Boolean,
  control: DesktopControlState,
});
export type DesktopViewState = typeof DesktopViewState.Type;
export class DesktopViewerError extends Schema.TaggedError<DesktopViewerError>()(
  "DesktopViewerError",
  {
    reason: Schema.Literals(["not_configured", "unavailable", "refused", "link_unavailable"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_configured":
        return "This environment has no configured desktop viewer.";
      case "unavailable":
        return "This environment's desktop viewer is unavailable.";
      case "refused":
        return "Desktop access was refused.";
      case "link_unavailable":
        return "The linked desktop is unavailable.";
    }
  }
}
