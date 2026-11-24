import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as Schedule from "effect/Schedule";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { DesktopViewerError, DesktopViewState, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpServerRequest } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";

export const ROUTE = "/api/peer-desktop";
const refused = () => new DesktopViewerError({ reason: "refused" });
const unavailable = () => new DesktopViewerError({ reason: "link_unavailable" });
const decodeState = Schema.decodeUnknownEffect(DesktopViewState);
const decodeStateEvent = Schema.decodeEffect(Schema.fromJsonString(DesktopViewState));

export const admit = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const enabled = yield* settings.getSettings.pipe(
    Effect.map((s) => s.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const caller = yield* auth.authenticateMcpClient(request).pipe(Effect.mapError(refused));
  if (
    request.headers.origin !== undefined ||
    !enabled ||
    !caller.peerLink ||
    caller.access !== "full-access" ||
    (settings.managedPolicy?.limits?.maxRuntimeMode !== undefined &&
      settings.managedPolicy.limits.maxRuntimeMode !== "full-access")
  )
    return yield* refused();
  const operator = request.headers["x-t3-desktop-operator"];
  if (!operator || operator.length > 256) return yield* refused();
  return {
    operatorId: `peer:${caller.sessionId}:${operator}`,
    canOperate: request.headers["x-t3-desktop-operate"] === "true",
    sessionId: caller.sessionId,
    linkExpiresAt: caller.linkExpiresAt,
    revoked: Effect.all([
      auth.authenticateMcpClient(request).pipe(Effect.option),
      settings.getSettings.pipe(
        Effect.map((s) => s.linkedEnvironmentsEnabled),
        Effect.orElseSucceed(() => false),
      ),
    ]).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("30 seconds"),
        until: ([current, enabled]) =>
          current._tag === "None" ||
          !current.value.peerLink ||
          current.value.access !== "full-access" ||
          !enabled,
      }),
    ),
  };
});

export const resolve = Effect.fn("DesktopPeer.resolve")(function* (
  environmentId: EnvironmentId,
  operatorId: string,
  canOperate: boolean,
) {
  const peers = yield* PeerLinks.PeerLinks;
  const peer = yield* peers.resolve(environmentId).pipe(Effect.mapError(unavailable));
  if (peer.capabilities.desktop !== true) return yield* unavailable();
  return {
    url: peer.url.replace(/\/$/, "") + ROUTE,
    headers: {
      authorization: `Bearer ${peer.token}`,
      "x-t3-desktop-operator": operatorId,
      "x-t3-desktop-operate": String(canOperate),
    },
  };
});

export const request = Effect.fn("DesktopPeer.request")(function* (
  environmentId: EnvironmentId,
  operatorId: string,
  action: string,
) {
  const peer = yield* resolve(environmentId, operatorId, action === "take" || action === "release");
  const response = yield* HttpClient.execute(
    HttpClientRequest.post(`${peer.url}/${action}`).pipe(
      HttpClientRequest.setHeaders(peer.headers),
    ),
  ).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.mapError(unavailable),
  );
  const links = yield* PeerLinks.PeerLinks;
  yield* links.recordOutcome(environmentId, {
    error: response.status === 200 ? null : "Desktop access failed.",
  });
  if (response.status !== 200) return yield* unavailable();
  const renewed = Option.flatMap(
    Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
    DateTime.make,
  );
  if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
  const json = yield* response.json.pipe(Effect.mapError(unavailable));
  return yield* decodeState(json).pipe(Effect.mapError(unavailable));
});

export const subscribe = (environmentId: EnvironmentId, operatorId: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const peer = yield* resolve(environmentId, operatorId, false);
      const response = yield* HttpClient.execute(
        HttpClientRequest.get(`${peer.url}/subscribe`).pipe(
          HttpClientRequest.setHeaders(peer.headers),
        ),
      ).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.mapError(unavailable),
      );
      const links = yield* PeerLinks.PeerLinks;
      yield* links.recordOutcome(environmentId, {
        error: response.status === 200 ? null : "Desktop access failed.",
      });
      if (response.status !== 200) return yield* unavailable();
      const renewed = Option.flatMap(
        Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
        DateTime.make,
      );
      if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
      return response.stream.pipe(
        Stream.mapError(unavailable),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.startsWith("data: ")),
        Stream.mapEffect((line) =>
          decodeStateEvent(line.slice(6)).pipe(Effect.mapError(unavailable)),
        ),
      );
    }),
  );
