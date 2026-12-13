"use strict";
// Live order book page: full-screen candle chart. Bubbles = how much traded in each candle,
// lines = resting orders (big orders waiting in the book). Two sliders in "Filters" hide the small ones.
const $ = (id) => document.getElementById(id);
const LABEL = { BTCUSDT: "BTC", GOLD: "XAU", USDJPY: "JPY" };
const DEPTH = { BTCUSDT: 5, GOLD: 1, USDJPY: 1 };
const MONO = "JetBrains Mono, Cascadia Mono, Consolas, monospace", BUY = "46,158,91", SELL = "214,69,69", ASKC = "214,69,69", BIDC = "46,158,91";
const BAR = 9;

const saved = JSON.parse(localStorage.getItem("lob-settings3") || "{}");
const S = {
  symbol: null, dp: 2, last: null, prevLast: null, lastTime: null, bids: [], asks: [], candles: [], flow: new Map(), rest: new Map(),
  source: saved.source ?? "binance", lastDeep: null, ladderB: null, ladderAt: 0,
  trPct: saved.trPct ?? 90, rePct: saved.rePct ?? 90, samples: [], updates: 0, zero: 0, noSizes: false, reLo: 0, reHi: 1, trLo: 0, state: "connecting", hadHistory: false, deepOn: false, lineMin: null, lineMax: null, ladder: null, prof: null, tlist: [], tfilter: "ALL", tdirty: false,
};
const fmtSize = (n) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(3));
const unit = () => (S.symbol === "BTCUSDT" ? "BTC" : "");
const pct = (arr, q) => { if (!arr.length) return 0; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * q))]; };
const save = () => localStorage.setItem("lob-settings3", JSON.stringify({ trPct: S.trPct, rePct: S.rePct, source: S.source }));

// ---------- chart ----------
const chart = LightweightCharts.createChart($("chart"), {
  layout: { background: { type: "solid", color: "#FFFFFF" }, textColor: "#6B7280", fontFamily: MONO, fontSize: 12 },
  grid: { vertLines: { color: "#F1F3F6" }, horzLines: { color: "#F1F3F6" } },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: "#E7E9EE" },
  rightPriceScale: { borderColor: "#E7E9EE", scaleMargins: { top: 0.08, bottom: 0.08 } },
  crosshair: { mode: 0, vertLine: { color: "#9AA1AE", style: 2, labelBackgroundColor: "#16181D" }, horzLine: { color: "#9AA1AE", style: 2, labelBackgroundColor: "#16181D" } },
});
const series = chart.addCandlestickSeries({ upColor: "#BFC4CE", downColor: "#30343B", borderVisible: false, wickUpColor: "#8C93A0", wickDownColor: "#4A4F58" });
series.applyOptions({ autoscaleInfoProvider: (orig) => {                                                     // keep the big orders near the price in view
  const r = orig(); if (!r || S.lineMin == null) return r;
  return { priceRange: { minValue: Math.min(r.priceRange.minValue, S.lineMin), maxValue: Math.max(r.priceRange.maxValue, S.lineMax) }, margins: r.margins };
} });
const ts = chart.timeScale();
const fit = () => chart.resize($("stage").clientWidth, $("stage").clientHeight);
new ResizeObserver(() => { fit(); applyLayout(); }).observe($("stage"));
const profW = () => Math.min(80, $("stage").clientWidth * 0.07);
const applyLayout = () => ts.applyOptions({ barSpacing: BAR, rightOffset: Math.ceil(profW() / BAR) + 3 });
function setPrecision(dp) { S.dp = dp; series.applyOptions({ priceFormat: { type: "price", precision: dp, minMove: 1 / 10 ** dp } }); }

