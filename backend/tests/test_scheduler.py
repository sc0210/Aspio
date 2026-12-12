"""Unit tests for the background scheduler module."""

import pytest


@pytest.mark.unit
def test_scheduler_user_is_sqlalchemy_model():
    """Scheduler jobs query select(User.id) — User must be the ORM model.

    Regression: `from app.auth.models import User` bound the Pydantic schema
    instead, so the nightly wallet-snapshot job crashed with
    `AttributeError: id` on every run.
    """
    from app.core.scheduler import User

    assert hasattr(User, "__table__"), (
        "app.core.scheduler must import the SQLAlchemy User model, "
        "not the Pydantic schema"
    )
    User.id  # raises AttributeError on the Pydantic class


@pytest.mark.unit
@pytest.mark.parametrize(
    "symbol,markets,expected",
    [
        # Regression: holdings disagreed about "0050" (one row TW, one US) and
        # the old dict comprehension let row order pick the provider. Routing
        # it to the US provider 404s, leaving a hole in the price history that
        # surfaces as a wrong day-change percentage on the portfolio page.
        ("0050", {"TW", "US"}, "TW"),
        ("2330", {"TW", "US"}, "TW"),
        # A Yahoo-suffixed TW ticker mislabelled market="US" is still TW.
        ("0050.TW", {"US"}, "TW"),
        ("2317.TW", {"US"}, "TW"),
        # Unambiguous labels pass through untouched.
        ("AAPL", {"US"}, "US"),
        ("BTC", {"CRYPTO"}, "CRYPTO"),
        ("USDT-LEND", {"SG"}, "SG"),
        # Ambiguous non-TW symbol: prefer the exchange-specific label over the
        # "US" default that an unset market falls back to.
        ("GRAB", {"US", "SG"}, "SG"),
    ],
)
def test_resolve_symbol_market(symbol, markets, expected):
    from app.modules.portfolio.market_data_service import resolve_symbol_market

    assert resolve_symbol_market(symbol, markets) == expected


@pytest.mark.unit
@pytest.mark.parametrize(
    "market,asset_type,expected",
    [
        # Regression: two BTC-USD lots labelled US made the nightly sync store
        # Bitcoin's weekend bars as US sessions, and the US calendar built from
        # those bars flagged every US stock two sessions stale on a Monday.
        ("US", "crypto", "CRYPTO"),
        ("US", "cryptocurrency", "CRYPTO"),
        (None, " Crypto ", "CRYPTO"),
        # Anything not typed crypto keeps its label: BTC is also a US fund.
        ("US", "etf", "US"),
        ("TW", "stock", "TW"),
        ("US", None, "US"),
    ],
)
def test_holding_price_market(market, asset_type, expected):
    from app.modules.portfolio.market_data_service import holding_price_market

    assert holding_price_market(market, asset_type) == expected


@pytest.mark.unit
@pytest.mark.asyncio
async def test_nightly_sync_stores_a_crypto_lot_under_crypto(async_session, monkeypatch):
    """The label the sync passes is the label every new price row is stored under."""
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    from app.core import scheduler
    from tests.test_price_update_service import _seed_lots

    await _seed_lots(async_session, [
        dict(symbol="BTC-USD", market="US", type="crypto"),
        dict(symbol="AAPL", market="US", type="stock"),
    ])

    @asynccontextmanager
    async def test_session():
        yield async_session

    update = AsyncMock(return_value={"successful": 0, "cached": 0, "failed": 0, "total_records": 0})
    monkeypatch.setattr(scheduler, "async_session", test_session)
    monkeypatch.setattr(scheduler.HistoricalPriceService, "update_holdings_historical_data", update)

    await scheduler.sync_historical_data_for_all_users(days=7)

    markets = update.call_args.kwargs["markets"]
    assert markets["BTC-USD"] == "CRYPTO"
    assert markets["AAPL"] == "US"
