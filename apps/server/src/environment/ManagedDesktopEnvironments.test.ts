import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ManagedDesktopRecord, PeerLinkError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Config from "../config.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";
import * as Managed from "./ManagedDesktopEnvironments.ts";

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(ManagedDesktopRecord));
const owner = EnvironmentId.make("owner");
const fixture = Effect.fn(function* (
  enabled = true,
  failure = "",
  matching = false,
  scenario = "",
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "managed-desktop-test-" });
  const calls: ReadonlyArray<string>[] = [];
  const profiles: { readonly path: string; readonly contents: string }[] = [];
  const unlinked: EnvironmentId[] = [];
  const never = () => Effect.die("Unexpected peer operation");
  const peer: PeerLinks.PeerLinks["Service"] = {
    enabled: Effect.succeed(true),
    link: never,
    linkUnlessLinked: never,
    list: Effect.succeed([]),
    listFor: (ids) =>
      Effect.sync(() => {
        if (scenario !== "linked") return [];
        expect([...ids]).toEqual(["child"]);
        const now = DateTime.makeUnsafe(0);
        return [
          {
            environmentId: EnvironmentId.make("child"),
            label: "Desktop container",
            urls: ["http://127.0.0.1:5000"],
            access: "full-access" as const,
            linkedAt: now,
            expiresAt: now,
            lastReachedAt: null,
            lastError: null,
            status: "reachable" as const,
          },
        ];
      }),
    names: Effect.succeed([]),
    get: () => Effect.succeedNone,
    unlink: (id) => {
      unlinked.push(id);
      return scenario === "unlink"
        ? Effect.fail(new PeerLinkError({ reason: "storage", message: "fixture unlink failure" }))
        : Effect.succeed({ removed: true, endedThere: false });
    },
    resolve: never,
    recordOutcome: () => Effect.void,
    recordExpiry: () => Effect.void,
  };
  const settings = ServerSettings.ServerSettingsService.layerTest(
    enabled ? { containerizedDesktopsEnabled: true } : {},
  );
  const layer = Managed.layer.pipe(
    Layer.provide(Config.layerTest(process.cwd(), dir)),
    Layer.provideMerge(settings),
    Layer.provide(
      Layer.succeed(HostProcess.Environment, {
        T3CODE_CONTAINER_DESKTOP_SECCOMP_PATH: import.meta.filename,
      }),
    ),
    Layer.provide(Layer.succeed(PeerLinks.PeerLinks, peer)),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(owner),
        getDescriptor: Effect.die("unexpected"),
      }),
    ),
    Layer.provide(
      Layer.succeed(ProcessRunner.ProcessRunner, {
        run: (input) => {
          calls.push(input.args);
          let stdout = "amd64";
          if (input.args.some((arg) => arg.includes("managed-desktop-runtime"))) stdout = "1";
          if (input.args.includes("{{.Id}}")) stdout = "sha256:digest";
          if (
            (input.args[0] === "volume" || input.args[0] === "container") &&
            input.args[1] === "inspect"
          ) {
            const labels = {
              "codes.t3.managed-desktop": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
              "codes.t3.owner": owner,
            };
            stdout = matching
              ? `[{"Name":"managed-volume","Id":"${"a".repeat(64)}","Labels":${JSON.stringify(labels)},"Config":{"Labels":${JSON.stringify(labels)}},"Image":"${scenario === "image" ? "wrong" : "sha256:digest"}","State":{"Running":false},"Mounts":[{"Type":"volume","Name":"${scenario === "mount" ? "foreign" : "managed-volume"}","Destination":"/home/cua","RW":true}]}]`
              : "[]";
          }
          if (input.args[1] === "ls") stdout = "";
          if (
            scenario === "provision" &&
            input.args[0] === "volume" &&
            input.args[1] === "inspect"
          ) {
            const creation = calls.find((args) => args[0] === "volume" && args[1] === "create");
            if (creation) {
              stdout = JSON.stringify([
                {
                  Name: creation.at(-1),
                  Labels: {
                    "codes.t3.owner": owner,
                    "codes.t3.managed-desktop": creation
                      .find((arg) => arg.startsWith("codes.t3.managed-desktop="))
                      ?.slice("codes.t3.managed-desktop=".length),
                  },
                },
              ]);
            }
          }
          const missing =
            (["missing", "updating"].includes(scenario) && input.args[0] === "container") ||
            (scenario === "removed" && ["container", "volume"].includes(input.args[0]!));
          return Effect.succeed({
            stdout,
            stderr: "private detail",
            code: ChildProcessSpawner.ExitCode(
              input.args.includes(failure) || (missing && input.args[1] === "inspect") ? 1 : 0,
            ),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          }).pipe(
            Effect.tap(() =>
              input.args[0] === "create"
                ? Effect.gen(function* () {
                    const path = input.args.find((arg) => arg.startsWith("seccomp="))!.slice(8);
                    profiles.push({
                      path,
                      contents: yield* fs.readFileString(path).pipe(Effect.orDie),
                    });
                  })
                : Effect.void,
            ),
          );
        },
      }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { layer, calls, dir, unlinked, profiles };
});

