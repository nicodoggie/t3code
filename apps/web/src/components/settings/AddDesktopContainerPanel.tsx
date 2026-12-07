import { selectDesktopContainerHost } from "@t3tools/client-runtime/state/managedDesktop";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ManagedDesktopConfiguration,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import type { EnvironmentPresentation } from "~/state/environments";
import { managedDesktopEnvironment } from "~/state/managedDesktop";
import { useEnvironmentScope } from "~/state/session";
import { ManagedDesktopForm } from "./ManagedDesktopForm";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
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
  const machineLabelId = useId();
  const [selectedHost, setSelectedHost] = useState<EnvironmentId | null>(null);
  const [failedHost, setFailedHost] = useState<EnvironmentId | null>(null);
  const host = selectDesktopContainerHost(hosts, selectedHost);
  const customAllowed = useEnvironmentScope(host?.environmentId ?? null, AuthTerminalOperateScope);
  const create = useAtomCommand(managedDesktopEnvironment.create);
  async function createDesktop(input: {
    name?: string;
    configuration?: ManagedDesktopConfiguration;
  }) {
    if (!host || pending) return;
    const { environmentId } = host;
    onPendingChange(true);
    setFailedHost(null);
    const result = await create({ environmentId, input });
    onPendingChange(false);
    if (result._tag === "Success") onCreated();
    else {
      setFailedHost(environmentId);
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
        <ManagedDesktopForm
          key={host.environmentId}
          environmentId={host.environmentId}
          hostLabel={host.label}
          customAllowed={customAllowed}
          pending={pending}
          onSubmit={createDesktop}
        />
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
    </div>
  );
}
