# 06 - Engineering Plan and Status

## Files
- `app/server.py`  server (AllTick + Binance, broadcast)
- `app/static/index.html, style.css, app.js`  the page
- `scripts/`  `alltick_fetch.py` (one-off history fetch)
- `.env` holds `ALLTICK_TOKEN` (git-ignored). `requirements.txt` lists packages.

## Status: built and tested
- Connection test, 1,000-candle history, live candles/trades, Binance deep book, filters, source toggle, histogram: working in the browser.
- Not tested: live buy/sell split over a long time, and long unattended runs.

## Run
`python -m pip install -r requirements.txt`, then `python app/server.py`, open http://localhost:8000 (Ctrl+F5 after updates). Only one copy at a time (AllTick free plan: one connection per key).

## Ideas for later
More symbols on a bigger plan, trade history bubbles from stored ticks.
