# Stubread extension (beta, Manifest V3)

Shows a small receipt on Robinhood Chain token pages: who can still change the token, at which block, and a link to the full proof.

Install (beta): open `chrome://extensions`, turn on Developer mode, "Load unpacked", pick this folder.

- Pages: robinhoodchain.blockscout.com (token/address), geckoterminal.com/robinhood, dexscreener.com/robinhood. Nothing else.
- Permissions: storage (install id + watchlist), alarms (re-check every 30 min), notifications (only when a fingerprint changes).
- Talks only to the Stubread API (default https://stubread.cloud; for local development set the `api` storage key to http://localhost:5530).
- Never reads wallets, never signs, never injects into dApps. Panel lives in a closed Shadow DOM and renders text only.
