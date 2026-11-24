import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { configuredUrl, viewerUrl } from "./DesktopViewer.ts";

it.each([
  undefined,
  "",
  "https://example.com/vnc.html",
  "file:///tmp/viewer",
  "http://localhost.example.com",
  "http://user:pass@localhost",
  "http://127.0.0.2",
])("refuses a non-owner-local viewer %s", (url) => {
  expect(configuredUrl(url)).toBeUndefined();
});
it.each([
  "http://localhost:6901/vnc.html?autoconnect=true&resize=scale",
  "https://127.0.0.1:6901/",
  "http://[::1]:6901/",
])("accepts explicit loopback viewer %s", (url) => {
  expect(configuredUrl(url)).toBe(url);
});
it.effect("missing capability never falls back to a host desktop", () =>
  Effect.gen(function* () {
    const error = yield* viewerUrl.pipe(
      Effect.provideService(HostProcess.Environment, {}),
      Effect.flip,
    );
    expect(error.reason).toBe("not_configured");
  }),
);