// ---------- data ----------
function processBook(bids, asks) {                                                                           // remember every resting order, at its own price
  S.bids = bids; S.asks = asks; S.updates++;
  const rows = bids.map((r) => ["BID", r[0], r[1]]).concat(asks.map((r) => ["ASK", r[0], r[1]]));
  if (rows.every((r) => !(r[2] > 0))) { S.zero++; if (S.zero > 20 && S.zero === S.updates) S.noSizes = true; return; }
  S.noSizes = false; if (S.deepOn && S.source === "binance") return;                                                                      // the deep book (below) already tracks every resting order
  const seen = new Set(), listed = new Set(), now = performance.now();
  const minBid = Math.min(...bids.map((r) => r[0])), maxAsk = Math.max(...asks.map((r) => r[0]));
  for (const [side, price, size] of rows) {
    const key = side + price.toFixed(S.dp); listed.add(key); if (!(size > 0)) continue;
    S.samples.push(size); seen.add(key); const r = S.rest.get(key); if (r) { r.size = size; r.miss = 0; } else S.rest.set(key, { side, price, size, born: now, miss: 0 });
  }
  if (S.samples.length > 3000) S.samples.splice(0, S.samples.length - 3000);
  for (const [k, r] of [...S.rest]) {
    if (seen.has(k)) continue;
    if (listed.has(k)) { S.rest.delete(k); continue; }                                                       // book shows 0 there: the order is gone
    const beyond = r.side === "BID" ? r.price < minBid : r.price > maxAsk;                                   // price moved away: it fell out of the 5 visible levels, assume it still rests
    if (!beyond && ++r.miss > 8) S.rest.delete(k);
  }
  if (S.last != null) for (const [k, r] of [...S.rest]) if (!seen.has(k) && (r.side === "ASK" ? S.last >= r.price : S.last <= r.price)) S.rest.delete(k);   // price traded through it
  if (S.rest.size > 600) { const keep = [...S.rest].sort((a, b) => b[1].size - a[1].size).slice(0, 400); S.rest = new Map(keep); }
}
function processDeep(m) {
  if (m.lat != null) S.lat = { ms: m.lat + Math.max(0, Date.now() - m.ts), at: performance.now() };   // Binance -> server -> page
  S.lastDeep = m; if (S.source !== "binance") return;
  S.prof = { bids: m.pbids || [], asks: m.pasks || [] };                                                                                   // deep order book from Binance: far more levels than AllTick shows
  if (!S.deepOn) { S.deepOn = true; S.rest.clear(); S.samples = []; S.noSizes = false; }
  const now = performance.now(), seen = new Set();
  for (const [side, rows] of [["BID", m.bids], ["ASK", m.asks]]) for (const [price, size] of rows) {
    if (!(size > 0)) continue; S.samples.push(size); const key = side + price.toFixed(S.dp); seen.add(key);
    const r = S.rest.get(key); if (r) { r.size = size; r.miss = 0; } else S.rest.set(key, { side, price, size, born: now, miss: 0 });
  }
  if (S.samples.length > 3000) S.samples.splice(0, S.samples.length - 3000);
  for (const [k, r] of [...S.rest]) if (!seen.has(k) && ++r.miss > 2) S.rest.delete(k);
}
function allTickLadder() {                                                                                  // the 5 live AllTick levels per side, as a ladder
  if (!S.asks.length || !S.bids.length) return; S.ladder = { asks: [...S.asks].sort((a, b) => a[0] - b[0]), bids: [...S.bids].sort((a, b) => b[0] - a[0]), step: 0, tick: true }; renderLadder();
}
function switchSource(src) {
  S.source = src; save(); document.querySelectorAll("#srcSeg button").forEach((b) => b.classList.toggle("on", b.dataset.s === src));
  S.rest.clear(); S.prof = null; S.samples = []; S.deepOn = false; S.lineMin = S.lineMax = null; S.noSizes = false;
  if (src === "binance") { if (S.lastDeep) processDeep(S.lastDeep); S.ladder = S.ladderB; renderLadder(); } else allTickLadder();
  $("srcNote").textContent = src === "binance" ? "Up to 5,000 levels per side from Binance's public feed (BTC only)." : "Only the 5 best levels per side from your AllTick key.";
}
function renderLadder() {
  if (!$("ladder")) return;                                                                                   // order-book ladder: asks above (red), bids below (green)
  const el = $("ladder"), L = S.ladder; if (!L || !L.asks.length) { el.innerHTML = ""; return; }
  const n = Math.max(4, Math.min(L.asks.length, Math.floor((el.clientHeight - 34) / 18 / 2))), dec = L.tick ? S.dp : L.step >= 1 ? 0 : 2;
  const asks = L.asks.slice(0, n), bids = L.bids.slice(0, n), max = Math.max(1e-9, ...asks.map((r) => r[1]), ...bids.map((r) => r[1]));
  const row = (c, [p, sz]) => `<div class="lr ${c}${sz >= max * 0.6 ? " big" : ""}"><span class="p">${p.toFixed(dec)}</span><span class="b"><i style="width:${Math.max(2, 100 * sz / max)}%"></i><em>${fmtSize(sz)}</em></span></div>`;
  const spread = asks[0][0] - bids[0][0];
  el.innerHTML = [...asks].reverse().map((r) => row("a", r)).join("") + `<div class="lr mid"><span>${S.last != null ? S.last.toFixed(S.dp) : ""}</span><span>spread ${spread.toFixed(dec)}</span></div>` + bids.map((r) => row("b", r)).join("");
  $("ladStep").textContent = L.tick ? "AllTick · live levels" : `Binance · $${L.step} steps`;
}
function renderTradesUnused() {
  if (!S.tdirty) return; S.tdirty = false; const f = S.tfilter;
  $("trades").innerHTML = S.tlist.filter((t) => f === "ALL" || t.side === f).slice(0, 40).map((t) =>
    `<div class="tr ${t.side === "SELL" ? "s" : "b"}"><span>${new Date(t.t).toTimeString().slice(0, 8)}</span><span>${t.p.toFixed(S.dp)}</span><span>${fmtSize(t.s)}</span></div>`).join("");
}


