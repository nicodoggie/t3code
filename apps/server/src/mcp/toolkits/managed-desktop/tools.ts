import {
  ManagedDesktopAvailability,
  ManagedDesktopRecord,
  ManagedDesktopSnapshot,
  ManagedDesktopResourceId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ManagedDesktopEnvironments from "../../../environment/ManagedDesktopEnvironments.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  ManagedDesktopEnvironments.ManagedDesktopEnvironments,
  ThreadManagementService.ThreadManagementService,
  McpInvocationContext.McpInvocationContext,
];

const List = Tool.make("desktop_environment_list", {
  description:
    "List desktops managed by this or a linked owning server and its local Docker/image prerequisites. Running state and link availability are separate. This does not inspect or adopt arbitrary containers, start stopped desktops, or move their jobs to this host.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    availability: ManagedDesktopAvailability,
    resources: Schema.Array(ManagedDesktopSnapshot),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const Create = Tool.make("desktop_environment_create", {
  description:
    "Create and link a persistent container desktop on the selected owning server using its configured, locally available image. Requires full access and enabled linked environments. Does not pull/build images, mount the host home or import provider credentials. Missing prerequisites are blockers, not permission to use another host.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: ManagedDesktopRecord,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const Change = Tool.make("desktop_environment_change", {
  description:
    "Start, stop, update, or request/cancel deletion of a desktop owned by this server. Stop preserves home data but interrupts applications; update recreates the container on the same home volume and loses unsaved state. request_delete only asks a human to confirm permanent deletion in environment settings; agents cannot confirm it. Unlinking never stops or deletes a desktop. Never act on an unrelated container or silently wake a stopped environment for a job.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    resourceId: ManagedDesktopResourceId,
    action: Schema.Literals(["start", "stop", "update", "request_delete", "cancel_delete"]),
  }),
  success: ManagedDesktopRecord,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const ManagedDesktopToolkit = Toolkit.make(List, Create, Change);
