# Launch Radar — token launch radar for make.fun

A token launch radar built for make.fun's "Build the best token launch radar"
bounty (token-radar-01). It reads the sealed DefiLlama snapshot, finds every
protocol that records no token yet and is not a wrapped, staked or bridged
product of one that trades, prices what each launch would be worth, and hands
in a static dashboard with the board, a detail view per protocol and a farm
plan for each.

[![Bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/fazri141114/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/fazri141114/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

## The value model

Nothing is priced off a name. For every protocol whose token already trades,
the snapshot gives one observation of what the market pays per dollar of TVL:
`mcap_usd / tvl_usd`. The model takes the median of those observations per
category (winsorized to the snapshot's 5–95 percentile band, so one broken
denominator cannot price a category; thin categories blend toward the global
median), then prices each pre-token protocol as:

```
implied value = TVL x category multiple x growth factor x maturity factor
```

- **growth factor** tilts by the protocol's 7-day TVL change, clamped at ±30%.
- **maturity factor** rises from 0.55 to 1.00 over three years of being tracked
  with no token: a launch is priced on the record behind it.

The board ranks 198 pre-token protocols — the whole 40-protocol house
watchlist plus 158 early finds below its $50M floor — and sets the trading
protocols aside in their own list, the observations the multiples come from.

## Run it

Node 22, standard library only, no install:

```
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` to the output directory. The dashboard is a static page that
renders with no network: open `dashboard/index.html` beside the generated
`data.js`.

## Layout

- `main.ts` — entrypoint the grader runs
- `lib/model.ts` — snapshot parsing, the value model, farm plans, the board
- `vendor/makefun-board.ts` — make.fun's dossier library, vendored unchanged
- `dashboard/` — the static page (board, detail view, filters, live list)
- `screenshots/` — the board, a detail view and a filtered view

## License

MIT — see `LICENSE`.
