import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { isDesktopContainerHost } from "@t3tools/client-runtime/state/managedDesktop";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironments } from "../../state/environments";
import { managedDesktopEnvironment } from "../../state/managedDesktop";
import { useEnvironmentsWithScope } from "../../state/session";

export function SidebarDesktopContainers() {
  const gt = useGT();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const hosts = environments.filter(
    (environment) =>
      isDesktopContainerHost(environment) &&
      environment.serverConfig?.environment.capabilities.desktopRelay &&
      offersLinkedEnvironments(environment.serverConfig),
  );
  const allowed = useEnvironmentsWithScope(hosts, AuthAccessWriteScope);
  const containers = useAtomValue(
    managedDesktopEnvironment.linkedContainers(
      hosts.filter((host) => allowed.has(host.environmentId)).map((host) => host.environmentId),
    ),
  );
  if (containers.length === 0) return null;

  return (
    <View className="my-2">
      <ListSection title={gt("Linked Desktop Containers")}>
        {containers.map(({ environmentId, linkedId, label, canOpen }) => {
          const name = label || gt("Desktop Container {id}", { id: linkedId.slice(0, 8) });
          const hostLabel = hosts.find((host) => host.environmentId === environmentId)?.label;
          const via =
            hostLabel && hosts.length > 1
              ? gt("{desktop} via {host}", { desktop: name, host: hostLabel })
              : name;
          return (
            <ListActionRow
              key={JSON.stringify([environmentId, linkedId])}
              icon="desktopcomputer"
              label={via}
              disabled={!canOpen}
              onPress={() => navigation.navigate("EnvironmentDesktop", { environmentId, linkedId })}
            />
          );
        })}
      </ListSection>
    </View>
  );
}
