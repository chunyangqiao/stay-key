type ActivityTarget = {
  addEventListener(type: string, listener: () => void, options?: { passive: boolean }): void;
  removeEventListener(type: string, listener: () => void): void;
};

export function watchClientActivity(listener: () => void, target: ActivityTarget): () => void {
  const events = ["pointerdown", "keydown", "scroll", "input"] as const;
  let lastActivityAt = 0;
  const onActivity = () => {
    const now = Date.now();
    if (now - lastActivityAt < 1_000) {
      return;
    }
    lastActivityAt = now;
    listener();
  };
  for (const event of events) {
    target.addEventListener(event, onActivity, { passive: true });
  }
  return () => {
    for (const event of events) {
      target.removeEventListener(event, onActivity);
    }
  };
}
