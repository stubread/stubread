# Bench — 2026-12-20T15:24:55.426Z (mainnet 4663, mode lite: RPC + Sourcify + GoPlus candidates, no Blockscout key)

| | timing |
|---|---|
| Fresh read (contract_risk) | p50 1085 ms · p95 2687 ms · n=15 |
| Cache hit, re-validated on-chain (VALIDATE_WINDOW_S=0) | p50 657 ms · p95 5004 ms · n=15 |
| Holder concentration (GoPlus candidates, balanceOf verified) | p50 1049 ms · p95 5905 ms · n=14 |

## Side by side with GoPlus (same tokens, same minute)
GoPlus fields: is_proxy, owner_address, is_mintable. Ours: proxy type + WHO can upgrade (ProxyAdmin owner / beacon / owner), owner(), mint selector in the resolved implementation.

| Token | Proxy (ours) | is_proxy (GoPlus) | Who can upgrade (ours) | GoPlus | owner (ours) | owner (GoPlus) | mint (ours) | mintable (GoPlus) | top10 (ours) |
|---|---|---|---|---|---|---|---|---|---|
| WETH | transparent | yes | proxy admin 0x2A15…5C09 | — (not reported) | no owner() | (empty) | yes | no | 41.8% |
| NVDA | beacon | yes | beacon 0xe10b…1b00 | — (not reported) | no owner() | (empty) | yes | no | 50.0% |
| SPCX | beacon | yes | beacon 0xe10b…1b00 | — (not reported) | no owner() | (empty) | yes | no | 61.7% |
| ANT | beacon | yes | beacon 0xe10b…1b00 | — (not reported) | no owner() | (empty) | yes | no | 69.0% |
| AMC | beacon | yes | beacon 0xe10b…1b00 | — (not reported) | no owner() | (empty) | yes | no | 88.4% |
| USDG | eip1967 | yes | upgrade via upgradeTo (UUPS/1967) 0xcFA0…4C6F | — (not reported) | 0xcFA0…4C6F | (empty) | yes | no | 68.9% |
| AI | clone | no | — | — (not reported) | 0xeb7C…0862 | 0xeb7c…0862 | no | no | 19.2% |
| CHUMP | none | no | — | — (not reported) | 0x0000…0000 | 0x0000…0000 | no | no | 40.3% |
| PONS | none | no | — | — (not reported) | no owner() | (empty) | no | no | 23.3% |
| CASHCAT | none | no | — | — (not reported) | no owner() | (empty) | no | no | 37.1% |
| MOW | none | no | — | — (not reported) | no owner() | (empty) | no | no | 13.0% |
| PIPEDOG | none | no | — | — (not reported) | no owner() | (empty) | no | no | 82.5% |
| Claude | none | no | — | — (not reported) | no owner() | 0x0000…0000 | no | no | 0.0% |
| 特斯拉 | none | no | — | — (not reported) | no owner() | 0x0000…0000 | no | no | 100.0% |

Reads that failed (RPC busy, surfaced as an error — never as an empty contract): TIBBIR: HTTP 429

**Disagreements: 7 of 14** → WETH, NVDA, SPCX, ANT, AMC, USDG, AI. Each one is explained in bench/NOTES.md after manual check on the explorer.
