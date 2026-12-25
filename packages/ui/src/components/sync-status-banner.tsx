import { RefreshCw } from "lucide-react";
import * as React from "react";

import { useStayKeyClient, useStayKeyState } from "../state";
import { Button } from "./ui/button";

import type { SyncStatus } from "../client";

const CONFLICT_NOTICE = "保险库已在其他客户端更新，请刷新后重试。";

function cacheTime(cachedAt: number): string {
  return new Date(cachedAt).toLocaleString("zh-CN", { hour12: false });
}

function statusLabel(status: SyncStatus): string {
  if (status === "connected") {
    return "已连接 Desktop";
  }
  if (status === "connecting") {
    return "正在连接 Desktop…";
  }
  if (status === "unpaired") {
    return "未配对 Desktop";
  }
  return "Desktop 离线";
}

export function SyncStatusBanner() {
  const client = useStayKeyClient();
  const sync = useStayKeyState((state) => state.sync);
  const [refreshing, setRefreshing] = React.useState(false);

  if (sync.status === "local-only" || (sync.status === "unpaired" && sync.cachedAt === undefined)) {
    return null;
  }

  const incompatible = sync.incompatible === true;
  const offline = sync.status === "disconnected" && !incompatible;
  const conflicted = sync.conflict !== undefined;

  const refresh = async () => {
    if (!client.refreshSync) {
      return;
    }
    setRefreshing(true);
    try {
      await client.refreshSync();
    } catch {
      // The background keeps retrying; the banner stays visible.
    } finally {
      setRefreshing(false);
    }
  };

  const refreshButton = client.refreshSync ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0 gap-1 px-2"
      disabled={refreshing}
      onClick={() => void refresh()}
    >
      <RefreshCw className="size-3" aria-hidden />
      刷新
    </Button>
  ) : null;

  return (
    <>
      {conflicted ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-4 py-2 text-meta text-destructive"
        >
          <span className="min-w-0 flex-1">{CONFLICT_NOTICE}</span>
          {refreshButton}
        </div>
      ) : null}
      <div
        role="status"
        className="flex shrink-0 items-center gap-2 border-b border-border bg-secondary/60 px-4 py-2 text-meta text-muted-foreground"
      >
        <span className="min-w-0 flex-1 truncate">
          {incompatible ? "同步协议不兼容，请升级 Desktop 与扩展" : statusLabel(sync.status)}
          {sync.readOnly ? " · 只读" : ""}
          {sync.cachedAt !== undefined ? ` · 最近缓存 ${cacheTime(sync.cachedAt)}` : ""}
        </span>
        {offline && !conflicted ? refreshButton : null}
      </div>
    </>
  );
}