function onTrade(m) {                                                                                       // who was buying / selling in each minute
  if (m.size > 0) { S.tlist.unshift({ t: m.time || Date.now(), p: m.price, s: m.size, side: m.side === "SELL" ? "SELL" : "BUY" }); if (S.tlist.length > 80) S.tlist.pop(); S.tdirty = true; }
  if (!(m.size > 0)) return; const minute = Math.floor((m.time || Date.now()) / 60000) * 60, f = S.flow.get(minute) || { buy: 0, sell: 0 };
  if (m.side === "SELL") f.sell += m.size; else f.buy += m.size; S.flow.set(minute, f);
}
function onCandle(m) {
  const last = S.candles[S.candles.length - 1]; if (last && last.time === m.time) S.candles[S.candles.length - 1] = m; else if (!last || m.time > last.time) S.candles.push(m);
  series.update(m); S.prevLast = S.last; S.last = m.close; S.lastTime = m.time; showLast(); $("wait").classList.add("gone");
}
function showLast() {
  const el = $("last"); el.textContent = S.last == null ? "" : S.last.toFixed(S.dp);
  el.classList.toggle("up", S.prevLast != null && S.last >= S.prevLast); el.classList.toggle("down", S.prevLast != null && S.last < S.prevLast);
}
function refreshCuts() {                                                                                    // what "hide the smallest N%" means in real sizes
  const pos = S.samples.filter((x) => x > 0), vols = S.candles.map((c) => c.volume || 0).filter((v) => v > 0);
  S.reLo = S.rePct === 0 || !pos.length ? 0 : pct(pos, S.rePct / 100); S.reHi = Math.max(pct(pos, 0.995), S.reLo * 1.5, 1e-9);
  let lo = null, hi = null;
  if (S.last != null) for (const r of S.rest.values()) if (r.size >= S.reLo && Math.abs(r.price - S.last) <= S.last * 0.01) { lo = lo == null ? r.price : Math.min(lo, r.price); hi = hi == null ? r.price : Math.max(hi, r.price); }
  S.lineMin = lo; S.lineMax = hi;
  S.trLo = S.trPct === 0 || !vols.length ? 0 : pct(vols, S.trPct / 100);
  $("reVal").textContent = !pos.length ? "learning what is normal..." : S.rePct === 0 ? "showing every resting order" : `showing orders ≥ ${fmtSize(S.reLo)} ${unit()}`;
  $("trVal").textContent = !vols.length ? "waiting for history..." : S.trPct === 0 ? "showing every bubble" : `showing volume ≥ ${fmtSize(S.trLo)} ${unit()}  (${vols.filter((v) => v >= S.trLo).length} of ${vols.length} candles)`;
}
setInterval(refreshCuts, 500);

