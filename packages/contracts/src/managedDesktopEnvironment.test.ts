import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  ManagedDesktopCreateInput,
  ManagedDesktopUpdateInput,
} from "./managedDesktopEnvironment.ts";

const create = Schema.decodeUnknownSync(ManagedDesktopCreateInput);
const update = Schema.decodeUnknownSync(ManagedDesktopUpdateInput);

describe("managed desktop provisioning inputs", () => {
  it("keeps existing create and update calls compatible", () => {
    expect(create({})).toEqual({});
    expect(update({ resourceId: "10000000-1000-1000-1000-100000000000" })).toEqual({
      resourceId: "10000000-1000-1000-1000-100000000000",
    });
  });

  it("preserves exact device permissions and the owning-host Dockerfile context", () => {
    const input = {
      name: "Serial Lab",
      configuration: {
        source: { kind: "dockerfile", path: "/srv/desktop/Dockerfile", context: "/srv/desktop" },
        mounts: [],
        devices: [{ source: "/dev/ttyUSB0", target: "/dev/serial", permissions: "rw" }],
        groups: [20],
        capabilities: ["NET_ADMIN"],
      },
    };
    expect(create(input)).toEqual(input);
    expect(() =>
      create({
        configuration: {
          ...input.configuration,
          devices: [{ ...input.configuration.devices[0], permissions: "*" }],
        },
      }),
    ).toThrow();
  });
});
