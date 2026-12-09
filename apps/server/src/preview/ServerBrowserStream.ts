import * as DateTime from "effect/DateTime";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DesktopPeer from "../desktop/DesktopPeer.ts";
import * as DesktopViewer from "../desktop/DesktopViewer.ts";
import { DesktopViewState, EnvironmentId, type AuthEnvironmentScope } from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthOrchestrationReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthPreviewOperateScope,
  PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE,
  PreviewStreamHostSetup,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  HttpPlatform,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  Multipart,
} from "effect/http";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { assetResponseHeaders } from "../http.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import { makePreviewFrameWindow } from "./PreviewFrameWindow.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import { requestUrl } from "../requestUrl.ts";

const PREVIEW_STREAM_ROUTE_PREFIX = "/api/preview-stream";
const TAB_GONE_CODE = 4404;

const DEFAULT_QUALITY = 70;
const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const LATENCY_PROBE = new Uint8Array(0);
const textDecoder = new TextDecoder();

const intParam = (params: URLSearchParams, name: string, fallback: number, max: number) => {
  const value = Number(params.get(name));
  return Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), max) : fallback;
};

type Frame = Extract<ServerBrowser.ServerBrowserViewerOutput, { readonly _tag: "frame" }>;

const isAck = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "ack";

const isPause = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "pause";

const isResume = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "resume";

const isRelayedViewerControl = (message: unknown) =>
  isAck(message) || isPause(message) || isResume(message);

const parseMessage = (chunk: Uint8Array | string): unknown => {
  try {
    return JSON.parse(typeof chunk === "string" ? chunk : textDecoder.decode(chunk));
  } catch {
    return null;
  }
};

