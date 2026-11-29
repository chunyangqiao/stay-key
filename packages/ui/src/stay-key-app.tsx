import * as React from "react";

import { MemoryRouter } from "react-router";
import { toast } from "sonner";

import { entryPathForRegion, sessionRegion } from "./paths";
import { PanelRoutes } from "./routes";
import { StayKeyProvider, useStayKeyClient, useStayKeyState } from "./state";
import { useIdleLock } from "./hooks/use-idle-lock";

import type { StayKeyClient } from "./client";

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

function HydratedApp() {
  const client = useStayKeyClient();
  const { hydrated, hasVault, unlocked } = useStayKeyState();
  const region = sessionRegion(hasVault, unlocked);
  const entryPath = React.useMemo(
    () => (hydrated ? entryPathForRegion(region) : undefined),
    [hydrated, region],
  );

  useIdleLock();

  React.useEffect(() => {
    void client.hydrate().catch(() => toast.message("无法读取保险库，请重新打开侧栏。"));
  }, [client]);

  if (!hydrated || !entryPath) {
    return <LoadingScreen />;
  }

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-app flex-col overflow-hidden">
        <MemoryRouter key={region} initialEntries={[entryPath]}>
          <PanelRoutes />
        </MemoryRouter>
      </div>
    </main>
  );
}

export function StayKeyApp({ client }: { client: StayKeyClient }) {
  return (
    <StayKeyProvider client={client}>
      <HydratedApp />
    </StayKeyProvider>
  );
}
