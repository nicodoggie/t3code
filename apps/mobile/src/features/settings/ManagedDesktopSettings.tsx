import { useNavigation } from "@react-navigation/native";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { managedDesktopEnvironment as desktops } from "../../state/managedDesktop";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSection } from "./components/SettingsSection";
export function ManagedDesktopSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const refreshLinks = useAtomRefresh(peerLinkEnvironment.list({ environmentId, input: {} }));
  const navigation = useNavigation();
  const gt = useGT();
  const allowed = useAtomValue(desktops.create.permissionAtom(environmentId));
  const availability = useEnvironmentQuery(
    allowed ? desktops.availability({ environmentId, input: {} }) : null,
  );
  const canProvision = !availability.isPending && availability.data?.available === true;
  const resources = useEnvironmentQuery(
    allowed ? desktops.list({ environmentId, input: {} }) : null,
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
  function confirm(message: string, action: () => void) {
    Alert.alert(gt("Managed desktops"), message, [
      { text: gt("Cancel"), style: "cancel" },
      { text: gt("Confirm"), style: "destructive", onPress: action },
    ]);
  }
  if (!allowed) return null;
  return (
    <SettingsSection title={gt("Managed desktops")}>
      <AppText>
        {gt("Requires an enabled Linux Docker host and a locally prebuilt desktop image.")}
      </AppText>
      <AppText>
        {availability.data?.reason ?? availability.error ?? gt("Loading prerequisites…")}
      </AppText>
      <AppText>{error ?? resources.error}</AppText>
      <ListActionRow
        label={gt("Refresh")}
        disabled={pending}
        onPress={() => {
          resources.refresh();
          availability.refresh();
        }}
      />
      <ListActionRow
        label={gt("Create desktop")}
        disabled={pending || !canProvision}
        onPress={() => {
          void run(() => create({ environmentId, input: {} }));
        }}
      />
      {resources.data
        ?.filter((record) => record.state !== "deleted")
        .map((record) => (
          <View key={record.resourceId}>
            <AppText>{record.childEnvironmentId}</AppText>
            {record.state === "retained" ? (
              <AppText>
                {gt(
                  "Home data is retained. Start restores the desktop, or request removal to delete the data.",
                )}
              </AppText>
            ) : null}
            <ListActionRow
              label={gt("Open desktop")}
              disabled={pending || record.containerState !== "running"}
              onPress={() =>
                navigation.navigate("EnvironmentDesktop", {
                  environmentId,
                  linkedId: EnvironmentId.make(record.childEnvironmentId),
                })
              }
            />
            <AppText>
              {gt("Lifecycle: {state}; container: {container}; link: {link}", {
                state: record.state,
                container: record.containerState,
                link: record.linkStatus,
              })}
            </AppText>
            <ListActionRow
              label={gt("Start desktop")}
              disabled={
                pending ||
                !canProvision ||
                record.containerState === "running" ||
                record.state === "deleting"
              }
              onPress={() => {
                void run(() => start({ environmentId, input: { resourceId: record.resourceId } }));
              }}
            />
            <ListActionRow
              label={gt("Stop desktop")}
              disabled={pending || record.containerState !== "running"}
              onPress={() => {
                void run(() => stop({ environmentId, input: { resourceId: record.resourceId } }));
              }}
            />
            <ListActionRow
              label={gt("Update desktop")}
              disabled={pending || !canProvision}
              onPress={() => {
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
            />
            {record.pendingDelete ? (
              <>
                <ListActionRow
                  label={gt("Cancel removal")}
                  disabled={pending}
                  onPress={() => {
                    void run(() =>
                      cancelDelete({ environmentId, input: { resourceId: record.resourceId } }),
                    );
                  }}
                />
                <ListActionRow
                  label={gt("Remove and retain home data")}
                  disabled={pending}
                  onPress={() => {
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
                />
                <ListActionRow
                  label={gt("Remove and delete home data")}
                  disabled={pending}
                  onPress={() => {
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
                />
              </>
            ) : (
              <ListActionRow
                label={gt("Request removal")}
                disabled={pending}
                onPress={() => {
                  void run(() =>
                    requestDelete({ environmentId, input: { resourceId: record.resourceId } }),
                  );
                }}
              />
            )}
          </View>
        ))}
    </SettingsSection>
  );
}
