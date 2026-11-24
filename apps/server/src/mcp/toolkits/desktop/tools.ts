import { OrchestratorMcpEnvironmentTarget, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as DesktopDriver from "../../../desktop/DesktopDriver.ts";
import * as DesktopPrivateInput from "../../../desktop/DesktopPrivateInput.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  DesktopDriver.DesktopDriver,
  ThreadManagementService.ThreadManagementService,
  McpInvocationContext.McpInvocationContext,
];

const DesktopDescribeTool = Tool.make("desktop_describe", {
  description:
    "Inspect the persistent desktop's CuaDriver tools in this or a linked environment. Omit tool to list names; pass a name to read its input schema. Requires full access. This is separate from the host desktop and T3 browser tabs.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    tool: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({ description: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const DesktopCallTool = Tool.make("desktop_call", {
  description:
    "Call a CuaDriver tool on this or a linked environment's persistent desktop. Read desktop_describe for the exact tool schema first. Pass the same public session label across calls. GUI input requires full access. Never use this as a fallback to bypass a denied T3 browser or device operation.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    tool: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Json),
  }),
  success: Schema.Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const DesktopScreenshotTool = Tool.make("desktop_screenshot", {
  description:
    "Capture the persistent desktop in this or a linked environment as a PNG image. Requires full access. Does not capture the operator's host desktop.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const DesktopPrivateFillTool = Tool.make("desktop_private_fill", {
  description:
    "Fill the desktop password field authorized by an operator-issued, expiring one-use grant. Pass only grantRef, never a password or target override. Requires this environment's broadest permitted access plus a separate destination grant. Returns confirmation, never the credential. A denial does not authorize clipboard, typing, or shell workarounds.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    grantRef: Schema.String,
  }),
  success: Schema.Struct({ status: Schema.Literal("filled") }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...dependencies, DesktopPrivateInput.DesktopPrivateInput],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const DesktopStandardToolkit = Toolkit.make(
  DesktopDescribeTool,
  DesktopCallTool,
  DesktopPrivateFillTool,
);
export const DesktopScreenshotToolkit = Toolkit.make(DesktopScreenshotTool);
export const DesktopToolkit = Toolkit.make(
  DesktopDescribeTool,
  DesktopCallTool,
  DesktopScreenshotTool,
  DesktopPrivateFillTool,
);
