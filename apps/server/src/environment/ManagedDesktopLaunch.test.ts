import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_MANAGED_DESKTOP_CONFIGURATION } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  desktopImageReference,
  desktopLaunchArguments,
  managedCapabilityAllowlist,
  validateManagedDesktopLaunch,
} from "./ManagedDesktopLaunch.ts";

it("offers a limited default capability list without adding capabilities to unmodified desktops", () => {
  expect(managedCapabilityAllowlist(undefined)).toEqual(["IPC_LOCK", "NET_RAW"]);
  expect(desktopLaunchArguments(DEFAULT_MANAGED_DESKTOP_CONFIGURATION)).not.toContain("--cap-add");
});

it("replaces the default capability list with an explicit host override", () => {
  expect(managedCapabilityAllowlist(" IPC_LOCK,IPC_LOCK,ALL,CAP_ALL,invalid ")).toEqual([
    "IPC_LOCK",
  ]);
  expect(managedCapabilityAllowlist("")).toEqual([]);
});

it("accepts registry references without accepting general URLs or credentials", () => {
  expect(desktopImageReference("https://registry.example:5000/lab/desktop:Preview", true)).toBe(
    "registry.example:5000/lab/desktop:Preview",
  );
  for (const input of [
    "http://registry.example/lab/desktop",
    "https://name:password@registry.example/lab/desktop",
    "https://registry.example/lab/desktop?token=secret",
    "--privileged",
  ]) {
    expect(desktopImageReference(input, true)).toBeNull();
  }
});

it.effect("refuses overlapping guest destinations and symlinks into managed server state", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "managed-desktop-host-access-" });
    const stateDirectory = `${root}/state`;
    yield* fs.makeDirectory(stateDirectory);
    yield* fs.symlink(stateDirectory, `${root}/alias`);
    yield* fs.makeDirectory(`${root}/allowed`);
    const policy = { stateDirectory, homeDirectory: `${root}/home`, capabilities: [] };
    for (const mounts of [
      [{ source: `${root}/alias`, target: "/mnt", readOnly: true }],
      [{ source: `${root}/allowed`, target: "/home/cua/.t3-desktop-poc", readOnly: true }],
      [
        { source: `${root}/allowed`, target: "/mnt/shared", readOnly: true },
        { source: `${root}/allowed`, target: "/mnt/shared/nested", readOnly: false },
      ],
    ]) {
      const result = yield* validateManagedDesktopLaunch(
        { ...DEFAULT_MANAGED_DESKTOP_CONFIGURATION, mounts },
        fs,
        policy,
      ).pipe(Effect.flip);
      expect(result.reason).toBe("configuration");
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "publishes only approved addresses and joins only listed networks, never T3's own ports",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const policy = {
        stateDirectory: "/nonexistent/state",
        homeDirectory: "/nonexistent/home",
        capabilities: [],
        hostAddresses: ["10.1.0.101"],
        networks: ["t3-lan"],
      };
      const port = (hostAddress: string, hostPort: number, containerPort: number) =>
        ({ hostAddress, hostPort, containerPort, protocol: "tcp" }) as const;
      const accepted = yield* validateManagedDesktopLaunch(
        {
          ...DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
          ports: [
            port("10.1.0.101", 18080, 8080),
            { ...port("0.0.0.0", 18080, 8080), protocol: "udp" },
          ],
          networks: ["t3-lan"],
        },
        fs,
        policy,
      );
      expect(desktopLaunchArguments(accepted)).toEqual([
        "--publish",
        "10.1.0.101:18080:8080/tcp",
        "--publish",
        "0.0.0.0:18080:8080/udp",
      ]);
      for (const configuration of [
        { ports: [port("192.0.2.1", 18080, 8080)] },
        { ports: [port("0.0.0.0", 18080, 3773)] },
        { ports: [port("127.0.0.1", 15901, 5901)] },
        { ports: [port("0.0.0.0", 18080, 8080), port("10.1.0.101", 18080, 8081)] },
        { networks: ["host"] },
        { networks: ["t3-lan", "t3-lan"] },
      ]) {
        const result = yield* validateManagedDesktopLaunch(
          { ...DEFAULT_MANAGED_DESKTOP_CONFIGURATION, ...configuration },
          fs,
          policy,
        ).pipe(Effect.flip);
        expect(result.reason).toBe("configuration");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);
