import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeURL from "node:url";
import { EnvironmentId } from "@t3tools/contracts";
import {
  ManagedDesktopRecord,
  type ManagedDesktopSnapshot,
  ManagedDesktopInput,
  ManagedDesktopDeleteConfirmation,
  ManagedDesktopError,
  type ManagedDesktopAvailability,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Config from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(ManagedDesktopRecord));
const decodeRecord = Schema.decodeEffect(Schema.fromJsonString(ManagedDesktopRecord));
const isManagedError = Schema.is(ManagedDesktopError);

type Record = ManagedDesktopRecord;
type Result<A> = Effect.Effect<A, ManagedDesktopError>;
export class ManagedDesktopEnvironments extends Context.Service<
  ManagedDesktopEnvironments,
  {
    readonly availability: () => Result<ManagedDesktopAvailability>;
    readonly list: () => Result<ReadonlyArray<ManagedDesktopSnapshot>>;
    readonly create: () => Result<Record>;
    readonly start: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    readonly stop: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    /** Replaces the container; interrupts running processes and unsaved desktop state. */
    readonly update: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    readonly requestDelete: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    readonly cancelDelete: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    /** Transport must authenticate a human session; never expose this operation to agents. */
    readonly confirmDelete: (
      input: typeof ManagedDesktopDeleteConfirmation.Type,
      human: { readonly sessionId: string; readonly userId: string },
    ) => Result<Record>;
  }
