import { type DesktopControlError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DesktopDriver from "../../../desktop/DesktopDriver.ts";
import * as DesktopPrivateInput from "../../../desktop/DesktopPrivateInput.ts";
import * as DesktopSession from "../../../desktop/DesktopSession.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

import { DesktopStandardToolkit, DesktopScreenshotToolkit, type DesktopToolkit } from "./tools.ts";

const toFailure = (
  error:
    | DesktopDriver.DesktopDriverError
    | DesktopPrivateInput.DesktopPrivateInputError
    | DesktopControlError,
) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "DesktopControlError" ||
      error.reason === "not_configured" ||
      error.reason === "grant_refused"
        ? "capability_denied"
        : "orchestration_error",
    message: error.message,
  });

const agentId = (scope: McpInvocationContext.McpInvocationScope) => {
  if (scope.thread)
    return `${scope.environmentId}\u0000${scope.thread.providerSessionId}\u0000${scope.thread.threadId}`;
  const sender = scope.client?.senderThread;
  return sender
    ? JSON.stringify([scope.requestNamespace, sender.environmentId, sender.threadId])
    : scope.requestNamespace;
};

const handlers = {
  desktop_describe: McpToolAccess.writesOwnerWork("inspect the desktop", (input) =>
    Effect.gen(function* () {
      const desktop = yield* DesktopDriver.DesktopDriver;
      return { description: yield* desktop.describe(input.tool).pipe(Effect.mapError(toFailure)) };
    }),
  ),
  desktop_call: McpToolAccess.writesOwnerWork("operate the desktop", (input) =>
    Effect.gen(function* () {
      const desktop = yield* DesktopDriver.DesktopDriver;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return yield* desktop
        .call(input.tool, input.arguments, agentId(scope))
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_screenshot: McpToolAccess.writesOwnerWork("capture the desktop", (input) =>
    Effect.gen(function* () {
      const desktop = yield* DesktopDriver.DesktopDriver;
      return yield* desktop
        .screenshot({ session: input.session, maxImageDimension: input.maxImageDimension })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_private_fill: McpToolAccess.writesOwnerWork("fill a desktop credential", (input) =>
    Effect.gen(function* () {
      const privateInput = yield* DesktopPrivateInput.DesktopPrivateInput;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return yield* privateInput
        .fill(input.grantRef, agentId(scope))
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_control: McpToolAccess.writesOwnerWork("control the desktop", (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const session = yield* DesktopSession.DesktopSession;
      const id = agentId(scope);
      if (input.action === "release")
        return yield* session.releaseAgent(id).pipe(Effect.mapError(toFailure));
      if (input.action === "acquire")
        yield* session.agent(id, Effect.void).pipe(Effect.mapError(toFailure));
      return yield* session.status(id);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof DesktopToolkit.tools>;

export const layerStandard = McpToolAccess.toLayer(DesktopStandardToolkit, {
  desktop_describe: handlers.desktop_describe,
  desktop_call: handlers.desktop_call,
  desktop_private_fill: handlers.desktop_private_fill,
  desktop_control: handlers.desktop_control,
});
export const layerScreenshot = McpToolAccess.toLayer(DesktopScreenshotToolkit, {
  desktop_screenshot: handlers.desktop_screenshot,
});
