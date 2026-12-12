#!/usr/bin/env python3
"""Build frontend/src/data/housingMap.json: Taiwan's county outlines (and the
townships of 新竹縣) with the median home price of each, for the
/housing price map.

Stdlib only, run by hand when a new quarter is out:

    python backend/scripts/build_housing_map.py 115S3 115S2 115S1 114S4

Prices: 內政部不動產交易實價查詢服務網 open data (政府資料開放授權條款), the
quarters named on the command line. A sale counts when it is a building with
its land (房地), for living in (住家用 / 住商用), with a price, and is not a
sale between relatives or other special relationships, a distressed or
auction sale, or a pre-sale contract (the b files are never read).

Outlines: taiwan-atlas 2021.9.20 (MIT, Daniel Kao), the Mercator-projected
1:10,000 TopoJSON of the Ministry of the Interior's boundaries.
"""
from __future__ import annotations

import csv
import io
import json
import math
import statistics
import sys
import urllib.request
import zipfile
from datetime import date, timedelta
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "data" / "housingMap.json"
LVR_URL = "https://plvr.land.moi.gov.tw/DownloadSeason?season={season}&type=zip&fileName=lvr_landcsv.zip"
ATLAS_URL = "https://cdn.jsdelivr.net/npm/taiwan-atlas@2021.9.20/{name}-mercator-10t.json"
DRILL = ("J",)  # 新竹縣: townships drawn too. 新竹市 files no district (its
# addresses read "新竹市新竹市…"), so it stays one region with the city-wide median.
SPARSE = 20  # fewer sales than this: the median is shown, flagged as thin
INSETS = ("W", "Z")  # 金門縣, 連江縣: far off the main island, drawn as insets
WIDTH = 1000.0
PING = 3.305785  # m² per 坪

EXCLUDE_NOTES = ("親友", "特殊關係", "員工", "共有人", "二親等", "瑕疵", "急買急賣", "債權債務", "法拍", "標讓售", "政府機關")
EXCLUDE_TYPES = ("工廠", "廠辦", "倉庫", "店面", "辦公商業大樓", "其他")


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "aspiro-housing-map"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def roc_date(s: str) -> date | None:
    s = s.strip()
    if len(s) < 7 or not s.isdigit():
        return None
    try:
        return date(int(s[:-4]) + 1911, int(s[-4:-2]), int(s[-2:]))
    except ValueError:
        return None


def sales(seasons: list[str]) -> list[dict]:
    """Residential sales in the quarters, one row per 編號."""
    rows: dict[str, dict] = {}
    for season in seasons:
        z = zipfile.ZipFile(io.BytesIO(fetch(LVR_URL.format(season=season))))
        for name in z.namelist():
            if not name.endswith("_lvr_land_a.csv"):
                continue
            county = name[0].upper()
            reader = csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig"))
            next(reader, None)  # the English header row
            for r in reader:
                if not r["交易標的"].startswith("房地"):
                    continue
                if "住" not in r["主要用途"] or any(t in r["建物型態"] for t in EXCLUDE_TYPES):
                    continue
                if any(n in r["備註"] for n in EXCLUDE_NOTES):
                    continue
                price = float(r["總價元"] or 0)
                when = roc_date(r["交易年月日"])
                if price <= 0 or when is None:
                    continue
                unit = float(r["單價元平方公尺"] or 0)
                rows[r["編號"]] = {"county": county, "town": r["鄉鎮市區"], "price": price, "unit": unit, "date": when}
    if not rows:
        sys.exit("no sales read: check the season names")
    # A quarter's file also carries late reports of older sales: keep the last year.
    latest = max(r["date"] for r in rows.values())
    return [r for r in rows.values() if r["date"] > latest - timedelta(days=365)]


def stats(rs: list[dict]) -> dict:
    prices = sorted(r["price"] for r in rs)
    units = [r["unit"] for r in rs if r["unit"] > 0]
    q = statistics.quantiles(prices, n=4) if len(prices) >= 4 else [prices[0], prices[len(prices) // 2], prices[-1]]
    return {
        "median": round(statistics.median(prices), -4),
        "p25": round(q[0], -4),
        "p75": round(q[2], -4),
        "pingPrice": round(statistics.median(units) * PING, -3) if units else None,
        "n": len(prices),
        "sparse": len(prices) < SPARSE,
    }


# ── TopoJSON → SVG paths ────────────────────────────────────────────────────

def decode_arcs(topo: dict) -> list[list[tuple[float, float]]]:
    (sx, sy), (tx, ty) = topo["transform"]["scale"], topo["transform"]["translate"]
    out = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sx + tx, y * sy + ty))
        out.append(pts)
    return out


def ring(arcs, idx: list[int]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in idx:
        a = arcs[i] if i >= 0 else arcs[~i][::-1]
        pts.extend(a[1:] if pts else a)
    return pts


def polygons(arcs, geom: dict) -> list[list[list[tuple[float, float]]]]:
    if geom["type"] == "Polygon":
        return [[ring(arcs, r) for r in geom["arcs"]]]
    if geom["type"] == "MultiPolygon":
        return [[ring(arcs, r) for r in p] for p in geom["arcs"]]
    return []


def area(pts) -> float:
    return 0.5 * sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))


