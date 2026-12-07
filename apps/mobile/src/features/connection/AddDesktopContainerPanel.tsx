import { selectDesktopContainerHost } from "@t3tools/client-runtime/state/managedDesktop";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import type { ManagedDesktopConfiguration } from "@t3tools/contracts";
import { ManagedDesktopForm } from "../settings/ManagedDesktopForm";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import type { EnvironmentPresentation } from "../../state/environments";
import { managedDesktopEnvironment } from "../../state/managedDesktop";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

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
  const [selectedHost, setSelectedHost] = useState<EnvironmentId | null>(null);
  const [failedHost, setFailedHost] = useState<EnvironmentId | null>(null);
  const host = selectDesktopContainerHost(hosts, selectedHost);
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
    else setFailedHost(environmentId);
  }
  return (
    <View className="gap-4">
      <AppText className="text-sm text-foreground-muted">
        {gt("Create a desktop container on a Linux host. T3 Code links it automatically.")}
      </AppText>
      {hosts.length > 0 ? (
        <SettingsSection title={gt("Machine")}>
          {hosts.map(({ environmentId, label }, index) => (
            <ListChoiceRow
              key={environmentId}
              label={label}
              selected={environmentId === host?.environmentId}
              separated={index > 0}
              disabled={pending}
              onPress={() => setSelectedHost(environmentId)}
            />
          ))}
        </SettingsSection>
      ) : (
        <AppText className="text-sm text-foreground-muted">
          {gt("No Linux hosts are connected.")}
        </AppText>
      )}
      {host ? (
        <ManagedDesktopForm
          key={host.environmentId}
          environmentId={host.environmentId}
          hostLabel={host.label}
          pending={pending}
          onSubmit={(input) => void createDesktop(input)}
        />
      ) : null}
      {host && failedHost === host.environmentId ? (
        <AppText accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {gt(
            "Could not create the desktop container. Check Managed desktops on this host before trying again.",
          )}
        </AppText>
      ) : null}
    </View>
  );
}
