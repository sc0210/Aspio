"""RebalancingService maths, with the repositories stubbed (no DB)."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

from app.core.exceptions import AspiroException, NotFoundException
from app.modules.portfolio.rebalancing_schemas import ActionType, AlertType
from app.modules.portfolio.rebalancing_service import (
    RebalancingService,
    get_rebalancing_service,
    safe_decimal,
    safe_decimal_division,
)
from app.modules.portfolio.repositories import HoldingRepository, PortfolioRepository

pytestmark = pytest.mark.unit

D = Decimal
USER = uuid4()


def holding(symbol, value, type_="stock", active=True, metadata=None, currency="TWD",
            price=None, wallet="portfolio"):
    return SimpleNamespace(
        symbol=symbol, name=f"{symbol} name", type=type_, total_value=value, is_active=active,
        currency=currency, current_price=price, wallet_type=wallet,
        item_metadata=metadata if metadata is not None else {},
    )


def targets(**pcts):
    """A portfolio with saved targets, as fractions the way the PUT stores them."""
    return portfolio({"target_allocations": {
        sym: {"targetPct": pct, "assetName": sym, "assetType": "etf"} for sym, pct in pcts.items()}})


def portfolio(meta=None, last_rebalance=None):
    return SimpleNamespace(
        id=uuid4(), item_metadata=meta, last_rebalance_at=last_rebalance,
        total_value=D("1000"), total_gain_loss_percentage=D("4.5"),
    )


def make_service(holdings, pf=None):
    svc = RebalancingService(MagicMock())
    svc.portfolio_repo = AsyncMock(spec=PortfolioRepository)
    svc.holding_repo = AsyncMock(spec=HoldingRepository)
    pf = pf if pf is not None else portfolio()
    svc.portfolio_repo.get_default_portfolio.return_value = pf
    svc.portfolio_repo.get_by_id.return_value = pf
    svc.holding_repo.get_portfolio_holdings.return_value = (holdings, len(holdings))
    return svc


class TestSafeDecimal:
    @pytest.mark.parametrize("value", [None, float("nan"), float("inf"), "abc", D("NaN")])
    def test_bad_input_returns_default(self, value):
        assert safe_decimal(value, D("7")) == D("7")

    def test_good_input(self):
        assert safe_decimal("1.5") == D("1.5")
        assert safe_decimal(D("2")) == D("2")

    def test_division(self):
        assert safe_decimal_division(D("10"), D("4")) == D("2.5")
        assert safe_decimal_division(D("10"), D("0"), D("-1")) == D("-1")
        assert safe_decimal_division(None, D("2")) == D("0")


class TestCategorise:
    svc = RebalancingService(MagicMock())

    @pytest.mark.parametrize("symbol,type_,target_symbols,bucket", [
        ("0050", "etf", set(), "0050"),
        ("vt", "etf", set(), "VT"),
        # A US stock is itself, not Taiwan's index (everything unknown was "0050").
        ("AAPL", "stock", {"0050"}, "AAPL"),
        ("2330", "stock", set(), "2330"),
        ("BTC-USD", "crypto", set(), "BTC-USD"),
        ("ETH", "Cryptocurrency", {"CRYPTO"}, "CRYPTO"),
        ("BTC-USD", "crypto", {"BTC-USD", "CRYPTO"}, "BTC-USD"),  # its own target wins
    ])
    def test_bucket(self, symbol, type_, target_symbols, bucket):
        assert self.svc._categorize_holding(holding(symbol, 1, type_), target_symbols) == bucket

    def test_fee_rates(self):
        s = self.svc
        assert s._get_fee_rate("etf") == s.TW_STOCK_FEE_RATE
        assert s._get_fee_rate("stock") == s.TW_STOCK_FEE_RATE
        assert s._get_fee_rate("crypto") == s.CRYPTO_FEE_RATE
        assert s._get_fee_rate("cash") == D("0")


class TestTargets:
    svc = RebalancingService(MagicMock())

    def test_none_saved(self):
        assert self.svc._get_target_allocations(portfolio()) == []

    def test_saved_new_and_old_formats(self):
        pf = portfolio({"target_allocations": {
            "VT": {"targetPct": 0.3, "assetName": "World", "assetType": "etf"},
            "CASH": 0.1,
        }})
        by_symbol = {t["asset_symbol"]: t for t in self.svc._get_target_allocations(pf)}
        assert by_symbol["VT"]["target_percentage"] == D("30.0")
        assert by_symbol["VT"]["asset_name"] == "World"
        assert by_symbol["CASH"]["asset_name"] == "CASH"
        assert by_symbol["CASH"]["target_percentage"] == D("10.0")
        assert by_symbol["CASH"]["asset_type"] == "unknown"


@pytest.mark.asyncio
class TestAllocation:
    async def test_no_portfolio_raises(self):
        svc = make_service([])
        svc.portfolio_repo.get_default_portfolio.return_value = None
        with pytest.raises(NotFoundException):
            await svc.get_current_allocation(USER)

    async def test_empty_portfolio_has_nothing_to_rebalance(self):
        summary = await make_service([]).get_current_allocation(USER)
        assert summary.total_portfolio_value == D("0.00")
        assert summary.allocations == [] and summary.in_balance

    async def test_without_saved_targets_the_holdings_are_the_targets(self):
        holdings = [holding("2330", D("600")), holding("AAPL", D("300"), price=D("30")), holding("0050", D("100"), "etf")]
        summary = await make_service(holdings).get_current_allocation(USER)
        assert [a.asset_symbol for a in summary.allocations] == ["2330", "AAPL", "0050"]
        assert [a.target_percentage for a in summary.allocations] == [D("60.00"), D("30.00"), D("10.00")]
        assert summary.in_balance and all(a.action == ActionType.HOLD for a in summary.allocations)
        assert summary.allocations[1].price == D("30") and summary.allocations[1].asset_name == "AAPL name"

    async def test_saved_targets_match_real_symbols_and_untargeted_holdings_show(self):
        holdings = [
            holding("0050", D("600"), "etf"), holding("0050", D("200"), "etf"),  # two lots, one bucket
            holding("VT", D("100"), "etf"), holding("AAPL", D("100")),
            holding("GHOST", D("99999"), active=False),
        ]
        summary = await make_service(holdings, targets(**{"0050": 0.5, "VT": 0.5})).get_current_allocation(USER)
        assert summary.total_portfolio_value == D("1000.00")
        by = {a.asset_symbol: a for a in summary.allocations}
        assert by["0050"].current_value == D("800.00") and by["0050"].action == ActionType.SELL
        assert by["0050"].delta_amount == D("-300.00")
        assert by["VT"].action == ActionType.BUY and by["VT"].delta_amount == D("400.00")
        # Held, not targeted: a 0% row (10 points over the 5-point band means sell).
        assert by["AAPL"].target_percentage == D("0") and by["AAPL"].action == ActionType.SELL
        assert "GHOST" not in by

    async def test_emergency_fund_holdings_are_left_out(self):
        holdings = [holding("0050", D("1000"), "etf"), holding("EMERGENCY-TWD", D("5000"), "cash", wallet="emergency")]
        summary = await make_service(holdings).get_current_allocation(USER)
        assert summary.total_portfolio_value == D("1000.00")
        assert [a.asset_symbol for a in summary.allocations] == ["0050"]

    async def test_a_custom_target_no_longer_reads_zero(self):
        summary = await make_service([holding("006208", D("1000"), "etf")], targets(**{"006208": 1.0})).get_current_allocation(USER)
        assert summary.allocations[0].current_percentage == D("100.00") and summary.in_balance

    async def test_foreign_holdings_are_valued_in_twd(self):
        svc = make_service([holding("0050", D("800"), "etf"), holding("VT", D("10"), "etf", currency="USD")])
        fake = MagicMock(get_exchange_rate=AsyncMock(return_value=D("32")))
        with patch("app.utils.exchange_rate_service.get_exchange_rate_service", return_value=fake):
            summary = await svc.get_current_allocation(USER)
        by = {a.asset_symbol: a for a in summary.allocations}
        assert summary.total_portfolio_value == D("1120.00")
        assert by["VT"].current_value == D("320.00")
        fake.get_exchange_rate.assert_awaited_once_with("USD", "TWD")  # one lookup per currency

    async def test_zero_value_foreign_holding_needs_no_rate(self):
        svc = make_service([holding("0050", D("800"), "etf"), holding("VT", D("0"), "etf", currency="USD")])
        fake = MagicMock(get_exchange_rate=AsyncMock(side_effect=RuntimeError("down")))
        with patch("app.utils.exchange_rate_service.get_exchange_rate_service", return_value=fake):
            summary = await svc.get_current_allocation(USER)
        assert summary.total_portfolio_value == D("800.00")
        fake.get_exchange_rate.assert_not_awaited()

    @pytest.mark.parametrize("failure", [
        {"return_value": None}, {"return_value": D("0")}, {"side_effect": RuntimeError("down")}])
    async def test_unavailable_rate_refuses_instead_of_guessing(self, failure):
        svc = make_service([holding("VT", D("10"), "etf", currency="USD")])
        fake = MagicMock(get_exchange_rate=AsyncMock(**failure))
        with patch("app.utils.exchange_rate_service.get_exchange_rate_service", return_value=fake):
            with pytest.raises(AspiroException) as exc:
                await svc.get_current_allocation(USER)
        assert exc.value.status_code == 503

    async def test_result_is_memoised_per_service(self):
        svc = make_service([holding("0050", D("1"), "etf")])
        first = await svc.get_current_allocation(USER)
        assert await svc.get_current_allocation(USER) is first
        svc.holding_repo.get_portfolio_holdings.assert_awaited_once()

    async def test_cache_is_keyed_by_portfolio(self):
        svc = make_service([holding("0050", D("1"), "etf")])
        a, b = uuid4(), uuid4()
        assert await svc.get_current_allocation(USER, a) is not await svc.get_current_allocation(USER, b)
        assert svc.holding_repo.get_portfolio_holdings.await_count == 2

    async def test_explicit_portfolio_id_uses_get_by_id(self):
        svc = make_service([])
        pid = uuid4()
        await svc.get_current_allocation(USER, pid)
        svc.portfolio_repo.get_by_id.assert_awaited_once_with(pid, USER)


@pytest.mark.asyncio
class TestPlan:
    async def test_balanced_portfolio_has_empty_plan(self):
        holdings = [holding("0050", D("450"), "etf"), holding("VT", D("550"), "etf")]
        plan = await make_service(holdings).calculate_rebalancing_plan(USER)
        assert plan.transactions == [] and plan.total_buy_amount == D("0")

    async def test_sells_fund_buys_with_share_counts(self):
        holdings = [holding("0050", D("800"), "etf", price=D("100")), holding("VT", D("200"), "etf", price=D("33"))]
        plan = await make_service(holdings, targets(**{"0050": 0.5, "VT": 0.5})).calculate_rebalancing_plan(USER)
        (sell,) = [t for t in plan.transactions if t.action == ActionType.SELL]
        (buy,) = [t for t in plan.transactions if t.action == ActionType.BUY]
        assert sell.asset_symbol == "0050" and sell.amount == D("300.00") and sell.quantity == D("3")
        assert sell.estimated_fees == D("0.43")  # 300 * 0.1425%
        assert buy.asset_symbol == "VT" and buy.quantity == D("9") and buy.price == D("33")  # 300 / 33, whole shares
        assert sell.priority == 1 and buy.priority == 2
        assert plan.available_funds == D("299.57")

    async def test_a_cash_target_is_never_bought(self):
        pf = portfolio({"target_allocations": {
            "0050": {"targetPct": 0.9, "assetName": "0050", "assetType": "etf"},
            "CASH": {"targetPct": 0.1, "assetName": "Cash", "assetType": "cash"}}})
        plan = await make_service([holding("0050", D("1000"), "etf")], pf).calculate_rebalancing_plan(USER)
        assert "CASH" not in {t.asset_symbol for t in plan.transactions}

    async def test_an_unpriced_lot_does_not_wipe_the_price(self):
        holdings = [holding("VT", D("100"), "etf", price=D("50")), holding("VT", D("100"), "etf", price=None),
                    holding("0050", D("800"), "etf")]
        summary = await make_service(holdings, targets(VT=0.5, **{"0050": 0.5})).get_current_allocation(USER)
        assert {a.asset_symbol: a for a in summary.allocations}["VT"].price == D("50")

    async def test_overweight_cash_is_never_sold(self):
        holdings = [holding("CASH-TWD", D("1000"), "cash")]
        plan = await make_service(holdings, targets(VT=1.0)).calculate_rebalancing_plan(USER)
        assert all(t.action == ActionType.BUY for t in plan.transactions)


@pytest.mark.asyncio
class TestContribution:
    async def test_new_money_only_buys_what_is_under_target_in_whole_shares(self):
        holdings = [holding("0050", D("800"), "etf", price=D("100")), holding("VT", D("200"), "etf", price=D("50"))]
        plan = await make_service(holdings, targets(**{"0050": 0.5, "VT": 0.5})).calculate_rebalancing_plan(
            USER, contribution=D("1000"))
        # New total 2000: 0050 is 200 short of its 1000, VT 800 short. Nothing is sold.
        by = {t.asset_symbol: t for t in plan.transactions}
        assert all(t.action == ActionType.BUY for t in plan.transactions)
        assert by["0050"].quantity == D("1") and by["0050"].amount == D("100.00")  # 200 less fees: 1 whole share
        assert by["VT"].quantity == D("15") and by["VT"].amount == D("750.00")
        assert plan.total_sell_amount == D("0")
        assert plan.net_cash_after == D("1000") - plan.total_buy_amount - plan.total_fees

    async def test_not_enough_to_close_every_gap_splits_by_shortfall(self):
        holdings = [holding("A", D("0"), price=D("10")), holding("B", D("0"), price=D("10")), holding("C", D("1000"), price=D("10"))]
        plan = await make_service(holdings, targets(A=0.3, B=0.1, C=0.6)).calculate_rebalancing_plan(
            USER, contribution=D("400"))
        # New total 1400: A short 420, B short 140 (3:1). 400 is less than 560.
        by = {t.asset_symbol: t for t in plan.transactions}
        assert set(by) == {"A", "B"}
        assert by["A"].quantity == D("29") and by["B"].quantity == D("9")

    async def test_crypto_buys_a_fraction(self):
        holdings = [holding("BTC-USD", D("3000000"), "crypto", price=D("3000000"))]
        plan = await make_service(holdings, targets(**{"BTC-USD": 0.5, "VT": 0.5})).calculate_rebalancing_plan(
            USER, contribution=D("3000000"))
        by = {t.asset_symbol: t for t in plan.transactions}
        assert by["VT"].quantity is None  # not held: no price, so an amount only
        assert "BTC-USD" not in by  # already at 50% of the new total

    async def test_a_share_too_dear_is_skipped_not_bought_at_zero(self):
        holdings = [holding("0050", D("0"), "etf", price=D("200")), holding("VT", D("1000"), "etf", price=D("10"))]
        plan = await make_service(holdings, targets(**{"0050": 0.5, "VT": 0.5})).calculate_rebalancing_plan(
            USER, contribution=D("100"))
        assert plan.transactions == [] and plan.net_cash_after == D("100.00")


@pytest.mark.asyncio
class TestFxAndAlerts:
    async def test_no_made_up_fx_balance(self):
        assert await make_service([]).calculate_fx_accumulation(USER) == []

    async def test_alerts_cover_rebalance_and_low_cash(self):
        svc = make_service([holding("0050", D("1000"), "etf")], targets(**{"0050": 0.9, "CASH": 0.1}))
        kinds = {a.alert_type for a in await svc.get_rebalancing_alerts(USER)}
        assert kinds == {AlertType.REBALANCE_REQUIRED, AlertType.LOW_CASH}

    async def test_no_alerts_when_balanced(self):
        svc = make_service([holding("0050", D("450"), "etf"), holding("VT", D("550"), "etf")])
        assert await svc.get_rebalancing_alerts(USER) == []


@pytest.mark.asyncio
class TestDashboard:
    async def test_missing_portfolio(self):
        svc = make_service([])
        svc.portfolio_repo.get_default_portfolio.return_value = None
        with pytest.raises(NotFoundException):
            await svc.get_dashboard_rebalancing_data(USER)

    async def test_assembles_everything(self):
        pf = targets(**{"0050": 0.5, "VT": 0.5})
        pf.last_rebalance_at = datetime.now(timezone.utc) - timedelta(days=10, hours=1)
        data = await make_service([holding("0050", D("1000"), "etf")], pf).get_dashboard_rebalancing_data(USER)
        assert data.metrics.days_since_rebalance == 10
        assert data.metrics.rebalancing_required and data.rebalancing_plan is not None
        assert data.metrics.portfolio_growth == D("4.5")
        assert data.metrics.fx_accumulation_twd == D("0") and data.fx_accumulation == []

    async def test_balanced_portfolio_omits_plan_unless_investing(self):
        holdings = [holding("0050", D("1000"), "etf", price=D("100"))]
        data = await make_service(holdings).get_dashboard_rebalancing_data(USER)
        assert data.rebalancing_plan is None and data.metrics.days_since_rebalance is None
        data = await make_service(holdings).get_dashboard_rebalancing_data(USER, contribution=D("500"))
        assert data.rebalancing_plan is not None and data.rebalancing_plan.transactions[0].quantity == D("4")


def test_factory():
    assert isinstance(get_rebalancing_service(MagicMock()), RebalancingService)
