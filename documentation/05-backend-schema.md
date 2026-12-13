# 05 - Backend Schema (server -> page, JSON over /ws)

| type | content |
|---|---|
| `init` | symbol list, current symbol, price precision |
| `history` | candles `{time, open, high, low, close, volume}`; sent twice (newest 500, then merged ~1,000+) |
| `candle` | the live candle, with volume |
| `trade` | `{time (ms), price, size, side BUY/SELL}` |
| `book` | AllTick 5 levels `{bids, asks}` of `[price, size]` |
| `deep` | Binance depth: `bids`/`asks` (150 biggest levels) and `pbids`/`pasks` ($1 buckets for the histogram) |
| `status` | live / reconnecting / error text |

Page -> server: `{"type":"subscribe","symbol":"BTCUSDT"}`.
Server limits: one AllTick socket, requests at most 1/s, REST about 1 per 10 s. Errors log only the exception type, never the URL (it holds the key).