>()("t3/environment/ManagedDesktopEnvironments") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const newId = random.randomBytes(16).pipe(
    Effect.map((bytes) => {
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }),
  );
  const fs = yield* FileSystem.FileSystem;
  const config = yield* Config.ServerConfig;
  const env = yield* HostProcess.Environment;
  const runner = yield* ProcessRunner.ProcessRunner;
  const peers = yield* PeerLinks.PeerLinks;
  const settings = yield* ServerSettings.ServerSettingsService;
  const identity = yield* ServerEnvironment.ServerEnvironment;
  const owner = yield* identity.getEnvironmentId;
  const permit = yield* Semaphore.make(1);
  const directory = `${config.stateDir}/managed-desktops`;
  const image = env.T3CODE_CONTAINER_DESKTOP_IMAGE ?? "localhost/t3code/desktop-poc:local";
  const profile =
    env.T3CODE_CONTAINER_DESKTOP_SECCOMP_PATH ??
    NodeURL.fileURLToPath(new URL("./managed-desktop/seccomp-chromium.json", import.meta.url));
  const error = (reason: ManagedDesktopError["reason"]) => new ManagedDesktopError({ reason });
  const decode = <A, I>(schema: Schema.Codec<A, I>, value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => error("input")));
  const docker = Effect.fn("ManagedDesktopEnvironments.docker")(function* (
    args: ReadonlyArray<string>,
  ) {
    const result = yield* runner
      .run({ command: "docker", args, timeout: "90 seconds", maxOutputBytes: 1024 * 1024 })
      .pipe(Effect.mapError(() => error("docker")));
    if (result.code !== 0 || result.timedOut || result.stdoutTruncated || result.stdoutInvalidUtf8)
      return yield* error("docker");
    return result.stdout.trim();
  });
  const json = Effect.fn("ManagedDesktopEnvironments.inspect")(function* (
    args: ReadonlyArray<string>,
  ) {
    return yield* decodeJson(yield* docker(args)).pipe(Effect.mapError(() => error("docker")));
  });
  const save = Effect.fn("ManagedDesktopEnvironments.save")(function* (record: Record) {
    yield* fs.makeDirectory(directory, { recursive: true });
    const target = `${directory}/${record.resourceId}.json`;
    const temporary = `${target}.${yield* newId}.tmp`;
    yield* fs.writeFileString(temporary, yield* encodeRecord(record), { mode: 0o600 });
    yield* fs.rename(temporary, target);
    return record;
  });
  const read = Effect.fn("ManagedDesktopEnvironments.read")(function* (
    input: typeof ManagedDesktopInput.Type,
  ) {
    const { resourceId } = yield* decode(ManagedDesktopInput, input);
    const text = yield* fs.readFileString(`${directory}/${resourceId}.json`);
    const record = yield* decodeRecord(text);
    if (record.ownerEnvironmentId !== owner) return yield* error("identity");
    return record;
  });
  const normalize = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((e) => (isManagedError(e) ? e : error("storage"))));
  const locked = <A, E>(effect: Effect.Effect<A, E>) => normalize(permit.withPermits(1)(effect));
  const labels = (r: Record) => [
    "--label",
    `codes.t3.managed-desktop=${r.resourceId}`,
    "--label",
    `codes.t3.owner=${owner}`,
  ];
  const inspected = Schema.Struct({
    Id: Schema.optionalKey(Schema.String),
    Name: Schema.optionalKey(Schema.String),
    Image: Schema.optionalKey(Schema.String),
    State: Schema.optionalKey(Schema.Struct({ Running: Schema.Boolean })),
    Mounts: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          Type: Schema.String,
          Name: Schema.optionalKey(Schema.String),
          Destination: Schema.String,
          RW: Schema.Boolean,
        }),
      ),
    ),
    Labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    Config: Schema.optionalKey(
      Schema.Struct({ Labels: Schema.Record(Schema.String, Schema.String) }),
    ),
  });
  const inspect = Effect.fn("ManagedDesktopEnvironments.inspectResource")(function* (
    kind: "container" | "volume",
    id: string,
  ) {
    const value = yield* json([kind, "inspect", id]).pipe(
      Effect.catch(() =>
        Effect.gen(function* () {
          // Only a successful daemon listing proves absence; inspect errors alone do not.
          const ids = yield* docker([
            kind,
            "ls",
            ...(kind === "container" ? ["--all", "--no-trunc"] : []),
            "--format",
            kind === "container" ? "{{.ID}}" : "{{.Name}}",
          ]);
          if (ids.split("\n").includes(id)) return yield* error("docker");
          return [];
        }),
      ),
    );
    const rows = yield* decode(Schema.Array(inspected), value);
    return rows[0];
  });
  const validate = Effect.fn("ManagedDesktopEnvironments.validate")(function* (
    r: Record,
    container = true,
    allowMissing = false,
  ) {
    for (const kind of container ? (["volume", "container"] as const) : (["volume"] as const)) {
      const id = kind === "volume" ? r.volumeName : r.containerId;
      if (!id) return yield* error("identity");
      const row = yield* inspect(kind, id);
      if (!row) {
        if (allowMissing) continue;
        return yield* error("identity");
      }
      const found = kind === "volume" ? row.Labels : row.Config?.Labels;
      const home = row.Mounts?.filter((mount) => mount.Destination === "/home/cua");
      if (
        (kind === "volume" ? row.Name !== id : row.Id !== id) ||
        found?.["codes.t3.managed-desktop"] !== r.resourceId ||
        found?.["codes.t3.owner"] !== owner ||
        (kind === "container" &&
          (row.Image !== r.imageDigest ||
            home?.length !== 1 ||
            home[0]?.Type !== "volume" ||
            home[0]?.Name !== r.volumeName ||
            !home[0]?.RW))
      )
        return yield* error("identity");
    }
  });
  const reconcile = Effect.fn("ManagedDesktopEnvironments.reconcile")(function* (r: Record) {
    if (r.state !== "updating" && r.state !== "deleting") return r;
    yield* validate(r, r.containerId !== null, true);
    if (r.state === "updating") yield* validate(r, false);
    if (r.containerId && !(yield* inspect("container", r.containerId))) {
      return yield* save({ ...r, containerId: null });
    }
    return r;
  });
  const availability = Effect.fn("ManagedDesktopEnvironments.availability")(function* () {
    const unavailable = (
      reason: ManagedDesktopAvailability["reason"],
    ): ManagedDesktopAvailability => ({ available: false, reason });
    const { containerizedDesktopsEnabled } = yield* settings.getSettings.pipe(
      Effect.mapError(() => error("storage")),
    );
    if (!containerizedDesktopsEnabled) return unavailable("disabled");
    if ((yield* HostProcess.Platform) !== "linux") return unavailable("unsupported-platform");
    if (!(yield* peers.enabled)) return unavailable("links-disabled");
    if (!(yield* fs.exists(profile).pipe(Effect.orElseSucceed(() => false))))
      return unavailable("assets-unavailable");
    if (
      !(yield* docker(["info", "--format", "{{.Architecture}}"]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ))
    )
      return unavailable("docker-unavailable");
    const host = yield* docker(["version", "--format", "{{.Server.Arch}}"]);
    const arch = yield* docker(["image", "inspect", image, "--format", "{{.Architecture}}"]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (!arch || host !== arch) return unavailable("image-unavailable");
    const assets = yield* docker([
      "image",
      "inspect",
      image,
      "--format",
      '{{index .Config.Labels "codes.t3.managed-desktop-runtime"}}',
    ]).pipe(Effect.orElseSucceed(() => ""));
    if (assets !== "1") return unavailable("assets-unavailable");
    return { available: true, reason: "ready" } satisfies ManagedDesktopAvailability;
  });
  const preflight = Effect.fn("ManagedDesktopEnvironments.preflight")(function* () {
    if (!(yield* availability()).available) return yield* error("prerequisite");
  });
  const provision = Effect.fn("ManagedDesktopEnvironments.provision")(function* (r: Record) {
    yield* validate(r, false);
    const existing = yield* inspect("container", `t3-desktop-${r.resourceId}`);
    if (existing) {
      if (!existing.Id || !/^[a-f0-9]{64}$/.test(existing.Id)) return yield* error("identity");
      const recovered = { ...r, containerId: existing.Id };
      yield* validate(recovered);
      return yield* save(recovered);
    }
    const id = yield* Effect.scoped(
      Effect.gen(function* () {
        // Docker cannot read Electron's virtual ASAR paths.
        const policy = yield* fs.makeTempFileScoped({
          prefix: "t3-managed-seccomp-",
          suffix: ".json",
        });
        yield* fs.writeFile(policy, yield* fs.readFile(profile));
        return yield* docker([
          "create",
          "--pull",
          "never",
          "--name",
          `t3-desktop-${r.resourceId}`,
          ...labels(r),
          "--init",
          "--security-opt",
          `seccomp=${policy}`,
          "--shm-size",
          "512m",
          "--publish",
          "127.0.0.1::3773",
          "--mount",
          `type=volume,source=${r.volumeName},target=/home/cua`,
          "--env",
          `T3CODE_MANAGED_ENVIRONMENT_ID=${r.childEnvironmentId}`,
          r.imageDigest,
        ]);
      }),
    );
    if (!/^[a-f0-9]{64}$/.test(id)) return yield* error("identity");
    return yield* save({ ...r, containerId: id });
  });
  const connect = Effect.fn("ManagedDesktopEnvironments.connect")(function* (r: Record) {
    yield* validate(r);
    const portText = yield* docker(["port", r.containerId!, "3773/tcp"]);
    const port = /^127\.0\.0\.1:(\d+)$/.exec(portText)?.[1];
    if (!port) return yield* error("readiness");
    // The child command waits for its HTTP listener and checks the persisted identity before issuance.
    const credential = yield* docker([
      "exec",
      "--user",
      "cua",
      r.containerId!,
      "node",
      "/opt/t3/managed-ready.mjs",
      r.childEnvironmentId,
    ]);
    yield* peers
      .link(
        {
          url: `http://127.0.0.1:${port}`,
          pairingCode: credential,
          access: "full-access",
          expectedEnvironmentId: EnvironmentId.make(r.childEnvironmentId),
        },
        { allowLoopback: true },
      )
      .pipe(Effect.mapError(() => error("readiness")));
    return yield* save({ ...r, state: "running" });
  });
  const invalidate = (r: Record): Record => ({
    ...r,
    generation: r.generation + 1,
    pendingDelete: null,
  });
  const start = Effect.fn("ManagedDesktopEnvironments.start")(
    (input: typeof ManagedDesktopInput.Type) =>
      locked(
        Effect.gen(function* () {
          yield* preflight();
          let r = yield* read(input);
          if (r.state === "deleted" || r.state === "deleting") return yield* error("identity");
          r = invalidate(yield* reconcile(r));
          if (!r.containerId) {
            yield* docker(["volume", "create", ...labels(r), r.volumeName]);
            r = yield* provision(r);
          }
          yield* validate(r);
          yield* save(r);
          yield* docker(["start", r.containerId!]);
          return yield* connect(r);
        }),
      ),
  );
  return ManagedDesktopEnvironments.of({
    availability,
    list: Effect.fn("ManagedDesktopEnvironments.list")(() =>
      locked(
        Effect.gen(function* () {
          if (!(yield* fs.exists(directory))) return [];
          const files = yield* fs.readDirectory(directory);
          const records = yield* Effect.forEach(
            files.filter((name) => /^[a-f0-9-]{36}\.json$/.test(name)),
            (name) => read({ resourceId: name.slice(0, -5) }),
          );
          const linkedIds = new Set(
            records.flatMap((record) =>
              record.containerId === null ? [] : [EnvironmentId.make(record.childEnvironmentId)],
            ),
          );
          const links = yield* peers.listFor(linkedIds).pipe(Effect.orElseSucceed(() => null));
          const linksById =
            links === null ? null : new Map(links.map((link) => [link.environmentId, link]));
          return yield* Effect.forEach(records, (r) =>
            Effect.gen(function* () {
              const link = linksById?.get(EnvironmentId.make(r.childEnvironmentId));
              const containerState = r.containerId
                ? yield* inspect("container", r.containerId).pipe(
                    Effect.map((row) =>
                      !row
                        ? ("missing" as const)
                        : row.State
                          ? row.State.Running
                            ? ("running" as const)
                            : ("stopped" as const)
                          : ("unknown" as const),
                    ),
                    Effect.orElseSucceed(() => "unknown" as const),
                  )
                : ("missing" as const);
              return {
                ...r,
                containerState,
                linkStatus:
                  linksById === null
                    ? ("unknown" as const)
                    : (link?.status ?? ("unlinked" as const)),
                ...(link ? { linkLabel: link.label } : {}),
              };
            }),
          );
        }),
      ),
    ),
    create: Effect.fn("ManagedDesktopEnvironments.create")(() =>
      locked(
        Effect.gen(function* () {
          yield* preflight();
          const resourceId = yield* newId;
          const digest = yield* docker(["image", "inspect", image, "--format", "{{.Id}}"]);
          let r: Record = {
            resourceId,
            ownerEnvironmentId: owner,
            generation: 0,
            containerId: null,
            volumeName: `t3-desktop-${resourceId}`,
            childEnvironmentId: yield* newId,
            image,
            imageDigest: digest,
            state: "creating",
            pendingDelete: null,
          };
          yield* save(r);
          yield* docker(["volume", "create", ...labels(r), r.volumeName]);
          r = yield* provision(r);
          yield* validate(r);
          yield* docker(["start", r.containerId!]);
          return yield* connect(r);
        }),
      ),
    ),
    start,
    stop: Effect.fn("ManagedDesktopEnvironments.stop")((input) =>
      locked(
        Effect.gen(function* () {
          const r = invalidate(yield* read(input));
          yield* validate(r);
          yield* save(r);
          yield* docker(["stop", r.containerId!]);
          return yield* save({ ...r, state: "stopped" });
        }),
      ),
    ),
    update: Effect.fn("ManagedDesktopEnvironments.update")((input) =>
      locked(
        Effect.gen(function* () {
          yield* preflight();
          let r = yield* read(input);
          if (r.state === "deleted" || r.state === "deleting") return yield* error("identity");
          r = invalidate(yield* reconcile(r));
          yield* validate(r, r.containerId !== null);
          const digest = yield* docker(["image", "inspect", image, "--format", "{{.Id}}"]);
          yield* save({ ...r, state: "updating" });
          if (r.containerId) {
            yield* docker(["stop", r.containerId]);
            yield* validate(r);
            yield* docker(["rm", r.containerId]);
          }
          r = yield* save({
            ...r,
            containerId: null,
            image,
            imageDigest: digest,
            state: "updating",
          });
          r = yield* provision(r);
          yield* validate(r);
          yield* docker(["start", r.containerId!]);
          return yield* connect(r);
        }),
      ),
    ),
    requestDelete: Effect.fn("ManagedDesktopEnvironments.requestDelete")((input) =>
      locked(
        Effect.gen(function* () {
          const r = yield* read(input);
          return yield* save({
            ...r,
            pendingDelete: { requestId: yield* newId, generation: r.generation },
          });
        }),
      ),
    ),
    cancelDelete: Effect.fn("ManagedDesktopEnvironments.cancelDelete")((input) =>
      locked(
        Effect.gen(function* () {
          return yield* save({ ...(yield* read(input)), pendingDelete: null });
        }),
      ),
    ),
    confirmDelete: Effect.fn("ManagedDesktopEnvironments.confirmDelete")((input, human) =>
      locked(
        Effect.gen(function* () {
          const confirmed = yield* decode(ManagedDesktopDeleteConfirmation, input);
          let r = yield* read(confirmed);
          if (
            !human.sessionId ||
            !human.userId ||
            !r.pendingDelete ||
            r.pendingDelete.requestId !== confirmed.requestId ||
            r.pendingDelete.generation !== r.generation
          )
            return yield* error("confirmation");
          r = yield* reconcile(r);
          yield* validate(r, r.containerId !== null, r.state === "deleting");
          r = yield* save({
            ...r,
            state: "deleting",
            pendingDelete: null,
            generation: r.generation + 1,
          });
          yield* peers
            .unlink(EnvironmentId.make(r.childEnvironmentId))
            .pipe(Effect.mapError(() => error("readiness")));
          if (r.containerId) {
            yield* docker(["stop", r.containerId]);
            yield* validate(r);
            yield* docker(["rm", r.containerId]);
            r = yield* save({ ...r, containerId: null });
          }
          if (confirmed.deleteHomeData) {
            yield* validate(r, false, true);
            if (yield* inspect("volume", r.volumeName))
              yield* docker(["volume", "rm", r.volumeName]);
          }
          return yield* save({ ...r, state: confirmed.deleteHomeData ? "deleted" : "retained" });
        }),
      ),
    ),
  });
});
export const layer = Layer.effect(ManagedDesktopEnvironments, make);
