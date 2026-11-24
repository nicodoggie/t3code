import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { create } from "zustand";
import { desktopEnvironment } from "~/state/desktop";
import { useAtomCommand } from "~/state/use-atom-command";
import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";

const useDesktopViewer = create<{
  target: { environmentId: EnvironmentId; linkedId?: EnvironmentId } | null;
}>(() => ({ target: null }));
export function openEnvironmentDesktop(environmentId: EnvironmentId, linkedId?: EnvironmentId) {
  useDesktopViewer.setState({ target: { environmentId, ...(linkedId ? { linkedId } : {}) } });
}
export function EnvironmentDesktopDialog() {
  const target = useDesktopViewer((state) => state.target);
  const gt = useGT();
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) useDesktopViewer.setState({ target: null });
      }}
    >
      <DialogPopup size="wide">
        <DialogTitle>{gt("Desktop")}</DialogTitle>
        {target ? (
          <EnvironmentDesktop key={`${target.environmentId}:${target.linkedId}`} {...target} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
function EnvironmentDesktop({
  environmentId,
  linkedId,
}: {
  environmentId: EnvironmentId;
  linkedId?: EnvironmentId;
}) {
  const input = linkedId ? { environmentId: linkedId } : {};
  const state = useAtomValue(desktopEnvironment.state({ environmentId, input }));
  const canTake = useAtomValue(desktopEnvironment.takeControl.permissionAtom(environmentId));
  const canRelease = useAtomValue(desktopEnvironment.releaseControl.permissionAtom(environmentId));
  const take = useAtomCommand(desktopEnvironment.takeControl);
  const release = useAtomCommand(desktopEnvironment.releaseControl);
  const value = AsyncResult.isSuccess(state) ? state.value : null;
  return (
    <div className="flex h-[70dvh] min-h-0 flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        <T>Human control pauses desktop automation. Releasing control keeps your desktop edits.</T>
      </p>
      {value?.available ? (
        <>
          <div className="flex gap-2">
            <Button disabled={!canTake} onClick={() => void take({ environmentId, input })}>
              <T>Take control</T>
            </Button>
            <Button
              variant="outline"
              disabled={!canRelease || !value.control.canOperate}
              onClick={() => void release({ environmentId, input })}
            >
              <T>Release control</T>
            </Button>
          </div>
          <ServerBrowserSurface
            environmentId={environmentId}
            desktopTarget={{ surface: "desktop", ...(linkedId ? { environmentId: linkedId } : {}) }}
            interactive={canTake}
            visible
            followSize={false}
            className="min-h-0 flex-1"
          />
        </>
      ) : (
        <p role="status">
          {AsyncResult.isFailure(state) ? (
            <T>Desktop unavailable. Check your connection and access.</T>
          ) : value ? (
            <T>This environment has no desktop available.</T>
          ) : (
            <T>Connecting...</T>
          )}
        </p>
      )}
    </div>
  );
}
