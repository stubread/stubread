<img src="https://stubread.cloud/img/logo-glass-192.png" width="96" height="96" alt="Stubread logo">

# stubread

Who can still change a Robinhood Chain token? Ask from the terminal.

```sh
npx stubread 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73
```

```
WETH  0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73
▲ 1 privileged power found
  proxy admin: 0x2A153c6A1B66DBc930a8d7017230ab0253005C09 via 0xa3Acd31AFb851B4eB9DAD00F5204c01D924267dF
  • Contract logic can be replaced: transparent proxy, controlled by 0x2A15…5C09.

block 142,988,240 · fingerprint co_1743ee57f0436959b0821022
receipt https://stubread.cloud/r/b78b11bc3557
Not financial advice. Not an audit.
```

Every answer is read from the chain at one block: owner, proxy admin, beacon roles, pause and mint powers. The receipt link shows the raw calls so anyone can check it again.

## Options

| | |
|---|---|
| `--testnet` | read Robinhood Chain testnet |
| `--json` | print the whole receipt as JSON |
| `--api <url>` | use another Stubread server (or set `STUBREAD_API`) |

Exit code 0 on an answer, 2 when nothing could be read. Set `NO_COLOR` to turn colours off.

No dependencies, no account, no key. The CLI only talks to the Stubread API ([stubread.cloud](https://stubread.cloud)); it never touches a wallet.

Source: [github.com/stubread/stubread](https://github.com/stubread/stubread). MIT licence.

Not financial advice. Not an audit. Built on Robinhood Chain.
