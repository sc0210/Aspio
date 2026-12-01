"""/portfolio/daily-performance end to end on seeded rows.

test_daily_performance_correctness.py checks replicas of the algorithm; this
drives the real endpoint. Three portfolio holdings:

- 0050: 10 units, TWD, a close of 100 every day          → NT$1,000
- AAPL: 2 units, USD, no price history, current price 50 → NT$3,000 at 30
- 2330: 1 unit bought on day D, close 600 from D on      → NT$600 from D

plus an Emergency-wallet holding, which must not count. The background price
refresh and FX are stubbed.
"""

from datetime import datetime, time, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.modules.portfolio.historical_price_repository import _hist_cache
from app.modules.portfolio.models import (
    HistoricalPrice,
    HoldingWalletType,
    Portfolio,
    PortfolioHolding,
)
from app.modules.portfolio.routers import performance_history
from app.utils.datetime_helpers import business_today
from app.utils.exchange_rate_service import ExchangeRateService

pytestmark = [pytest.mark.asyncio, pytest.mark.api]
DAYS = 10


def _last_weekday_before(day):
    day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    async def no_refresh(user_id):
        return None

    async def rate(self, from_currency, to_currency):
        return Decimal("30") if from_currency == "USD" else Decimal("1")

    monkeypatch.setattr(performance_history, "_refresh_prices_background", no_refresh)
    monkeypatch.setattr(ExchangeRateService, "get_exchange_rate", rate)
    # Batch price reads are cached module-wide; a stale entry from another
    # test would answer for this one.
    _hist_cache.clear()
    yield
    _hist_cache.clear()


@pytest_asyncio.fixture
async def portfolio(async_session, test_user):
    today = business_today()
    bought = _last_weekday_before(today)
    pf = Portfolio(id=uuid4(), user_id=test_user.id, name="P", currency="TWD", is_active=True, is_default=True)
    async_session.add(pf)
    await async_session.flush()

    def holding(symbol, qty, avg, price, currency, market, purchased, wallet=HoldingWalletType.PORTFOLIO):
        value = Decimal(qty) * Decimal(price)
        return PortfolioHolding(
            id=uuid4(), portfolio_id=pf.id, user_id=test_user.id, symbol=symbol, name=f"{symbol} name",
            type="stock", exchange="X", currency=currency, market=market, wallet_type=wallet,
            quantity=Decimal(qty), average_cost=Decimal(avg), current_price=Decimal(price),
            total_cost=Decimal(qty) * Decimal(avg), total_value=value, gain_loss=Decimal("0"),
            gain_loss_percentage=Decimal("0"), is_active=True,
            purchase_date=datetime.combine(purchased, time.min, tzinfo=timezone.utc),
        )

    long_ago = today - timedelta(days=60)
    async_session.add_all(
        [
            holding("0050", "10", "80", "100", "TWD", "TW", long_ago),
            holding("AAPL", "2", "40", "50", "USD", "US", long_ago),
            holding("2330", "1", "500", "600", "TWD", "TW", bought),
            holding("00878", "100", "20", "20", "TWD", "TW", long_ago, wallet=HoldingWalletType.EMERGENCY),
        ]
    )
    day = today - timedelta(days=DAYS + 15)
    while day <= today:
        async_session.add(HistoricalPrice(symbol="0050", market="TW", date=day, close=Decimal("100"), source="t", currency="TWD"))
        if day >= bought:
            async_session.add(HistoricalPrice(symbol="2330", market="TW", date=day, close=Decimal("600"), source="t", currency="TWD"))
        day += timedelta(days=1)
    await async_session.commit()
    return bought.isoformat()


def _series(client):
    r = client.get("/api/v1/portfolio/daily-performance", params={"days": DAYS})
    assert r.status_code == 200, r.text
    return r.json()["data"]


async def test_values_cost_basis_and_capital_added(authenticated_client, portfolio):
    bought = portfolio
    points = {p["date"]: p for p in _series(authenticated_client)}
    assert points, "expected weekday points in the window"

    for day, p in points.items():
        held_2330 = day >= bought
        # 1,000 + 3,000 (+ 600 once bought); Emergency holding never counts.
        assert p["value"] == pytest.approx(4000 + (600 if held_2330 else 0)), day
        # 800 + 2,400 (+ 500 once bought)
        assert p["costBasis"] == pytest.approx(3200 + (500 if held_2330 else 0)), day
        assert {h["symbol"] for h in p["topHoldings"]} <= {"0050", "AAPL", "2330"}

    buy_day = points[bought]
    # Money put in is not a gain: the day's change excludes the new lot,
    # which is still listed among the day's holdings.
    assert buy_day["change"] == pytest.approx(0)
    assert {h["symbol"]: h["change"] for h in buy_day["topHoldings"]}["2330"] == pytest.approx(0)
    assert buy_day["capitalAdded"] == pytest.approx(500)
    assert buy_day["purchases"] == [{"symbol": "2330", "name": "2330 name", "cost": 500.0}]
    assert all(p["capitalAdded"] == 0 for d, p in points.items() if d != bought)


async def test_values_are_twd_whatever_the_portfolio_currency(authenticated_client, async_session, portfolio):
    """Portfolios are created with currency "USD" by default, and the series
    followed it: the dashboard's P&L calendar, which formats TWD, showed a
    NT$16k day as "+519". The series is TWD, as GET /portfolio/ reports."""
    from sqlalchemy import update

    await async_session.execute(update(Portfolio).values(currency="USD"))
    await async_session.commit()
    bought = portfolio
    for day, p in {p["date"]: p for p in _series(authenticated_client)}.items():
        assert p["value"] == pytest.approx(4000 + (600 if day >= bought else 0)), day


