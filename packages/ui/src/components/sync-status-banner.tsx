import { RefreshCw } from "lucide-react";
import * as React from "react";

import { useStayKeyClient, useStayKeyState } from "../state";
import { Button } from "./ui/button";

import type { SyncStatus } from "../client";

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
  return "Desktop 离线";
}

export function SyncStatusBanner() {
  const client = useStayKeyClient();
  const sync = useStayKeyState((state) => state.sync);
  const [refreshing, setRefreshing] = React.useState(false);

  if (sync.status === "local-only" || sync.status === "unpaired") {
    return null;
  }

  const offline = sync.status === "disconnected";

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

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-secondary/60 px-4 py-2 text-meta text-muted-foreground"
    >
      <span className="min-w-0 flex-1 truncate">
        {statusLabel(sync.status)}
        {sync.readOnly ? " · 只读" : ""}
        {sync.cachedAt !== undefined ? ` · 最近缓存 ${cacheTime(sync.cachedAt)}` : ""}
      </span>
      {offline && client.refreshSync ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 gap-1 px-2 text-meta"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          <RefreshCw className="size-3" aria-hidden />
          刷新
        </Button>
      ) : null}
    </div>
  );
}
