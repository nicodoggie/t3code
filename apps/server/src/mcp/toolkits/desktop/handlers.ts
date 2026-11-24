import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DesktopDriver from "../../../desktop/DesktopDriver.ts";
import * as DesktopPrivateInput from "../../../desktop/DesktopPrivateInput.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";

import { DesktopStandardToolkit, DesktopScreenshotToolkit, type DesktopToolkit } from "./tools.ts";

const toFailure = (
  error: DesktopDriver.DesktopDriverError | DesktopPrivateInput.DesktopPrivateInputError,
) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "not_configured" || error.reason === "grant_refused"
        ? "capability_denied"
        : "orchestration_error",
    message: error.message,
  });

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
      return yield* desktop.call(input.tool, input.arguments).pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_screenshot: McpToolAccess.writesOwnerWork("capture the desktop", () =>
    Effect.gen(function* () {
      const desktop = yield* DesktopDriver.DesktopDriver;
      return yield* desktop.screenshot().pipe(Effect.mapError(toFailure));
    }),
  ),
  desktop_private_fill: McpToolAccess.writesOwnerWork("fill a desktop credential", (input) =>
    Effect.gen(function* () {
      const privateInput = yield* DesktopPrivateInput.DesktopPrivateInput;
      return yield* privateInput.fill(input.grantRef).pipe(Effect.mapError(toFailure));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof DesktopToolkit.tools>;

export const layerStandard = McpToolAccess.toLayer(DesktopStandardToolkit, {
  desktop_describe: handlers.desktop_describe,
  desktop_call: handlers.desktop_call,
  desktop_private_fill: handlers.desktop_private_fill,
});
export const layerScreenshot = McpToolAccess.toLayer(DesktopScreenshotToolkit, {
  desktop_screenshot: handlers.desktop_screenshot,
});
