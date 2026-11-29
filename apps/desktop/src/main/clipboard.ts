export type SecretClipboardPorts = {
  writeText(value: string): Promise<void>;
  readText(): Promise<string>;
};

export function createSecretClipboard(ports: SecretClipboardPorts) {
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  return {
    async copy(value: string, clearAfterMs: number): Promise<void> {
      await ports.writeText(value);
      if (clearTimer !== undefined) {
        clearTimeout(clearTimer);
      }
      clearTimer = setTimeout(() => {
        clearTimer = undefined;
        void (async () => {
          try {
            if ((await ports.readText()) !== value) {
              return;
            }
          } catch {
            // Clipboard read may be blocked; fall through to a best-effort clear.
          }
          try {
            await ports.writeText("");
          } catch {
            // ignore
          }
        })();
      }, clearAfterMs);
    },
  };
}
