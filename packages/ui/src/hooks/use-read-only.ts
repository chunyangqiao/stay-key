import { useStayKeyState } from "../state";

export function useReadOnly(): boolean {
  return useStayKeyState((state) => state.sync.readOnly === true);
}
