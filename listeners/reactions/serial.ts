export const serialQueues = () => {
  const queues = new Map<string, Promise<void>>();
  return (key: string, task: () => Promise<void>): Promise<void> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(task);
    const settled = next.catch(() => undefined);
    queues.set(key, settled);
    settled.then(() => {
      if (queues.get(key) === settled) {
        queues.delete(key);
      }
    });
    return next;
  };
};
