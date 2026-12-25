import { createSerialQueue } from "@stay-key/core";

export function createWebLocksStub() {
  const pending = new Map<string, ReturnType<typeof createSerialQueue>>();

  return {
    request<T>(name: string, action: () => Promise<T>): Promise<T> {
      const queue = pending.get(name) ?? createSerialQueue();
      pending.set(name, queue);
      return queue(action);
    },
  };
}
