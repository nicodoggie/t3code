import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { PictureInPicture2 } from "lucide-react";
import type { ComponentProps } from "react";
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
        <DialogTitle>{gt`Desktop`}</DialogTitle>
        {target ? (
          <div className="flex h-[70dvh] min-h-0 flex-col">
            <EnvironmentDesktop key={`${target.environmentId}:${target.linkedId}`} {...target} />
          </div>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
/** While a linked desktop restarts, its old viewer stream is gone; remount the frame after. */
export function useDesktopReconnecting(environmentId: EnvironmentId, linkedId?: EnvironmentId) {
  const input = linkedId ? { environmentId: linkedId } : {};
  const state = useAtomValue(desktopEnvironment.state({ environmentId, input }));
  return AsyncResult.isSuccess(state) && state.value.reconnecting;
}
export function EnvironmentDesktopFrame({
  linkedId,
  ...props
}: Omit<ComponentProps<typeof ServerBrowserSurface>, "desktopTarget" | "followSize"> & {
  readonly linkedId?: EnvironmentId;
}) {
  const target = { surface: "desktop" as const, ...(linkedId ? { environmentId: linkedId } : {}) };
  return <ServerBrowserSurface {...props} desktopTarget={target} followSize={false} />;
}

export function EnvironmentDesktop({
  environmentId,
  linkedId,
  visible = true,
  onFloat,
}: {
  environmentId: EnvironmentId;
  linkedId?: EnvironmentId;
  visible?: boolean;
  onFloat?: () => void;
}) {
  const gt = useGT();
  const input = linkedId ? { environmentId: linkedId } : {};
  const state = useAtomValue(desktopEnvironment.state({ environmentId, input }));
  const canTake = useAtomValue(desktopEnvironment.takeControl.permissionAtom(environmentId));
  const canRelease = useAtomValue(desktopEnvironment.releaseControl.permissionAtom(environmentId));
  const take = useAtomCommand(desktopEnvironment.takeControl);
  const release = useAtomCommand(desktopEnvironment.releaseControl);
  const view = AsyncResult.isSuccess(state) ? state.value : null;
  const value = view && !view.reconnecting ? view.state : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-2">
      <p className="text-sm text-muted-foreground">
        <T>Human control pauses desktop automation. Releasing control keeps your desktop edits.</T>
      </p>
      {value?.available ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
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
            {onFloat ? (
              <Button
                aria-label={gt`Float preview over chat`}
                title={gt`Float preview over chat`}
                size="icon"
                variant="outline"
                onClick={onFloat}
              >
                <PictureInPicture2 />
              </Button>
            ) : null}
          </div>
          <EnvironmentDesktopFrame
            environmentId={environmentId}
            {...(linkedId ? { linkedId } : {})}
            interactive={canTake}
            visible={visible}
            className="min-h-0 flex-1"
          />
        </>
      ) : (
        <p role="status">
          {AsyncResult.isFailure(state) ? (
            <T>Desktop unavailable. Check your connection and access.</T>
          ) : view?.reconnecting ? (
            gt`Reconnecting...`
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
