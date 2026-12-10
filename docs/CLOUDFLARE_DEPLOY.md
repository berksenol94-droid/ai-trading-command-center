# Cloudflare Workers Free Deployment

This project can be deployed as a static React dashboard plus a serverless API on Cloudflare Workers. The Cloudflare Free plan currently lists 100,000 requests/day, 10 ms CPU per invocation, and up to five Cron Triggers per account. Limits can change; check the current pricing/limits pages before deployment.

## Deploy from GitHub

1. Create or sign in to a Cloudflare account.
2. Open Workers & Pages and choose Create application, then connect GitHub.
3. Select the private repository \`berksenol94-droid/ai-trading-command-center\`.
4. Configure the build command as \`npm install && npm run build\`.
5. Configure the deploy command as \`npx wrangler@latest deploy\`.
6. Set the root directory to \`/\` and deploy.
7. Cloudflare will provide a \`workers.dev\` URL.

The repository's \`wrangler.jsonc\` configures the Worker API and serves the Vite \`dist\` assets from the same origin.

## Add Gemini key securely

In the Worker settings, add \`GEMINI_API_KEY\` as a Secret, not a plain text variable. Optionally add \`GEMINI_MODEL\` as a variable; the current default is \`gemini-3.8-flash\`. Never commit the key or put it in frontend code.

## Verify

- Open \`/api/health\`; expect JSON with \`status: "ok"\`.
- Open the dashboard root URL.
- Confirm \`/api/market\` returns Binance public market data.
- Add the Gemini secret and verify the AI analysis endpoint.

## Scope and important limits

- This is a serverless dashboard/API deployment, not a permanently running virtual machine.
- Cloudflare Workers do not keep a process alive between requests. The current release refreshes market data when the dashboard requests it.
- A later scheduled paper-trading monitor can use Cron Triggers and persistent storage, but must be designed and tested separately. Do not assume this initial release continuously monitors markets or places trades.
- Real Binance account access and real orders remain disabled.
- Cloudflare Free has finite daily request and CPU limits. A free plan is not an unlimited compute guarantee.
