# 01 - Product Requirements  |  Live Order Book Demo  |  v1.0

## Overview
One web page on my own computer: a **full-screen live candlestick chart** that also shows where big
orders are resting and where big trades happened. It is a **learning demo**, not a product.
Why: learn the full chain  API key -> live feed -> backend -> browser, safely.

## What the page does
1. Full-screen 1-minute candle chart, light theme, about 1,000 candles of history on open.
2. **Bubbles**: one per candle, size = volume traded, green = mostly buying, red = mostly selling.
3. **Resting orders**: thin horizontal lines at each big order's exact price. Green = buy, red = sell.
4. **Depth histogram** at the right edge of the chart: solid, smoothed bars, red above the price, green below.
5. **Filters** button: order-book source (Binance deep, or AllTick 5 levels) and two sliders (bubbles, resting orders).
6. Instrument picker: BTCUSDT, GOLD, USDJPY. Status light: live / reconnecting.
7. The AllTick key never reaches the browser.

## Out of scope
Placing or tracking trades (no MT5 or any broker link), accounts, any database or saved recordings, multiple users, mobile layout, toasts or pop-ups.

## Done when
- http://localhost:8000 shows the chart, bubbles, lines and histogram
- The newest candle and the order book move live
- If the connection drops, it recovers by itself

## Decisions
- "Resting orders" = limit orders waiting in the order book.
- AllTick gives only 5 depth levels, so for BTC a deep book comes from Binance's public feed (no key). A toggle switches between them.
- AllTick has no history for order books or ticks: past bubbles are candle volume, and resting orders only exist from the moment the page opens.
