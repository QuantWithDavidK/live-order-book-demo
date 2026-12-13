# 02 - Technical Design

## Pieces
- **AllTick** REST: `quote.alltick.co/quote-b-api/kline`, 500 candles per call, paged back to get ~1,000 (free plan: about 1 request per 10 s).
- **AllTick** WebSocket: order book (5 levels), trades (with buy/sell direction), heartbeat. One connection per key.
- **Binance public depth**: `data-api.binance.vision/api/v3/depth` (no key), BTC only. 5,000 levels every 8 s.
- **Server** `app/server.py` (Python, FastAPI + uvicorn) on 127.0.0.1:8000. Holds the key, keeps one AllTick connection, builds candles, polls Binance, and broadcasts JSON to the page over a local `/ws` (origin-checked).
- **Page** `app/static/` (HTML, CSS, JS + TradingView lightweight-charts) draws the chart and a canvas overlay.

## Page logic
- Resting orders are tracked by side and price. A line shows when it is at least 3 s old and above the slider's size cut-off; it disappears after it is missing from several snapshots.
- Sliders are percentages turned into real size cut-offs (quantiles of recent order sizes / candle volumes).
- Depth histogram: levels are bucketed into rows about 7 px tall, blended with neighbours and eased over time so it looks smooth.
- Bubbles: one per candle, radius from sqrt of volume.

## Limits
AllTick free plan: 5 levels per side, ETHUSDT and EURUSD not included, forex/gold closed at weekends, no order-book history.
