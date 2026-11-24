import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DesktopDriver from "../../../desktop/DesktopDriver.ts";
import * as DesktopPrivateInput from "../../../desktop/DesktopPrivateInput.ts";
import * as DesktopSession from "../../../desktop/DesktopSession.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as DesktopHandlers from "./handlers.ts";
import { DesktopStandardToolkit } from "./tools.ts";

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:desktop"),
  requestNamespace: "client:desktop",
  thread: undefined,
  client: { sessionId: "desktop", label: "Private input test", access },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

it.effect("checks T3 caller permissions before contacting the credential broker", () =>
  Effect.gen(function* () {
    let brokerCalls = 0;
    const callerIds: string[] = [];
    const dependencies = Layer.mergeAll(
      liveThreadsLayer,
      Layer.mock(DesktopSession.DesktopSession)({}),
      Layer.mock(DesktopDriver.DesktopDriver)({}),
      Layer.succeed(DesktopPrivateInput.DesktopPrivateInput, {
        fill: (ref, callerId) => {
          brokerCalls++;
          callerIds.push(callerId);
          return ref === "grant:approved"
            ? Effect.succeed({ status: "filled" as const })
            : Effect.fail(
                new DesktopPrivateInput.DesktopPrivateInputError({ reason: "grant_refused" }),
              );
        },
      }),
    );
    const layer = McpToolAccess.HandlersLayer.layer(DesktopHandlers.layerStandard).pipe(
      Layer.provideMerge(dependencies),
    );
    const call = (scope: McpInvocationContext.McpInvocationScope, grantRef = "grant:approved") =>
      Effect.gen(function* () {
        const toolkit = yield* DesktopStandardToolkit;
        const parts = yield* toolkit
          .handle("desktop_private_fill", { grantRef })
          .pipe(Stream.unwrap, Stream.runCollect);
        return parts.at(-1)?.result;
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provide(layer),
      );

    for (const access of ["read-only", "approval-required", "auto-accept-edits", "auto"] as const) {
      expect(yield* call(clientScope(access))).toMatchObject({ code: "capability_denied" });
      expect(brokerCalls).toBe(0);
    }
    const full = clientScope("full-access");
    expect(yield* call({ ...full, capabilities: new Set() })).toMatchObject({
      code: "capability_denied",
    });
    expect(brokerCalls).toBe(0);
    const plan = {
      ...full,
      client: {
        ...full.client!,
        narrowedTo: { runtimeMode: "full-access" as const, interactionMode: "plan" as const },
      },
    };
    expect(yield* call(plan)).toMatchObject({ code: "capability_denied" });
    const linked = {
      ...full,
      client: {
        ...full.client!,
        linked: true,
        narrowedTo: {
          runtimeMode: "approval-required" as const,
          interactionMode: "default" as const,
        },
      },
    };
    expect(yield* call(linked)).toMatchObject({ code: "capability_denied" });
    expect(brokerCalls).toBe(0);
    expect(yield* call(full, "grant:missing")).toMatchObject({ code: "capability_denied" });
    expect(brokerCalls).toBe(1);
    expect(yield* call(full)).toEqual({ status: "filled" });
    expect(brokerCalls).toBe(2);
    const ceiling = McpInvocationContext.withRuntimeModeCeiling(full, "auto");
    expect(yield* call(ceiling)).toEqual({ status: "filled" });
    expect(brokerCalls).toBe(3);

    const peerA: McpInvocationContext.McpInvocationScope = {
      ...full,
      client: {
        ...full.client!,
        linked: true,
        senderThread: {
          environmentId: EnvironmentId.make("source"),
          threadId: ThreadId.make("job-a"),
          title: "A",
        },
      },
    };
    const peerB: McpInvocationContext.McpInvocationScope = {
      ...peerA,
      client: {
        ...peerA.client!,
        senderThread: { ...peerA.client!.senderThread!, threadId: ThreadId.make("job-b") },
      },
    };
    expect(yield* call(peerA)).toEqual({ status: "filled" });
    expect(yield* call(peerB)).toEqual({ status: "filled" });
    expect(callerIds.at(-1)).not.toBe(callerIds.at(-2));
    expect(brokerCalls).toBe(5);
  }),
);
