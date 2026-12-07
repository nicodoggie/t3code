import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, type ManagedDesktopConfiguration } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: { processAllowed: true, alert: vi.fn(), availability: vi.fn() },
}));
vi.mock("react-native", () => ({ View: Children, Alert: { alert: harness.alert } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => harness.processAllowed }));
vi.mock("../../state/managedDesktop", () => ({
  managedDesktopEnvironment: {
    options: () => "options",
    availability: (target: unknown) => {
      harness.availability(target);
      return "availability";
    },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: string | null) => ({
    isSuccess: query !== null,
    isPending: false,
    error: null,
    refresh: () => {},
    data:
      query === "options"
        ? { localImages: ["desktop:test"], capabilities: ["NET_RAW"] }
        : { available: true, reason: "ready" },
  }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: Children,
  AppTextInput: ({ value, accessibilityLabel }: { value: string; accessibilityLabel: string }) => (
    <input aria-label={accessibilityLabel} value={value} readOnly />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: () => null }));
vi.mock("../../components/ui/ListToggleRow", () => ({ ListToggleRow: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: () => null }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));

import { ManagedDesktopForm } from "./ManagedDesktopForm";

it("keeps no-option creation available without process permission", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.processAllowed = false;
  harness.alert.mockReset();
  const submit = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <ManagedDesktopForm
          environmentId={EnvironmentId.make("host")}
          hostLabel="Build host"
          pending={false}
          onSubmit={submit}
        />,
      ),
    );
    act(() => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(submit).toHaveBeenCalledWith({});
    expect(harness.alert).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("requires explicit host access and recreate confirmations for the selected configuration", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.processAllowed = true;
  harness.alert.mockReset();
  harness.availability.mockReset();
  const configuration: ManagedDesktopConfiguration = {
    source: { kind: "registry", reference: "example/desktop:latest" },
    mounts: [{ source: "/srv/data", target: "/mnt/data", readOnly: true }],
    devices: [{ source: "/dev/example", target: "/dev/example", permissions: "rw" }],
    groups: [44],
    capabilities: ["NET_RAW"],
  };
  const submit = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const press = (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === label,
    );
    expect(button).toBeDefined();
    act(() => button!.click());
  };
  try {
    act(() =>
      root.render(
        <ManagedDesktopForm
          environmentId={EnvironmentId.make("host")}
          hostLabel="Build host"
          initialName="Tools"
          initialConfiguration={configuration}
          pending={false}
          onSubmit={submit}
        />,
      ),
    );
    press("Create desktop");
    expect(submit).not.toHaveBeenCalled();
    expect(harness.availability).toHaveBeenLastCalledWith({
      environmentId: "host",
      input: { customImage: true },
    });
    const [title, message, buttons] = harness.alert.mock.lastCall!;
    expect(title).toBe("Confirm host access");
    expect(message).toContain("Build host");
    expect(message).toContain(JSON.stringify(configuration, null, 2));
    act(() => buttons[1].onPress());
    expect(submit).toHaveBeenLastCalledWith({ name: "Tools", configuration });
    submit.mockClear();
    act(() =>
      root.render(
        <ManagedDesktopForm
          environmentId={EnvironmentId.make("host")}
          hostLabel="Build host"
          initialConfiguration={configuration}
          editing
          pending={false}
          onSubmit={submit}
        />,
      ),
    );
    press("Apply and recreate desktop");
    expect(submit).not.toHaveBeenCalled();
    expect(harness.alert.mock.lastCall![0]).toBe("Recreate desktop?");
    expect(harness.alert.mock.lastCall![1]).toContain("interrupts running processes");
  } finally {
    act(() => root.unmount());
  }
});
