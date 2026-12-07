import { describe, expect, it } from "vite-plus/test";
import { desktopConfiguration, desktopPermissionSummary } from "./ManagedDesktopForm.logic";

describe("managed desktop form configuration", () => {
  it("keeps exact host access and rejects incomplete paths and nonnumeric groups", () => {
    const configuration = {
      source: { kind: "default" as const },
      mounts: [{ source: "/host/share", target: "/mnt/share", readOnly: true }],
      devices: [{ source: "/dev/fuse", target: "/dev/fuse", permissions: "rw" as const }],
      capabilities: ["SYS_ADMIN"],
      groups: [],
    };
    expect(desktopConfiguration(configuration, "44, 109")).toEqual({
      ...configuration,
      groups: [44, 109],
    });
    expect(desktopConfiguration(configuration, "44oops")).toBeNull();
    expect(desktopConfiguration(configuration, "0")).toBeNull();
    expect(
      desktopConfiguration(
        { ...configuration, mounts: [{ source: "", target: "/mnt/share", readOnly: true }] },
        "",
      ),
    ).toBeNull();
    expect(desktopPermissionSummary({ ...configuration, groups: [44] })).toContain(
      "/host/share → /mnt/share (ro)",
    );
    expect(desktopPermissionSummary(configuration)).toContain("/dev/fuse → /dev/fuse (rw)");
  });
});
