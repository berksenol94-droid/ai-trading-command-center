---
name: trader-broker
description: Enforce the project's execution boundary and explain paper-only trade proposals. Use whenever a user asks to place, send or execute an order.
---

# Broker Safety Gate

- This repository has no Binance private account connection, signed requests or real order execution.
- Never request, store, print or transmit Binance API keys, secrets, signatures or account credentials.
- Never attempt to route an order to Binance or another broker.
- The only supported action is a simulated paper trade through the app's existing paper engine, when the user explicitly enables paper automation in the dashboard.
- Clearly distinguish a paper fill from an exchange fill.
- A user approval in chat does not create a live execution capability that the application does not have.
