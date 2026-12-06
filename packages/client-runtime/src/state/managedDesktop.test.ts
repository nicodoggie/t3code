import { EnvironmentId, type ManagedDesktopSnapshot } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { linkedDesktopContainers, selectDesktopContainerHost } from "./managedDesktop.ts";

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
      { ...base, linkLabel: "Studio" },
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
