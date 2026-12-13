"""Live Order Book Demo - server.

Holds the AllTick key, keeps ONE WebSocket open to AllTick, builds the live candle,
and relays everything to the browser page. The key never leaves this process.

Run from the project folder:   python app/server.py     then open http://localhost:8000
"""
import asyncio, json, logging, os, sys, time, uuid
from contextlib import asynccontextmanager

import requests
import uvicorn
import websockets

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 800
SYMBOLS = {"BTCUSDT": 5, "GOLD": 1, "USDJPY": 1}   # code -> depth levels (crypto 5, forex/metals 1). Plan-blocked codes show an error
WS_URL = "wss://quote.alltick.co/quote-b-ws-api"                  # forex, metals, crypto
REST_URL = "https://quote.alltick.co/quote-b-api/kline"
# Deep order book from Binance's public market-data feed (no key needed). AllTick only shows 5 levels per side.
DEEP_URL = "https://data-api.binance.vision/api/v3/depth"
DEEP = {"BTCUSDT": "BTCUSDT"}      # our symbol -> Binance symbol
BN_WS = ["wss://stream.binance.com:443/stream?streams={s}@depth@100ms/{s}@aggTrade",
         "wss://stream.binance.com:9443/stream?streams={s}@depth@100ms/{s}@aggTrade"]   # tried in turn if one keeps failing
PUSH_EVERY = 0.25                  # seconds between book pushes to the page (Binance sends every 100 ms)
DEEP_KEEP = 150                    # biggest levels kept per side
PROFILE_STEP = {"BTCUSDT": 1.0}    # price step of the depth bars drawn at the right edge of the chart
LADDER_ROWS = 25                   # rows per side
MIN_GAP = 1.1          # AllTick: max 1 request per second on the WebSocket
REST_GAP = 10.5        # free plan: ~1 REST request per 10 seconds
KEEP = 1200            # candles kept in memory (history is loaded in pages of 500)

log = logging.getLogger("orderbook")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")


def load_token():
    """ALLTICK_TOKEN from the environment, else from the project's .env file."""
    if os.environ.get("ALLTICK_TOKEN"):
        return os.environ["ALLTICK_TOKEN"]
    try:
        for line in open(os.path.join(HERE, "..", ".env"), encoding="utf8"):
            if line.startswith("ALLTICK_TOKEN="):
                return line.split("=", 1)[1].strip()
    except OSError:
        pass
    raise SystemExit("ALLTICK_TOKEN not found. Put it in the .env file (see README.md).")


def decimals(s):
    return len(s.split(".")[1]) if "." in s else 0


def fetch_klines(token, symbol, n=500, end=0):
    """1-minute candles from the REST API. Errors never contain the URL (it has the key)."""
    q = {"trace": str(uuid.uuid4()),
         "data": {"code": symbol, "kline_type": 1, "kline_timestamp_end": end,
                  "query_kline_num": n, "adjust_type": 0}}
    try:
        r = requests.get(REST_URL, params={"token": token, "query": json.dumps(q)}, timeout=15)
        r.raise_for_status()
        body = r.json()
    except (requests.RequestException, ValueError) as e:
        raise RuntimeError(f"history request failed ({type(e).__name__})")
    if body.get("ret") is None:
        raise RuntimeError("history: no reply (probably the rate limit, wait a few seconds)")
    if body["ret"] != 200:
        raise RuntimeError(f"history: AllTick error {body['ret']} {body.get('msg')} "
                           f"(your plan may not include {symbol})")
    rows = sorted(body["data"]["kline_list"], key=lambda k: int(k["timestamp"]))
    dp = max([decimals(k["close_price"]) for k in rows] or [2])
    candles = [{"time": int(k["timestamp"]), "open": float(k["open_price"]), "high": float(k["high_price"]),
                "low": float(k["low_price"]), "close": float(k["close_price"]),
                "volume": float(k.get("volume") or 0)} for k in rows]
    return candles, dp