it.effect(
  "changes provisioning availability live and refuses new work before Docker while off",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture(false);
      yield* Effect.gen(function* () {
        const service = yield* Managed.ManagedDesktopEnvironments;
        const settings = yield* ServerSettings.ServerSettingsService;
        const input = { resourceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
        expect(yield* service.availability()).toEqual({ available: false, reason: "disabled" });
        yield* settings.updateSettings({ containerizedDesktopsEnabled: true });
        expect(yield* service.availability()).toEqual({ available: true, reason: "ready" });
        const previousCalls = f.calls.length;
        yield* settings.updateSettings({ containerizedDesktopsEnabled: false });
        expect(yield* service.availability()).toEqual({ available: false, reason: "disabled" });
        expect((yield* service.create().pipe(Effect.flip)).reason).toBe("prerequisite");
        expect((yield* service.start(input).pipe(Effect.flip)).reason).toBe("prerequisite");
        expect((yield* service.update(input).pipe(Effect.flip)).reason).toBe("prerequisite");
        expect((yield* service.options().pipe(Effect.flip)).reason).toBe("prerequisite");
        expect((yield* service.browse({}).pipe(Effect.flip)).reason).toBe("prerequisite");
        expect(f.calls.slice(previousCalls)).toEqual([]);
        expect(yield* service.list()).toEqual([]);
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  ["info", "docker-unavailable"],
  ["image", "image-unavailable"],
])("reports %s before allocation", ([failure, reason]) =>
  Effect.gen(function* () {
    const f = yield* fixture(true, failure);
    yield* Effect.gen(function* () {
      const service = yield* Managed.ManagedDesktopEnvironments;
      expect((yield* service.availability()).reason).toBe(reason);
      expect((yield* service.create().pipe(Effect.flip)).reason).toBe("prerequisite");
      expect(f.calls.some((args) => args.includes("create"))).toBe(false);
    }).pipe(Effect.provide(f.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("persists pending deletion, rejects stale confirmation and mismatched identities", () =>
  Effect.gen(function* () {
    const f = yield* fixture(true, "", false, "linked");
    yield* Effect.gen(function* () {
      const config = yield* Config.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const record: ManagedDesktopRecord = {
        resourceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        ownerEnvironmentId: owner,
        generation: 2,
        containerId: "a".repeat(64),
        volumeName: "managed-volume",
        childEnvironmentId: "child",
        image: "image",
        imageDigest: "sha256:digest",
        state: "stopped",
        pendingDelete: null,
      };
      yield* fs.makeDirectory(`${config.stateDir}/managed-desktops`, { recursive: true });
      yield* fs.writeFileString(
        `${config.stateDir}/managed-desktops/${record.resourceId}.json`,
        yield* encodeRecord(record),
      );
      const service = yield* Managed.ManagedDesktopEnvironments;
      const beforeRename = f.calls.length;
      const renamed = yield* service.rename({ resourceId: record.resourceId, name: "Test Studio" });
      expect(renamed).toEqual({ ...record, name: "Test Studio" });
      expect((yield* service.create({ name: "test studio" }).pipe(Effect.flip)).reason).toBe(
        "name-conflict",
      );
      expect(f.calls.slice(beforeRename)).toEqual([]);
      const pending = yield* service.requestDelete(record);
      expect((yield* service.list())[0]).toMatchObject({
        pendingDelete: pending.pendingDelete,
        linkLabel: "Test Studio",
        linkStatus: "reachable",
      });
      yield* service.cancelDelete(record);
      expect(
        (yield* service
          .confirmDelete(
            {
              resourceId: record.resourceId,
              requestId: pending.pendingDelete!.requestId,
              deleteHomeData: true,
            },
            { sessionId: "human", userId: "user" },
          )
          .pipe(Effect.flip)).reason,
      ).toBe("confirmation");
      expect((yield* service.stop(record).pipe(Effect.flip)).reason).toBe("identity");
      expect(f.calls.every((args) => args.includes("inspect"))).toBe(true);
    }).pipe(Effect.provide([f.layer, Config.layerTest(process.cwd(), f.dir)]));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each(["volume", "--pull"])(
  "failed provisioning at %s retains a discoverable resource record",
  (failure) =>
    Effect.gen(function* () {
      const f = yield* fixture(true, failure, false, "provision");
      yield* Effect.gen(function* () {
        const service = yield* Managed.ManagedDesktopEnvironments;
        expect((yield* service.create().pipe(Effect.flip)).reason).toBe("docker");
        const rows = yield* service.list();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          state: "creating",
          containerId: null,
          ownerEnvironmentId: owner,
        });
        expect(rows[0]?.volumeName).toBe(`t3-desktop-${rows[0]?.resourceId}`);
        expect(f.calls.find((args) => args[0] === "volume")).toContain(`codes.t3.owner=${owner}`);
        if (failure === "--pull") {
          const fs = yield* FileSystem.FileSystem;
          expect(f.profiles).toHaveLength(1);
          expect(f.profiles[0]!.path).not.toBe(import.meta.filename);
          expect(f.profiles[0]!.contents).toBe(yield* fs.readFileString(import.meta.filename));
          expect(yield* fs.exists(f.profiles[0]!.path)).toBe(false);
        }
      }).pipe(Effect.provide(f.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "stop while disabled preserves home, child identity and container while invalidating deletion",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture(false, "", true);
      yield* Effect.gen(function* () {
        const config = yield* Config.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const record: ManagedDesktopRecord = {
          resourceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          ownerEnvironmentId: owner,
          generation: 2,
          containerId: "a".repeat(64),
          volumeName: "managed-volume",
          childEnvironmentId: "child",
          image: "image",
          imageDigest: "sha256:digest",
          state: "running",
          pendingDelete: null,
        };
        yield* fs.makeDirectory(`${config.stateDir}/managed-desktops`, { recursive: true });
        yield* fs.writeFileString(
          `${config.stateDir}/managed-desktops/${record.resourceId}.json`,
          yield* encodeRecord(record),
        );
        const service = yield* Managed.ManagedDesktopEnvironments;
        yield* service.requestDelete(record);
        const stopped = yield* service.stop(record);
        expect(stopped).toEqual({ ...record, state: "stopped", generation: 3 });
        expect(f.calls.some((args) => args.includes("rm"))).toBe(false);
        expect(f.calls.at(-1)).toEqual(["stop", record.containerId]);
        expect((yield* service.list())[0]).toEqual({
          ...stopped,
          containerState: "stopped",
          linkStatus: "unlinked",
        });
      }).pipe(Effect.provide([f.layer, Config.layerTest(process.cwd(), f.dir)]));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "image",
  "mount",
  "missing",
  "removed",
  "unavailable",
  "updating",
  "unlink",
  "retained",
])("guards mutation and recovers interrupted deletion: %s", (scenario) =>
  Effect.gen(function* () {
    const f = yield* fixture(true, scenario === "unavailable" ? "container" : "", true, scenario);
    yield* Effect.gen(function* () {
      const config = yield* Config.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const record: ManagedDesktopRecord = {
        resourceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        ownerEnvironmentId: owner,
        generation: 2,
        containerId: "a".repeat(64),
        volumeName: "managed-volume",
        childEnvironmentId: "child",
        image: "image",
        imageDigest: "sha256:digest",
        state: scenario === "updating" ? "updating" : "deleting",
        pendingDelete: null,
      };
      yield* fs.makeDirectory(`${config.stateDir}/managed-desktops`, { recursive: true });
      yield* fs.writeFileString(
        `${config.stateDir}/managed-desktops/${record.resourceId}.json`,
        yield* encodeRecord(record),
      );
      const service = yield* Managed.ManagedDesktopEnvironments;
      if (scenario === "updating") {
        yield* service.update(record).pipe(Effect.flip);
        expect((yield* service.list())[0]?.containerId).toBeNull();
        expect(f.calls.some((args) => args[0] === "stop" || args[0] === "rm")).toBe(false);
        return;
      }
      const snapshot = (yield* service.list())[0];
      expect(snapshot?.linkStatus).toBe("unlinked");
      expect(snapshot?.containerState).toBe(
        scenario === "unavailable"
          ? "unknown"
          : scenario === "missing" || scenario === "removed"
            ? "missing"
            : "stopped",
      );
      const pending = yield* service.requestDelete(record);
      const operation = service.confirmDelete(
        {
          resourceId: record.resourceId,
          requestId: pending.pendingDelete!.requestId,
          deleteHomeData: scenario !== "retained",
        },
        { sessionId: "human", userId: "user" },
      );
      if (scenario === "retained") {
        expect((yield* operation).state).toBe("retained");
        expect((yield* service.list())[0]).toMatchObject({ state: "retained", containerId: null });
        expect(f.calls.some((args) => args[0] === "volume" && args[1] === "rm")).toBe(false);
        const cleanup = yield* service.requestDelete(record);
        expect(
          (yield* service.confirmDelete(
            {
              resourceId: record.resourceId,
              requestId: cleanup.pendingDelete!.requestId,
              deleteHomeData: true,
            },
            { sessionId: "human", userId: "user" },
          )).state,
        ).toBe("deleted");
        expect(f.unlinked).toEqual(["child", "child"]);
      } else if (scenario === "missing" || scenario === "removed") {
        expect((yield* operation).state).toBe("deleted");
        expect(f.unlinked).toEqual(["child"]);
        expect(f.calls.some((args) => args[0] === "stop")).toBe(false);
        expect((yield* service.start(record).pipe(Effect.flip)).reason).toBe("identity");
      } else {
        expect((yield* operation.pipe(Effect.flip)).reason).toBe(
          scenario === "unavailable" ? "docker" : scenario === "unlink" ? "readiness" : "identity",
        );
        expect(f.calls.some((args) => args[0] === "stop" || args.includes("rm"))).toBe(false);
      }
    }).pipe(Effect.provide([f.layer, Config.layerTest(process.cwd(), f.dir)]));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