// ---------- drawing ----------
const cv = $("ov"), cx = cv.getContext("2d");
const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
function draw() {
  const st = $("stage"), W = st.clientWidth, H = st.clientHeight, dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, W, H);
  const scaleW = (chart.priceScale("right").width && chart.priceScale("right").width()) || 64, R = W - scaleW, plotH = H - ((ts.height && ts.height()) || 26);
  cx.save(); cx.beginPath(); cx.rect(0, 0, R, plotH); cx.clip();

  const now = performance.now(), list = [];                                                                  // resting orders: a thin line across the whole chart
  for (const r of S.rest.values()) if (now - r.born >= 3000 && r.size >= S.reLo) list.push(r);
  list.sort((a, b) => b.size - a.size); const placed = []; cx.font = "bold 10px " + MONO;
  const lv = S.source === "binance" && S.prof ? S.prof : { bids: S.bids, asks: S.asks };                    // depth histogram: solid, smoothed, no gaps
  const p0 = series.coordinateToPrice(0), p1 = series.coordinateToPrice(7), raw = p0 != null && p1 != null ? Math.abs(p0 - p1) : 0;
  if (raw > 0) {
    const step = [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100].find((s) => s >= raw) || raw, sm = S.sm || (S.sm = new Map());
    const target = new Map();
    for (const [rows, tag] of [[lv.asks, "A"], [lv.bids, "B"]]) {
      const raws = new Map();
      for (const [p, sz] of rows) { if (sz > 0) { const k = Math.floor(p / step + 1e-9); raws.set(k, (raws.get(k) || 0) + sz); } }
      for (const [k, v] of raws) for (const [d, w] of [[-1, 0.25], [0, 0.5], [1, 0.25]]) { const kk = tag + (k + d) + "@" + step; target.set(kk, (target.get(kk) || 0) + v * w); }   // blend with neighbours so it reads as one smooth shape
    }
    for (const [kk, v] of target) sm.set(kk, (sm.get(kk) || 0) + (v - (sm.get(kk) || 0)) * 0.12);             // ease towards new value instead of jumping
    for (const [kk, v] of sm) if (!target.has(kk)) { const nv = v * 0.88; if (nv < 1e-4 || !kk.endsWith("@" + step)) sm.delete(kk); else sm.set(kk, nv); }
    const rowsOut = [];
    for (const [kk, v] of sm) { if (!kk.endsWith("@" + step)) continue; const k = +kk.slice(1, kk.indexOf("@")), pr = k * step, y1 = series.priceToCoordinate(pr + step), y0 = series.priceToCoordinate(pr); if (y0 == null || y1 == null || y0 < -20 || y1 > plotH + 20) continue; rowsOut.push([kk[0], y1, y0, v]); }
    const cap = pct(rowsOut.map((r) => r[3]), 0.97) || 1, pw = profW();
    for (const [side, y1, y0, v] of rowsOut) { const len = Math.max(1, Math.sqrt(Math.min(1, v / cap)) * pw); cx.fillStyle = side === "A" ? "rgba(214,69,69,.75)" : "rgba(46,158,91,.75)"; cx.fillRect(R - len, y1, len, Math.max(1, y0 - y1) + 0.6); }
  }
  for (const r of list.slice(0, 120)) {
    const y = series.priceToCoordinate(r.price); if (y == null) continue; const yy = Math.round(y) + 0.5;
    const rgb = r.side === "ASK" ? ASKC : BIDC; cx.strokeStyle = `rgba(${rgb},.85)`; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(0, yy); cx.lineTo(R, yy); cx.stroke();
  }

  const vr = ts.getVisibleLogicalRange();                                                                    // bubbles: one per candle, size = volume
  if (vr && S.candles.length) {
    const i0 = Math.max(0, Math.floor(vr.from)), i1 = Math.min(S.candles.length - 1, Math.ceil(vr.to)), shown = []; let vmax = 0;
    for (let i = i0; i <= i1; i++) { const c = S.candles[i]; if (c.volume > 0 && c.volume >= S.trLo) { shown.push(c); vmax = Math.max(vmax, c.volume); } }
    shown.sort((a, b) => a.volume - b.volume);
    for (const c of shown) {
      const x = ts.timeToCoordinate(c.time), y = series.priceToCoordinate((c.high + c.low + c.close) / 3); if (x == null || y == null) continue;
      const f = S.flow.get(c.time), buy = f ? f.buy >= f.sell : c.close >= c.open, r = 7 + 27 * Math.sqrt(c.volume / vmax), rgb = buy ? BUY : SELL;
      cx.beginPath(); cx.arc(x, y, r, 0, Math.PI * 2); cx.fillStyle = `rgba(${rgb},.42)`; cx.fill(); cx.lineWidth = 1.2; cx.strokeStyle = `rgba(${rgb},.85)`; cx.stroke();
      cx.beginPath(); cx.arc(x, y, r * 0.42, 0, Math.PI * 2); cx.fillStyle = `rgba(${rgb},.28)`; cx.fill();
      if (r >= 17) { cx.fillStyle = "#16181D"; cx.textAlign = "center"; cx.textBaseline = "middle"; cx.fillText(fmtSize(c.volume), x, y + 0.5); }
    }
  }
  cx.restore();
}
(function loop() { try { draw(); } catch (e) { /* keep drawing */ } requestAnimationFrame(loop); })();
setInterval(() => {                                                                                       // live latency readout, left side
  const el = $("lat"); if (!el) return;
  if (!S.lat) { el.textContent = "latency: --"; return; }
  const age = Math.round(performance.now() - S.lat.at), ms = Math.round(S.lat.ms), col = ms < 300 ? "#1B8F5A" : ms < 1000 ? "#B7791F" : "#C0392B";
  el.innerHTML = `book latency <b style="color:${col}">${ms} ms</b> &middot; last update ${age} ms ago`;
}, 100);
setInterval(() => {
  let t = `<b>${S.symbol || ""}</b> &middot; 1m &middot; ${DEPTH[S.symbol] || 1} levels`;
  if (S.noSizes) t += ` &middot; <span style="color:#B7791F">this feed has no order sizes, so no resting-order lines</span>`;
  $("legend").innerHTML = t;
}, 1000);