def centroid(pts) -> tuple[float, float]:
    a = area(pts) or 1e-9
    cx = sum((x0 + x1) * (x0 * y1 - x1 * y0) for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1])) / (6 * a)
    cy = sum((y0 + y1) * (x0 * y1 - x1 * y0) for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1])) / (6 * a)
    return cx, cy


def simplify_ring(pts, tol: float):
    """A closed ring: split at the point farthest from the start, since a line
    from a point to itself measures nothing and would drop the whole ring."""
    if len(pts) < 4:
        return pts
    x0, y0 = pts[0]
    k = max(range(len(pts)), key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2)
    return simplify(pts[: k + 1], tol) + simplify(pts[k:], tol)[1:]


def simplify(pts, tol: float):
    """Douglas–Peucker, iterative, on an open line."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x0, y0), (x1, y1) = pts[i], pts[j]
        dx, dy = x1 - x0, y1 - y0
        norm = math.hypot(dx, dy) or 1e-12
        far, at = 0.0, -1
        for k in range(i + 1, j):
            d = abs(dy * (pts[k][0] - x0) - dx * (pts[k][1] - y0)) / norm
            if d > far:
                far, at = d, k
        if far > tol and at > 0:
            keep[at] = True
            stack += [(i, at), (at, j)]
    return [p for p, k in zip(pts, keep) if k]


class Frame:
    """Fits the main island (plus Penghu) to WIDTH; insets go top-left."""

    def __init__(self, shapes: dict[str, list]):
        main = [p for cid, polys in shapes.items() if cid not in INSETS for poly in polys for p in poly[0]]
        self.x0, self.y0 = min(x for x, _ in main), min(y for _, y in main)
        self.k = WIDTH / (max(x for x, _ in main) - self.x0)
        self.h = (max(y for _, y in main) - self.y0) * self.k
        self.shift: dict[str, tuple[float, float]] = {}
        # Each inset county is moved, whole, to a slot down the left edge.
        for slot, cid in enumerate(INSETS):
            pts = [p for poly in shapes.get(cid, []) for p in poly[0]]
            if not pts:
                continue
            bx, by = min(x for x, _ in pts), min(y for _, y in pts)
            self.shift[cid] = (self.x0 + 15 / self.k - bx, self.y0 + (20 + slot * 110) / self.k - by)

    def xy(self, cid: str, p) -> tuple[float, float]:
        sx, sy = self.shift.get(cid, (0.0, 0.0))
        return round((p[0] + sx - self.x0) * self.k, 1), round((p[1] + sy - self.y0) * self.k, 1)


def shape(frame: Frame, cid: str, polys, tol: float, min_area: float) -> tuple[str, list[float]]:
    parts, best, best_a = [], None, 0.0
    for poly in polys:
        outer = [frame.xy(cid, p) for p in poly[0]]
        a = abs(area(outer))
        if a < min_area:
            continue  # an islet too small to see
        if a > best_a:
            best, best_a = outer, a
        for r in poly:
            pts = simplify_ring([frame.xy(cid, p) for p in r], tol)
            if len(pts) >= 3:
                parts.append("M" + "L".join(f"{x:g},{y:g}" for x, y in pts) + "Z")
    c = centroid(best) if best else (0.0, 0.0)
    return "".join(parts), [round(c[0], 1), round(c[1], 1)]


def main(seasons: list[str]) -> None:
    rs = sales(seasons)
    counties_topo = json.loads(fetch(ATLAS_URL.format(name="counties")))
    towns_topo = json.loads(fetch(ATLAS_URL.format(name="towns")))
    c_arcs, t_arcs = decode_arcs(counties_topo), decode_arcs(towns_topo)
    c_geoms = counties_topo["objects"]["counties"]["geometries"]
    shapes = {g["properties"]["COUNTYID"]: polygons(c_arcs, g) for g in c_geoms}
    frame = Frame(shapes)

    counties = []
    for g in c_geoms:
        p = g["properties"]
        cid = p["COUNTYID"]
        d, c = shape(frame, cid, shapes[cid], tol=1.2, min_area=4)
        mine = [r for r in rs if r["county"] == cid]
        counties.append({"id": cid, "name": p["COUNTYNAME"], "d": d, "c": c, "inset": cid in INSETS,
                         **(stats(mine) if mine else {"median": None, "n": 0, "sparse": True})})

    towns: dict[str, list] = {}
    for g in towns_topo["objects"]["towns"]["geometries"]:
        p = g["properties"]
        cid = p["COUNTYID"]
        if cid not in DRILL:
            continue
        d, c = shape(frame, cid, polygons(t_arcs, g), tol=0.4, min_area=0.5)
        town = p["TOWNNAME"]
        mine = [r for r in rs if r["county"] == cid and r["town"] == town]
        towns.setdefault(cid, []).append({"id": p["TOWNID"], "name": p["TOWNNAME"], "d": d, "c": c,
                                          **(stats(mine) if mine else {"median": None, "n": 0, "sparse": True})})

    latest = max(r["date"] for r in rs)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "source": "內政部不動產交易實價查詢服務網",
        "outlines": "taiwan-atlas (MIT), 內政部國土測繪中心",
        "quarters": seasons,
        "through": latest.isoformat(),
        "sales": len(rs),
        "width": WIDTH,
        "height": round(frame.h, 1),
        "counties": counties,
        "towns": towns,
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{OUT}: {len(rs)} sales through {latest}, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1:])
