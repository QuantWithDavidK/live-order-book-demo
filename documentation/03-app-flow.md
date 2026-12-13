# 03 - App Flow

1. Run `python app/server.py` (one copy only) and open http://localhost:8000.
2. Page connects to the local server. Server sends `init`, then `history` (newest 500 candles, then ~500 more).
3. Live: `candle`, `trade`, `book` (AllTick 5 levels), `deep` (Binance depth, every 8 s).
4. Page updates candles, bubbles, resting-order lines and the right-edge histogram.
5. Filters button: pick the data source and drag the two sliders. Settings are remembered.
6. Symbol chips switch instrument; the server re-subscribes and reloads history.
7. If the socket drops the page shows "reconnecting" and retries on its own.