async def test_only_today_priced_from_a_live_quote_is_provisional(authenticated_client, portfolio):
    today = business_today().isoformat()
    for p in _series(authenticated_client):
        # AAPL has no close on any day; only on today does that come from the
        # live quote branch. Earlier days use the no-history fallback.
        assert p["provisional"] is (p["date"] == today)


async def test_weekends_are_left_out(authenticated_client, portfolio):
    from datetime import date

    assert all(date.fromisoformat(p["date"]).weekday() < 5 for p in _series(authenticated_client))


async def test_no_price_history_returns_empty(authenticated_client, async_session, portfolio):
    from sqlalchemy import delete

    await async_session.execute(delete(HistoricalPrice))
    await async_session.commit()
    body = authenticated_client.get("/api/v1/portfolio/daily-performance", params={"days": DAYS}).json()
    assert body["data"] == []
    assert "Sync Historical Data" in body["message"]


async def test_without_holdings_returns_empty(authenticated_client):
    assert _series(authenticated_client) == []


async def test_a_failure_is_an_error_not_an_invented_series(authenticated_client, portfolio, monkeypatch):
    # This used to answer any failure with a straight line from 95% to 100% of
    # the current value, which charted as a calm month.
    async def boom(self, *a, **kw):
        raise RuntimeError("price store down")

    from app.modules.portfolio.historical_price_service import HistoricalPriceService

    monkeypatch.setattr(HistoricalPriceService, "get_batch_price_range", boom)
    r = authenticated_client.get("/api/v1/portfolio/daily-performance", params={"days": DAYS})
    assert r.status_code == 500
    assert "data" not in r.json() or not r.json().get("data")


async def test_foreign_holdings_use_each_days_fx_and_cost_keeps_the_purchase_rate(
    authenticated_client, async_session, portfolio
):
    """Every day used to be converted at today's live rate, so FX moves never
    showed and the chart disagreed with TWR. With a stored TWD=X series, AAPL
    (2 × US$50) is worth 2 × 50 × that day's rate; its cost (2 × US$40) stays at
    the rate on the day it was bought."""
    bought = portfolio
    today = business_today()
    day = today - timedelta(days=75)
    while day <= today:
        rate = Decimal("32") if day.isoformat() >= bought else Decimal("30")
        async_session.add(HistoricalPrice(symbol="TWD=X", market="FX", date=day, close=rate,
                                          source="t", currency="TWD"))
        day += timedelta(days=1)
    await async_session.commit()
    _hist_cache.clear()

    today_str = today.isoformat()
    for d, p in {p["date"]: p for p in _series(authenticated_client)}.items():
        # Today is at the live rate (stubbed to 30), as the page's own total is:
        # the stored series has no close for today yet.
        rate = 30 if d == today_str else (32 if d >= bought else 30)
        aapl = 2 * 50 * rate
        assert p["value"] == pytest.approx(1000 + aapl + (600 if d >= bought else 0)), d
        # 0050 cost 800 + AAPL 2 × 40 at the purchase-day rate (30) + 2330 once bought.
        assert p["costBasis"] == pytest.approx(800 + 2400 + (500 if d >= bought else 0)), d


async def test_a_weekend_buy_is_the_next_weekdays_purchase_not_its_gain(
    authenticated_client, async_session, test_user, portfolio
):
    """Weekend points are not sent. A lot bought on a Saturday used to land in
    Monday's value with nothing subtracting it, so the calendar showed the money
    put in as Monday's gain (and as the period's best day)."""
    today = business_today()
    saturday = today - timedelta(days=(today.weekday() - 5) % 7 or 7)
    monday = saturday + timedelta(days=2)
    if monday > today:
        saturday -= timedelta(days=7)
        monday -= timedelta(days=7)
    pf = (await async_session.execute(select(Portfolio).where(Portfolio.user_id == test_user.id))).scalar_one()
    async_session.add(
        PortfolioHolding(
            id=uuid4(), portfolio_id=pf.id, user_id=test_user.id, symbol="2454", name="2454 name",
            type="stock", exchange="X", currency="TWD", market="TW", wallet_type=HoldingWalletType.PORTFOLIO,
            quantity=Decimal("1"), average_cost=Decimal("900"), current_price=Decimal("1000"),
            total_cost=Decimal("900"), total_value=Decimal("1000"), gain_loss=Decimal("0"),
            gain_loss_percentage=Decimal("0"), is_active=True,
            purchase_date=datetime.combine(saturday, time.min, tzinfo=timezone.utc),
        )
    )
    day = saturday
    while day <= today:
        async_session.add(HistoricalPrice(symbol="2454", market="TW", date=day, close=Decimal("1000"), source="t", currency="TWD"))
        day += timedelta(days=1)
    await async_session.commit()
    _hist_cache.clear()

    points = {p["date"]: p for p in _series(authenticated_client)}
    mon = points[monday.isoformat()]
    fixture_buy = 500 if portfolio == monday.isoformat() else 0  # the fixture's 2330 lot
    assert mon["change"] == pytest.approx(0)
    assert mon["capitalAdded"] == pytest.approx(900 + fixture_buy)
    assert "2454" in {p["symbol"] for p in mon["purchases"]}
    movers = {h["symbol"]: h for h in mon["topHoldings"]}
    assert movers["2454"]["change"] == pytest.approx(0)
    assert movers["2454"]["value"] == pytest.approx(1000)
