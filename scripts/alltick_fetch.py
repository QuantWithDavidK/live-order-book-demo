"""Download candles from AllTick and save them to CSV. Key is read from the environment, never hard-coded."""
import csv, json, os, uuid
from datetime import datetime, timezone
import requests

TOKEN = os.environ["ALLTICK_TOKEN"]          # set outside the code (see PDF page 3)
URL = "https://quote.alltick.co/quote-b-api/kline"   # forex / metals / crypto
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "database", "usdjpy_daily.csv")


def get_klines(code="EURUSD", kline_type=8, n=500, end_ts=0):
    """kline_type: 1=1m 2=5m 3=15m 4=30m 5=1h 6=2h 7=4h 8=daily 9=weekly 10=monthly"""
    q = {"trace": str(uuid.uuid4()),
         "data": {"code": code, "kline_type": kline_type,
                  "kline_timestamp_end": end_ts, "query_kline_num": n, "adjust_type": 0}}
    try:
        r = requests.get(URL, params={"token": TOKEN, "query": json.dumps(q)}, timeout=15)
        r.raise_for_status()
    except requests.RequestException as e:   # do NOT print e: its text contains the URL (+ your key)
        raise SystemExit(f"Request failed: {type(e).__name__}")
    body = r.json()
    if body.get("ret") != 200:
        raise SystemExit(f"AllTick error {body.get('ret')}: {body.get('msg')}")
    return body["data"]["kline_list"]


def save_csv(rows, path):
    rows = sorted(rows, key=lambda k: int(k["timestamp"]))        # oldest first
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["time_utc", "open", "high", "low", "close", "volume"])
        for k in rows:
            t = datetime.fromtimestamp(int(k["timestamp"]), timezone.utc).strftime("%Y-%m-%d %H:%M")
            w.writerow([t, k["open_price"], k["high_price"], k["low_price"], k["close_price"], k["volume"]])


if __name__ == "__main__":
    rows = get_klines("USDJPY", kline_type=8, n=500)
    save_csv(rows, OUT)
    print(f"saved {len(rows)} candles -> database/usdjpy_daily.csv")
