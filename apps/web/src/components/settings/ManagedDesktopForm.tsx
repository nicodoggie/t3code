import {
  DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
  type EnvironmentId,
  type ManagedDesktopConfiguration,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { desktopContainerUnavailable } from "@t3tools/client-runtime/state/managedDesktop";
import { requestConfirmDialog } from "~/confirmDialog";
import { managedDesktopEnvironment as desktops } from "~/state/managedDesktop";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { desktopConfiguration, desktopPermissionSummary } from "./ManagedDesktopForm.logic";

function HostPathPicker({
  environmentId,
  directoryOnly,
  onSelect,
  onClose,
}: {
  environmentId: EnvironmentId;
  directoryOnly: boolean;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const [directory, setDirectory] = useState<string>();
  const [path, setPath] = useState("");
  const result = useEnvironmentQuery(
    desktops.browse({ environmentId, input: directory ? { directory } : {} }),
    useMessages(),
  );
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="break-all text-sm">
        {gt`Host directory: ${{ directory: result.data?.directory ?? directory ?? "…" }}`}
      </p>
      <div className="flex gap-2">
        <Input
          aria-label={gt`Host directory path`}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <Button variant="outline" onClick={() => setDirectory(path)}>
          {gt`Go`}
        </Button>
        <Button variant="outline" onClick={onClose}>
          {gt`Close`}
        </Button>
      </div>
      <p role="status">{result.error ?? (result.isPending ? gt`Loading…` : null)}</p>
      {result.data ? (
        <>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={!result.data.parent}
              onClick={() => setDirectory(result.data!.parent!)}
            >
              {gt`Parent directory`}
            </Button>
            {directoryOnly ? (
              <Button onClick={() => onSelect(result.data!.directory)}>
                {gt`Select this directory`}
              </Button>
            ) : null}
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {result.data.entries
              .filter((entry) => !directoryOnly || entry.kind === "directory")
              .map((entry) => (
                <div key={entry.path}>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      entry.kind === "directory" ? setDirectory(entry.path) : onSelect(entry.path)
                    }
                  >
                    {entry.kind === "directory" ? gt`Folder: ${{ name: entry.name }}` : entry.name}
                  </Button>
                </div>
              ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function ManagedDesktopForm({
  environmentId,
  hostLabel,
  customAllowed,
  pending,
  initialConfiguration,
  initialName = "",
  editing = false,
  onSubmit,
}: {
  environmentId: EnvironmentId;
  hostLabel: string;
  customAllowed: boolean;
  pending: boolean;
  initialConfiguration?: ManagedDesktopConfiguration | undefined;
  initialName?: string;
  editing?: boolean;
  onSubmit: (input: {
    name?: string;
    configuration?: ManagedDesktopConfiguration;
  }) => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [name, setName] = useState(initialName);
  const [configuration, setConfiguration] = useState(
    initialConfiguration ?? DEFAULT_MANAGED_DESKTOP_CONFIGURATION,
  );
  const [mountKeys, setMountKeys] = useState(() =>
    (initialConfiguration?.mounts ?? []).map((_, index) => index),
  );
  const [deviceKeys, setDeviceKeys] = useState(() =>
    (initialConfiguration?.devices ?? []).map((_, index) => index),
  );
  const [portKeys, setPortKeys] = useState(() =>
    (initialConfiguration?.ports ?? []).map((_, index) => index),
  );
  const [nextKey, setNextKey] = useState(
    Math.max(
      initialConfiguration?.mounts.length ?? 0,
      initialConfiguration?.devices.length ?? 0,
      initialConfiguration?.ports?.length ?? 0,
    ),
  );
  const [groups, setGroups] = useState((initialConfiguration?.groups ?? []).join(", "));
  const [customized, setCustomized] = useState(false);
  const [picker, setPicker] = useState<"dockerfile" | "context" | null>(null);
  const options = useEnvironmentQuery(
    customAllowed ? desktops.options({ environmentId, input: {} }) : null,
    messages,
  );
  const mayCustomize = customAllowed && options.isSuccess;
  const source = configuration.source;
  const availability = useEnvironmentQuery(
    desktops.availability({
      environmentId,
      input: source.kind === "default" ? {} : { customImage: true },
    }),
    messages,
  );
  const value = desktopConfiguration(configuration, groups);
  const canSubmit =
    value !== null && availability.data?.available === true && (!customized || mayCustomize);
  function change(next: ManagedDesktopConfiguration) {
    setCustomized(true);
    setConfiguration(next);
  }
  async function submit() {
    if (!canSubmit || pending) return;
    const selected = customized ? value : undefined;
    if (editing || selected) {
      const message = editing
        ? gt`Recreate this desktop on ${{ host: hostLabel }}? Running processes will be interrupted and unsaved GUI changes lost. Home data is retained. Requested configuration:\n${{ configuration: desktopPermissionSummary(value) }}`
        : gt`Create a desktop on ${{ host: hostLabel }} with this image and host access? Only approve paths and permissions you trust.\n${{ configuration: desktopPermissionSummary(value) }}`;
      if (!(await requestConfirmDialog(message, { variant: editing ? "destructive" : "default" })))
        return;
    }
    await onSubmit({
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(selected ? { configuration: selected } : {}),
    });
  }
  return (
    <fieldset disabled={pending} className="min-w-0 space-y-4">
      <p className="text-sm">{gt`Selected host: ${{ host: hostLabel }}`}</p>
      {!editing ? (
        <label className="block space-y-1 text-sm">
          {gt`Desktop name (optional)`}
          <Input value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      {customAllowed ? (
        <p role="status" className="text-sm text-muted-foreground">
          {options.error ?? (options.isPending ? gt`Loading desktop options…` : null)}
        </p>
      ) : null}
      {mayCustomize ? (
        <>
          <div className="space-y-1">
            <p className="text-sm">{gt`Image source`}</p>
            <Select
              value={source.kind}
              onValueChange={(kind) => {
                if (kind === "default") change({ ...configuration, source: { kind } });
                if (kind === "local" || kind === "registry")
                  change({ ...configuration, source: { kind, reference: "" } });
                if (kind === "dockerfile")
                  change({ ...configuration, source: { kind, path: "", context: "" } });
              }}
            >
              <SelectTrigger aria-label={gt`Image source`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="default">{gt`Default image`}</SelectItem>
                <SelectItem value="local">{gt`Installed image`}</SelectItem>
                <SelectItem value="registry">{gt`Public registry reference`}</SelectItem>
                <SelectItem value="dockerfile">{gt`Host Dockerfile`}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
          {source.kind === "local" ? (
            <Select
              value={source.reference}
              onValueChange={(reference) => {
                if (reference) change({ ...configuration, source: { kind: "local", reference } });
              }}
            >
              <SelectTrigger aria-label={gt`Installed image`}>
                <SelectValue placeholder={gt`Choose an installed image`} />
              </SelectTrigger>
              <SelectPopup>
                {options.data?.localImages.map((reference) => (
                  <SelectItem key={reference} value={reference}>
                    {reference}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {source.kind === "registry" ? (
            <label className="block space-y-1 text-sm">
              {gt`Public image reference`}
              <Input
                value={source.reference}
                onChange={(event) =>
                  change({ ...configuration, source: { ...source, reference: event.target.value } })
                }
              />
            </label>
          ) : null}
          {source.kind === "dockerfile" ? (
            <div className="space-y-2">
              <label className="block space-y-1 text-sm">
                {gt`Dockerfile on selected host`}
                <Input
                  value={source.path}
                  onChange={(event) =>
                    change({ ...configuration, source: { ...source, path: event.target.value } })
                  }
                />
              </label>
              <Button variant="outline" onClick={() => setPicker("dockerfile")}>
                {gt`Browse Dockerfile`}
              </Button>
              <label className="block space-y-1 text-sm">
                {gt`Build context on selected host`}
                <Input
                  value={source.context}
                  onChange={(event) =>
                    change({ ...configuration, source: { ...source, context: event.target.value } })
                  }
                />
              </label>
              <p className="text-xs text-muted-foreground">
                {gt`Docker can read files within this context during the build. Select it explicitly.`}
              </p>
              <Button variant="outline" onClick={() => setPicker("context")}>
                {gt`Browse build context`}
              </Button>
              {picker ? (
                <HostPathPicker
                  environmentId={environmentId}
                  directoryOnly={picker === "context"}
                  onClose={() => setPicker(null)}
                  onSelect={(path) => {
                    change({
                      ...configuration,
                      source: { ...source, [picker === "context" ? "context" : "path"]: path },
                    });
                    setPicker(null);
                  }}
                />
              ) : null}
            </div>
          ) : null}
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm font-medium">
              {gt`Advanced host access`}
            </summary>
            <p className="text-xs text-muted-foreground">
              {gt`Paths belong to the selected host, not this browser. Devices are exact paths; no wildcard or privileged mode.`}
            </p>
            {configuration.mounts.map((mount, index) => (
              <div key={mountKeys[index]} className="space-y-2 rounded-lg border p-3">
                <Input
                  aria-label={gt`Host bind source`}
                  placeholder={gt`Absolute host source path`}
                  value={mount.source}
                  onChange={(event) =>
                    change({
                      ...configuration,
                      mounts: configuration.mounts.map((item, i) =>
                        i === index ? { ...item, source: event.target.value } : item,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={gt`Container bind target`}
                  placeholder={gt`Absolute container target path`}
                  value={mount.target}
                  onChange={(event) =>
                    change({
                      ...configuration,
                      mounts: configuration.mounts.map((item, i) =>
                        i === index ? { ...item, target: event.target.value } : item,
                      ),
                    })
                  }
                />
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={mount.readOnly}
                    onCheckedChange={(readOnly) =>
                      change({
                        ...configuration,
                        mounts: configuration.mounts.map((item, i) =>
                          i === index ? { ...item, readOnly } : item,
                        ),
                      })
                    }
                  />
                  {gt`Read-only`}
                </label>
                <Button
                  variant="outline"
                  onClick={() => {
                    setMountKeys(mountKeys.filter((_, i) => i !== index));
                    change({
                      ...configuration,
                      mounts: configuration.mounts.filter((_, i) => i !== index),
                    });
                  }}
                >
                  {gt`Remove bind mount`}
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              disabled={configuration.mounts.length >= 16}
              onClick={() => {
                setMountKeys([...mountKeys, nextKey]);
                setNextKey(nextKey + 1);
                change({
                  ...configuration,
                  mounts: [...configuration.mounts, { source: "", target: "", readOnly: true }],
                });
              }}
            >
              {gt`Add bind mount`}
            </Button>
            {configuration.devices.map((device, index) => (
              <div key={deviceKeys[index]} className="space-y-2 rounded-lg border p-3">
                <Input
                  aria-label={gt`Host device source`}
                  placeholder={gt`Exact host device path`}
                  value={device.source}
                  onChange={(event) =>
                    change({
                      ...configuration,
                      devices: configuration.devices.map((item, i) =>
                        i === index ? { ...item, source: event.target.value } : item,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={gt`Container device target`}
                  placeholder={gt`Exact container device path`}
                  value={device.target}
                  onChange={(event) =>
                    change({
                      ...configuration,
                      devices: configuration.devices.map((item, i) =>
                        i === index ? { ...item, target: event.target.value } : item,
                      ),
                    })
                  }
                />
                <div className="flex gap-4">
                  {(["r", "w", "m"] as const).map((permission) => (
                    <label key={permission} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={device.permissions.includes(permission)}
                        onCheckedChange={(checked) => {
                          const permissions = (["r", "w", "m"] as const)
                            .filter((p) =>
                              p === permission ? checked : device.permissions.includes(p),
                            )
                            .join("") as typeof device.permissions;
                          change({
                            ...configuration,
                            devices: configuration.devices.map((item, i) =>
                              i === index ? { ...item, permissions } : item,
                            ),
                          });
                        }}
                      />
                      {permission}
                    </label>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  {gt`r = read; w = write; m = create device nodes`}
                </p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setDeviceKeys(deviceKeys.filter((_, i) => i !== index));
                    change({
                      ...configuration,
                      devices: configuration.devices.filter((_, i) => i !== index),
                    });
                  }}
                >
                  {gt`Remove device`}
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              disabled={configuration.devices.length >= 16}
              onClick={() => {
                setDeviceKeys([...deviceKeys, nextKey]);
                setNextKey(nextKey + 1);
                change({
                  ...configuration,
                  devices: [...configuration.devices, { source: "", target: "", permissions: "r" }],
                });
              }}
            >
              {gt`Add device`}
            </Button>
            <label className="block space-y-1 text-sm">
              {gt`Supplementary numeric groups (comma separated)`}
              <Input
                value={groups}
                onChange={(event) => {
                  setCustomized(true);
                  setGroups(event.target.value);
                }}
              />
            </label>
            <p className="text-sm">{gt`Allowed capabilities`}</p>
            {options.data?.capabilities.map((capability) => (
              <label key={capability} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={configuration.capabilities.includes(capability)}
                  onCheckedChange={(checked) =>
                    change({
                      ...configuration,
                      capabilities: checked
                        ? [...configuration.capabilities, capability]
                        : configuration.capabilities.filter((item) => item !== capability),
                    })
                  }
                />
                {capability}
              </label>
            ))}
            <p className="text-sm">{gt`Published ports`}</p>
            <p className="text-xs text-muted-foreground">
              {gt`Forwards a host port into the desktop. Listening on all interfaces or a network address lets other devices reach it.`}
            </p>
            {(configuration.ports ?? []).map((port, index) => {
              const setPort = (next: Partial<typeof port>) =>
                change({
                  ...configuration,
                  ports: (configuration.ports ?? []).map((item, i) =>
                    i === index ? { ...item, ...next } : item,
                  ),
                });
              return (
                <div key={portKeys[index]} className="space-y-2 rounded-lg border p-3">
                  <Select
                    value={port.hostAddress}
                    onValueChange={(hostAddress) => {
                      if (hostAddress) setPort({ hostAddress });
                    }}
                  >
                    <SelectTrigger aria-label={gt`Listen on`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="127.0.0.1">{gt`This computer only (127.0.0.1)`}</SelectItem>
                      <SelectItem value="0.0.0.0">{gt`All interfaces (0.0.0.0)`}</SelectItem>
                      {options.data?.hostAddresses?.map((address) => (
                        <SelectItem key={address} value={address}>
                          {address}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <div className="flex gap-2">
                    <Input
                      aria-label={gt`Host port`}
                      placeholder={gt`Host port`}
                      inputMode="numeric"
                      value={port.hostPort || ""}
                      onChange={(event) => setPort({ hostPort: Number(event.target.value) })}
                    />
                    <Input
                      aria-label={gt`Container port`}
                      placeholder={gt`Container port`}
                      inputMode="numeric"
                      value={port.containerPort || ""}
                      onChange={(event) => setPort({ containerPort: Number(event.target.value) })}
                    />
                    <Select
                      value={port.protocol}
                      onValueChange={(protocol) => {
                        if (protocol === "tcp" || protocol === "udp") setPort({ protocol });
                      }}
                    >
                      <SelectTrigger aria-label={gt`Protocol`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="tcp">TCP</SelectItem>
                        <SelectItem value="udp">UDP</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setPortKeys(portKeys.filter((_, i) => i !== index));
                      change({
                        ...configuration,
                        ports: (configuration.ports ?? []).filter((_, i) => i !== index),
                      });
                    }}
                  >
                    {gt`Remove port`}
                  </Button>
                </div>
              );
            })}
            <Button
              variant="outline"
              disabled={(configuration.ports?.length ?? 0) >= 16}
              onClick={() => {
                setPortKeys([...portKeys, nextKey]);
                setNextKey(nextKey + 1);
                change({
                  ...configuration,
                  ports: [
                    ...(configuration.ports ?? []),
                    { hostAddress: "127.0.0.1", hostPort: 0, containerPort: 0, protocol: "tcp" },
                  ],
                });
              }}
            >
              {gt`Add port`}
            </Button>
            <p className="text-sm">{gt`Additional networks`}</p>
            <p className="text-xs text-muted-foreground">
              {gt`Joins existing Docker networks on the host. An ipvlan or macvlan network gives the desktop its own address on the local network; reach it there, not through published ports.`}
            </p>
            {options.data?.networks?.length ? (
              options.data.networks.map((network) => (
                <label key={network.name} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={configuration.networks?.includes(network.name) ?? false}
                    disabled={
                      !configuration.networks?.includes(network.name) &&
                      (configuration.networks?.length ?? 0) >= 4
                    }
                    onCheckedChange={(checked) =>
                      change({
                        ...configuration,
                        networks: checked
                          ? [...(configuration.networks ?? []), network.name]
                          : (configuration.networks ?? []).filter((item) => item !== network.name),
                      })
                    }
                  />
                  {gt`${{ network: network.name }} (${{ driver: network.driver }})`}
                </label>
              ))
            ) : (
              <p className="text-xs text-muted-foreground">
                {gt`No other Docker networks on this host.`}
              </p>
            )}
          </details>
        </>
      ) : null}
      {!value ? (
        <p role="alert" className="text-sm text-destructive">
          {gt`Complete all paths and ports, select device permissions, and enter numeric group IDs from 1 to 4294967294.`}
        </p>
      ) : null}
      <p role="status" className="text-sm text-muted-foreground">
        {availability.error ??
          (availability.isPending
            ? gt`Loading prerequisites…`
            : availability.data && availability.data.reason !== "ready"
              ? messages(desktopContainerUnavailable[availability.data.reason])
              : null)}
      </p>
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => {
            availability.refresh();
            options.refresh();
          }}
        >
          {gt`Refresh`}
        </Button>
        <Button
          disabled={pending || !canSubmit || (!editing && name.trim().length > 64)}
          onClick={() => void submit()}
        >
          {pending ? gt`Working…` : editing ? gt`Recreate desktop…` : gt`Create desktop`}
        </Button>
      </div>
    </fieldset>
  );
}
