export function createSerialQueue() {
  let tail = Promise.resolve();
  return <T>(action: () => Promise<T>): Promise<T> => {
    const previous = tail;
    let release = () => {};
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return (async () => {
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    })();
  };
}
