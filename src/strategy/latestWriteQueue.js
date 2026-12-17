// Serializes persistence writes, coalesces pending snapshots, and invalidates stale sessions.
export function createLatestWriteQueue(write, { onSuccess = () => {}, onError = () => {} } = {}) {
  if (typeof write !== "function") throw new TypeError("write must be a function");

  let pending;
  let running = false;
  let enabled = true;
  let generation = 0;
  let activeController = null;

  const drain = async () => {
    if (running || !enabled) return;
    running = true;
    try {
      while (enabled && pending !== undefined) {
        const currentGeneration = generation;
        const next = pending;
        pending = undefined;
        const controller = new AbortController();
        activeController = controller;
        try {
          await write(next, { signal: controller.signal });
          if (!enabled || currentGeneration !== generation) break;
          onSuccess();
        } catch (error) {
          if (enabled && currentGeneration === generation && error?.name !== "AbortError") {
            onError(error);
          }
        } finally {
          if (activeController === controller) activeController = null;
        }
      }
    } finally {
      running = false;
      if (enabled && pending !== undefined) void drain();
    }
  };

  return {
    enqueue(value) {
      if (!enabled) return;
      pending = value;
      void drain();
    },
    enable() {
      if (enabled) return;
      enabled = true;
      generation += 1;
      void drain();
    },
    disable() {
      enabled = false;
      generation += 1;
      pending = undefined;
      activeController?.abort();
    }
  };
}
