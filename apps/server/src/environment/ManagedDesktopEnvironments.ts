import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
  ManagedDesktopRecord,
  type ManagedDesktopSnapshot,
  ManagedDesktopInput,
  ManagedDesktopCreateInput,
  ManagedDesktopRenameInput,
  ManagedDesktopUpdateInput,
  ManagedDesktopDeleteConfirmation,
  ManagedDesktopError,
  type ManagedDesktopConfiguration,
  type ManagedDesktopAvailability,
  type ManagedDesktopAvailabilityInput,
  type ManagedDesktopOptions,
  type ManagedDesktopBrowseInput,
  type ManagedDesktopBrowseResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Config from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";
import {
  desktopImageReference,
  desktopLaunchArguments,
  isAbsoluteDesktopPath,
  joinableNetwork,
  managedCapabilityAllowlist,
  validateManagedDesktopLaunch,
} from "./ManagedDesktopLaunch.ts";

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(ManagedDesktopRecord));
const decodeRecord = Schema.decodeEffect(Schema.fromJsonString(ManagedDesktopRecord));
const isManagedError = Schema.is(ManagedDesktopError);

type Record = ManagedDesktopRecord;
type Result<A> = Effect.Effect<A, ManagedDesktopError>;
export class ManagedDesktopEnvironments extends Context.Service<
  ManagedDesktopEnvironments,
  {
    readonly availability: (
      input?: typeof ManagedDesktopAvailabilityInput.Type,
    ) => Result<ManagedDesktopAvailability>;
    readonly list: () => Result<ReadonlyArray<ManagedDesktopSnapshot>>;
    readonly options: () => Result<typeof ManagedDesktopOptions.Type>;
    readonly browse: (
      input: typeof ManagedDesktopBrowseInput.Type,
    ) => Result<typeof ManagedDesktopBrowseResult.Type>;
    readonly create: (input?: typeof ManagedDesktopCreateInput.Type) => Result<Record>;
    readonly rename: (input: typeof ManagedDesktopRenameInput.Type) => Result<Record>;
    readonly start: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    readonly stop: (input: typeof ManagedDesktopInput.Type) => Result<Record>;
    /** Replaces the container; interrupts running processes and unsaved desktop state. */
    readonly update: (input: typeof ManagedDesktopUpdateInput.Type) => Result<Record>;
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
  const paths = yield* Path.Path;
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
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const capabilities = managedCapabilityAllowlist(env.T3CODE_CONTAINER_DESKTOP_CAPABILITIES);
  const profile =
    env.T3CODE_CONTAINER_DESKTOP_SECCOMP_PATH ??
    NodeURL.fileURLToPath(new URL("./managed-desktop/seccomp-chromium.json", import.meta.url));
  const error = (reason: ManagedDesktopError["reason"]) => new ManagedDesktopError({ reason });
  const decode = <A, I>(schema: Schema.Codec<A, I>, value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => error("input")));
  const docker = Effect.fn("ManagedDesktopEnvironments.docker")(function* (
    args: ReadonlyArray<string>,
    timeout: import("effect/Duration").Input = "90 seconds",
  ) {
    const result = yield* runner
      .run({ command: "docker", args, timeout, maxOutputBytes: 1024 * 1024 })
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
  const readRecords = Effect.fn("ManagedDesktopEnvironments.readRecords")(function* () {
    if (!(yield* fs.exists(directory))) return [];
    const files = yield* fs.readDirectory(directory);
    return yield* Effect.forEach(
      files.filter((name) => /^[a-f0-9-]{36}\.json$/u.test(name)),
      (name) => read({ resourceId: name.slice(0, -5) }),
    );
  });
  const checkName = Effect.fn("ManagedDesktopEnvironments.checkName")(function* (
    name: string,
    resourceId?: string,
  ) {
    if (/\p{Cc}/u.test(name)) return yield* error("input");
    const key = (value: string) => value.normalize("NFKC").toLowerCase();
    if (
      (yield* readRecords()).some(
        (record) =>
          record.resourceId !== resourceId &&
          record.state !== "deleted" &&
          record.name &&
          key(record.name) === key(name),
      )
    )
      return yield* error("name-conflict");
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
  const runtimeLabel = (ref: string, label: string) =>
    docker(["image", "inspect", "--format", `{{index .Config.Labels "${label}"}}`, "--", ref]);
  const compatibleImage = Effect.fn("ManagedDesktopEnvironments.compatibleImage")(function* (
    ref: string,
  ) {
    const host = yield* docker(["version", "--format", "{{.Server.Arch}}"]);
    const architecture = yield* docker([
      "image",
      "inspect",
      ref,
      "--format",
      "{{.Architecture}}",
    ]).pipe(Effect.orElseSucceed(() => ""));
    if (!architecture || architecture !== host) return "image-unavailable" as const;
    const runtime = yield* runtimeLabel(ref, "codes.t3.managed-desktop-runtime").pipe(
      Effect.orElseSucceed(() => ""),
    );
    return runtime === "1" ? ("ready" as const) : ("assets-unavailable" as const);
  });
  const availability = Effect.fn("ManagedDesktopEnvironments.availability")(function* (
    input: typeof ManagedDesktopAvailabilityInput.Type = {},
  ) {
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
    const status = input.customImage ? "ready" : yield* compatibleImage(image);
    return { available: status === "ready", reason: status } satisfies ManagedDesktopAvailability;
  });
  const preflight = Effect.fn("ManagedDesktopEnvironments.preflight")(function* (
    customImage = false,
  ) {
    if (!(yield* availability({ customImage })).available) return yield* error("prerequisite");
  });
  const hostAddresses = () =>
    Object.values(NodeOS.networkInterfaces()).flatMap((addresses) =>
      (addresses ?? []).flatMap((address) =>
        address.family === "IPv4" && !address.internal ? [address.address] : [],
      ),
    );
  const joinableNetworks = Effect.fn("ManagedDesktopEnvironments.joinableNetworks")(function* () {
    const rows = yield* docker(["network", "ls", "--format", "{{.Name}}\t{{.Driver}}"]);
    return rows
      .split("\n")
      .flatMap((row) => {
        const [name = "", driver = ""] = row.split("\t");
        return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(name) && joinableNetwork(name, driver)
          ? [{ name, driver }]
          : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  const prepareConfiguration = Effect.fn("ManagedDesktopEnvironments.prepareConfiguration")(
    function* (configuration: ManagedDesktopConfiguration) {
      if (
        configuration.mounts.length ||
        configuration.devices.length ||
        configuration.source.kind === "dockerfile" ||
        // Interface addresses are this machine's; a remote daemon has its own.
        configuration.ports?.some((port) => !["0.0.0.0", "127.0.0.1"].includes(port.hostAddress))
      ) {
        const endpoint =
          (!env.DOCKER_CONTEXT && env.DOCKER_HOST) ||
          (yield* docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]));
        if (!endpoint.startsWith("unix:///")) return yield* error("configuration");
      }
      return yield* validateManagedDesktopLaunch(configuration, fs, {
        capabilities,
        stateDirectory: config.stateDir,
        homeDirectory,
        hostAddresses: configuration.ports?.length ? hostAddresses() : [],
        networks: configuration.networks?.length
          ? (yield* joinableNetworks()).map((network) => network.name)
          : [],
      });
    },
  );
  const prepareImage = Effect.fn("ManagedDesktopEnvironments.prepareImage")(function* (
    configuration: ManagedDesktopConfiguration,
  ) {
    const source = configuration.source;
    let reference = image;
    if (source.kind === "local" || source.kind === "registry") {
      const ref = desktopImageReference(source.reference, source.kind === "registry");
      if (!ref) return yield* error("image");
      reference = ref;
      if (source.kind === "registry")
        yield* docker(["image", "pull", "--quiet", "--", reference], "10 minutes");
    } else if (source.kind === "dockerfile") {
      if (!isAbsoluteDesktopPath(source.path) || !isAbsoluteDesktopPath(source.context))
        return yield* error("configuration");
      const context = yield* fs
        .realPath(source.context)
        .pipe(Effect.mapError(() => error("configuration")));
      const file = yield* fs
        .realPath(source.path)
        .pipe(Effect.mapError(() => error("configuration")));
      if (
        context === "/" ||
        !file.startsWith(`${context}/`) ||
        (yield* fs.stat(context).pipe(Effect.mapError(() => error("configuration")))).type !==
          "Directory" ||
        (yield* fs.stat(file).pipe(Effect.mapError(() => error("configuration")))).type !== "File"
      )
        return yield* error("configuration");
      reference = yield* docker(["build", "--quiet", "--file", file, "--", context], "20 minutes");
      if (!/^sha256:[a-f0-9]{64}$/u.test(reference)) return yield* error("image");
    }
    const imageDigest = yield* docker(["image", "inspect", reference, "--format", "{{.Id}}"]);
    if ((yield* compatibleImage(imageDigest)) !== "ready") return yield* error("image");
    if (
      configuration.groups.length &&
      (yield* runtimeLabel(imageDigest, "codes.t3.managed-desktop-groups")) !== "1"
    )
      return yield* error("configuration");
    return { image: source.kind === "dockerfile" ? source.path : reference, imageDigest };
  });
  // Docker refuses the default bridge beside other networks at create time, so join them before
  // start. The bridge stays the default route: Docker publishes ports, T3's own included, only on
  // the gateway network.
  const joinNetworks = Effect.fn("ManagedDesktopEnvironments.joinNetworks")(function* (r: Record) {
    const wanted = r.configuration?.networks ?? [];
    if (wanted.length === 0) return;
    const joined = yield* docker([
      "container",
      "inspect",
      "--format",
      "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}\n{{end}}",
      r.containerId!,
    ]);
    for (const network of wanted)
      if (!joined.split("\n").includes(network))
        yield* docker(["network", "connect", network, r.containerId!]);
  });
  const provision = Effect.fn("ManagedDesktopEnvironments.provision")(function* (r: Record) {
    yield* validate(r, false);
    const existing = yield* inspect("container", `t3-desktop-${r.resourceId}`);
    if (existing) {
      if (!existing.Id || !/^[a-f0-9]{64}$/.test(existing.Id)) return yield* error("identity");
      const recovered = { ...r, containerId: existing.Id };
      yield* validate(recovered);
      yield* joinNetworks(recovered);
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
          ...desktopLaunchArguments(r.configuration ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION),
          "--",
          r.imageDigest,
        ]);
      }),
    );
    if (!/^[a-f0-9]{64}$/.test(id)) return yield* error("identity");
    const saved = yield* save({ ...r, containerId: id });
    yield* joinNetworks(saved);
    return saved;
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
          yield* preflight(true);
          let r = yield* read(input);
          if (r.state === "deleted" || r.state === "deleting") return yield* error("identity");
          if (r.configuration) yield* prepareConfiguration(r.configuration);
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
    options: Effect.fn("ManagedDesktopEnvironments.options")(function* () {
      yield* preflight(true);
      const images = yield* docker([
        "image",
        "ls",
        "--filter",
        "label=codes.t3.managed-desktop-runtime=1",
        "--format",
        "{{.Repository}}:{{.Tag}}",
      ]);
      const references = [
        ...new Set(images.split("\n").filter((ref) => desktopImageReference(ref))),
      ];
      const networks = yield* joinableNetworks();
      const extras = { hostAddresses: hostAddresses(), networks };
      if (references.length === 0) return { localImages: [], capabilities, ...extras };
      const host = yield* docker(["version", "--format", "{{.Server.Arch}}"]);
      const localImages = yield* Effect.filter(
        references,
        (ref) =>
          docker(["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", "--", ref]).pipe(
            Effect.map((platform) => platform === `linux/${host}`),
            Effect.orElseSucceed(() => false),
          ),
        { concurrency: 4 },
      );
      return { localImages: localImages.sort(), capabilities, ...extras };
    }),
    browse: Effect.fn("ManagedDesktopEnvironments.browse")((input) =>
      normalize(
        Effect.gen(function* () {
          yield* preflight(true);
          const requested = input.directory ?? homeDirectory;
          if (!isAbsoluteDesktopPath(requested)) return yield* error("input");
          const directory = yield* fs.realPath(requested);
          const names = (yield* fs.readDirectory(directory)).sort();
          const entries = yield* Effect.forEach(
            names.slice(0, 512),
            (name) =>
              Effect.gen(function* () {
                const path = paths.join(directory, name);
                if (!isAbsoluteDesktopPath(path)) return [];
                const type = (yield* fs.stat(path)).type;
                return type === "File" || type === "Directory"
                  ? [
                      {
                        path,
                        name,
                        kind: type === "File" ? ("file" as const) : ("directory" as const),
                      },
                    ]
                  : [];
              }).pipe(Effect.orElseSucceed(() => [])),
            { concurrency: 8 },
          );
          return {
            directory,
            parent: directory === "/" ? null : paths.dirname(directory),
            entries: entries.flat(),
          };
        }),
      ),
    ),
    rename: Effect.fn("ManagedDesktopEnvironments.rename")((input) =>
      locked(
        Effect.gen(function* () {
          const { name } = yield* decode(ManagedDesktopRenameInput, input);
          const r = yield* read(input);
          if (r.state === "deleted" || r.state === "deleting") return yield* error("identity");
          yield* checkName(name, r.resourceId);
          return r.name === name ? r : yield* save({ ...r, name });
        }),
      ),
    ),
    list: Effect.fn("ManagedDesktopEnvironments.list")(() =>
      locked(
        Effect.gen(function* () {
          const records = yield* readRecords();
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
              const linkLabel = r.name ?? link?.label;
              return {
                ...r,
                containerState,
                linkStatus:
                  linksById === null
                    ? ("unknown" as const)
                    : (link?.status ?? ("unlinked" as const)),
                ...(linkLabel ? { linkLabel } : {}),
              };
            }),
          );
        }),
      ),
    ),
    create: Effect.fn("ManagedDesktopEnvironments.create")((input = {}) =>
      locked(
        Effect.gen(function* () {
          const { name, configuration } = yield* decode(ManagedDesktopCreateInput, input);
          if (name) yield* checkName(name);
          yield* preflight(
            configuration?.source.kind !== undefined && configuration.source.kind !== "default",
          );
          const prepared = configuration ? yield* prepareConfiguration(configuration) : undefined;
          const selectedImage = yield* prepareImage(
            prepared ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
          );
          const resourceId = yield* newId;
          let r: Record = {
            resourceId,
            ownerEnvironmentId: owner,
            generation: 0,
            containerId: null,
            volumeName: `t3-desktop-${resourceId}`,
            childEnvironmentId: yield* newId,
            ...(name ? { name } : {}),
            ...(prepared ? { configuration: prepared } : {}),
            ...selectedImage,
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
          const { configuration } = yield* decode(ManagedDesktopUpdateInput, input);
          yield* preflight(true);
          let r = yield* read(input);
          if (r.state === "deleted" || r.state === "deleting") return yield* error("identity");
          r = invalidate(yield* reconcile(r));
          yield* validate(r, r.containerId !== null);
          const prepared = configuration ?? r.configuration;
          const checked = prepared ? yield* prepareConfiguration(prepared) : undefined;
          const selection =
            configuration || !r.configuration
              ? yield* prepareImage(checked ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION)
              : { image: r.image, imageDigest: r.imageDigest };
          yield* save({ ...r, state: "updating" });
          if (r.containerId) {
            yield* docker(["stop", r.containerId]);
            yield* validate(r);
            yield* docker(["rm", r.containerId]);
          }
          r = yield* save({
            ...r,
            containerId: null,
            ...selection,
            ...(checked ? { configuration: checked } : {}),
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
