#!/usr/bin/env python3
"""Download checksum-verified Binance Vision USD-M Futures archives for paper backtests."""
import argparse
import csv
import hashlib
import io
import json
import sys
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone

BASE = "https://data.binance.vision/data/futures/um"
INTERVAL_MS = {"1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "6h": 21_600_000, "8h": 28_800_000, "12h": 43_200_000, "1d": 86_400_000}

def get_bytes(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Quantune-Futures-Paper-Research/1.0"})
    with urllib.request.urlopen(req, timeout=60) as response:
        return response.read()

def download_verified(url):
    payload = get_bytes(url)
    checksum_text = get_bytes(url + ".CHECKSUM").decode("utf-8", errors="replace").strip()
    expected = checksum_text.split()[0].lower()
    actual = hashlib.sha256(payload).hexdigest()
    if expected != actual:
        raise RuntimeError("SHA-256 checksum mismatch: " + url)
    return payload

def months_between(start, end):
    current = date(start.year, start.month, 1)
    last = date(end.year, end.month, 1)
    while current <= last:
        yield current.strftime("%Y-%m")
        current = date(current.year + (current.month == 12), 1 if current.month == 12 else current.month + 1, 1)

def csv_rows(zip_bytes):
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
        names = [n for n in archive.namelist() if n.lower().endswith(".csv")]
        if len(names) != 1:
            raise RuntimeError("Expected one CSV in Binance archive, found: " + repr(names))
        raw = archive.read(names[0]).decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(raw)))
    if rows and rows[0] and not rows[0][0].strip().replace(".", "", 1).isdigit():
        rows = rows[1:]
    return rows

def load_klines(symbol, interval, dataset, start_ms, end_ms, months, data_start_ms=None):
    bars = {}
    for month in months:
        filename = f"{symbol}-{interval}-{month}.zip"
        url = f"{BASE}/monthly/{dataset}/{symbol}/{interval}/{filename}"
        for row in csv_rows(download_verified(url)):
            if len(row) < 7:
                continue
            try:
                bar = {
                    "openTime": int(float(row[0])),
                    "open": float(row[1]), "high": float(row[2]),
                    "low": float(row[3]), "close": float(row[4]),
                    "volume": float(row[5]), "closeTime": int(float(row[6]))
                }
            except (ValueError, TypeError):
                continue
            if (start_ms if data_start_ms is None else data_start_ms) <= bar["openTime"] <= end_ms and bar["closeTime"] <= end_ms:
                bars[bar["openTime"]] = bar
    return sorted(bars.values(), key=lambda item: item["openTime"])

def load_funding(symbol, start_ms, end_ms, months):
    rows_by_time = {}
    for month in months:
        filename = f"{symbol}-fundingRate-{month}.zip"
        url = f"{BASE}/monthly/fundingRate/{symbol}/{filename}"
        for row in csv_rows(download_verified(url)):
            if len(row) < 3:
                continue
            try:
                funding_time = int(float(row[0]))
                rate = float(row[2])
            except (ValueError, TypeError):
                continue
            if start_ms <= funding_time <= end_ms:
                rows_by_time[funding_time] = {"fundingTime": funding_time, "fundingRate": rate}
    return sorted(rows_by_time.values(), key=lambda item: item["fundingTime"])

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", required=True, help="UTC start date YYYY-MM-DD")
    parser.add_argument("--end", required=True, help="UTC end date YYYY-MM-DD")
    parser.add_argument("--symbols", default="BTCUSDT,ETHUSDT,SOLUSDT,WIFUSDT")
    parser.add_argument("--interval", default="5m", choices=sorted(INTERVAL_MS))
    parser.add_argument("--output", default="futures-archive-data.json")
    args = parser.parse_args()
    start_date = date.fromisoformat(args.start)
    end_date = date.fromisoformat(args.end)
    if end_date < start_date:
        parser.error("--end must be on or after --start")
    symbols = list(dict.fromkeys(x.strip().upper() for x in args.symbols.split(",") if x.strip()))
    if not symbols or any(not s.endswith("USDT") or not s.isalnum() for s in symbols):
        parser.error("Only explicit USDT perpetual symbols are accepted")
    interval_ms = INTERVAL_MS[args.interval]
    start_ms = int(datetime.combine(start_date, datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000)
    end_ms = int(datetime.combine(end_date + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000) - 1
    months = list(months_between(start_date, end_date))
    result = {
        "source": "BINANCE_VISION_CHECKSUM_VERIFIED_USDM_ARCHIVE",
        "interval": args.interval, "startTime": start_ms, "endTime": end_ms,
        "symbols": symbols, "contractInfoBySymbol": None,
        "fundingMarkPriceMethod": "PREVIOUS_CLOSED_5M_MARK_PRICE_CLOSE_APPROXIMATION",
        "candlesBySymbol": {}, "markPriceCandlesBySymbol": {},
        "fundingBySymbol": {}, "coverageBySymbol": {}
    }
    for symbol in symbols:
        print(f"Downloading {symbol} contract, mark-price and funding archives...", file=sys.stderr)
        contract = load_klines(symbol, args.interval, "klines", start_ms, end_ms, months)
        mark = load_klines(symbol, args.interval, "markPriceKlines", start_ms, end_ms, months, data_start_ms=start_ms - interval_ms)
        funding = load_funding(symbol, start_ms, end_ms, months)
        if not contract or not mark:
            raise RuntimeError(f"{symbol}: Binance archive returned no contract or mark-price candles")
        mark_by_close = {bar["closeTime"]: bar["close"] for bar in mark}
        mark_closes = sorted(mark_by_close)
        for item in funding:
            eligible = [t for t in mark_closes if t < item["fundingTime"]]
            if not eligible:
                raise RuntimeError(f"{symbol}: no prior mark-price candle for funding at {item['fundingTime']}")
            item["markPrice"] = mark_by_close[eligible[-1]]
        expected_first = ((start_ms + interval_ms - 1) // interval_ms) * interval_ms
        expected_last = ((end_ms - interval_ms + 1) // interval_ms) * interval_ms
        expected = max(0, (expected_last - expected_first) // interval_ms + 1)
        coverage = round(len(contract) / expected * 100, 4) if expected else 100.0
        relevant_mark_count = sum(1 for bar in mark if bar["openTime"] >= start_ms)\n        mark_coverage = round(relevant_mark_count / expected * 100, 4) if expected else 100.0
        if coverage < 99.5 or mark_coverage < 99.5:
            raise RuntimeError(f"{symbol}: archive coverage below 99.5% (contract={coverage}%, mark={mark_coverage}%)")
        result["candlesBySymbol"][symbol] = contract
        result["markPriceCandlesBySymbol"][symbol] = mark
        result["fundingBySymbol"][symbol] = funding
        result["coverageBySymbol"][symbol] = {
            "contract": {"expectedCandles": expected, "receivedCandles": len(contract), "coveragePct": coverage},
            "markPrice": {"expectedCandles": expected, "receivedCandles": relevant_mark_count, "coveragePct": mark_coverage},
            "fundingRows": len(funding)
        }
        print(f"{symbol}: contract={len(contract)} mark={len(mark)} funding={len(funding)}", file=sys.stderr)
    with open(args.output, "w", encoding="utf-8") as output:
        json.dump(result, output, separators=(",", ":"))
    print(f"Wrote {args.output}", file=sys.stderr)

if __name__ == "__main__":
    main()
