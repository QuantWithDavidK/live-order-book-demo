# Live Order Book Demo

A web page with a live candlestick chart and a live order book, fed by the AllTick API.
Your API key stays on the server; the browser never sees it.

## Run it
1. Install once:  `pip install -r requirements.txt`
2. Put your key in a file named `.env` in this folder, one line:  `ALLTICK_TOKEN=your_key_here`
3. Start:  `python app/server.py`
4. Open http://localhost:8000
5. Stop with Ctrl+C.

## What you see
- Chart: ~200 one-minute candles (times are shown in UTC); the newest candle moves live.
- Order book: 5 levels of bids and asks for BTCUSDT (1 level for GOLD and USDJPY).
- Dot top right: green = live, amber = loading / waiting / reconnecting, red = error.
- Forex and gold are closed on weekends, so those show "market may be closed". BTCUSDT trades 24/7.

## What the page shows
A full-screen candle chart (1 minute, light theme) with about 1,000 candles of history, and an order book panel on the right.
- **Bubbles**: one per candle, size = how much traded in that candle (AllTick candle volume), green = mostly buying, red = mostly selling.
- **Resting orders**: hair-thin lines across the chart at the exact price of each big order waiting in the book, size on the right. Green = buy orders, red = sell orders.
  For BTC these come from **Binance's public order book** (up to 5,000 levels per side, no key needed), so orders far from the price show up.
  AllTick itself only gives 5 levels per side.
- **Depth bars** (right edge of the chart, next to the price axis): a bar at every price showing how much is resting there, red above the price (sell orders) and green below (buy orders). Long bars = big resting orders.
- **Trades panel** (right): live trades with Time, Price and Size, with All / Buy / Sell buttons.
- **Filters** (top right): a switch for the order book source (Binance deep book, or your AllTick key's 5 levels), and two sliders, one for bubbles and one for resting orders. Drag right to hide the smallest and keep only the huge ones.
- Candles, history and trades come from AllTick; the deep order book and ladder come from Binance (BTC only; gold and USDJPY have no sizes).

## Free-plan limits to know
- One AllTick WebSocket per key: never run two copies of the app at once.
- Symbols your plan does not include (for example ETHUSDT, EURUSD) show a red error. To try one, add it to
  `SYMBOLS` at the top of `app/server.py` (code -> depth levels).
- History is loaded once per symbol switch (the free plan allows about 1 REST request per 10 s),
  so switching symbols can take up to ~10 s to show the chart.

## Folders
| Folder | What |
|---|---|
| `app/` | the web app: `server.py` + `static/` (page) |
| `scripts/` | `alltick_fetch.py` (one-off: saves USDJPY daily candles to a CSV) |
| `documentation/` | the design documents |
