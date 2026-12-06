import { openEnvironmentDesktop } from "../EnvironmentDesktop";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { useGT, useMessages } from "gt-react";
import { managedDesktopEnvironment as desktops } from "../../state/managedDesktop";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import { requestConfirmDialog } from "../../confirmDialog";
export function ManagedDesktopSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const refreshLinks = useAtomRefresh(peerLinkEnvironment.list({ environmentId, input: {} }));
  const gt = useGT();
  const allowed = useAtomValue(desktops.create.permissionAtom(environmentId));
  const availability = useEnvironmentQuery(
    allowed ? desktops.availability({ environmentId, input: {} }) : null,
    useMessages(),
  );
  const canProvision = !availability.isPending && availability.data?.available === true;
  const resources = useEnvironmentQuery(
    allowed ? desktops.list({ environmentId, input: {} }) : null,
    useMessages(),
  );
  const create = useAtomCommand(desktops.create);
  const start = useAtomCommand(desktops.start);
  const stop = useAtomCommand(desktops.stop);
  const update = useAtomCommand(desktops.update);
  const requestDelete = useAtomCommand(desktops.requestDelete);
  const cancelDelete = useAtomCommand(desktops.cancelDelete);
  const confirmDelete = useAtomCommand(desktops.confirmDelete);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<{ readonly _tag: string }>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (result._tag === "Failure")
        setError(gt("Managed desktop operation failed. Refresh and try again."));
    } catch {
      setError(gt("Managed desktop operation failed. Refresh and try again."));
    } finally {
      setPending(false);
      refreshLinks();
      resources.refresh();
      availability.refresh();
    }
  }
  async function confirm(message: string, action: () => void) {
    if (await requestConfirmDialog(message, { variant: "destructive" })) action();
  }
  if (!allowed) return null;
  return (
    <SettingsSection title={gt("Managed desktops")}>
      <div className="flex flex-col gap-3 p-4">
        <p>{gt("Requires an enabled Linux Docker host and a locally prebuilt desktop image.")}</p>
        <p>{availability.data?.reason ?? availability.error ?? gt("Loading prerequisites…")}</p>
        <p>{error ?? resources.error}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={pending}
            onClick={() => {
              resources.refresh();
              availability.refresh();
            }}
          >
            {gt("Refresh")}
          </Button>
          <Button
            disabled={pending || !canProvision}
            onClick={() => {
              void run(() => create({ environmentId, input: {} }));
            }}
          >
            {gt("Create desktop")}
          </Button>
        </div>
        {resources.data
          ?.filter((record) => record.state !== "deleted")
          .map((record) => (
            <div key={record.resourceId} className="space-y-3 rounded-xl border border-border p-4">
              <p className="break-all font-mono text-xs text-muted-foreground">
                {record.childEnvironmentId}
              </p>
              {record.state === "retained" ? (
                <p>
                  {gt(
                    "Home data is retained. Start restores the desktop, or request removal to delete the data.",
                  )}
                </p>
              ) : null}
              <Button
                disabled={pending || record.containerState !== "running"}
                onClick={() =>
                  openEnvironmentDesktop(
                    environmentId,
                    EnvironmentId.make(record.childEnvironmentId),
                  )
                }
              >
                {gt("Open desktop")}
              </Button>
              <p>
                {gt("Lifecycle: {state}; container: {container}; link: {link}", {
                  state: record.state,
                  container: record.containerState,
                  link: record.linkStatus,
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    pending ||
                    !canProvision ||
                    record.containerState === "running" ||
                    record.state === "deleting"
                  }
                  onClick={() => {
                    void run(() =>
                      start({ environmentId, input: { resourceId: record.resourceId } }),
                    );
                  }}
                >
                  {gt("Start desktop")}
                </Button>
                <Button
                  disabled={pending || record.containerState !== "running"}
                  onClick={() => {
                    void run(() =>
                      stop({ environmentId, input: { resourceId: record.resourceId } }),
                    );
                  }}
                >
                  {gt("Stop desktop")}
                </Button>
                <Button
                  disabled={pending || !canProvision}
                  onClick={() => {
                    void confirm(
                      gt(
                        "Update recreates this desktop and interrupts running processes. Unsaved GUI changes will be lost. Continue?",
                      ),
                      () => {
                        void run(() =>
                          update({ environmentId, input: { resourceId: record.resourceId } }),
                        );
                      },
                    );
                  }}
                >
                  {gt("Update desktop")}
                </Button>
                {record.pendingDelete ? (
                  <>
                    <Button
                      disabled={pending}
                      onClick={() => {
                        void run(() =>
                          cancelDelete({ environmentId, input: { resourceId: record.resourceId } }),
                        );
                      }}
                    >
                      {gt("Cancel removal")}
                    </Button>
                    <Button
                      disabled={pending}
                      onClick={() => {
                        void confirm(
                          gt(
                            "Remove and retain home data? This removes the managed desktop and its link.",
                          ),
                          () => {
                            void run(() =>
                              confirmDelete({
                                environmentId,
                                input: {
                                  resourceId: record.resourceId,
                                  requestId: record.pendingDelete!.requestId,
                                  deleteHomeData: false,
                                },
                              }),
                            );
                          },
                        );
                      }}
                    >
                      {gt("Remove and retain home data")}
                    </Button>
                    <Button
                      disabled={pending}
                      onClick={() => {
                        void confirm(
                          gt(
                            "Remove and delete home data? This removes the managed desktop and its link.",
                          ),
                          () => {
                            void run(() =>
                              confirmDelete({
                                environmentId,
                                input: {
                                  resourceId: record.resourceId,
                                  requestId: record.pendingDelete!.requestId,
                                  deleteHomeData: true,
                                },
                              }),
                            );
                          },
                        );
                      }}
                    >
                      {gt("Remove and delete home data")}
                    </Button>
                  </>
                ) : (
                  <Button
                    disabled={pending}
                    onClick={() => {
                      void run(() =>
                        requestDelete({ environmentId, input: { resourceId: record.resourceId } }),
                      );
                    }}
                  >
                    {gt("Request removal")}
                  </Button>
                )}
              </div>
            </div>
          ))}
      </div>
    </SettingsSection>
  );
}
