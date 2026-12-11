import {
  AuthTerminalOperateScope,
  DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
  type EnvironmentId,
  type ManagedDesktopConfiguration,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert, View } from "react-native";
import { desktopContainerUnavailable } from "@t3tools/client-runtime/state/managedDesktop";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { managedDesktopEnvironment as desktops } from "../../state/managedDesktop";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { parseDesktopGroups, toggleDevicePermission } from "./managedDesktopForm.logic";
import { SettingsSection } from "./components/SettingsSection";

function Field({
  label,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  return (
    <View className="gap-1">
      <AppText>{label}</AppText>
      <AppTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        editable={!disabled}
        autoCapitalize="none"
        autoCorrect={false}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
      />
    </View>
  );
}

function HostPathPicker({
  environmentId,
  hostLabel,
  directoryOnly,
  onSelect,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string;
  readonly directoryOnly: boolean;
  readonly onSelect: (path: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [directory, setDirectory] = useState<string>();
  const [path, setPath] = useState("");
  const query = useEnvironmentQuery(
    desktops.browse({ environmentId, input: directory ? { directory } : {} }),
  );
  return (
    <SettingsSection title={gt`Files on ${{ host: hostLabel }}`}>
      <Field
        label={gt`Host directory`}
        value={path}
        onChange={setPath}
        disabled={query.isPending}
      />
      <Button
        label={gt`Go to directory`}
        disabled={!path.trim() || query.isPending}
        onPress={() => setDirectory(path.trim())}
      />
      <AppText selectable>{query.data?.directory}</AppText>
      <AppText>{query.error ?? (query.isPending ? gt`Loading…` : null)}</AppText>
      {query.error ? <Button label={gt`Retry`} onPress={query.refresh} /> : null}
      {query.data?.parent ? (
        <ListActionRow
          label={gt`Parent directory`}
          onPress={() => setDirectory(query.data!.parent!)}
        />
      ) : null}
      {directoryOnly && query.data ? (
        <Button label={gt`Select this directory`} onPress={() => onSelect(query.data!.directory)} />
      ) : null}
      {query.data?.entries
        .filter((entry) => !directoryOnly || entry.kind === "directory")
        .map((entry) => (
          <ListActionRow
            key={entry.path}
            label={entry.name}
            description={entry.kind === "directory" ? gt`Directory` : gt`File`}
            onPress={() =>
              entry.kind === "directory" ? setDirectory(entry.path) : onSelect(entry.path)
            }
          />
        ))}
      <Button label={gt`Close file picker`} tone="text" onPress={onClose} />
    </SettingsSection>
  );
}

export function ManagedDesktopForm({
  environmentId,
  hostLabel,
  initialName = "",
  initialConfiguration,
  editing = false,
  pending,
  onSubmit,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string;
  readonly initialName?: string;
  readonly initialConfiguration?: ManagedDesktopConfiguration;
  readonly editing?: boolean;
  readonly pending: boolean;
  readonly onSubmit: (input: {
    name?: string;
    configuration?: ManagedDesktopConfiguration;
  }) => void;
  readonly onCancel?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const processAllowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const options = useEnvironmentQuery(
    processAllowed ? desktops.options({ environmentId, input: {} }) : null,
  );
  const customAllowed = processAllowed && options.isSuccess;
  const [name, setName] = useState(initialName);
  const [configuration, setConfiguration] = useState(
    initialConfiguration ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
  );
  const [mountKeys, setMountKeys] = useState(() => configuration.mounts.map((_, index) => index));
  const [deviceKeys, setDeviceKeys] = useState(() =>
    configuration.devices.map((_, index) => index),
  );
  const [portKeys, setPortKeys] = useState(() =>
    (configuration.ports ?? []).map((_, index) => index),
  );
  const nextRowKey = useRef(
    Math.max(
      configuration.mounts.length,
      configuration.devices.length,
      configuration.ports?.length ?? 0,
    ),
  );
  const ports = configuration.ports ?? [];
  const networks = configuration.networks ?? [];
  const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;
  const [groups, setGroups] = useState(configuration.groups.join(", "));
  const [advanced, setAdvanced] = useState(false);
  const [picker, setPicker] = useState<{
    directoryOnly: boolean;
    select: (path: string) => void;
  } | null>(null);
  const effectiveConfiguration = customAllowed ? configuration : undefined;
  const availability = useEnvironmentQuery(
    desktops.availability({
      environmentId,
      input:
        (customAllowed || editing) && configuration.source.kind !== "default"
          ? { customImage: true }
          : {},
    }),
  );
  const parsedGroups = parseDesktopGroups(groups);
  const source = configuration.source;
  const valid =
    parsedGroups !== null &&
    (source.kind === "default" ||
      (source.kind === "dockerfile"
        ? !!source.path.trim() && !!source.context.trim()
        : !!source.reference.trim())) &&
    configuration.mounts.every((mount) => mount.source.trim() && mount.target.trim()) &&
    configuration.devices.every((device) => device.source.trim() && device.target.trim()) &&
    ports.every((port) => validPort(port.hostPort) && validPort(port.containerPort));
  function submit() {
    if (pending || !availability.data?.available || (customAllowed && !valid)) return;
    const selected = effectiveConfiguration
      ? { ...effectiveConfiguration, groups: parsedGroups ?? [] }
      : undefined;
    const input = {
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(selected ? { configuration: selected } : {}),
    };
    const custom =
      selected &&
      (selected.source.kind !== "default" ||
        selected.mounts.length > 0 ||
        selected.devices.length > 0 ||
        selected.groups.length > 0 ||
        selected.capabilities.length > 0 ||
        (selected.ports?.length ?? 0) > 0 ||
        (selected.networks?.length ?? 0) > 0);
    if (editing || custom) {
      const warning = editing
        ? gt`Recreating interrupts running processes and loses unsaved GUI changes. The desktop ID and home data are retained.`
        : gt`Only grant host access you trust. These paths and permissions belong to the selected host, not your phone.`;
      Alert.alert(
        editing ? gt`Recreate desktop?` : gt`Confirm host access`,
        gt`Host: ${{ host: hostLabel }}\n${{ warning }}\nRequested configuration:\n${{
          configuration: JSON.stringify(
            selected ?? initialConfiguration ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
            null,
            2,
          ),
        }}`,
        [
          { text: gt`Cancel`, style: "cancel" },
          {
            text: editing ? gt`Recreate desktop` : gt`Create desktop`,
            style: "destructive",
            onPress: () => onSubmit(input),
          },
        ],
      );
    } else onSubmit(input);
  }
  if (picker && !pending) {
    return (
      <HostPathPicker
        environmentId={environmentId}
        hostLabel={hostLabel}
        directoryOnly={picker.directoryOnly}
        onClose={() => setPicker(null)}
        onSelect={(path) => {
          picker.select(path);
          setPicker(null);
        }}
      />
    );
  }
  return (
    <View className="gap-4">
      <AppText>{gt`Owning host: ${{ host: hostLabel }}`}</AppText>
      {!editing ? (
        <Field label={gt`Desktop name`} value={name} onChange={setName} disabled={pending} />
      ) : null}
      {customAllowed ? (
        <>
          <SettingsSection title={gt`Desktop image`}>
            <ListChoiceRow
              label={gt`Compatible default`}
              selected={source.kind === "default"}
              disabled={pending}
              onPress={() => setConfiguration({ ...configuration, source: { kind: "default" } })}
            />
            <ListChoiceRow
              label={gt`Installed image on host`}
              selected={source.kind === "local"}
              disabled={pending}
              onPress={() =>
                setConfiguration({ ...configuration, source: { kind: "local", reference: "" } })
              }
            />
            <ListChoiceRow
              label={gt`Public registry image`}
              selected={source.kind === "registry"}
              disabled={pending}
              onPress={() =>
                setConfiguration({ ...configuration, source: { kind: "registry", reference: "" } })
              }
            />
            <ListChoiceRow
              label={gt`Dockerfile on host`}
              selected={source.kind === "dockerfile"}
              disabled={pending}
              onPress={() =>
                setConfiguration({
                  ...configuration,
                  source: { kind: "dockerfile", path: "", context: "" },
                })
              }
            />
          </SettingsSection>
          {source.kind === "local" ? (
            <SettingsSection title={gt`Installed images`}>
              {options.data?.localImages.map((reference) => (
                <ListChoiceRow
                  key={reference}
                  label={reference}
                  selected={source.reference === reference}
                  disabled={pending}
                  onPress={() =>
                    setConfiguration({ ...configuration, source: { kind: "local", reference } })
                  }
                />
              ))}
              {!options.data?.localImages.length ? (
                <AppText>{gt`No compatible installed images.`}</AppText>
              ) : null}
              <Button label={gt`Refresh images`} disabled={pending} onPress={options.refresh} />
            </SettingsSection>
          ) : null}
          {source.kind === "registry" ? (
            <Field
              label={gt`Public image reference (tag or digest)`}
              value={source.reference}
              disabled={pending}
              onChange={(reference) =>
                setConfiguration({ ...configuration, source: { kind: "registry", reference } })
              }
            />
          ) : null}
          {source.kind === "dockerfile" ? (
            <>
              <Field
                label={gt`Host Dockerfile path`}
                value={source.path}
                disabled={pending}
                onChange={(path) =>
                  setConfiguration({ ...configuration, source: { ...source, path } })
                }
              />
              <Button
                label={gt`Choose Dockerfile on host`}
                disabled={pending}
                onPress={() =>
                  setPicker({
                    directoryOnly: false,
                    select: (path) =>
                      setConfiguration({ ...configuration, source: { ...source, path } }),
                  })
                }
              />
              <Field
                label={gt`Build context on host`}
                value={source.context}
                disabled={pending}
                onChange={(context) =>
                  setConfiguration({ ...configuration, source: { ...source, context } })
                }
              />
              <Button
                label={gt`Choose build context on host`}
                disabled={pending}
                onPress={() =>
                  setPicker({
                    directoryOnly: true,
                    select: (context) =>
                      setConfiguration({ ...configuration, source: { ...source, context } }),
                  })
                }
              />
            </>
          ) : null}
          <Button
            label={advanced ? gt`Hide advanced host access` : gt`Advanced host access`}
            disabled={pending}
            tone="text"
            onPress={() => setAdvanced(!advanced)}
          />
          {advanced ? (
            <View className="gap-3">
              <AppText>
                {gt`Grant exact paths only. Device permissions do not grant groups or capabilities.`}
              </AppText>
              {configuration.mounts.map((mount, index) => (
                <View key={mountKeys[index]} className="gap-2">
                  <Field
                    label={gt`Bind source on host`}
                    value={mount.source}
                    disabled={pending}
                    onChange={(source) =>
                      setConfiguration({
                        ...configuration,
                        mounts: configuration.mounts.map((value, i) =>
                          i === index ? { ...value, source } : value,
                        ),
                      })
                    }
                  />
                  <Button
                    label={gt`Choose bind source on host`}
                    disabled={pending}
                    onPress={() =>
                      setPicker({
                        directoryOnly: true,
                        select: (source) =>
                          setConfiguration({
                            ...configuration,
                            mounts: configuration.mounts.map((value, i) =>
                              i === index ? { ...value, source } : value,
                            ),
                          }),
                      })
                    }
                  />
                  <Field
                    label={gt`Bind target in desktop`}
                    value={mount.target}
                    disabled={pending}
                    onChange={(target) =>
                      setConfiguration({
                        ...configuration,
                        mounts: configuration.mounts.map((value, i) =>
                          i === index ? { ...value, target } : value,
                        ),
                      })
                    }
                  />
                  <ListToggleRow
                    label={gt`Read-only bind mount`}
                    value={mount.readOnly}
                    disabled={pending}
                    onValueChange={(readOnly) =>
                      setConfiguration({
                        ...configuration,
                        mounts: configuration.mounts.map((value, i) =>
                          i === index ? { ...value, readOnly } : value,
                        ),
                      })
                    }
                  />
                  <Button
                    label={gt`Remove bind mount`}
                    disabled={pending}
                    tone="text"
                    onPress={() => {
                      setMountKeys(mountKeys.filter((_, i) => i !== index));
                      setConfiguration({
                        ...configuration,
                        mounts: configuration.mounts.filter((_, i) => i !== index),
                      });
                    }}
                  />
                </View>
              ))}
              <Button
                label={gt`Add bind mount`}
                disabled={pending || configuration.mounts.length >= 16}
                onPress={() => {
                  setMountKeys([...mountKeys, nextRowKey.current++]);
                  setConfiguration({
                    ...configuration,
                    mounts: [...configuration.mounts, { source: "", target: "", readOnly: true }],
                  });
                }}
              />
              {configuration.devices.map((device, index) => (
                <View key={deviceKeys[index]} className="gap-2">
                  <Field
                    label={gt`Exact host device path`}
                    value={device.source}
                    disabled={pending}
                    onChange={(source) =>
                      setConfiguration({
                        ...configuration,
                        devices: configuration.devices.map((value, i) =>
                          i === index ? { ...value, source } : value,
                        ),
                      })
                    }
                  />
                  <Field
                    label={gt`Device target in desktop`}
                    value={device.target}
                    disabled={pending}
                    onChange={(target) =>
                      setConfiguration({
                        ...configuration,
                        devices: configuration.devices.map((value, i) =>
                          i === index ? { ...value, target } : value,
                        ),
                      })
                    }
                  />
                  {(["r", "w", "m"] as const).map((permission) => (
                    <ListToggleRow
                      key={permission}
                      label={
                        permission === "r"
                          ? gt`Read device (r)`
                          : permission === "w"
                            ? gt`Write device (w)`
                            : gt`Create device nodes (m)`
                      }
                      value={device.permissions.includes(permission)}
                      disabled={pending || device.permissions === permission}
                      onValueChange={() =>
                        setConfiguration({
                          ...configuration,
                          devices: configuration.devices.map((value, i) =>
                            i === index
                              ? {
                                  ...value,
                                  permissions: toggleDevicePermission(
                                    value.permissions,
                                    permission,
                                  ),
                                }
                              : value,
                          ),
                        })
                      }
                    />
                  ))}
                  <Button
                    label={gt`Remove device`}
                    tone="text"
                    disabled={pending}
                    onPress={() => {
                      setDeviceKeys(deviceKeys.filter((_, i) => i !== index));
                      setConfiguration({
                        ...configuration,
                        devices: configuration.devices.filter((_, i) => i !== index),
                      });
                    }}
                  />
                </View>
              ))}
              <Button
                label={gt`Add device mapping`}
                disabled={pending || configuration.devices.length >= 16}
                onPress={() => {
                  setDeviceKeys([...deviceKeys, nextRowKey.current++]);
                  setConfiguration({
                    ...configuration,
                    devices: [
                      ...configuration.devices,
                      { source: "", target: "", permissions: "r" },
                    ],
                  });
                }}
              />
              <Field
                label={gt`Supplementary numeric groups (comma separated)`}
                value={groups}
                disabled={pending}
                onChange={setGroups}
              />
              {parsedGroups === null ? (
                <AppText className="text-danger-foreground">
                  {gt`Enter up to 16 numeric group IDs from 1 to 4294967294.`}
                </AppText>
              ) : null}
              <SettingsSection title={gt`Allowed capabilities`}>
                {options.data?.capabilities.map((capability) => (
                  <ListToggleRow
                    key={capability}
                    label={capability}
                    value={configuration.capabilities.includes(capability)}
                    disabled={
                      pending ||
                      (!configuration.capabilities.includes(capability) &&
                        configuration.capabilities.length >= 16)
                    }
                    onValueChange={(enabled) =>
                      setConfiguration({
                        ...configuration,
                        capabilities: enabled
                          ? [...configuration.capabilities, capability]
                          : configuration.capabilities.filter((value) => value !== capability),
                      })
                    }
                  />
                ))}
              </SettingsSection>
              <SettingsSection title={gt`Published ports`}>
                <AppText>
                  {gt`Forwards a host port into the desktop. Listening on all interfaces or a network address lets other devices reach it.`}
                </AppText>
                {ports.map((port, index) => {
                  const setPort = (next: Partial<typeof port>) =>
                    setConfiguration({
                      ...configuration,
                      ports: ports.map((value, i) => (i === index ? { ...value, ...next } : value)),
                    });
                  return (
                    <View key={portKeys[index]} className="gap-2">
                      {[
                        { value: "127.0.0.1", label: gt`This computer only (127.0.0.1)` },
                        { value: "0.0.0.0", label: gt`All interfaces (0.0.0.0)` },
                        ...(options.data?.hostAddresses ?? []).map((value) => ({
                          value,
                          label: value,
                        })),
                      ].map((address) => (
                        <ListChoiceRow
                          key={address.value}
                          label={address.label}
                          selected={port.hostAddress === address.value}
                          disabled={pending}
                          onPress={() => setPort({ hostAddress: address.value })}
                        />
                      ))}
                      <Field
                        label={gt`Host port`}
                        value={port.hostPort ? String(port.hostPort) : ""}
                        disabled={pending}
                        onChange={(value) => setPort({ hostPort: Number(value) })}
                      />
                      <Field
                        label={gt`Container port`}
                        value={port.containerPort ? String(port.containerPort) : ""}
                        disabled={pending}
                        onChange={(value) => setPort({ containerPort: Number(value) })}
                      />
                      <ListToggleRow
                        label={gt`UDP instead of TCP`}
                        value={port.protocol === "udp"}
                        disabled={pending}
                        onValueChange={(udp) => setPort({ protocol: udp ? "udp" : "tcp" })}
                      />
                      <Button
                        label={gt`Remove port`}
                        tone="text"
                        disabled={pending}
                        onPress={() => {
                          setPortKeys(portKeys.filter((_, i) => i !== index));
                          setConfiguration({
                            ...configuration,
                            ports: ports.filter((_, i) => i !== index),
                          });
                        }}
                      />
                    </View>
                  );
                })}
                <Button
                  label={gt`Add port`}
                  disabled={pending || ports.length >= 16}
                  onPress={() => {
                    setPortKeys([...portKeys, nextRowKey.current++]);
                    setConfiguration({
                      ...configuration,
                      ports: [
                        ...ports,
                        {
                          hostAddress: "127.0.0.1",
                          hostPort: 0,
                          containerPort: 0,
                          protocol: "tcp",
                        },
                      ],
                    });
                  }}
                />
              </SettingsSection>
              <SettingsSection title={gt`Additional networks`}>
                <AppText>
                  {gt`Joins existing Docker networks on the host. An ipvlan or macvlan network gives the desktop its own address on the local network; reach it there, not through published ports.`}
                </AppText>
                {options.data?.networks?.map((network) => (
                  <ListToggleRow
                    key={network.name}
                    label={gt`${{ network: network.name }} (${{ driver: network.driver }})`}
                    value={networks.includes(network.name)}
                    disabled={pending || (!networks.includes(network.name) && networks.length >= 4)}
                    onValueChange={(enabled) =>
                      setConfiguration({
                        ...configuration,
                        networks: enabled
                          ? [...networks, network.name]
                          : networks.filter((value) => value !== network.name),
                      })
                    }
                  />
                ))}
                {!options.data?.networks?.length ? (
                  <AppText>{gt`No other Docker networks on this host.`}</AppText>
                ) : null}
              </SettingsSection>
            </View>
          ) : null}
        </>
      ) : (
        <AppText>
          {options.isPending
            ? gt`Loading host options…`
            : gt`Custom configuration requires owner and process permissions. The default desktop is still available.`}
        </AppText>
      )}
      <AppText>
        {availability.error ??
          (availability.data?.reason && availability.data.reason !== "ready"
            ? messages(desktopContainerUnavailable[availability.data.reason])
            : null)}
      </AppText>
      {!availability.data?.available ? (
        <Button
          label={gt`Refresh prerequisites`}
          disabled={pending || availability.isPending}
          onPress={availability.refresh}
        />
      ) : null}
      <Button
        label={editing ? gt`Apply and recreate desktop` : gt`Create desktop`}
        tone="primary"
        loading={pending}
        disabled={
          pending ||
          !availability.data?.available ||
          availability.isPending ||
          (customAllowed && !valid) ||
          name.trim().length > 64
        }
        onPress={submit}
      />
      {onCancel ? (
        <Button label={gt`Cancel`} tone="text" disabled={pending} onPress={onCancel} />
      ) : null}
    </View>
  );
}

export function ManagedDesktopNameEditor({
  initialName,
  pending,
  onRename,
}: {
  readonly initialName: string;
  readonly pending: boolean;
  readonly onRename: (name: string) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(initialName);
  return (
    <View className="gap-2">
      <Field label={gt`Desktop name`} value={name} disabled={pending} onChange={setName} />
      <Button
        label={gt`Rename without restarting`}
        disabled={pending || !name.trim() || name.trim().length > 64 || name.trim() === initialName}
        onPress={() => onRename(name.trim())}
      />
    </View>
  );
}
