import { describe, expect, it } from "vite-plus/test";
import { parseDesktopGroups, toggleDevicePermission } from "./managedDesktopForm.logic";

describe("managed desktop host access", () => {
  it("rejects invalid numeric groups and preserves separate device permissions", () => {
    expect(parseDesktopGroups("44, 109 1000")).toEqual([44, 109, 1000]);
    for (const value of ["0", "44,abc", "1.5", "4294967295", "-1"]) {
      expect(parseDesktopGroups(value)).toBeNull();
    }
    expect(parseDesktopGroups("")).toEqual([]);
    expect(toggleDevicePermission("r", "w")).toBe("rw");
    expect(toggleDevicePermission("rw", "r")).toBe("w");
    expect(toggleDevicePermission("r", "r")).toBe("r");
    expect(toggleDevicePermission("rw", "m")).toBe("rwm");
  });
});
