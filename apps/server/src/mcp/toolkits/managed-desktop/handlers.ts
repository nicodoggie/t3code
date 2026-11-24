import { type ManagedDesktopError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ManagedDesktopEnvironments from "../../../environment/ManagedDesktopEnvironments.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ManagedDesktopToolkit } from "./tools.ts";

const toFailure = (error: ManagedDesktopError) =>
  new OrchestratorMcpFailure({
    code: ["prerequisite", "identity", "input", "confirmation"].includes(error.reason)
      ? "capability_denied"
      : "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(ManagedDesktopToolkit, {
  desktop_environment_list: McpToolAccess.writesOwnerWork("inspect managed desktops", () =>
    Effect.gen(function* () {
      const desktops = yield* ManagedDesktopEnvironments.ManagedDesktopEnvironments;
      return yield* Effect.all({
        availability: desktops.availability(),
        resources: desktops.list(),
      }).pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_environment_create: McpToolAccess.writesOwnerWork("create a managed desktop", () =>
    Effect.gen(function* () {
      const desktops = yield* ManagedDesktopEnvironments.ManagedDesktopEnvironments;
      return yield* desktops.create().pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_environment_change: McpToolAccess.writesOwnerWork("change a managed desktop", (input) =>
    Effect.gen(function* () {
      const desktops = yield* ManagedDesktopEnvironments.ManagedDesktopEnvironments;
      const target = { resourceId: input.resourceId };
      const operation = {
        start: desktops.start,
        stop: desktops.stop,
        update: desktops.update,
        request_delete: desktops.requestDelete,
        cancel_delete: desktops.cancelDelete,
      }[input.action];
      return yield* operation(target).pipe(Effect.mapError(toFailure));
    }),
  ),
});
