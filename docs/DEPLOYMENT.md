# Cloud Deployment

## Target platform

Railway is the first deployment target. The repository includes a production Dockerfile. Railway detects a root-level Dockerfile and builds the service from it.

## Deploy steps

1. Connect the Railway workspace to the GitHub account that owns this private repository.
2. Create a new Railway project and choose Deploy from GitHub repo.
3. Select `berksenol94-droid/ai-trading-command-center`.
4. Confirm the root `Dockerfile` is selected.
5. Set the healthcheck path to `/api/health`.
6. Generate a Railway HTTPS domain.
7. Add server environment variables in the Railway service Variables panel:
   - `GEMINI_API_KEY`: the Google AI Studio key (optional for market data; required for AI commentary).
   - `GEMINI_MODEL`: a model confirmed available to the API key.
   - `NODE_ENV`: `production`.
   - `PORT`: leave Railway's injected value unchanged.
8. Deploy and verify `/api/health` returns HTTP 200 and the dashboard loads.

## Secret handling

- Never commit a real `.env` file.
- Binance API credentials are optional and must be added only as server-side hosting secrets.
- Gemini credentials belong only in the hosting service's secret/environment-variable manager.
- Do not paste credentials into chat, GitHub issues, logs, or browser JavaScript.

## Runtime expectations

The server binds to Railway's injected `PORT` and serves the built dashboard. Public market-data requests use Binance USDⓈ-M Futures REST endpoints; no exchange API key is needed for candles, mark-price OHLC or funding history.

The optional Futures market collector is disabled by default. To enable it, configure `DATABASE_URL` and set `FUTURES_MARKET_COLLECTOR_ENABLED=true` in the Railway service variables. It stores closed 5m contract candles, separate mark-price candles, funding settlements and mark-price snapshots for BTCUSDT, ETHUSDT, SOLUSDT and WIFUSDT in dedicated PostgreSQL tables. Historical data is exposed only through authenticated, bounded paper API routes: `/api/paper/futures/candles`, `/api/paper/futures/mark-candles`, `/api/paper/futures/funding` and `/api/paper/futures/mark-prices`.

The client adapter `loadStoredFuturesMarketData` paginates contract candles, mark-price candles and funding history. `runFuturesPaperBacktest` requires all three separate datasets; `runStoredFuturesWalkForward` applies a 99.5% minimum contract/mark coverage gate and rejects folds without funding data. The simulator is PAPER_ONLY: it does not submit exchange orders, transfers or withdrawals.

The collector is in-process and runs only while the Node service is alive; it is not a guaranteed 24/7 scheduler. Check the hosting plan, uptime and PostgreSQL costs before relying on continuous collection. The health endpoint reports whether the collector flag and database are configured.

## Billing

Check the Railway plan and usage meter before enabling a paid subscription or increasing resources. Do not assume a deployed 24/7 service is free.

## Cloudflare Workers market intelligence secrets

The Worker can fetch three public market-intelligence sources. Configure these optional secrets in the Cloudflare Worker settings (Settings → Variables and Secrets → Add → Secret):

- `COINGECKO_DEMO_API_KEY`: CoinGecko Demo API key.
- `COINMARKETCAP_API_KEY`: CoinMarketCap Basic API key.
- Crypto.com public market data requires no key.

Do not add these values to GitHub, `.env.example`, client-side code or this chat. After adding the secrets, redeploy the Worker and check `/api/health` for configuration flags and `/api/intelligence` for per-provider status.

The adapter caches CoinGecko data for 10 minutes, CoinMarketCap derivatives/liquidations for 15 minutes, and Crypto.com order books for 60 seconds within a warm Worker isolate. In-memory caches are best-effort and may reset when an isolate is recycled. CoinMarketCap free Basic plan has a monthly credit limit; avoid running multiple independent deployments against the same key without checking account usage.

## Optional Binance USDⓈ-M read-only account connection

Add these values only in the Railway service Variables panel (server-side secrets), never in GitHub or the browser:

- `BINANCE_API_KEY`: a dedicated Binance API key with **Enable Reading** only.
- `BINANCE_API_SECRET`: matching secret.
- `BINANCE_ACCOUNT_ACCESS_TOKEN`: a separate long random token used to protect the app's private account endpoint.

In Binance API Management, do not enable trading, withdrawals or transfers. Add an IP restriction only after confirming the service's actual static outbound IP; do not guess the egress IP. The dashboard submits the separate app access token to `POST /api/account/session`, which sets a 15-minute HttpOnly, SameSite=Strict cookie. `GET /api/account/binance` then returns read-only Futures USDT balance and open positions. The input is cleared after login; the token is not stored in localStorage or sent to Gemini. The login route is rate-limited. Use HTTPS in production.

If credentials are missing, the route is unavailable. No live order endpoint is included.