// Request middleware owns tracing, including long-lived WebSocket sessions.
const makeHandler = Effect.fnUntraced(function* (browser: ServerBrowser.ServerBrowser["Service"]) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
  const peerRoute = url.value.pathname.startsWith(`${DesktopPeer.ROUTE}/`);
  if (peerRoute && url.value.pathname !== `${DesktopPeer.ROUTE}/ws`) {
    const principal = yield* DesktopPeer.admit;
    const action = url.value.pathname.slice(DesktopPeer.ROUTE.length + 1);
    const control = yield* browser.desktopSession;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const environmentId = yield* environment.getEnvironmentId;
    const state = Effect.gen(function* () {
      const available = yield* DesktopViewer.viewerUrl.pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      return { environmentId, available, control: yield* control.status(principal.operatorId) };
    });
    const withExpiry = (response: HttpServerResponse.HttpServerResponse) =>
      principal.linkExpiresAt === undefined
        ? response
        : HttpServerResponse.setHeader(
            response,
            McpInvocationContext.LINK_EXPIRES_AT_HEADER,
            DateTime.formatIso(principal.linkExpiresAt),
          );
    if (action === "subscribe" && request.method === "GET") {
      const events = Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* control.changes;
          const initial = yield* state;
          return Stream.concat(
            Stream.succeed(initial),
            Stream.fromSubscription(changes).pipe(Stream.mapEffect(() => state)),
          );
        }),
      );
      return withExpiry(
        eventStreamResponse(
          events.pipe(Stream.interruptWhen(principal.revoked)),
          Schema.encodeEffect(Schema.fromJsonString(DesktopViewState)),
        ),
      );
    }
    if (request.method !== "POST") return HttpServerResponse.empty({ status: 405 });
    if (action === "take" || action === "release") {
      if (!principal.canOperate) return HttpServerResponse.empty({ status: 403 });
      if (action === "take") {
        yield* browser.openDesktop;
        yield* control.takeHuman(principal.operatorId);
        yield* browser.resetDesktopInput(principal.operatorId);
      } else {
        yield* browser.resetDesktopInput(principal.operatorId);
        yield* control.releaseHuman(principal.operatorId);
      }
    } else if (action === "open") yield* browser.openDesktop;
    else if (action !== "status") return HttpServerResponse.empty({ status: 404 });
    return withExpiry(HttpServerResponse.jsonUnsafe(yield* state));
  }
  if (url.value.pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/download`) {
    return yield* serveDownload(browser, url.value.searchParams);
  }
  if (url.value.pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`) {
    return request.method === "POST"
      ? yield* receiveUpload(browser, url.value.searchParams)
      : HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  if (
    (url.value.pathname !== `${PREVIEW_STREAM_ROUTE_PREFIX}/ws` &&
      url.value.pathname !== `${DesktopPeer.ROUTE}/ws`) ||
    request.headers.upgrade?.toLowerCase() !== "websocket"
  ) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const params = url.value.searchParams;
  const desktop = peerRoute || params.get("surface") === "desktop";
  const principal = peerRoute ? yield* DesktopPeer.admit : undefined;
  const session =
    principal === undefined
      ? yield* authenticateMediaRequest(
          desktop ? AuthTerminalReadScope : AuthOrchestrationReadScope,
        )
      : {
          sessionId: principal.sessionId,
          scopes: (principal.canOperate
            ? [AuthTerminalOperateScope]
            : []) as ReadonlyArray<AuthEnvironmentScope>,
        };
  const canOperate =
    (principal?.canOperate ??
      session.scopes.includes(desktop ? AuthTerminalOperateScope : AuthPreviewOperateScope)) &&
    params.get("interactive") !== "false";
  const paused = params.get("paused") === "true";
  if (!peerRoute && desktop && params.has("environmentId")) {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const target = params.get("environmentId")!;
    if (target !== (yield* environment.getEnvironmentId)) {
      const peer = yield* DesktopPeer.resolve(
        EnvironmentId.make(target),
        session.sessionId,
        canOperate,
      );
      const remoteUrl = new URL(`${peer.url}/ws`);
      remoteUrl.protocol = remoteUrl.protocol === "https:" ? "wss:" : "ws:";
      for (const key of ["maxWidth", "maxHeight", "quality", "paused"]) {
        const value = params.get(key);
        if (value !== null) remoteUrl.searchParams.set(key, value);
      }
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* Socket.makeWebSocket(remoteUrl.href, {
            headers: peer.headers,
            highWaterMark: MAX_SOCKET_BUFFER_BYTES,
          }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor));
          const remoteReader = yield* remote.reader;
          const remoteWriter = yield* remote.writer;
          const local = yield* request.upgrade;
          const localReader = yield* local.reader;
          const localWriter = yield* local.writer;
          const transport = NodeHttpServerRequest.toIncomingMessage(request).socket;
          const forward = remoteReader.pull.pipe(
            Effect.flatMap((chunks) =>
              Effect.forEach(
                chunks,
                (chunk) => {
                  if (
                    transport.writableLength +
                      (typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength) >
                    MAX_SOCKET_BUFFER_BYTES
                  )
                    return Effect.sync(() => transport.destroy()).pipe(
                      Effect.andThen(Effect.interrupt),
                    );
                  return localWriter.write(chunk);
                },
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          const backward = localReader.pull.pipe(
            Effect.flatMap((chunks) =>
              Effect.forEach(
                chunks,
                (chunk) =>
                  canOperate || isRelayedViewerControl(parseMessage(chunk))
                    ? remoteWriter.write(chunk)
                    : Effect.void,
                { discard: true },
              ),
            ),
            Effect.forever,
          );
          const sessions = yield* SessionStore.SessionStore;
          return yield* Effect.raceFirst(
            Effect.raceFirst(forward, backward),
            sessions.awaitInvalidation(session.sessionId).pipe(Effect.andThen(Effect.interrupt)),
          );
        }),
      );
    }
  }
  const threadId = params.get("threadId") ?? "";
  const tabId = params.get("tabId") ?? "";
  if (!desktop && (threadId.length === 0 || tabId.length === 0)) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const sessions = yield* SessionStore.SessionStore;
  const stream = Effect.scoped(
    Effect.gen(function* () {
      const options = {
        operatorId: principal?.operatorId ?? session.sessionId,
        threadId,
        tabId,
        canOperate,
        maxWidth: intParam(params, "maxWidth", 1280, 7680),
        maxHeight: intParam(params, "maxHeight", 800, 4320),
        quality: intParam(params, "quality", DEFAULT_QUALITY, 100),
        ...(paused ? { paused: true } : {}),
      };
      const { operatorId: _operatorId, ...previewOptions } = options;
      const attached = yield* (
        desktop ? browser.attachDesktopViewer(options) : browser.attachViewer(previewOptions)
      ).pipe(
        Effect.map((viewer) => ({ _tag: "attached" as const, viewer })),
        Effect.catchTags({
          ServerBrowserTabNotFoundError: () => Effect.succeed({ _tag: "gone" as const }),
          ServerBrowserLaunchError: (error) => {
            const setup = hostSetup(error.cause);
            return setup === undefined
              ? Effect.fail(error)
              : Effect.succeed({ _tag: "hostSetup" as const, setup });
          },
        }),
      );
      const incoming = NodeHttpServerRequest.toIncomingMessage(request);
      // JPEGs are already compressed. Disabling deflate also keeps all
      // pending writes in the socket buffer we bound below, not a zlib queue.
      delete incoming.headers["sec-websocket-extensions"];
      const transport = incoming.socket;
      const socket = yield* request.upgrade;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      // A refused upgrade reads as an auth failure to ticket clients, so a
      // missing tab is a close code they stop on.
      const gone = writer.write(new Socket.CloseEvent(TAB_GONE_CODE, "tab closed"));
      if (attached._tag === "gone") {
        yield* gone;
        return HttpServerResponse.empty();
      }
      if (attached._tag === "hostSetup") {
        yield* writer.write(encodeJson({ type: "hostSetup", ...attached.setup }));
        yield* writer.write(
          new Socket.CloseEvent(PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE, closeReason(attached.setup)),
        );
        return HttpServerResponse.empty();
      }
      const viewer = attached.viewer;
      // `write` returns once the frame is queued, so the viewer's `ack` messages say when
      // the link is done with it. One frame is on the wire and only the newest waits behind
      // it, so replies never queue behind stale images on a slow link. Only a link measured
      // as fast carries several unacked frames.
      const window = makePreviewFrameWindow();
      let streamPaused = paused;
      let pending: Frame | null = null;
      // Chromium's ack for each unacked frame, or null once it has been released.
      const held: Array<Effect.Effect<void> | null> = [];
      const disconnectSlowViewer = Effect.sync(() => transport.destroy()).pipe(
        Effect.andThen(Effect.interrupt),
      );
      const writeAll = (messages: Parameters<typeof writer.writeAll>[0]) =>
        Effect.suspend(() => {
          let bytes = 0;
          for (const data of messages) {
            bytes += (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength) + 14;
          }
          if (transport.writableLength + bytes > MAX_SOCKET_BUFFER_BYTES) {
            return disconnectSlowViewer;
          }
          return writer.writeAll(messages);
        });
      const write = (data: Uint8Array | string) => writeAll([data]);
      // Frames are frequent and share the session span.
      const sendFrame = Effect.fnUntraced(function* (frame: Frame, now: number) {
        // Viewers ack every binary message and cannot decode an empty one, so it paints
        // nothing and its ack times the link without an image on it.
        const probing = window.idle();
        if (probing) window.sent(now, true);
        window.sent(now, false);
        // On a fast link Chromium is released at once: waiting for the viewer would cap
        // capture at the frames Chromium leaves unacked per round trip.
        const release = window.fast();
        held.push(release ? null : frame.ack);
        // One write, so no other frame can come between the empty message and its image.
        yield* writeAll(probing ? [LATENCY_PROBE, frame.data] : [frame.data]);
        if (release) yield* Effect.forkScoped(frame.ack);
      });
      const sendOutput = Effect.zip(Queue.take(viewer.output), Clock.currentTimeMillis).pipe(
        Effect.flatMap(([output, now]) => {
          switch (output._tag) {
            case "frame": {
              if (streamPaused) {
                return Effect.forkScoped(output.ack).pipe(Effect.asVoid);
              }
              // A waiting frame is older, so a newer one replaces it and never follows it.
              const superseded = pending;
              const sending = window.canSend(now);
              pending = sending ? null : output;
              // Never sent, but Chromium still waits for its ack.
              return Effect.andThen(
                superseded ? Effect.forkScoped(superseded.ack) : Effect.void,
                sending ? sendFrame(output, now) : Effect.void,
              );
            }
            case "viewport":
            case "control":
            case "clipboard":
            case "download":
            case "fileChooser":
            case "fileChooserClosed":
            case "selectMenu":
            case "selectMenuClosed":
            case "popup":
            case "pointer":
            case "probe": {
              const { _tag: type, ...data } = output;
              return write(JSON.stringify({ type, ...data }));
            }
            case "gone":
              return gone.pipe(Effect.andThen(Effect.interrupt));
            case "reconnect":
              return writer
                .write(new Socket.CloseEvent(1012, "reconnect"))
                .pipe(Effect.andThen(Effect.interrupt));
          }
        }),
      );
      // Incoming messages share the session span; frame acknowledgements are frequent.
      const receive = Effect.fnUntraced(function* (chunk: Uint8Array | string) {
        const message = parseMessage(chunk);
        if (isPause(message) || isResume(message)) {
          const nextPaused = isPause(message);
          streamPaused = nextPaused;
          const dropped = nextPaused ? pending : null;
          if (nextPaused) pending = null;
          return yield* Effect.andThen(
            dropped ? Effect.forkScoped(dropped.ack) : Effect.void,
            viewer.setPaused(nextPaused).pipe(Effect.forkScoped, Effect.asVoid),
          );
        }
        // Ownership serializes actions in the service. Keep reading so dialog
        // replies and takeover can unblock an action already waiting on the page.
        if (!isAck(message))
          return yield* canOperate
            ? viewer.input(message).pipe(Effect.forkScoped, Effect.asVoid)
            : Effect.void;
        const now = yield* Clock.currentTimeMillis;
        const ack = window.acked(now) === "frame" ? held.shift() : null;
        const next = !streamPaused && window.canSend(now) ? pending : null;
        if (next !== null) pending = null;
        // Forked: Chromium acks are paced and must not hold up input.
        return yield* Effect.andThen(
          ack ? Effect.forkScoped(ack) : Effect.void,
          next ? sendFrame(next, now) : Effect.void,
        );
      });
      const receiveInput = reader.pull.pipe(
        Effect.flatMap((chunks) => Effect.forEach(chunks, receive, { discard: true })),
      );
      return yield* Effect.raceFirst(Effect.forever(sendOutput), Effect.forever(receiveInput)).pipe(
        Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
      );
    }),
  ).pipe(
    Effect.catchTags({
      ServerBrowserLaunchError: (error) =>
        Effect.logWarning("server preview browser failed to start", { cause: error.cause }).pipe(
          Effect.as(HttpServerResponse.text("Service Unavailable", { status: 503 })),
        ),
    }),
    Effect.orElseSucceed(() => HttpServerResponse.empty()),
  );
  return yield* Effect.raceFirst(
    stream,
    (principal === undefined
      ? sessions.awaitInvalidation(session.sessionId)
      : principal.revoked
    ).pipe(
      Effect.as(HttpServerResponse.empty()),
      Effect.catchTags({
        SessionCredentialVerificationError: (error) =>
          failEnvironmentInternal("internal_error", error),
      }),
    ),
  );
});

