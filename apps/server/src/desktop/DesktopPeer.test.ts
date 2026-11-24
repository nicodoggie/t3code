import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as Fiber from "effect/Fiber";
import { subscribe as peerSubscribe } from "./DesktopPeer.ts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DesktopSession from "./DesktopSession.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { routeLayer } from "../preview/ServerBrowserStream.ts";
import {
  descriptorOf,
  servePeer,
  layerLinkingEnvironment,
  linkTo,
} from "../peer/PeerLinks.testkit.ts";
import { request as peerRequest } from "./DesktopPeer.ts";
import type { ServerSettings as Settings } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpServerRequest } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import { admit } from "./DesktopPeer.ts";

it.effect.each([
  { peerLink: false, access: "full-access" as const, enabled: true, accepted: false },
  { peerLink: true, access: "read-only" as const, enabled: true, accepted: false },
  { peerLink: true, access: "full-access" as const, enabled: false, accepted: false },
  { peerLink: true, access: "full-access" as const, enabled: true, accepted: true },
])("admits only an enabled full-access peer (%s)", (test) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(layerEnvironmentAuth("t3-desktop-peer-test-"));
    const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
    const credential = yield* auth.issueMcpClientSession({
      label: "Desktop peer",
      access: test.access,
      peerLink: test.peerLink,
      client: { deviceType: "bot" },
    });
    const request = HttpServerRequest.fromWeb(
      new Request("http://owner/api/peer-desktop/status", {
        headers: {
          authorization: `Bearer ${credential.token}`,
          "x-t3-desktop-operator": "stable-session",
          "x-t3-desktop-operate": "false",
        },
      }),
    );
    const result = yield* admit.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      Effect.provide(
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({ linkedEnvironmentsEnabled: test.enabled } as Settings),
        }),
      ),
      Effect.provide(Layer.succeedContext(context)),
      Effect.result,
    );
    expect(result._tag === "Success").toBe(test.accepted);
    if (result._tag === "Success") {
      expect(result.success.operatorId).toContain(":stable-session");
      expect(result.success.canOperate).toBe(false);
      const ordinary = yield* auth.authenticateHttpRequest(request).pipe(Effect.result);
      expect(ordinary._tag).toBe("Failure");
    }
  }),
);

it.effect(
  "controller uses its existing link to view and take the receiving desktop without pairing another client",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const control = Context.get(
          yield* Layer.build(DesktopSession.layer),
          DesktopSession.DesktopSession,
        );
        let opened = 0;
        const browser = Layer.mock(ServerBrowser.ServerBrowser)({
          desktopSession: Effect.succeed(control),
          resetDesktopInput: () => Effect.void,
          openDesktop: Effect.sync(() => {
            opened++;
          }),
        });
        const box = descriptorOf("desktop-box", "Box", { desktop: true });
        const remote = yield* servePeer(
          box,
          Layer.empty,
          routeLayer.pipe(
            Layer.provide(browser),
            Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
            Layer.provide(NodeHttpPlatform.layer.pipe(Layer.provide(NodeServices.layer))),
          ),
        );
        const linking = yield* Layer.build(
          layerLinkingEnvironment(descriptorOf("desktop-controller", "Controller")),
        );
        const links = Context.get(linking, PeerLinks.PeerLinks);
        yield* linkTo(links, remote, "full-access");
        const call = (action: string, operator = "phone-session") =>
          peerRequest(box.environmentId, operator, action).pipe(
            Effect.provideService(PeerLinks.PeerLinks, links),
          );
        const observed = yield* call("open");
        expect(observed).toMatchObject({
          environmentId: box.environmentId,
          available: true,
          control: { owner: "none", canOperate: false },
        });
        expect(opened).toBe(1);
        const observedStates =
          yield* Queue.unbounded<import("@t3tools/contracts").DesktopViewState>();
        const observing = yield* peerSubscribe(box.environmentId, "phone-session").pipe(
          Stream.take(2),
          Stream.runForEach((state) => Queue.offer(observedStates, state)),
          Effect.provideService(PeerLinks.PeerLinks, links),
          Effect.forkScoped,
        );
        expect((yield* Queue.take(observedStates)).control.owner).toBe("none");
        const taken = yield* call("take");
        expect((yield* Queue.take(observedStates)).control.canOperate).toBe(true);
        yield* Fiber.join(observing);
        expect(taken.control).toMatchObject({ owner: "human", canOperate: true });
        expect((yield* call("status")).control.canOperate).toBe(true);
        expect((yield* call("status", "another-session")).control.canOperate).toBe(false);
        expect((yield* call("release")).control.owner).toBe("none");
        expect(yield* remote.auth.listPairingLinks()).toEqual([]);
      }),
    ).pipe(
      Effect.provide(NodeHttpServer.layerTest),
      Effect.provideService(HostProcess.Environment, {
        T3CODE_DESKTOP_VIEWER_URL: "http://localhost:6901/vnc.html",
      }),
    ),
);
