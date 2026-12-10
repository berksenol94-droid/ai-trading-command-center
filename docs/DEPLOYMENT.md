# Cloud Deployment

## Target platform

Railway is the first deployment target. The repository includes a production Dockerfile. Railway detects a root-level Dockerfile and builds the service from it.

## Deploy steps

1. Connect the Railway workspace to the GitHub account that owns this private repository.
2. Create a new Railway project and choose Deploy from GitHub repo.
3. Select \`berksenol94-droid/ai-trading-command-center\`.
4. Confirm the root \`Dockerfile\` is selected.
5. Set the healthcheck path to \`/api/health\`.
6. Generate a Railway HTTPS domain.
7. Add server environment variables in the Railway service Variables panel:
   - \`GEMINI_API_KEY\`: the Google AI Studio key (optional for market data; required for AI commentary).
   - \`GEMINI_MODEL\`: \`gemini-3.8-flash\` (or another model confirmed available to the API key).
   - \`NODE_ENV\`: \`production\`.
   - \`PORT\`: leave Railway's injected value unchanged.
8. Deploy and verify \`/api/health\` returns HTTP 200 and the dashboard loads.

## Secret handling

- Never commit a real \`.env\` file.
- Never add a Binance API key to this app's current release.
- Gemini credentials belong only in the hosting service's secret/environment-variable manager.
- Do not paste credentials into chat, GitHub issues, logs, or browser JavaScript.

## Runtime expectations

The server binds to Railway's injected \`PORT\` and serves the built dashboard. Market-data requests use Binance public REST endpoints. This initial release does not contain a background trading bot, persistent paper-trade ledger, Binance private-account integration, or real order execution.

## Billing

Check the Railway plan and usage meter before enabling a paid subscription or increasing resources. Do not assume a deployed 24/7 service is free.