const hostSetup = (cause: unknown): PreviewStreamHostSetup | undefined =>
  isSandboxError(cause)
    ? { need: "sandbox", command: cause.setupCommand }
    : isLibrariesError(cause)
      ? { need: "libraries", command: cause.setupCommand }
      : undefined;
const isSandboxError = Schema.is(PreviewBrowserHost.PreviewBrowserSandboxError);
const isLibrariesError = Schema.is(PreviewBrowserHost.PreviewBrowserLibrariesError);
const encodeHostSetup = Schema.encodeSync(Schema.fromJsonString(PreviewStreamHostSetup));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
// ws throws on a close reason over 123 bytes; the full command goes ahead as a message.
const closeReason = (setup: PreviewStreamHostSetup) => {
  const reason = encodeHostSetup(setup);
  return Buffer.byteLength(reason) <= 123
    ? reason
    : encodeHostSetup({ need: setup.need, command: "sudo npx t3 browser setup" });
};

// The request span already covers this download route.
const serveDownload = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  params: URLSearchParams,
) {
  yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  const download = yield* browser.openDownload({
    threadId: params.get("threadId") ?? "",
    tabId: params.get("tabId") ?? "",
    downloadId: params.get("id") ?? "",
  });
  if (Option.isNone(download)) return HttpServerResponse.text("Not Found", { status: 404 });
  return yield* HttpServerResponse.file(download.value.path, {
    headers: assetResponseHeaders(download.value.path, {
      download: true,
      fileName: download.value.fileName,
    }),
  });
});

