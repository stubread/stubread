# Why we disagree with GoPlus (checked by hand, 2026-12-20)

The table in RESULTS.md compares three GoPlus fields (is_proxy, owner_address, is_mintable) with our reads at the same minute.
GoPlus has no field for *who can upgrade*, so that column is ours alone.

| Token | Field | GoPlus | Ours | What the chain says |
|---|---|---|---|---|
| WETH | mintable | no | mint function present → shown as a **bridge note**, not a flag | Implementation has `bridgeMint/bridgeBurn` (Arbitrum standard bridged token). Callable by the gateway only. We word it that way. |
| NVDA, SPCX, ANT, AMC | mintable | no | yes (flag) | Stock tokens: implementation behind beacon 0xE10B…1B00 exposes `mint`, `adminBurn`, `setMetadata`, `updateMultiplier`. The issuer can mint. GoPlus reads the beacon proxy, not the implementation. |
| USDG | mintable | no | yes (flag) | UUPS implementation exposes `mint`; owner 0xcFA0…4C6F can also `upgradeTo`. |
| AI | is_proxy | no | clone | Runtime code is an EIP-1167-style minimal clone (`0x3d3d3d3d363d3d37…`). Not upgradeable — we say so in a note, not a flag. |
| all proxies | who can upgrade | not reported | ProxyAdmin owner / beacon owner / UUPS owner | This is the gap a holder cares about: "renounced" on owner() while a ProxyAdmin can still swap the code (WETH). |

Owner field: GoPlus reports `owner_address` empty when owner() reverts; we say "no owner()" — same fact.
特斯拉 (fake "Tesla stock"): both agree it is not the issuer's stock token (no stock beacon).

Dedaub: no public API for chain 4663 found (stage 1 research); left out of the table rather than guessed.
