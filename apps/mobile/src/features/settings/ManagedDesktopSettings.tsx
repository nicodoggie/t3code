import { useNavigation } from "@react-navigation/native";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { isDesktopContainerHost } from "@t3tools/client-runtime/state/managedDesktop";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { managedDesktopEnvironment as desktops } from "../../state/managedDesktop";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSection } from "./components/SettingsSection";
import { ManagedDesktopForm, ManagedDesktopNameEditor } from "./ManagedDesktopForm";
import { useEnvironments } from "../../state/environments";
export function ManagedDesktopSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const refreshLinks = useAtomRefresh(peerLinkEnvironment.list({ environmentId, input: {} }));
  const navigation = useNavigation();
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
  );
  const canProvision = !availability.isPending && availability.data?.available === true;
  const hostLabel = host?.label ?? environmentId;
  const [form, setForm] = useState<string | null>(null);
  const rename = useAtomCommand(desktops.rename);
  const resources = useEnvironmentQuery(
    allowed && supported ? desktops.list({ environmentId, input: {} }) : null,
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
    }
    setPending(false);
    refreshLinks();
    resources.refresh();
    availability.refresh();
  }
  function confirm(message: string, action: () => void) {
    Alert.alert(gt("Managed desktops"), message, [
      { text: gt("Cancel"), style: "cancel" },
      { text: gt("Confirm"), style: "destructive", onPress: action },
    ]);
  }
  if (!allowed || (!enabled && !resources.data?.some((record) => record.state !== "deleted"))) {
    return null;
  }
  return (
    <SettingsSection title={gt("Managed desktops")}>
      {enabled ? (
        <>
          <AppText>
            {gt(
              "Create or edit a named desktop on this Linux Docker host. Custom images must support T3 Code desktops.",
            )}
          </AppText>
          <AppText>
            {availability.data?.reason ?? availability.error ?? gt("Loading prerequisites…")}
          </AppText>
        </>
      ) : null}
      <AppText>{error ?? resources.error}</AppText>
      <ListActionRow
        label={gt("Refresh")}
        disabled={pending}
        onPress={() => {
          resources.refresh();
          availability.refresh();
        }}
      />
      {enabled ? (
        <ListActionRow
          label={gt("Create desktop")}
          disabled={pending || !canProvision}
          onPress={() => setForm("create")}
        />
      ) : null}
      {enabled && form === "create" ? (
        <ManagedDesktopForm
          key={`${environmentId}:create`}
          environmentId={environmentId}
          hostLabel={hostLabel}
          pending={pending}
          onCancel={() => setForm(null)}
          onSubmit={(input) =>
            void run(async () => {
              const result = await create({ environmentId, input });
              if (result._tag === "Success") setForm(null);
              return result;
            })
          }
        />
      ) : null}
      {resources.data
        ?.filter((record) => record.state !== "deleted")
        .map((record) => (
          <View key={record.resourceId}>
            <AppText>{record.name ?? record.childEnvironmentId}</AppText>
            {enabled ? (
              <ManagedDesktopNameEditor
                key={`${record.resourceId}:${record.name ?? ""}`}
                initialName={record.name ?? ""}
                pending={pending}
                onRename={(name) =>
                  void run(() =>
                    rename({ environmentId, input: { resourceId: record.resourceId, name } }),
                  )
                }
              />
            ) : null}
            {enabled && record.state === "retained" ? (
              <AppText>
                {gt(
                  "Home data is retained. Start restores the desktop, or request removal to delete the data.",
                )}
              </AppText>
            ) : null}
            {enabled ? (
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
            ) : null}
            <AppText>
              {gt("Lifecycle: {state}; container: {container}; link: {link}", {
                state: record.state,
                container: record.containerState,
                link: record.linkStatus,
              })}
            </AppText>
            {enabled ? (
              <ListActionRow
                label={gt("Start desktop")}
                disabled={
                  pending ||
                  !canProvision ||
                  record.containerState === "running" ||
                  record.state === "deleting"
                }
                onPress={() => {
                  void run(() =>
                    start({ environmentId, input: { resourceId: record.resourceId } }),
                  );
                }}
              />
            ) : null}
            <ListActionRow
              label={gt("Stop desktop")}
              disabled={pending || record.containerState !== "running"}
              onPress={() => {
                void run(() => stop({ environmentId, input: { resourceId: record.resourceId } }));
              }}
            />
            {enabled ? (
              <ListActionRow
                label={gt("Edit and recreate desktop")}
                disabled={pending || record.state === "deleting"}
                onPress={() => setForm(record.resourceId)}
              />
            ) : null}
            {enabled && form === record.resourceId ? (
              <ManagedDesktopForm
                key={record.resourceId}
                environmentId={environmentId}
                hostLabel={hostLabel}
                initialConfiguration={record.configuration}
                editing
                pending={pending}
                onCancel={() => setForm(null)}
                onSubmit={(input) =>
                  void run(async () => {
                    const result = await update({
                      environmentId,
                      input: {
                        resourceId: record.resourceId,
                        ...(input.configuration ? { configuration: input.configuration } : {}),
                      },
                    });
                    if (result._tag === "Success") setForm(null);
                    return result;
                  })
                }
              />
            ) : null}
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