const UPLOAD_MAX_FILE_BYTES = 100 * 1024 * 1024;
const UPLOAD_MAX_FILES = 20;

// The request span already covers this upload route.
const receiveUpload = Effect.fnUntraced(
  function* (browser: ServerBrowser.ServerBrowser["Service"], params: URLSearchParams) {
    yield* authenticateMediaRequest(AuthPreviewOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const fs = yield* FileSystem.FileSystem;
    const parts = yield* request.multipart.pipe(
      Effect.provideContext(
        Multipart.limitsServices({
          maxParts: UPLOAD_MAX_FILES,
          maxFileSize: UPLOAD_MAX_FILE_BYTES,
          maxTotalSize: UPLOAD_MAX_FILE_BYTES,
          // By default a JSON part is read as a field, which would drop an uploaded `.json` file.
          fieldMimeTypes: [],
        }),
      ),
    );
    const files = yield* Effect.forEach(
      Object.values(parts).flatMap((value) =>
        Array.isArray(value) ? value.filter(Multipart.isPersistedFile) : [],
      ),
      (file) =>
        fs.readFile(file.path).pipe(
          Effect.map((bytes) => ({
            name: file.name,
            mimeType: file.contentType,
            buffer: Buffer.from(bytes),
          })),
        ),
    );
    const answered = yield* browser.answerFileChooser({
      threadId: params.get("threadId") ?? "",
      tabId: params.get("tabId") ?? "",
      chooserId: params.get("chooser") ?? "",
      files,
    });
    return answered
      ? HttpServerResponse.empty({ status: 204 })
      : HttpServerResponse.text("The page's file picker is no longer open.", { status: 409 });
  },
  (effect, _browser, _params) => effect.pipe(Effect.scoped),
);

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const browser = yield* ServerBrowser.ServerBrowser;
    const platform = yield* Effect.context<
      | HttpPlatform.HttpPlatform
      | FileSystem.FileSystem
      | Path.Path
      | PeerLinks.PeerLinks
      | ServerEnvironment.ServerEnvironment
      | ServerSettings.ServerSettingsService
    >();
    const handler = makeHandler(browser).pipe(
      Effect.catchTags({
        DesktopViewerError: (error) =>
          Effect.succeed(
            HttpServerResponse.text(error.message, {
              status: error.reason === "refused" ? 403 : 503,
            }),
          ),
        DesktopControlError: (error) =>
          Effect.succeed(HttpServerResponse.text(error.message, { status: 409 })),
      }),
      Effect.provideContext(platform),
    );
    yield* router.add("GET", `${DesktopPeer.ROUTE}/*`, handler);
    yield* router.add("POST", `${DesktopPeer.ROUTE}/*`, handler);
    yield* router.add("GET", `${PREVIEW_STREAM_ROUTE_PREFIX}/*`, handler);
    yield* router.add("POST", `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`, handler);
  }),
);
