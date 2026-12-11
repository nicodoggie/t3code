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
  const relays = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.desktopRelay &&
      offersLinkedEnvironments(environment.serverConfig),
  );
  const allowed = useEnvironmentsWithScope(relays, AuthAccessWriteScope);
  const hosts = relays.filter((host) => allowed.has(host.environmentId));
  const desktops = useAtomValue(
    managedDesktopEnvironment.linkedDesktops(
      hosts.filter(isDesktopContainerHost).map((host) => host.environmentId),
      hosts.map((host) => host.environmentId),
    ),
  );
  if (desktops.length === 0) return null;
  const showVia = new Set(desktops.map((desktop) => desktop.environmentId)).size > 1;

  return (
    <View className="my-2">
      <ListSection title={gt`Linked Desktops`}>
        {desktops.map(({ environmentId, linkedId, label, canOpen }) => {
          const name = label || gt`Linked desktop ${{ id: linkedId.slice(0, 8) }}`;
          const hostLabel = hosts.find((host) => host.environmentId === environmentId)?.label;
          const via =
            hostLabel && showVia ? gt`${{ desktop: name }} via ${{ host: hostLabel }}` : name;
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