// ---------- Filters menu ----------
$("fbtn").onclick = (e) => { e.stopPropagation(); const o = $("menu").classList.toggle("open"); $("fbtn").setAttribute("aria-expanded", o); };
document.addEventListener("click", (e) => { if (!$("menu").contains(e.target)) { $("menu").classList.remove("open"); $("fbtn").setAttribute("aria-expanded", false); } });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("menu").classList.remove("open"); });
$("trPct").value = S.trPct; $("rePct").value = S.rePct;
$("trPct").oninput = (e) => { S.trPct = +e.target.value; save(); refreshCuts(); };
$("rePct").oninput = (e) => { S.rePct = +e.target.value; save(); refreshCuts(); };
document.querySelectorAll("#srcSeg button").forEach((b) => b.onclick = () => switchSource(b.dataset.s));
switchSource(S.source);
$("reset").onclick = () => { S.trPct = 90; S.rePct = 90; $("trPct").value = 90; $("rePct").value = 90; save(); refreshCuts(); };

// ---------- server messages ----------
function buildChips(symbols) {
  const box = $("chips"); if (box.children.length) return;
  symbols.forEach((s) => {
    const b = document.createElement("button"); b.className = "chip"; b.dataset.s = s; b.title = s; b.textContent = LABEL[s] || s.slice(0, 3);
    b.onclick = () => { if (s !== S.symbol && socket.readyState === 1) socket.send(JSON.stringify({ type: "subscribe", symbol: s })); };
    box.appendChild(b);
  });
  const more = document.createElement("span"); more.className = "chip more"; more.textContent = "+2"; more.title = "ETHUSDT, EURUSD need a bigger plan"; box.appendChild(more);
}
function resetForSymbol(m) {
  S.last = S.prevLast = S.lastTime = null; S.bids = []; S.asks = []; S.samples = []; S.updates = S.zero = 0; S.noSizes = false; S.rest.clear(); S.ladder = null; S.ladderB = null; S.lastDeep = null; S.tlist = []; S.tdirty = true; S.deepOn = false; S.lineMin = S.lineMax = null; S.candles = []; S.flow.clear(); S.hadHistory = false;
  series.setData([]); showLast(); $("wait").classList.remove("gone");
  document.querySelectorAll(".chip[data-s]").forEach((c) => c.classList.toggle("on", c.dataset.s === m.symbol));
}
function setStatus(state, message) {
  S.state = state; const st = $("status"); st.className = "status " + (state === "connected" ? "live" : state === "error" ? "err" : "");
  $("statusText").textContent = state === "connected" ? "live" : (message || state);
  const b = $("banner"); b.textContent = state === "error" ? message : ""; b.classList.toggle("hidden", state !== "error"); fit();
}
function handle(m) {
  switch (m.type) {
    case "init": buildChips(m.symbols); if (S.symbol !== m.symbol) { S.symbol = m.symbol; resetForSymbol(m); } break;
    case "history": {
      setPrecision(m.dp); const oldLen = S.candles.length, vr = S.hadHistory ? ts.getVisibleLogicalRange() : null;
      S.candles = m.candles; series.setData(m.candles);
      if (m.candles.length) {
        const c = m.candles[m.candles.length - 1]; S.last = c.close; S.lastTime = c.time; showLast(); $("wait").classList.add("gone");
        if (vr && m.candles.length > oldLen) { const add = m.candles.length - oldLen; ts.setVisibleLogicalRange({ from: vr.from + add, to: vr.to + add }); }   // older page arrived: keep the same view
        else { applyLayout(); ts.scrollToRealTime(); }
        S.hadHistory = true; refreshCuts();
      }
      break;
    }
    case "book": if (m.dp !== S.dp) setPrecision(m.dp); processBook(m.bids, m.asks);
      if ((S.source === "alltick" || !S.ladderB) && performance.now() - S.ladderAt > 300) { S.ladderAt = performance.now(); allTickLadder(); } break;
    case "ladder": if (m.symbol === S.symbol) { S.ladderB = m; if (S.source === "binance") { S.ladder = m; renderLadder(); } } break;
    case "deep": if (m.symbol === S.symbol) processDeep(m); break;
    case "candle": onCandle(m); break;
    case "trade": onTrade(m); break;
    case "status": setStatus(m.state, m.message); break;
  }
}
let socket, retry;
function connect() {
  socket = new WebSocket(`ws://${location.host}/ws`);
  socket.onopen = () => clearTimeout(retry);
  socket.onclose = () => { setStatus("reconnecting", "page lost the server, retrying..."); retry = setTimeout(connect, 2000); };
  socket.onmessage = (ev) => handle(JSON.parse(ev.data));
}
fit(); connect();
