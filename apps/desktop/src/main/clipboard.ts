type SecretClipboardPorts = {
  writeText(value: string): Promise<void>;
  readText(): Promise<string>;
};

export function createSecretClipboard(ports: SecretClipboardPorts) {
  let clearTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingValue: string | undefined;

  async function clearPending(): Promise<void> {
    const value = pendingValue;
    pendingValue = undefined;
    if (clearTimer !== undefined) {
      clearTimeout(clearTimer);
      clearTimer = undefined;
    }
    if (value === undefined) {
      return;
    }
    try {
      if ((await ports.readText()) !== value) {
        return;
      }
    } catch {
      // Clipboard read may be blocked; fall through to a best-effort clear.
    }
    if (pendingValue !== undefined) {
      return;
    }
    try {
      await ports.writeText("");
    } catch {
      // ignore
    }
  }

  return {
    async copy(value: string, clearAfterMs: number): Promise<void> {
      await ports.writeText(value);
      pendingValue = value;
      if (clearTimer !== undefined) {
        clearTimeout(clearTimer);
      }
      clearTimer = setTimeout(() => {
        clearTimer = undefined;
        void clearPending();
      }, clearAfterMs);
    },
    clearPending,
  };
}
