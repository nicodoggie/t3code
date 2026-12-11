import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { desktopEnvironment } from "../../state/desktop";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { PreviewStreamWebView } from "./PreviewStreamWebView";

export function EnvironmentDesktopRouteScreen({
  route,
}: StaticScreenProps<{ environmentId: EnvironmentId; linkedId?: EnvironmentId }>) {
  const { environmentId, linkedId } = route.params;
  const input = linkedId ? { environmentId: linkedId } : {};
  const navigation = useNavigation();
  const gt = useGT();
  const { themeVariables } = useAppearancePreferences();
  const state = useAtomValue(desktopEnvironment.state({ environmentId, input }));
  const canTake = useAtomValue(desktopEnvironment.takeControl.permissionAtom(environmentId));
  const canRelease = useAtomValue(desktopEnvironment.releaseControl.permissionAtom(environmentId));
  const take = useAtomCommand(desktopEnvironment.takeControl);
  const release = useAtomCommand(desktopEnvironment.releaseControl);
  const view = AsyncResult.isSuccess(state) ? state.value : null;
  const value = view && !view.reconnecting ? view.state : null;
  return (
    <View className="flex-1 bg-background">
      <AppBar title={gt`Desktop`} onClose={() => navigation.goBack()} />
      <AppText className="px-4 py-2 text-sm text-foreground-muted">
        {gt`Human control pauses desktop automation. Releasing control keeps your desktop edits.`}
      </AppText>
      {value?.available ? (
        <>
          <View className="flex-row gap-2 px-4 py-2">
            <Button
              label={gt`Take control`}
              disabled={!canTake}
              onPress={() => void take({ environmentId, input })}
            />
            <Button
              label={gt`Release control`}
              disabled={!canRelease || !value.control.canOperate}
              onPress={() => void release({ environmentId, input })}
            />
          </View>
          <PreviewStreamWebView
            environmentId={environmentId}
            desktopTarget={{ surface: "desktop", ...(linkedId ? { environmentId: linkedId } : {}) }}
            externalControl
            interactive={canTake}
            background={themeVariables["--color-sheet-solid"]}
          />
        </>
      ) : (
        <AppText className="p-4">
          {AsyncResult.isFailure(state)
            ? gt`Desktop unavailable. Check your connection and access.`
            : view?.reconnecting
              ? gt`Reconnecting...`
              : value
                ? gt`This environment has no desktop available.`
                : gt`Connecting...`}
        </AppText>
      )}
    </View>
  );
}
