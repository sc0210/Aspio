"""GET /metrics: request counts by route template, and price freshness read live."""

import asyncio
from datetime import date, datetime, timezone
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from prometheus_client import REGISTRY, generate_latest

from app.core.metrics import MetricsMiddleware
from app.main import app
from app.modules.portfolio.historical_price_repository import HistoricalPriceRepository

pytestmark = pytest.mark.unit


def _sample(text: str, name: str, **labels) -> float | None:
    """The value of one sample in Prometheus text output, or None if absent."""
    want = ",".join(f'{k}="{v}"' for k, v in labels.items())
    prefix = f"{name}{{{want}}} " if labels else f"{name} "
    for line in text.splitlines():
        if line.startswith(prefix):
            return float(line[len(prefix):])
    return None


@pytest.fixture
def client(monkeypatch):
    async def no_prices(self):
        return []

    monkeypatch.setattr(HistoricalPriceRepository, "freshness_by_market", no_prices)
    return TestClient(app)


def test_counts_requests_by_route_template_not_raw_path(client):
    holding = uuid4()
    probe = f"/no-such-page-{uuid4().hex}"
    before = client.get("/metrics").text
    client.get("/health")
    client.get(f"/api/v1/portfolio/holdings/{holding}")  # nested router + include prefixes
    client.get(probe)

    text = client.get("/metrics").text
    health = dict(method="GET", route="/health", status="2xx")
    assert _sample(text, "aspiro_http_requests_total", **health) == (
        _sample(before, "aspiro_http_requests_total", **health) or 0
    ) + 1
    assert '{method="GET",route="/api/v1/portfolio/holdings/{holding_id}",status="' in text
    assert _sample(
        text, "aspiro_http_requests_total", method="GET", route="unmatched", status="4xx"
    ) >= 1
    # A URL never becomes a label: a scanner cannot mint a series per path.
    assert str(holding) not in text and probe not in text
    assert _sample(
        text, "aspiro_http_request_duration_seconds_count", method="GET", route="/health"
    ) >= 1


def test_reports_price_freshness_per_market(client, monkeypatch):
    async def prices(self):
        return [
            ("TW", date(2026, 12, 9), datetime(2026, 12, 9, 22, 0, tzinfo=timezone.utc)),
            ("CRYPTO", date(2026, 12, 4), datetime(2026, 12, 9, 22, 0, tzinfo=timezone.utc)),
        ]

    monkeypatch.setattr(HistoricalPriceRepository, "freshness_by_market", prices)
    response = client.get("/metrics")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    text = response.text
    assert _sample(text, "aspiro_database_up") == 1
    assert _sample(text, "aspiro_price_newest_date_seconds", market="CRYPTO") == (
        datetime(2026, 12, 4, tzinfo=timezone.utc).timestamp()
    )
    assert _sample(text, "aspiro_price_last_write_seconds", market="TW") == (
        datetime(2026, 12, 9, 22, 0, tzinfo=timezone.utc).timestamp()
    )


def test_a_database_failure_is_a_zero_not_a_500(client, monkeypatch):
    async def down(self):
        raise ConnectionRefusedError("database is down")

    monkeypatch.setattr(HistoricalPriceRepository, "freshness_by_market", down)
    response = client.get("/metrics")

    assert response.status_code == 200
    assert _sample(response.text, "aspiro_database_up") == 0
    assert "aspiro_price_newest_date_seconds{" not in response.text
    assert "aspiro_http_requests_total" in response.text


@pytest.mark.parametrize(
    "error, expected",
    [(RuntimeError("handler crashed"), "5xx"), (asyncio.CancelledError(), "none")],
)
def test_a_crash_is_5xx_but_an_abandoned_request_is_not(error, expected):
    async def app_that_fails(scope, receive, send):
        raise error

    middleware = MetricsMiddleware(app_that_fails)
    scope = {"type": "http", "method": "GET", "path": f"/x-{uuid4().hex}"}
    labels = dict(method="GET", route="unmatched", status=expected)
    before = _sample(generate_latest(REGISTRY).decode(), "aspiro_http_requests_total", **labels) or 0

    with pytest.raises(type(error)):
        asyncio.run(middleware(scope, None, None))

    after = _sample(generate_latest(REGISTRY).decode(), "aspiro_http_requests_total", **labels)
    assert after == before + 1


def test_not_in_the_public_api_schema(client):
    assert "/metrics" not in app.openapi()["paths"]
