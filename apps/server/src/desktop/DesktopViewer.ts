import { DesktopViewerError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

export const configuredUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
};

export const viewerUrl = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  const url = configuredUrl(env.T3CODE_DESKTOP_VIEWER_URL);
  if (!url) return yield* new DesktopViewerError({ reason: "not_configured" });
  return url;
});
