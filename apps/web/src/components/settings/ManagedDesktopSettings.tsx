import { openEnvironmentDesktop } from "../EnvironmentDesktop";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope, EnvironmentId } from "@t3tools/contracts";
import { isDesktopContainerHost } from "@t3tools/client-runtime/state/managedDesktop";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironments } from "~/state/environments";
import { Input } from "../ui/input";
import { ManagedDesktopForm } from "./ManagedDesktopForm";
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
  const { environments } = useEnvironments();
  const host = environments.find((entry) => entry.environmentId === environmentId);
  const supported = host?.serverConfig?.environment.capabilities.containerizedDesktops === true;
  const enabled = host !== undefined && isDesktopContainerHost(host);
  const availability = useEnvironmentQuery(
    allowed && enabled
      ? desktops.availability({ environmentId, input: { customImage: true } })
      : null,
    useMessages(),
  );
  const canProvision = !availability.isPending && availability.data?.available === true;
  const resources = useEnvironmentQuery(
    allowed && supported ? desktops.list({ environmentId, input: {} }) : null,
    useMessages(),
  );
  const create = useAtomCommand(desktops.create);
  const rename = useAtomCommand(desktops.rename);
  const customAllowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const hostLabel = host?.label ?? environmentId;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [name, setName] = useState("");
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
    }
    setPending(false);
    refreshLinks();
    resources.refresh();
    availability.refresh();
  }
  async function confirm(message: string, action: () => void) {
    if (await requestConfirmDialog(message, { variant: "destructive" })) action();
  }
  if (!allowed || (!enabled && !resources.data?.some((record) => record.state !== "deleted"))) {
    return null;
  }
  return (
    <SettingsSection title={gt("Managed desktops")}>
      <div className="flex flex-col gap-3 p-4">
        {enabled ? (
          <>
            <p>
              {gt(
                "Create and manage desktops on this Linux Docker host. Custom images must support the T3 desktop runtime.",
              )}
            </p>
            <ManagedDesktopForm
              key={environmentId}
              environmentId={environmentId}
              hostLabel={hostLabel}
              customAllowed={customAllowed}
              pending={pending}
              onSubmit={(input) => run(() => create({ environmentId, input }))}
            />
            <p>{availability.data?.reason ?? availability.error ?? gt("Loading prerequisites…")}</p>
          </>
        ) : null}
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
        </div>
        {resources.data
          ?.filter((record) => record.state !== "deleted")
          .map((record) => (
            <div key={record.resourceId} className="space-y-3 rounded-xl border border-border p-4">
              <p className="font-medium">
                {record.name ?? record.linkLabel ?? record.childEnvironmentId}
              </p>
              {!enabled ? null : renamingId === record.resourceId ? (
                <div className="flex flex-wrap gap-2">
                  <Input
                    aria-label={gt("Desktop name")}
                    value={name}
                    maxLength={64}
                    disabled={pending}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <Button
                    disabled={pending || !name.trim()}
                    onClick={() =>
                      void run(async () => {
                        const result = await rename({
                          environmentId,
                          input: { resourceId: record.resourceId, name: name.trim() },
                        });
                        if (result._tag === "Success") setRenamingId(null);
                        return result;
                      })
                    }
                  >
                    {gt("Save name")}
                  </Button>
                  <Button variant="outline" disabled={pending} onClick={() => setRenamingId(null)}>
                    {gt("Cancel")}
                  </Button>
                </div>
              ) : (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    setName(record.name ?? record.linkLabel ?? "");
                    setRenamingId(record.resourceId);
                  }}
                >
                  {gt("Rename desktop")}
                </Button>
              )}
              <p className="break-all font-mono text-xs text-muted-foreground">
                {record.childEnvironmentId}
              </p>
              {enabled && record.state === "retained" ? (
                <p>
                  {gt(
                    "Home data is retained. Start restores the desktop, or request removal to delete the data.",
                  )}
                </p>
              ) : null}
              {enabled ? (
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
              ) : null}
              <p>
                {gt("Lifecycle: {state}; container: {container}; link: {link}", {
                  state: record.state,
                  container: record.containerState,
                  link: record.linkStatus,
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                {enabled ? (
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
                ) : null}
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
                {enabled ? (
                  <Button
                    variant="outline"
                    disabled={pending || record.state === "deleting"}
                    onClick={() =>
                      setEditingId(editingId === record.resourceId ? null : record.resourceId)
                    }
                  >
                    {editingId === record.resourceId
                      ? gt("Cancel editing")
                      : gt("Edit and recreate…")}
                  </Button>
                ) : null}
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
              {enabled && editingId === record.resourceId ? (
                <ManagedDesktopForm
                  key={record.resourceId}
                  environmentId={environmentId}
                  hostLabel={hostLabel}
                  customAllowed={customAllowed}
                  pending={pending}
                  initialConfiguration={record.configuration}
                  editing
                  onSubmit={(input) =>
                    run(async () => {
                      const result = await update({
                        environmentId,
                        input: {
                          resourceId: record.resourceId,
                          ...(input.configuration ? { configuration: input.configuration } : {}),
                        },
                      });
                      if (result._tag === "Success") setEditingId(null);
                      return result;
                    })
                  }
                />
              ) : null}
            </div>
          ))}
      </div>
    </SettingsSection>
  );
}
