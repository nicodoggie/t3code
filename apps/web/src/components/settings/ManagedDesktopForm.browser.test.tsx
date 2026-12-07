import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  options: vi.fn(() => ({})),
  availability: vi.fn(() => ({})),
}));
vi.mock(
  import("~/state/managedDesktop"),
  () =>
    ({
      managedDesktopEnvironment: { options: mocks.options, availability: mocks.availability },
    }) as never,
);
vi.mock(
  import("~/state/query"),
  () =>
    ({
      useEnvironmentQuery: () => ({
        data: { available: true, reason: "ready", localImages: [], capabilities: ["CHOWN"] },
        isSuccess: true,
        isPending: false,
        error: null,
        refresh: () => {},
      }),
    }) as never,
);
vi.mock(import("~/confirmDialog"), () => ({ requestConfirmDialog: mocks.confirm }) as never);
import { ManagedDesktopForm } from "./ManagedDesktopForm";

it("hides host controls without options permission and confirms the exact host access before creating", async () => {
  mocks.options.mockClear();
  mocks.confirm.mockReset();
  const submit = vi.fn(async () => {});
  const props = {
    environmentId: EnvironmentId.make("host-1"),
    hostLabel: "Docker host",
    pending: false,
    onSubmit: submit,
  };
  await using screen = await render(<ManagedDesktopForm {...props} customAllowed={false} />);
  await expect
    .element(screen.getByRole("combobox", { name: "Image source" }))
    .not.toBeInTheDocument();
  expect(mocks.options).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Create desktop", exact: true }));
  expect(submit).toHaveBeenCalledWith({});
  submit.mockClear();
  await screen.rerender(<ManagedDesktopForm {...props} customAllowed />);
  await userEvent.click(screen.getByText("Advanced host access", { exact: true }));
  await userEvent.click(screen.getByRole("button", { name: "Add bind mount" }));
  await userEvent.fill(screen.getByRole("textbox", { name: "Host bind source" }), "/host/share");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Container bind target" }),
    "/mnt/share",
  );
  mocks.confirm.mockResolvedValueOnce(false);
  await userEvent.click(screen.getByRole("button", { name: "Create desktop", exact: true }));
  expect(submit).not.toHaveBeenCalled();
  expect(mocks.confirm).toHaveBeenLastCalledWith(expect.stringContaining("Docker host"), {
    variant: "default",
  });
  expect(mocks.confirm.mock.lastCall?.[0]).toContain("/host/share → /mnt/share (ro)");
  mocks.confirm.mockResolvedValueOnce(true);
  await userEvent.click(screen.getByRole("button", { name: "Create desktop", exact: true }));
  expect(submit).toHaveBeenCalledWith({
    configuration: {
      source: { kind: "default" },
      mounts: [{ source: "/host/share", target: "/mnt/share", readOnly: true }],
      devices: [],
      groups: [],
      capabilities: [],
    },
  });
});
