"""Prometheus metrics: HTTP traffic by route, and how fresh the price data is.

Served at GET /metrics. Caddy forwards only /api/v1/* to the backend, so the
internet cannot reach it; the host's Prometheus scrapes it through the loopback
port docker-compose.pi.yml publishes.

Each uvicorn worker is its own process. With PROMETHEUS_MULTIPROC_DIR set (the
Dockerfile sets it) every worker writes its counts to files there, and a scrape
sums them, whichever worker answers it. Without it (tests, a bare `uvicorn`)
the counts live in this process.
"""

import logging
import os
import time
from datetime import datetime, time as dtime, timezone

_MULTIPROC_DIR = os.environ.get("PROMETHEUS_MULTIPROC_DIR")
if _MULTIPROC_DIR:
    # Must exist before the first sample is written, or that request fails.
    os.makedirs(_MULTIPROC_DIR, exist_ok=True)

from prometheus_client import (  # noqa: E402  (reads PROMETHEUS_MULTIPROC_DIR at import)
    CONTENT_TYPE_LATEST,
    REGISTRY,
    CollectorRegistry,
    Counter,
    Histogram,
    generate_latest,
)
from prometheus_client.core import GaugeMetricFamily  # noqa: E402
from prometheus_client.multiprocess import MultiProcessCollector  # noqa: E402
from starlette.types import ASGIApp, Receive, Scope, Send  # noqa: E402

logger = logging.getLogger(__name__)

CONTENT_TYPE = CONTENT_TYPE_LATEST

# Labels are the route template ("/api/v1/portfolio/holdings/{holding_id}") and
# the status class, never the raw path or code: a scanner probing random URLs
# would otherwise mint a new time series per URL.
_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"}
UNMATCHED = "unmatched"

REQUESTS = Counter(
    "aspiro_http_requests_total",
    "HTTP requests answered, by route template and status class.",
    ["method", "route", "status"],
)
LATENCY = Histogram(
    "aspiro_http_request_duration_seconds",
    "Time to answer an HTTP request, by route template.",
    ["method", "route"],
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)


def _route_template(scope: Scope) -> str:
    """The matched route as a template, e.g. /api/v1/portfolio/holdings/{holding_id}.

    The router writes the matched route into this same scope dict; a request
    turned away before routing (404, 429) has none. FastAPI keeps a nested
    router's own route there, whose path lacks the include prefixes
    ("/holdings/{holding_id}"), so the prefix is read off the real path: it is
    whatever precedes the route's own part.
    """
    route = scope.get("route")
    path_format = getattr(route, "path_format", None)
    if path_format is None:
        return UNMATCHED
    params = {k: str(v) for k, v in (scope.get("path_params") or {}).items()}
    path = scope.get("path", "")
    try:
        own = path_format.format(**params)
    except (KeyError, IndexError, ValueError):
        return path_format
    if not path.endswith(own):
        return path_format
    prefix = path[: len(path) - len(own)]
    # A parameter of an include prefix (/loans/{loan_id}/...) is in path_params
    # but not in the route's own template.
    names = {v: k for k, v in params.items() if "{%s}" % k not in path_format}
    if names and prefix:
        prefix = "/".join(
            "{%s}" % names[seg] if seg in names else seg for seg in prefix.split("/")
        )
    return prefix + path_format


class MetricsMiddleware:
    """Count and time every HTTP request. Add it last, so it is the outermost."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        start = time.perf_counter()
        # "none": the request ended without an answer (the client left, or the
        # worker shut down), which is not a server error.
        status = "none"

        async def send_and_record_status(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = f"{message['status'] // 100}xx"
            await send(message)

        try:
            await self.app(scope, receive, send_and_record_status)
        except Exception:
            # Unhandled: Starlette's outermost error middleware turns it into
            # the 500 after we return, so this layer never sees that response.
            if status == "none":
                status = "5xx"
            raise
        finally:
            route = _route_template(scope)
            method = scope["method"] if scope["method"] in _METHODS else "other"
            REQUESTS.labels(method, route, status).inc()
            LATENCY.labels(method, route).observe(time.perf_counter() - start)


def _day_start(day) -> float:
    return datetime.combine(day, dtime.min, tzinfo=timezone.utc).timestamp()


class _LiveCollector:
    """Values read from the database at scrape time, so no worker caches them."""

    def __init__(self, database_up: bool, freshness: list):
        self.database_up = database_up
        self.freshness = freshness

    def collect(self):
        up = GaugeMetricFamily(
            "aspiro_database_up", "1 if this scrape could query the database, else 0."
        )
        up.add_metric([], 1 if self.database_up else 0)
        yield up

        newest = GaugeMetricFamily(
            "aspiro_price_newest_date_seconds",
            "Unix time of the start (UTC) of the newest day with a stored price, per market.",
            labels=["market"],
        )
        written = GaugeMetricFamily(
            "aspiro_price_last_write_seconds",
            "Unix time a price row was last written, per market.",
            labels=["market"],
        )
        for market, newest_day, last_write in self.freshness:
            if newest_day is not None:
                newest.add_metric([market], _day_start(newest_day))
            if last_write is not None:
                written.add_metric([market], last_write.timestamp())
        yield newest
        yield written

        info = GaugeMetricFamily(
            "aspiro_build_info", "Always 1; the commit label is the image's build SHA.",
            labels=["commit"],
        )
        info.add_metric([os.getenv("GIT_SHA", "unknown")], 1)
        yield info


async def _read_live() -> _LiveCollector:
    # Imported here: the database module builds the engine at import time.
    from app.core.database import async_session
    from app.modules.portfolio.historical_price_repository import HistoricalPriceRepository

    try:
        async with async_session() as db:
            freshness = await HistoricalPriceRepository(db).freshness_by_market()
        return _LiveCollector(True, freshness)
    except Exception as e:
        logger.warning("metrics: could not read price freshness: %s", e)
        return _LiveCollector(False, [])


async def render() -> bytes:
    """The text a scrape gets: the request counters plus a live database read."""
    if _MULTIPROC_DIR:
        counters = CollectorRegistry()
        MultiProcessCollector(counters)
    else:
        counters = REGISTRY
    live = CollectorRegistry(auto_describe=False)
    live.register(await _read_live())
    return generate_latest(counters) + generate_latest(live)
