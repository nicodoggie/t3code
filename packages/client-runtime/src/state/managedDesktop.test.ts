import {
  EnvironmentId,
  type ManagedDesktopSnapshot,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  isDesktopContainerHost,
  linkedDesktopContainers,
  linkedMachineDesktops,
  selectDesktopContainerHost,
} from "./managedDesktop.ts";

it("only advertises container desktops on connected hosts with Labs enabled", () => {
  const host = (enabled: boolean, supported = true, phase: "connected" | "offline" = "connected") =>
    ({
      connection: { phase },
      serverConfig: {
        environment: { capabilities: { containerizedDesktops: supported } },
        settings: { containerizedDesktopsEnabled: enabled },
      },
    }) as Parameters<typeof isDesktopContainerHost>[0];

  expect(isDesktopContainerHost(host(false))).toBe(false);
  expect(isDesktopContainerHost(host(true))).toBe(true);
  expect(isDesktopContainerHost(host(true, false))).toBe(false);
  expect(isDesktopContainerHost(host(true, true, "offline"))).toBe(false);
});

const hostA = EnvironmentId.make("host-a");
const hostB = EnvironmentId.make("host-b");
const child = EnvironmentId.make("child");
const base: ManagedDesktopSnapshot = {
  resourceId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  ownerEnvironmentId: hostA,
  childEnvironmentId: child,
  state: "running",
  containerState: "running",
  linkStatus: "reachable",
  generation: 0,
  containerId: "a".repeat(64),
  volumeName: "volume",
  image: "image",
  imageDigest: "sha256:digest",
  pendingDelete: null,
};

it("does not fall back to another host after an explicit selection disappears", () => {
  const first = { environmentId: hostA };
  const second = { environmentId: hostB };
  expect(selectDesktopContainerHost([first], null)).toBe(first);
  expect(selectDesktopContainerHost([first, second], null)).toBeUndefined();
  expect(selectDesktopContainerHost([first, second], hostB)).toBe(second);
  expect(selectDesktopContainerHost([first], hostB)).toBeUndefined();
});

it("keeps only linked containers and preserves the owning route and control availability", () => {
  expect(
    linkedDesktopContainers(hostA, [
      { ...base, name: "Studio", linkLabel: "Old hostname" },
      {
        ...base,
        childEnvironmentId: "stopped",
        state: "stopped",
        containerState: "stopped",
        linkStatus: "unreachable",
      },
      { ...base, childEnvironmentId: "expired", linkStatus: "expired" },
      { ...base, childEnvironmentId: "unlinked", linkStatus: "unlinked" },
      { ...base, childEnvironmentId: "unknown", linkStatus: "unknown" },
      { ...base, childEnvironmentId: "retained", state: "retained" },
      { ...base, childEnvironmentId: "deleted", state: "deleted" },
      { ...base, childEnvironmentId: "deleting", state: "deleting" },
    ]),
  ).toEqual([
    { environmentId: hostA, linkedId: child, label: "Studio", canOpen: true },
    { environmentId: hostA, linkedId: "stopped", label: undefined, canOpen: false },
    { environmentId: hostA, linkedId: "expired", label: undefined, canOpen: false },
  ]);
  expect(
    linkedDesktopContainers(hostB, [
      { ...base, ownerEnvironmentId: hostB, linkLabel: "a".repeat(12) },
    ])[0],
  ).toMatchObject({
    environmentId: hostB,
    linkedId: child,
    label: undefined,
  });
});

it("offers other linked machines' desktops only through full-access links they answer on", () => {
  const link = (environmentId: string, fields: Partial<PeerLinkSummary> = {}): PeerLinkSummary => ({
    environmentId: EnvironmentId.make(environmentId),
    label: environmentId,
    urls: ["https://example.test"],
    access: "full-access",
    linkedAt: DateTime.makeUnsafe(0),
    expiresAt: DateTime.makeUnsafe(0),
    lastReachedAt: null,
    lastError: null,
    status: "reachable",
    desktop: true,
    ...fields,
  });
  const { desktop: _, ...noDesktop } = link("plain");
  expect(
    linkedMachineDesktops(
      hostA,
      [
        link("mac"),
        noDesktop,
        link("approval", { access: "approval-required" }),
        link("asleep", { status: "unreachable" }),
        link("container"),
      ],
      new Set([EnvironmentId.make("container")]),
    ),
  ).toEqual([
    { environmentId: hostA, linkedId: "mac", label: "mac", canOpen: true },
    { environmentId: hostA, linkedId: "asleep", label: "asleep", canOpen: false },
  ]);
});
