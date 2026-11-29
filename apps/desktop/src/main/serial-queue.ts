export function createSerialQueue() {
  let tail = Promise.resolve();
  return <T>(action: () => Promise<T>): Promise<T> => {
    const result = tail.then(action);
    // The tail swallows failures so one rejected action does not poison the queue.
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
