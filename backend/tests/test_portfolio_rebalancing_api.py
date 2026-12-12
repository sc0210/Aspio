"""/portfolio/rebalancing/* against a seeded portfolio."""

from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio

from app.modules.portfolio.models import HoldingWalletType, Portfolio, PortfolioHolding, PortfolioTransaction

pytestmark = [pytest.mark.asyncio, pytest.mark.database]

BASE = "/api/v1/portfolio"


@pytest.fixture(autouse=True)
def offline_fx():
    fake = MagicMock()
    fake.get_exchange_rate = AsyncMock(return_value=Decimal("32"))
    fake.get_usd_to_twd_rate = AsyncMock(return_value=Decimal("32"))
    with patch("app.utils.exchange_rate_service.get_exchange_rate_service", return_value=fake), \
         patch("app.modules.portfolio.performance_tracker.get_exchange_rate_service", return_value=fake):
        yield fake


def holding(pf, user, symbol, value, currency="TWD", type_="etf"):
    return PortfolioHolding(
        id=uuid4(), portfolio_id=pf.id, user_id=user.id, symbol=symbol, name=symbol,
        type=type_, exchange="TWSE", currency=currency, market="TW",
        wallet_type=HoldingWalletType.PORTFOLIO, quantity=Decimal("1"),
        average_cost=Decimal(value), current_price=Decimal(value), total_cost=Decimal(value),
        total_value=Decimal(value), gain_loss=Decimal("0"), gain_loss_percentage=Decimal("0"),
        is_active=True, purchase_date=datetime(2026, 1, 2, tzinfo=timezone.utc))


@pytest_asyncio.fixture
async def seeded(async_session, test_user):
    # 0050 holds 8000 of 11700 (68%) against a 50% target.
    pf = Portfolio(id=uuid4(), user_id=test_user.id, name="P", currency="TWD", is_active=True, is_default=True,
                   item_metadata={"target_allocations": {
                       "0050": {"targetPct": 0.5, "assetName": "0050", "assetType": "etf"},
                       "VT": {"targetPct": 0.4, "assetName": "VT", "assetType": "etf"},
                       "BTC-USD": {"targetPct": 0.1, "assetName": "BTC", "assetType": "crypto"}}})
    async_session.add(pf)
    await async_session.flush()
    async_session.add_all([
        holding(pf, test_user, "0050", "8000"),
        holding(pf, test_user, "VT", "100", currency="USD"),
        holding(pf, test_user, "BTC-USD", "500", type_="crypto"),
    ])
    await async_session.commit()
    return pf


async def get(client, path):
    r = client.get(f"{BASE}{path}")
    assert r.status_code == 200, (path, r.status_code, r.text[:300])
    body = r.json()
    assert body["success"] is True
    return body["data"]


async def test_rebalancing_allocation_flags_overweight_0050(authenticated_client, seeded):
    data = await get(authenticated_client, "/rebalancing/allocation")
    rows = {a["asset_symbol"]: a for a in data["allocations"]}
    assert rows["0050"]["action"] == "sell"
    assert data["requires_rebalancing"] is True


async def test_rebalancing_total_converts_usd_holdings(authenticated_client, seeded):
    data = await get(authenticated_client, "/rebalancing/allocation")
    assert float(data["total_portfolio_value"]) == 8000 + 100 * 32 + 500


async def test_rebalancing_plan_has_sells_and_buys(authenticated_client, seeded):
    data = await get(authenticated_client, "/rebalancing/plan")
    assert {t["action"] for t in data["transactions"]} == {"sell", "buy"}
    assert float(data["total_sell_amount"]) > 0


async def test_fx_accumulation_reports_no_made_up_balance(authenticated_client, seeded):
    assert await get(authenticated_client, "/rebalancing/fx-accumulation") == []


