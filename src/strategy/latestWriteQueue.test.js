import test from "node:test";
import assert from "node:assert/strict";
import { createLatestWriteQueue } from "./latestWriteQueue.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("serializes writes and persists the newest queued snapshot", async () => {
  const writes = [];
  let releaseFirst;
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve; });
  const queue = createLatestWriteQueue(async (value) => {
    writes.push(value);
    if (value === "first") await firstWrite;
  });

  queue.enqueue("first");
  queue.enqueue("stale");
  queue.enqueue("latest");
  releaseFirst();
  await tick();
  await tick();

  assert.deepEqual(writes, ["first", "latest"]);
});

test("reports failed writes and accepts a later retry", async () => {
  const writes = [];
  const errors = [];
  const queue = createLatestWriteQueue(async (value) => {
    writes.push(value);
    if (value === "fail") throw new Error("network down");
  }, { onError: (error) => errors.push(error.message) });

  queue.enqueue("fail");
  await tick();
  queue.enqueue("retry");
  await tick();

  assert.deepEqual(writes, ["fail", "retry"]);
  assert.deepEqual(errors, ["network down"]);
});

test("disable drops pending writes and prevents new writes until enabled", async () => {
  const writes = [];
  const queue = createLatestWriteQueue(async (value) => writes.push(value));
  queue.disable();
  queue.enqueue("ignored");
  await tick();
  assert.deepEqual(writes, []);
  queue.enable();
  queue.enqueue("saved");
  await tick();
  assert.deepEqual(writes, ["saved"]);
});

test("disable aborts an in-flight write and suppresses stale success", async () => {
  let signal;
  let release;
  const success = [];
  const queue = createLatestWriteQueue((_value, options) => {
    signal = options.signal;
    return new Promise((resolve) => { release = resolve; });
  }, { onSuccess: () => success.push("saved") });

  queue.enqueue("old");
  await tick();
  assert.ok(signal);
  queue.disable();
  assert.equal(signal.aborted, true);
  release();
  await tick();
  await tick();
  assert.deepEqual(success, []);
});
