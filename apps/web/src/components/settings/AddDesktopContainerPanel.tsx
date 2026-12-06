import {
  desktopContainerUnavailable,
  selectDesktopContainerHost,
} from "@t3tools/client-runtime/state/managedDesktop";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useId, useState } from "react";
import type { EnvironmentPresentation } from "~/state/environments";
import { managedDesktopEnvironment } from "~/state/managedDesktop";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AddDesktopContainerPanel({
  hosts,
  pending,
  onPendingChange,
  onCreated,
}: {
  readonly hosts: ReadonlyArray<EnvironmentPresentation>;
  readonly pending: boolean;
  readonly onPendingChange: (pending: boolean) => void;
  readonly onCreated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const machineLabelId = useId();
  const [selectedHost, setSelectedHost] = useState<EnvironmentId | null>(null);
  const [failedHost, setFailedHost] = useState<EnvironmentId | null>(null);
  const host = selectDesktopContainerHost(hosts, selectedHost);
  const availability = useEnvironmentQuery(
    host
      ? managedDesktopEnvironment.availability({ environmentId: host.environmentId, input: {} })
      : null,
    messages,
  );
  const create = useAtomCommand(managedDesktopEnvironment.create);
  const reason = availability.data?.reason;
  const canCreate =
    availability.isSuccess && !availability.isPending && availability.data?.available === true;
  async function createDesktop() {
    if (!host || !canCreate || pending) return;
    const { environmentId } = host;
    onPendingChange(true);
    setFailedHost(null);
    const result = await create({ environmentId, input: {} });
    onPendingChange(false);
    if (result._tag === "Success") onCreated();
    else {
      setFailedHost(environmentId);
      availability.refresh();
    }
  }
  return (
    <div className="space-y-4">
      {hosts.length > 0 ? (
        <div className="space-y-1.5">
          <div id={machineLabelId} className="text-xs font-medium text-foreground">
            {gt("Machine")}
          </div>
          {hosts.length === 1 && host ? (
            <p className="text-sm">{host.label}</p>
          ) : (
            <Select
              value={host?.environmentId ?? null}
              disabled={pending}
              onValueChange={setSelectedHost}
            >
              <SelectTrigger aria-labelledby={machineLabelId}>
                <SelectValue placeholder={gt("Choose a machine")}>{host?.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {hosts.map(({ environmentId, label }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{gt("No Linux hosts are connected.")}</p>
      )}
      {host ? (
        <div aria-live="polite" className="text-sm text-muted-foreground">
          {availability.isPending
            ? gt("Loading prerequisites…")
            : (availability.error ??
              (reason && reason !== "ready"
                ? messages(desktopContainerUnavailable[reason])
                : null))}
        </div>
      ) : null}
      {host && failedHost === host.environmentId ? (
        <Alert variant="error">
          <AlertDescription>
            {gt(
              "Could not create the desktop container. Check Managed desktops on this host before trying again.",
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {host && !canCreate ? (
          <Button
            variant="outline"
            disabled={pending || availability.isPending}
            onClick={availability.refresh}
          >
            {gt("Refresh")}
          </Button>
        ) : null}
        <Button disabled={!host || !canCreate || pending} onClick={() => void createDesktop()}>
          {pending ? gt("Creating…") : gt("Create desktop")}
        </Button>
      </div>
    </div>
  );
}
