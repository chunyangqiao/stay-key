import * as React from "react";
import { MemoryRouter, useLocation } from "react-router";
import { toast } from "sonner";

import { SyncStatusBanner } from "./components/sync-status-banner";
import { useIdleLock } from "./hooks/use-idle-lock";
import { clearStagedAppPath, entryPathForRegion, sessionRegion } from "./paths";
import { PanelRoutes } from "./routes";
import { StayKeyProvider, useStayKeyClient, useStayKeyState } from "./state";

import type { StayKeyClient } from "./client";
import type { SessionRegion } from "./paths";

function LoadingScreen() {
  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-app flex-col overflow-hidden">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <span className="size-4 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" />
          <span className="h-3 w-20 animate-pulse rounded-sm bg-secondary motion-reduce:animate-none" />
        </div>
        <div className="flex flex-col gap-5 px-4 pt-5" role="status">
          <span className="sr-only">加载中…</span>
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex flex-col gap-2">
              <span className="h-3 w-2/5 animate-pulse rounded-sm bg-secondary motion-reduce:animate-none" />
              <span className="h-2.5 w-3/5 animate-pulse rounded-sm bg-secondary motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

function AppPathWatcher({ onChange }: { onChange: (path: string) => void }) {
  const { pathname } = useLocation();
  const unlocked = useStayKeyState((state) => state.unlocked);
  React.useEffect(() => {
    if (unlocked) {
      onChange(pathname);
    }
  }, [pathname, unlocked, onChange]);
  return null;
}

function SessionRouter({
  region,
  onAppPathChange,
}: {
  region: SessionRegion;
  onAppPathChange?: (path: string) => void;
}) {
  const [entryPath] = React.useState(() => entryPathForRegion(region));
  React.useLayoutEffect(() => {
    if (region === "app") {
      clearStagedAppPath();
    }
  }, [region]);
  return (
    <MemoryRouter initialEntries={[entryPath]}>
      {onAppPathChange ? <AppPathWatcher onChange={onAppPathChange} /> : null}
      <PanelRoutes />
    </MemoryRouter>
  );
}

function HydratedApp({ onAppPathChange }: { onAppPathChange?: (path: string) => void }) {
  const client = useStayKeyClient();
  const { hydrated, hasVault, unlocked, sessionId, sync } = useStayKeyState();
  const region = sessionRegion(sync.status, hasVault, unlocked);

  useIdleLock();

  React.useEffect(() => {
    void client.hydrate().catch(() => toast.message("无法读取保险库，请重新打开侧栏。"));
  }, [client]);

  if (!hydrated) {
    return <LoadingScreen />;
  }

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-app flex-col overflow-hidden">
        <SyncStatusBanner />
        <SessionRouter
          key={sessionId ?? region}
          region={region}
          onAppPathChange={onAppPathChange}
        />
      </div>
    </main>
  );
}

export function StayKeyApp({
  client,
  onAppPathChange,
}: {
  client: StayKeyClient;
  onAppPathChange?: (path: string) => void;
}) {
  return (
    <StayKeyProvider client={client}>
      <HydratedApp onAppPathChange={onAppPathChange} />
    </StayKeyProvider>
  );
}
