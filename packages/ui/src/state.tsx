import * as React from "react";

import type { StayKeyClient, StayKeyState } from "./client";

const StayKeyContext = React.createContext<StayKeyClient | undefined>(undefined);

export function StayKeyProvider({
  client,
  children,
}: {
  client: StayKeyClient;
  children: React.ReactNode;
}) {
  return <StayKeyContext.Provider value={client}>{children}</StayKeyContext.Provider>;
}

export function useStayKeyClient(): StayKeyClient {
  const client = React.useContext(StayKeyContext);
  if (!client) {
    throw new Error("StayKeyProvider is required");
  }
  return client;
}

export function useStayKeyState(): StayKeyState;
export function useStayKeyState<T>(selector: (state: StayKeyState) => T): T;
export function useStayKeyState<T>(selector?: (state: StayKeyState) => T): StayKeyState | T {
  const client = useStayKeyClient();
  const state = React.useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  return selector ? selector(state) : state;
}
