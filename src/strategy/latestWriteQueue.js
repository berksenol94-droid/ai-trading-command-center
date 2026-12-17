// Serializes persistence writes and coalesces pending snapshots to the newest state.
export function createLatestWriteQueue(write, { onSuccess = () => {}, onError = () => {} } = {}) {
  if (typeof write !== "function") throw new TypeError("write must be a function");

  let pending;
  let running = false;
  let enabled = true;

  const drain = async () => {
    if (running || !enabled) return;
    running = true;
    try {
      while (enabled && pending !== undefined) {
        const next = pending;
        pending = undefined;
        await write(next);
      }
      if (enabled) onSuccess();
    } catch (error) {
      onError(error);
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
      enabled = true;
      void drain();
    },
    disable() {
      enabled = false;
      pending = undefined;
    }
  };
}
