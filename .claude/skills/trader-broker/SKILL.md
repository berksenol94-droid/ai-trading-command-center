---
name: trader-broker
description: Enforce the read-only Binance account boundary and paper-only execution policy. Use whenever a user asks to connect an account or place, send or execute an order.
---

# Broker Safety Gate

- The app may optionally read Binance USDⓈ-M Futures account balances and open positions through server-side signed GET USER_DATA endpoints only.
- Use a dedicated API key with **Enable Reading** only. Trading, withdrawals and transfers permissions must remain disabled.
- Never request, store, print or transmit Binance API keys, secrets, signatures or account credentials in chat, GitHub, logs, Gemini or browser code.
- Binance credentials and the separate app access token belong only in the hosting provider's server-side secret manager.
- The private account route requires the separate app access token and HTTPS. Never expose that token in a browser bundle.
- This repository has no Binance order placement, cancellation, leverage-setting, transfer or withdrawal implementation.
- The only supported trade action is a simulated paper trade through the app's existing paper engine, when the user explicitly enables paper automation in the dashboard.
- Clearly distinguish a paper fill from an exchange fill.
- A user approval in chat does not create a live execution capability that the application does not have.
