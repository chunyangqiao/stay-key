import { sessionRegion } from "../paths";
import { useStayKeyState } from "../state";

export function useSessionRegion() {
  const sync = useStayKeyState((state) => state.sync.status);
  const hasVault = useStayKeyState((state) => state.hasVault);
  const unlocked = useStayKeyState((state) => state.unlocked);
  const migration = useStayKeyState((state) => state.migration);
  return sessionRegion(sync, hasVault, unlocked, hasVault && migration?.status === "completed");
}
