export function createWebLocksStub() {
  const pending = new Map<string, Promise<void>>();

  return {
    request<T>(name: string, action: () => Promise<T>): Promise<T> {
      const next = (pending.get(name) ?? Promise.resolve()).then(action);
      pending.set(
        name,
        next.then(
          () => undefined,
          () => undefined,
        ),
      );
      return next;
    },
  };
}