async def test_a_contribution_is_a_buy_only_plan_in_whole_shares(authenticated_client, seeded):
    data = await get(authenticated_client, "/rebalancing/plan?contribution=10000")
    # New total 21700: 0050 is 2850 short of 50% but a share costs 8000, so it is
    # skipped; VT is 5480 short of 40%, BTC 1670 short of 10% (bought fractionally).
    by = {t["asset_symbol"]: t for t in data["transactions"]}
    assert set(by) == {"VT", "BTC-USD"} and float(data["total_sell_amount"]) == 0
    assert float(by["VT"]["quantity"]) == 1 and float(by["VT"]["price"]) == 3200  # one US$100 share at 32
    assert float(data["net_cash_after"]) > 0


async def test_dashboard_bundle(authenticated_client, seeded):
    data = await get(authenticated_client, "/rebalancing/dashboard")
    assert {"metrics", "allocation_summary", "fx_accumulation", "alerts"} <= set(data)
    assert data["rebalancing_plan"] is not None


@pytest.mark.parametrize("path", ["allocation", "plan", "fx-accumulation", "dashboard"])
async def test_unknown_portfolio_id_is_a_404(authenticated_client, seeded, path):
    r = authenticated_client.get(f"{BASE}/rebalancing/{path}", params={"portfolio_id": str(uuid4())})
    # fx-accumulation never reads the portfolio, so it has nothing to 404 on.
    assert r.status_code == (200 if path == "fx-accumulation" else 404)


@pytest.mark.parametrize("path", ["allocation", "plan", "dashboard"])
async def test_fx_outage_is_a_503_not_a_wrong_total(authenticated_client, seeded, offline_fx, path):
    offline_fx.get_exchange_rate.return_value = None
    r = authenticated_client.get(f"{BASE}/rebalancing/{path}")
    assert r.status_code == 503


async def test_analytics_endpoint(authenticated_client, seeded):
    r = authenticated_client.get(f"{BASE}/analytics")
    assert r.status_code == 200
    assert r.json()["success"] is True and r.json()["data"]


class TestTargetAllocations:
    def put(self, client, targets):
        return client.put(f"{BASE}/rebalancing/target-allocations", json={"targets": targets})

    async def test_saved_targets_drive_the_next_allocation(self, authenticated_client, seeded):
        r = self.put(authenticated_client, [
            {"asset": "0050", "targetPct": 0.8, "assetName": "Taiwan 50", "assetType": "etf"},
            {"asset": "CASH", "targetPct": 0.2, "assetType": "cash"},
        ])
        assert r.status_code == 200, r.text
        data = await get(authenticated_client, "/rebalancing/allocation")
        # VT and BTC are still held: they show, with a 0% target.
        rows = {a["asset_symbol"]: a for a in data["allocations"]}
        assert set(rows) == {"0050", "CASH", "VT", "BTC-USD"}
        assert float(rows["VT"]["target_percentage"]) == 0

    async def test_empty_is_400(self, authenticated_client, seeded):
        assert self.put(authenticated_client, []).status_code == 400

    async def test_must_total_100_percent(self, authenticated_client, seeded):
        r = self.put(authenticated_client, [{"asset": "0050", "targetPct": 0.5}])
        assert r.status_code == 400 and "100%" in r.text

    async def test_no_portfolio_is_404(self, authenticated_client, test_user):
        r = self.put(authenticated_client, [{"asset": "0050", "targetPct": 1.0}])
        assert r.status_code == 404


async def test_holding_transaction_history_serialises_metadata(authenticated_client, seeded, async_session, test_user):
    async_session.add(PortfolioTransaction(
        id=uuid4(), portfolio_id=seeded.id, user_id=test_user.id, type="buy", symbol="0050",
        quantity=Decimal("1"), price=Decimal("100"), total_amount=Decimal("100"), fees=Decimal("0"),
        taxes=Decimal("0"), currency="TWD", transaction_date=datetime(2026, 1, 2, tzinfo=timezone.utc),
        item_metadata={"source": "test"}))
    await async_session.commit()
    (txn,) = await get(authenticated_client, "/holdings/symbol/0050/transactions")
    assert txn["symbol"] == "0050" and txn["metadata"] == {"source": "test"}
    meta = authenticated_client.get(f"{BASE}/holdings/symbol/0050/transactions").json()["meta"]
    assert (meta["page"], meta["limit"], meta["total"]) == (1, 50, 1) and meta["has_next"] is False
