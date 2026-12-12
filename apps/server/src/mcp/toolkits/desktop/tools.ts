import {
  DesktopControlState,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DesktopDriver from "../../../desktop/DesktopDriver.ts";
import * as DesktopPrivateInput from "../../../desktop/DesktopPrivateInput.ts";
import * as DesktopSession from "../../../desktop/DesktopSession.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  DesktopDriver.DesktopDriver,
  ThreadManagementService.ThreadManagementService,
  McpInvocationContext.McpInvocationContext,
];
const controlledDependencies = [...dependencies, DesktopSession.DesktopSession];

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
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDesktops);

const DesktopCallTool = Tool.make("desktop_call", {
  description:
    "Call a CuaDriver tool on this or a linked environment's persistent desktop. Read desktop_describe for the exact tool schema first. Calls acquire the desktop for this agent; release it with desktop_control when finished. Human takeover blocks automation. Pass the same public session label across calls; if CuaDriver ended it, T3 revives that label and retries the call once. A refusal carries CuaDriver's own code and hint. Requires full access. Never bypass a denied browser, device, or desktop operation using another input route.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    tool: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Json),
  }),
  success: Schema.Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: controlledDependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDesktops);

export const DesktopScreenshotTool = Tool.make("desktop_screenshot", {
  description:
    "Capture the persistent desktop in this or a linked environment as a PNG image. The image may be smaller than the screen: capture gives the real screen size, and x/y read off this image map to the screen when a desktop-scope action passes capture.captureId, or uses the same session label. maxImageDimension 0 returns full size. Requires full access. Does not capture the operator's host desktop.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    session: Schema.optional(Schema.String),
    maxImageDimension: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: Schema.Struct({
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
    capture: Schema.optional(
      Schema.Struct({
        captureId: Schema.String,
        screenWidth: Schema.Number,
        screenHeight: Schema.Number,
        scaleFactor: Schema.optional(Schema.Number),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDesktops);

const DesktopPrivateFillTool = Tool.make("desktop_private_fill", {
  description:
    "Fill the desktop password field authorized by an operator-issued, expiring one-use grant. Pass only grantRef, never a password or target override. Requires this environment's broadest permitted access, desktop control, and a destination grant. Acquires desktop control for this agent; release it with desktop_control when finished. Returns confirmation, never the credential. A denial does not authorize clipboard, typing, or shell workarounds.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    grantRef: Schema.String,
  }),
  success: Schema.Struct({ status: Schema.Literal("filled") }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...controlledDependencies, DesktopPrivateInput.DesktopPrivateInput],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDesktops);

const DesktopControlTool = Tool.make("desktop_control", {
  description:
    "Inspect, acquire, or release this agent's control of an environment's shared desktop. Release when finished so another job can use it. Human takeover cannot be overridden by an agent; wait for release, never bypass it. Control does not grant a credential fill or restore old desktop contents.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["status", "acquire", "release"]),
  }),
  success: DesktopControlState,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: controlledDependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutDesktops);

export const DesktopStandardToolkit = Toolkit.make(
  DesktopDescribeTool,
  DesktopCallTool,
  DesktopPrivateFillTool,
  DesktopControlTool,
);
export const DesktopScreenshotToolkit = Toolkit.make(DesktopScreenshotTool);
export const DesktopToolkit = Toolkit.make(
  DesktopDescribeTool,
  DesktopCallTool,
  DesktopScreenshotTool,
  DesktopPrivateFillTool,
  DesktopControlTool,
);
