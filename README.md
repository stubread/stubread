<p align="center"><img src="web/img/logo-glass-192.png" width="120" height="120" alt="Stubread logo: five glass ticket-stub petals around an amber core"></p>

<h1 align="center">Stubread</h1>

**Who can still change this token?** Paste a Robinhood Chain token and get a receipt of every account that can still swap its code, mint more or freeze it, read live at one block so anyone can check it again.

Live: [stubread.cloud](https://stubread.cloud) · Alerts: [t.me/stubread](https://t.me/stubread) · CLI: `npx stubread 0x…`

Not financial advice. Not an audit. Built on Robinhood Chain.

## How a read works

1. **Facts from the chain, at one block.** One RPC node answers every call of a read: `owner()`, the EIP-1967 implementation / admin / beacon slots, code hash, `paused()`, `totalSupply()`, AccessControl roles (replayed from `RoleGranted` / `RoleRevoked` logs and checked with `hasRole`), pending owners. Explorer data (Blockscout, Sourcify, GeckoTerminal) only adds candidates; balances and roles are confirmed on-chain at the same block.
2. **Verdict from code.** `lib/rules.mjs` is a pure function of the facts. There is no model in the verdict, and no "safe / not safe" label: it says what a privileged account can still do.
3. **Shared receipts.** Facts are rounded into a fingerprint. Someone asking about the same token later gets the stored receipt after a fresh fingerprint check; when the fingerprint changes, a new receipt supersedes the old one and the change shows up in the "What changed" feed.

Every receipt page (`/r/{id}`) lists the raw calls with a `curl` line for each, so the read can be repeated against any RPC.

## Features

- Token and wallet reads on mainnet (4663) and testnet (46630)
- `/r/{id}` receipts with history, fingerprint and a "challenge" re-read
- What changed: control changes across tokens people ask about and pools that just listed (also RSS at `/changes.xml`)
- Watch: Web Push alerts when a watched token's control changes (standard VAPID + aes128gcm, no vendor SDK)
- Telegram channel poster (`lib/channel.mjs`)
- Pro: sign in with a wallet signature, pay with a plain ETH transfer verified on-chain; Wallet Guard, webhooks, API key
- Browser extension (Manifest V3) in `extension/`, coming to the Chrome Web Store

## Run it

Node 22.5 or newer (uses `node:sqlite`).

```sh
npm install
npm run local          # http://localhost:5530
npm test               # unit + fake-chain scenario tests
npm run golden         # live mainnet reads, cross-checked against raw RPC
npm run fork           # anvil fork of mainnet: transfer owner, upgrade, renounce… (needs Foundry)
```

Settings are environment variables, all optional for a local run:

| Variable | What it does |
|---|---|
| `PORT`, `HOST` | listen address (default port 5530 on all interfaces; set `HOST=127.0.0.1` behind a proxy) |
| `DB_FILE` | SQLite file (`:memory:` for a throwaway run) |
| `PUBLIC_ORIGIN` | absolute origin for share links and previews |
| `TRUST_PROXY` | `1` behind a reverse proxy (uses the right-most `X-Forwarded-For` hop) |
| `RPC_URL`, `RPC_FALLBACKS`, `TESTNET_RPC_URL`, `TESTNET_RPC_FALLBACKS` | chain endpoints |
| `BLOCKSCOUT_API_KEY` | complete holder / deployer / wallet token lists on mainnet |
| `SESSION_SECRET` | signs Pro sessions (set it in production) |
| `PAY_TO_MAINNET`, `PRO_PRICE_WEI_MAINNET` | Pro payments; without `PAY_TO_*` the Pro page says payments open soon |
| `SENTINEL_INTERVAL_S` | how often watched and popular tokens are re-read (`0` = off) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL` | channel posting; off when unset |

## API

```
GET  /api/ask?q=<address or question>[&net=testnet]
GET  /api/r/{id}
POST /api/r/{id}/challenge
POST /api/wallet            {"address": "0x…", "net": "mainnet"}
GET  /api/changes[?net=testnet]
GET  /api/stats
```

Limits are per IP and per anonymous install id (`X-Install-Id` header).

## Layout

```
server.mjs        HTTP server, rate limits, CSP, routes
lib/              engine: rpc, facts, rules, fingerprint, intent, feed, wallet, pro, push, channel
web/              site (vanilla JS, WebGL glass scenes)
extension/        Manifest V3 extension
npm/              the `stubread` CLI package
test/             unit, scenario, golden and fork tests
bench/            side-by-side run against another scanner, with notes on every difference
```

## Privacy

What the server keeps is written down at [stubread.cloud/privacy](https://stubread.cloud/privacy): no access logs, IPs only in memory for rate limits, wallet addresses only in memory for 60 seconds, never an address next to an IP.

## Notices

- `web/js/glass-ui.js` adapts React Bits "GlassSurface" by David Haz (MIT + Commons Clause): the notice is kept in the file, and that component may not be sold on its own.
- Fonts: Mona Sans (GitHub) and Martian Mono (Evil Martians), SIL Open Font License 1.1.
- Flower and ribbon images were generated for this project.

## License

MIT, see [LICENSE](LICENSE). Not financial advice. Not an audit.
