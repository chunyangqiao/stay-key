import * as React from "react";
import { toast } from "sonner";

import { getErrorMessage } from "../error-message";
import { useStayKeyClient, useStayKeyState } from "../state";
import { ConfirmDialog } from "./confirm-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

import type { PairedClientSummary } from "../client";

const DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

const SYNC_STATUS_LABELS: Record<PairedClientSummary["syncStatus"], string> = {
  "no-vault": "尚无可同步的保险库",
  pending: "等待同步最新版本",
  "up-to-date": "已传输最新版本",
};

export function PairedClientRow({
  paired,
  canManage,
}: {
  paired: PairedClientSummary;
  canManage: boolean;
}) {
  const { clientId, clientName, pairedAt, lastConnectedAt, lastSyncedAt, connected, syncStatus } =
    paired;
  const client = useStayKeyClient();
  const sessionId = useStayKeyState((state) => state.sessionId);
  const id = React.useId();
  const [name, setName] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [revokeError, setRevokeError] = React.useState<string>();
  const disabled = !canManage || sessionId === undefined || busy;
  const shortId = clientId.slice(0, 8);

  async function rename(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || sessionId === undefined || !client.renamePairedClient || !name?.trim()) {
      return;
    }
    setBusy(true);
    try {
      await client.renamePairedClient(clientId, name.trim(), sessionId);
      setName(undefined);
    } catch (error) {
      toast.message(getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (disabled || sessionId === undefined || !client.revokePairedClient) {
      return;
    }
    setBusy(true);
    setRevokeError(undefined);
    try {
      await client.revokePairedClient(clientId, sessionId);
      setConfirming(false);
    } catch (error) {
      setRevokeError(getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li aria-labelledby={`${id}-name ${id}-device`} className="space-y-2 px-3 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p id={`${id}-name`} className="min-w-0 wrap-anywhere text-sm font-medium text-foreground">
          {clientName}
        </p>
        <span id={`${id}-device`} className="text-sm text-muted-foreground">
          设备 {shortId}
        </span>
      </div>
      <div className="space-y-1 text-sm text-muted-foreground">
        <p>配对时间：{DATE_FORMAT.format(pairedAt)}</p>
        <p>
          最近连接：
          {lastConnectedAt === undefined ? "从未连接" : DATE_FORMAT.format(lastConnectedAt)}
        </p>
        <p>连接状态：{connected ? "已连接" : "未连接"}</p>
        <p>
          最近同步：{lastSyncedAt === undefined ? "从未同步" : DATE_FORMAT.format(lastSyncedAt)}
        </p>
        <p>同步状态：{SYNC_STATUS_LABELS[syncStatus]}</p>
      </div>

      {name === undefined ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`重命名 ${clientName}（${shortId}）`}
            disabled={disabled || !client.renamePairedClient}
            onClick={() => setName(clientName)}
          >
            重命名
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`撤销配对 ${clientName}（${shortId}）`}
            disabled={disabled || !client.revokePairedClient}
            onClick={() => {
              setRevokeError(undefined);
              setConfirming(true);
            }}
          >
            撤销配对
          </Button>
        </div>
      ) : (
        <form className="space-y-2" onSubmit={(event) => void rename(event)}>
          <label htmlFor={`${id}-new-name`} className="text-sm font-medium text-foreground">
            客户端名称
          </label>
          <Input
            id={`${id}-new-name`}
            value={name}
            autoFocus
            required
            maxLength={64}
            disabled={disabled}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="secondary" disabled={disabled || !name.trim()}>
              保存名称
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setName(undefined)}
            >
              取消
            </Button>
          </div>
        </form>
      )}

      {confirming ? (
        <ConfirmDialog
          title={`撤销 ${clientName}（${shortId}）的配对？`}
          body="撤销后此扩展将无法访问 Desktop。若扩展离线，Desktop 无法立即删除它的本地缓存；扩展会在重新连接时清理缓存并锁定保险库。"
          confirmLabel={busy ? "正在撤销…" : "确认撤销"}
          busy={busy}
          confirmDisabled={disabled}
          destructive
          error={revokeError}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void revoke()}
        />
      ) : null}
    </li>
  );
}