def fetch_ladder(binance_symbol, step):
    """500 levels per side, summed into price buckets of `step` around the price: the order-book ladder."""
    r = requests.get(DEEP_URL, params={"symbol": binance_symbol, "limit": 500}, timeout=15)
    r.raise_for_status()
    body = r.json()
    bids, asks = {}, {}
    for p, q in body["bids"]:
        k = int(float(p) // step) * step
        bids[k] = bids.get(k, 0) + float(q)
    for p, q in body["asks"]:
        k = -int(-float(p) // step) * step          # round up
        asks[k] = asks.get(k, 0) + float(q)
    return {"bids": sorted(bids.items(), key=lambda x: -x[0])[:LADDER_ROWS],
            "asks": sorted(asks.items(), key=lambda x: x[0])[:LADDER_ROWS], "step": step}


def fetch_deep(binance_symbol):
    """Up to 5000 levels per side; keep the biggest DEEP_KEEP of each, as [price, size]."""
    r = requests.get(DEEP_URL, params={"symbol": binance_symbol, "limit": 5000}, timeout=15)
    r.raise_for_status()
    body = r.json()
    top = lambda rows: sorted(([float(p), float(q)] for p, q in rows), key=lambda x: -x[1])[:DEEP_KEEP]
    step = PROFILE_STEP.get(binance_symbol, 1.0)
    pb, pa = {}, {}
    for p, q in body["bids"]:
        k = int(float(p) // step) * step
        pb[k] = pb.get(k, 0) + float(q)
    for p, q in body["asks"]:
        k = -int(-float(p) // step) * step
        pa[k] = pa.get(k, 0) + float(q)
    return {"bids": top(body["bids"]), "asks": top(body["asks"]),
            "pbids": [[k, round(v, 5)] for k, v in pb.items()], "pasks": [[k, round(v, 5)] for k, v in pa.items()], "pstep": step}


def clock_offset_ms():
    """How far our clock is ahead of Binance's (ms), so latency is not faked by clock drift."""
    try:
        t0 = time.time()
        sv = requests.get("https://data-api.binance.vision/api/v3/time", timeout=10).json()["serverTime"]
        t1 = time.time()
        return (t0 + t1) / 2 * 1000 - sv
    except Exception:
        return 0.0


def build_deep(bids, asks, step):
    """Same payload fetch_deep used to build, but from our own live copy of the book."""
    top = lambda d: sorted(([p, q] for p, q in d.items()), key=lambda x: -x[1])[:DEEP_KEEP]
    pb, pa = {}, {}
    for p, q in bids.items():
        k = int(p // step) * step
        pb[k] = pb.get(k, 0) + q
    for p, q in asks.items():
        k = -int(-p // step) * step
        pa[k] = pa.get(k, 0) + q
    return {"bids": top(bids), "asks": top(asks),
            "pbids": [[k, round(v, 5)] for k, v in pb.items()], "pasks": [[k, round(v, 5)] for k, v in pa.items()], "pstep": step}


class Feed:
    def __init__(self):
        self.token = load_token()
        self.symbol = "BTCUSDT"
        self.clients = set()
        self.ws = None
        self.state, self.message = "loading", "starting..."
        self.last_send = 0.0
        self.send_lock = asyncio.Lock()
        self.rest_lock = asyncio.Lock()
        self.last_rest = 0.0
        self.resub = asyncio.Event()
        self.tasks = set()
        self.reset()

    def reset(self):
        self.book = {"bids": [], "asks": []}
        self.candles = []
        self.dp = 2
        self.tick_seen = False
        self.last_data = time.time()
        self.last_book_push = 0.0
        self.deep = None
        self.ladder = None

    # ---------- talking to the page ----------
    async def broadcast(self, obj):
        text = json.dumps(obj)
        for c in list(self.clients):
            try:
                await c.send_text(text)
            except Exception:
                self.clients.discard(c)

    async def set_status(self, state, message=""):
        if (state, message) != (self.state, self.message):
            self.state, self.message = state, message
            await self.broadcast({"type": "status", "state": state, "message": message})

    def snapshot(self):
        """Everything a freshly opened page needs."""
        return [
            {"type": "init", "symbols": list(SYMBOLS), "symbol": self.symbol},
            {"type": "history", "symbol": self.symbol, "dp": self.dp, "candles": self.candles},
            {"type": "book", "dp": self.dp, **self.book},
            *([self.deep] if self.deep else []),
            *([self.ladder] if self.ladder else []),
            {"type": "status", "state": self.state, "message": self.message},
        ]

    # ---------- deep order book (Binance public feed) ----------
    async def deep_loop(self):
        """Live Binance book: one snapshot, then every 100 ms update applied to our own copy."""
        while True:
            sym = self.symbol
            if sym not in DEEP:
                await asyncio.sleep(2)
                continue
            try:
                await self.deep_session(sym)
            except Exception as e:               # log only the type
                log.warning("binance stream stopped (%s), restarting", type(e).__name__)
            await asyncio.sleep(3)

    async def deep_session(self, sym):
        bsym = DEEP[sym]
        step = PROFILE_STEP.get(bsym, 1.0)
        self.bn_n = getattr(self, "bn_n", -1) + 1
        async with websockets.connect(BN_WS[self.bn_n % 2].format(s=bsym.lower()), open_timeout=30, max_size=None) as ws:
            buf, bids, asks, last_u, synced, last_push, last_E = [], {}, {}, 0, False, 0.0, 0
            off = await asyncio.to_thread(clock_offset_ms)      # our clock minus Binance's clock
            snap_task = asyncio.create_task(asyncio.to_thread(
                lambda: requests.get(DEEP_URL, params={"symbol": bsym, "limit": 5000}, timeout=15).json()))
            async for raw in ws:
                if self.symbol != sym:
                    snap_task.cancel()
                    return
                d = json.loads(raw)["data"]
                last_E = d.get("E", last_E)
                if d["e"] == "aggTrade":
                    await self.broadcast({"type": "bntrade", "symbol": sym, "time": d["T"], "price": float(d["p"]),
                                          "size": float(d["q"]), "side": "SELL" if d["m"] else "BUY"})
                    continue
                if not synced:
                    buf.append(d)
                    if not snap_task.done():
                        continue
                    snap = snap_task.result()
                    lid = snap["lastUpdateId"]
                    bids = {float(p): float(q) for p, q in snap["bids"]}
                    asks = {float(p): float(q) for p, q in snap["asks"]}
                    for e in buf:
                        if e["u"] <= lid:
                            continue
                        self.apply(bids, asks, e)
                        last_u = e["u"]
                    synced = True
                    last_u = last_u or lid
                    buf = []
                else:
                    if d["U"] > last_u + 1:       # missed an update: start over from a fresh snapshot
                        raise RuntimeError("gap")
                    if d["u"] <= last_u:
                        continue
                    self.apply(bids, asks, d)
                    last_u = d["u"]
                now = time.time()
                if now - last_push >= PUSH_EVERY and self.symbol == sym:
                    last_push = now
                    lat = round(now * 1000 - off - last_E) if last_E else None      # Binance event -> our server, ms
                    self.deep = {"type": "deep", "symbol": sym, "lat": lat, "ts": round(now * 1000), **build_deep(bids, asks, step)}
                    await self.broadcast(self.deep)

    @staticmethod
    def apply(bids, asks, e):
        for side, rows in ((bids, e["b"]), (asks, e["a"])):
            for p, q in rows:
                p, q = float(p), float(q)
                if q == 0:
                    side.pop(p, None)
                else:
                    side[p] = q

    async def ladder_loop(self):
        while True:
            sym = self.symbol
            if sym not in DEEP:
                await asyncio.sleep(2)
                continue
            try:
                d = await asyncio.to_thread(fetch_ladder, DEEP[sym], LADDER_STEP[sym])
                if self.symbol == sym:
                    self.ladder = {"type": "ladder", "symbol": sym, **d}
                    await self.broadcast(self.ladder)
                await asyncio.sleep(1)
            except Exception as e:
                log.warning("ladder request failed (%s)", type(e).__name__)
                await asyncio.sleep(10)

    # ---------- symbol switching + history ----------
    async def switch(self, symbol):
        if symbol not in SYMBOLS:
            return
        self.symbol = symbol
        self.reset()
        self.deep = None
        self.ladder = None
        await self.broadcast({"type": "init", "symbols": list(SYMBOLS), "symbol": symbol})
        await self.set_status("loading", "loading history...")
        self.resub.set()                      # upstream resubscribes (replaces the old list)
        await self.load_history(symbol)

    async def rest_page(self, symbol, end):
        """One REST page of candles, respecting the free-plan gap. Returns (candles, dp) or None."""
        async with self.rest_lock:
            for attempt in (1, 2):
                wait = REST_GAP - (time.time() - self.last_rest)
                if wait > 0:
                    await asyncio.sleep(wait)
                if self.symbol != symbol:
                    return None                  # user already switched again
                self.last_rest = time.time()
                try:
                    return await asyncio.to_thread(fetch_klines, self.token, symbol, 500, end)
                except RuntimeError as e:
                    if attempt == 2:
                        if end == 0:
                            await self.set_status("error", str(e))
                        return None

    def merge_history(self, hist):
        merged = {c["time"]: c for c in hist}
        for c in self.candles:                  # candles already built from live ticks
            old = merged.get(c["time"])
            if old:
                old["high"], old["low"], old["close"] = max(old["high"], c["high"]), min(old["low"], c["low"]), c["close"]
                old["volume"] = max(old.get("volume", 0), c.get("volume", 0))
            else:
                merged[c["time"]] = c
        self.candles = sorted(merged.values(), key=lambda c: c["time"])[-KEEP:]

    async def load_history(self, symbol):
        got = await self.rest_page(symbol, 0)          # newest 500 candles first, so the chart appears quickly
        if not got or self.symbol != symbol:
            return
        hist, dp = got
        self.merge_history(hist)
        self.dp = max(self.dp, dp)
        await self.broadcast({"type": "history", "symbol": symbol, "dp": self.dp, "candles": self.candles})
        if self.state in ("loading", "error"):
            await self.set_status("waiting", "waiting for live data...")
        if hist:                                       # then the 500 before those, about 16 hours in total
            more = await self.rest_page(symbol, hist[0]["time"] - 60)
            if more and self.symbol == symbol and more[0]:
                self.merge_history(more[0] + hist)
                await self.broadcast({"type": "history", "symbol": symbol, "dp": self.dp, "candles": self.candles})

    # ---------- talking to AllTick ----------
    async def send(self, cmd_id, data=None):
        """Send one request, never faster than 1 per second (AllTick rule)."""
        async with self.send_lock:
            wait = MIN_GAP - (time.time() - self.last_send)
            if wait > 0:
                await asyncio.sleep(wait)
            self.last_send = time.time()
            await self.ws.send(json.dumps({"cmd_id": cmd_id, "seq_id": 1, "trace": str(uuid.uuid4()),
                                           "data": data or {}}))

    async def subscribe(self):
        sym = self.symbol
        await self.send(22002, {"symbol_list": [{"code": sym, "depth_level": SYMBOLS[sym]}]})   # order book
        await self.send(22004, {"symbol_list": [{"code": sym}]})                                  # trades

    async def heartbeat(self):
        while True:
            await asyncio.sleep(10)
            await self.send(22000)
            if time.time() - self.last_data > 15 and self.state not in ("error", "loading"):
                await self.set_status("waiting", "no live data yet - the market may be closed for this symbol")

    async def resubscriber(self):
        while True:
            await self.resub.wait()
            self.resub.clear()
            await self.subscribe()

    async def session(self):
        # ping_interval=None: AllTick wants its own heartbeat (cmd 22000), not WebSocket pings
        async with websockets.connect(f"{WS_URL}?token={self.token}", ping_interval=None) as ws:
            self.ws = ws
            self.resub.clear()
            self.last_data = time.time()
            log.info("connected to AllTick")
            helpers = [asyncio.create_task(self.heartbeat()), asyncio.create_task(self.resubscriber())]
            try:
                await self.subscribe()
                async for raw in ws:
                    await self.handle(json.loads(raw))
            finally:
                for t in helpers:
                    t.cancel()
                self.ws = None

    async def run(self):
        """Keep the upstream connection alive forever (auto-reconnect)."""
        while True:
            try:
                await self.session()
            except asyncio.CancelledError:
                raise
            except Exception as e:               # log only the type: messages could contain the URL
                log.warning("AllTick connection lost (%s)", type(e).__name__)
            await self.set_status("reconnecting", "connection lost, retrying in 3 s...")
            await asyncio.sleep(3)

    # ---------- handling AllTick messages ----------
    async def handle(self, m):
        cmd = m.get("cmd_id")
        if cmd in (22003, 22005):
            if m.get("ret") != 200:
                await self.set_status("error", f"AllTick refused the subscription: {m.get('msg')} "
                                               f"(your plan may not include {self.symbol})")
        elif cmd == 22999:
            await self.on_book(m["data"])
        elif cmd == 22998:
            await self.on_tick(m["data"])

    async def on_book(self, d):
        if d.get("code") != self.symbol:
            return
        side = lambda rows: [[float(r["price"]), float(r.get("volume") or 0)] for r in rows]
        self.book = {"bids": side(d.get("bids", [])), "asks": side(d.get("asks", []))}
        self.dp = max([self.dp] + [decimals(r["price"]) for r in d.get("bids", []) + d.get("asks", [])])
        self.last_data = time.time()
        if self.state != "error":
            await self.set_status("connected", "live")
        if not self.tick_seen and self.book["bids"] and self.book["asks"]:   # no trades? use the mid price
            mid = (self.book["bids"][0][0] + self.book["asks"][0][0]) / 2
            await self.update_candle(time.time(), mid)
        if time.time() - self.last_book_push >= 0.2:                          # max ~5 pushes per second
            self.last_book_push = time.time()
            await self.broadcast({"type": "book", "dp": self.dp, **self.book})

    async def on_tick(self, d):
        if d.get("code") != self.symbol:
            return
        self.tick_seen = True
        self.last_data = time.time()
        price = float(d["price"])
        await self.broadcast({"type": "trade", "time": int(d["tick_time"]), "price": price,
                              "size": float(d.get("volume") or 0),
                              "side": {1: "BUY", 2: "SELL"}.get(d.get("trade_direction"), "")})   # for the heatmap bubbles
        await self.update_candle(int(d["tick_time"]) / 1000, price, float(d.get("volume") or 0))

    async def update_candle(self, ts, price, vol=0.0):
        bucket = int(ts) // 60 * 60
        if self.candles and self.candles[-1]["time"] == bucket:
            c = self.candles[-1]
            c["high"], c["low"], c["close"] = max(c["high"], price), min(c["low"], price), price
            c["volume"] = c.get("volume", 0) + vol
        elif not self.candles or bucket > self.candles[-1]["time"]:
            c = {"time": bucket, "open": price, "high": price, "low": price, "close": price, "volume": vol}
            self.candles.append(c)
            del self.candles[:-KEEP]
        else:
            return
        await self.broadcast({"type": "candle", **c})


feed = None


@asynccontextmanager
async def lifespan(app):
    global feed
    feed = Feed()
    upstream = asyncio.create_task(feed.run())
    deep = asyncio.create_task(feed.deep_loop())
    first = asyncio.create_task(feed.switch(feed.symbol))
    yield
    upstream.cancel()
    deep.cancel()
    first.cancel()


app = FastAPI(lifespan=lifespan)
ALLOWED_ORIGINS = {f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}"}


@app.get("/")
async def index():
    return FileResponse(os.path.join(HERE, "static", "index.html"))


@app.websocket("/ws")
async def page_socket(ws: WebSocket):
    if ws.headers.get("origin") not in ALLOWED_ORIGINS:     # only our own page may connect
        await ws.close(code=1008)
        return
    await ws.accept()
    feed.clients.add(ws)
    try:
        for m in feed.snapshot():
            await ws.send_text(json.dumps(m))
        while True:
            m = await ws.receive_json()
            if m.get("type") == "subscribe":
                t = asyncio.create_task(feed.switch(m.get("symbol")))
                feed.tasks.add(t)
                t.add_done_callback(feed.tasks.discard)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        feed.clients.discard(ws)


app.mount("/static", StaticFiles(directory=os.path.join(HERE, "static")), name="static")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")   # localhost only
