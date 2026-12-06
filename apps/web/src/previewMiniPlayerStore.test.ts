import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  browserMiniPlayerSource,
  floatDesktopSurface,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "./previewMiniPlayerStore";
import { selectThreadRightPanelState, useRightPanelStore } from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const tabA = browserMiniPlayerSource("tab-a");
const tabB = browserMiniPlayerSource("tab-b");

beforeEach(() => {
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
});

describe("previewMiniPlayerStore", () => {
  it("floats a desktop without closing its tab or changing its owning host", () => {
    const target = {
      environmentId: EnvironmentId.make("host"),
      linkedId: EnvironmentId.make("child"),
      label: "Workbench",
    };
    const store = useRightPanelStore.getState();
    store.openDesktop(refA, target);
    store.setMaximized(refA, true);
    floatDesktopSurface(refA, target);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: false,
      surfaces: [{ kind: "desktop", ...target }],
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).maximized,
    ).toBeUndefined();
    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA)?.source,
    ).toEqual({
      kind: "desktop",
      ...target,
    });
  });

  it("ignores stale drag updates after the floating tab changes", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().open(refA, tabB);
    usePreviewMiniPlayerStore.getState().move(refA, "browser:tab-a", { x: 100, y: 100 });

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toEqual({
      source: tabB,
      position: null,
      width: null,
      lastInteraction: "drag",
    });
  });
});
