import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("active application and server expose only Futures paper, with no private Binance account path", async () => {
  const server = await readFile(new URL("./index.js", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const desk = await readFile(new URL("../src/FuturesPaperDesk.jsx", import.meta.url), "utf8");

  assert.doesNotMatch(server, /binanceAccount|BINANCE_API_KEY|BINANCE_API_SECRET|signedGet|\/api\/account/);
  assert.match(server, /\/api\/paper\/state/);
  assert.match(app, /FuturesPaperDesk/);
  assert.doesNotMatch(app, /spotTrading|BINANCE_SPOT|\/api\/account/);
  assert.match(desk, /createLatestWriteQueue/);
  assert.match(desk, /\/api\/paper\/state/);
  assert.match(desk, /BINANCE_USDM_FUTURES/);
});
