type IdleLockMonitorPorts = {
  isFocused(): boolean;
  getSystemIdleSeconds(): number;
  touchActivity(): Promise<void>;
  checkIdleLock(): Promise<void>;
  reportFailure(error: unknown): void;
};

export function createIdleLockMonitor(
  ports: IdleLockMonitorPorts,
  activityWindowMs: number,
): () => void {
  const timer = setInterval(() => {
    if (ports.isFocused() && ports.getSystemIdleSeconds() < activityWindowMs / 1_000) {
      void ports.touchActivity().catch(ports.reportFailure);
    }
    void ports.checkIdleLock().catch(ports.reportFailure);
  }, activityWindowMs);
  return () => clearInterval(timer);
}
