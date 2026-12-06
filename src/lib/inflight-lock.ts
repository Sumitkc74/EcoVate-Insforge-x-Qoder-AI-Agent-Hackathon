// Per-instance FIFO mutex by key. Serializes read-modify-write
// and duplicate-submit paths on one server instance; cross-
// instance guarantees need DB constraints.
const tails = new Map<string, Promise<void>>();

export async function acquireLock(key: string): Promise<() => void> {
  const previous = tails.get(key) ?? Promise.resolve();
  let releaseCurrent: () => void = () => {};
  const current = new Promise<void>((resolve) => { releaseCurrent = resolve; });
  const tail = previous.then(() => current);
  tails.set(key, tail);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseCurrent();
    if (tails.get(key) === tail) tails.delete(key);
  };
}
