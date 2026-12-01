import * as React from "react";

import { Button } from "./ui/button";

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  busy,
  confirmDisabled = false,
  destructive = false,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  busy: boolean;
  confirmDisabled?: boolean;
  destructive?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const id = React.useId();

  React.useLayoutEffect(() => {
    const active = dialog.current;
    active?.showModal();
    return () => active?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      className="m-auto mb-4 max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-app overscroll-contain rounded-xl border border-border bg-background p-4 text-foreground shadow-lg backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-foreground/25"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          onCancel();
        }
      }}
    >
      <h1 id={`${id}-title`} className="wrap-anywhere text-sm font-semibold text-foreground">
        {title}
      </h1>
      <p id={`${id}-body`} className="mt-2 text-sm leading-5 text-muted-foreground">
        {body}
      </p>
      {error === undefined ? null : (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-4 flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          disabled={busy}
          autoFocus
          onClick={onCancel}
        >
          取消
        </Button>
        <Button
          type="button"
          variant={destructive ? "outline" : "default"}
          className={
            destructive ? "flex-1 text-destructive hover:bg-background hover:underline" : "flex-1"
          }
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
