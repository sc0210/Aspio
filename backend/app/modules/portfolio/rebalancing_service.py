"""
Portfolio Rebalancing Service for Aspiro FastAPI backend.

This module provides business logic for portfolio rebalancing, asset allocation tracking,
FX accumulation management, and generating rebalancing recommendations based on user targets.
"""

import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_DOWN, ROUND_HALF_UP
from typing import List, Optional, Tuple, Dict
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_

from ...core.exceptions import AspiroException, NotFoundException, BusinessLogicException
from .models import HoldingWalletType, PortfolioHolding, Portfolio
from .repositories import PortfolioRepository, HoldingRepository
from .rebalancing_schemas import (
    AssetAllocationSummary, CurrentAssetAllocation,
    RebalancingPlan, RebalancingTransaction, FXAccumulation,
    RebalancingAlert, AlertType, ActionType, DashboardMetricsEnhanced,
    DashboardRebalancingData
)

logger = logging.getLogger(__name__)


def safe_decimal(value: any, default: Decimal = Decimal("0")) -> Decimal:
    """
    Safely convert a value to Decimal, filtering out NaN and Infinity.
    Returns default value if the input is None, NaN, Infinity, or invalid.
    """
    if value is None:
        return default

    try:
        dec_value = Decimal(str(value)) if not isinstance(value, Decimal) else value
        if not dec_value.is_finite():
            logger.warning(f"Non-finite Decimal value detected: {value}, using default: {default}")
            return default
        return dec_value
    except (ValueError, TypeError, Exception) as e:
        logger.warning(f"Invalid Decimal conversion for value {value}: {e}, using default: {default}")
        return default


def safe_decimal_division(numerator: Decimal, denominator: Decimal, default: Decimal = Decimal("0")) -> Decimal:
    """
    Safely divide decimals with NaN/Infinity checks.
    Returns default value if either operand is invalid or denominator is zero.
    """
    numerator = safe_decimal(numerator)
    denominator = safe_decimal(denominator)

    if denominator == Decimal("0"):
        return default

    try:
        result = numerator / denominator
        if not result.is_finite():
            logger.warning(f"Division resulted in non-finite value: {numerator}/{denominator}, using default: {default}")
            return default
        return result
    except Exception as e:
        logger.warning(f"Division error {numerator}/{denominator}: {e}, using default: {default}")
        return default


class RebalancingService:
    """Service for portfolio rebalancing operations"""

    # Transaction fee rates
    TW_STOCK_FEE_RATE = Decimal("0.001425")  # 0.1425%
    CRYPTO_FEE_RATE = Decimal("0.001")  # 0.1%

    def __init__(self, session: AsyncSession):
        self.session = session
        self.portfolio_repo = PortfolioRepository(session)
        self.holding_repo = HoldingRepository(session)
        # Request-scoped: the service is built per request in the routers, so
        # this dies with the response and can never answer for another user.
        self._allocation_cache: Dict[tuple, AssetAllocationSummary] = {}

    async def get_current_allocation(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None
    ) -> AssetAllocationSummary:
        """
        Calculate current asset allocation and compare with targets.

        Returns comprehensive allocation summary with deviations and recommended actions.

        Memoised for the life of this service instance: the rebalancing
        dashboard reaches this from three directions (directly, via
        calculate_rebalancing_plan and via get_rebalancing_alerts), and each
        route used to re-fetch the portfolio and reload every holding. Callers
        only read the summary, never mutate it.
        """
        key = (str(user_id), str(portfolio_id) if portfolio_id else None)
        if key not in self._allocation_cache:
            self._allocation_cache[key] = await self._compute_current_allocation(
                user_id, portfolio_id
            )
        return self._allocation_cache[key]

    async def _compute_current_allocation(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None
    ) -> AssetAllocationSummary:
        """Do the actual allocation work — see :meth:`get_current_allocation`."""
        # Get portfolio
        if portfolio_id:
            portfolio = await self.portfolio_repo.get_by_id(portfolio_id, user_id)
        else:
            portfolio = await self.portfolio_repo.get_default_portfolio(user_id)

        if not portfolio:
            raise NotFoundException("Portfolio", "default")

        # Get all holdings
        holdings, _ = await self.holding_repo.get_portfolio_holdings(
            portfolio.id, user_id, limit=None
        )

        target_allocations = self._get_target_allocations(portfolio)
        target_symbols = {t["asset_symbol"] for t in target_allocations}

        # One bucket per symbol, valued in TWD (holdings carry their own currency).
        # Emergency-wallet holdings are the emergency fund, never traded to rebalance.
        total_value = Decimal("0")
        buckets: Dict[str, Dict] = {}
        fx_rates: Dict[str, Decimal] = {}

        for holding in holdings:
            if not holding.is_active:
                continue
            if getattr(getattr(holding, "wallet_type", None), "value", getattr(holding, "wallet_type", None)) == HoldingWalletType.EMERGENCY.value:
                continue

            value = safe_decimal(holding.total_value, Decimal("0"))
            price = safe_decimal(getattr(holding, "current_price", None), Decimal("0"))
            currency = (getattr(holding, "currency", None) or "TWD").upper()
            if currency != "TWD" and value:  # a zero holding needs no rate
                if currency not in fx_rates:
                    fx_rates[currency] = await self._twd_rate(currency)
                value = value * fx_rates[currency]
                price = price * fx_rates[currency]
            total_value += value

            key = self._categorize_holding(holding, target_symbols)
            bucket = buckets.setdefault(key, {
                "value": Decimal("0"), "name": getattr(holding, "name", None) or key,
                "type": str(getattr(holding.type, "value", holding.type)).lower(), "price": None,
            })
            bucket["value"] += value
            # The first priced lot sets it; a grouped bucket (CRYPTO) has no single price.
            if bucket["price"] is None and key == holding.symbol.upper() and price > 0:
                bucket["price"] = price

        total_value = safe_decimal(total_value, Decimal("0"))

        if not target_allocations:
            # Nothing saved yet: the targets are where the portfolio stands, so the
            # page starts from the user's own holdings rather than a made-up mix.
            target_allocations = [
                {
                    "asset_symbol": key, "asset_name": b["name"], "asset_type": b["type"],
                    "target_percentage": safe_decimal_division(b["value"] * 100, total_value).quantize(Decimal("0.01")),
                    "deviation_threshold": Decimal("5.0"),
                }
                for key, b in sorted(buckets.items(), key=lambda kv: -kv[1]["value"])
            ]
        else:
            # Held but not targeted: a 0% target, so the plan says to sell it.
            target_allocations = target_allocations + [
                {"asset_symbol": key, "asset_name": b["name"], "asset_type": b["type"],
                 "target_percentage": Decimal("0"), "deviation_threshold": Decimal("5.0")}
                for key, b in buckets.items() if key not in target_symbols
            ]

        logger.info(f"Total portfolio value: {total_value}, buckets: {list(buckets)}")

        # Calculate current allocations and deviations
        allocations: List[CurrentAssetAllocation] = []
        max_deviation = Decimal("0")
        requires_rebalancing = False

        for target in target_allocations:
            asset_symbol = target["asset_symbol"]
            bucket = buckets.get(asset_symbol, {})
            current_value = safe_decimal(bucket.get("value", Decimal("0")), Decimal("0"))

            # Use safe division to calculate percentage
            current_pct = safe_decimal_division(
                current_value * Decimal("100"),
                total_value,
                Decimal("0")
            )

            target_pct = safe_decimal(target["target_percentage"], Decimal("0"))
            deviation = current_pct - target_pct

            # Calculate target value and delta amount safely
            target_value = safe_decimal_division(
                total_value * target_pct,
                Decimal("100"),
                Decimal("0")
            )
            delta_amount = target_value - current_value

            # Determine action
            if abs(deviation) <= target["deviation_threshold"]:
                action = ActionType.HOLD
                color_code = "#10B981"  # Green - in balance
            elif deviation > 0:
                action = ActionType.SELL
                color_code = "#EF4444"  # Red - overweight
                requires_rebalancing = True
            else:
                action = ActionType.BUY
                color_code = "#3B82F6"  # Blue - underweight
                requires_rebalancing = True

            # Track max deviation
            max_deviation = max(max_deviation, abs(deviation))

            allocations.append(CurrentAssetAllocation(
                asset_symbol=asset_symbol,
                asset_name=target["asset_name"],
                asset_type=target["asset_type"],
                current_value=current_value.quantize(Decimal("0.01")),
                current_percentage=current_pct.quantize(Decimal("0.01")),
                target_percentage=target_pct,
                deviation=deviation.quantize(Decimal("0.01")),
                delta_amount=delta_amount.quantize(Decimal("0.01")),
                action=action,
                color_code=color_code,
                price=bucket.get("price"),
            ))

        # Get last rebalance date from portfolio metadata
        last_rebalance = portfolio.last_rebalance_at

        return AssetAllocationSummary(
            total_portfolio_value=total_value.quantize(Decimal("0.01")),
            total_target_value=total_value.quantize(Decimal("0.01")),
            allocations=allocations,
            in_balance=not requires_rebalancing,
            requires_rebalancing=requires_rebalancing,
            largest_deviation=max_deviation.quantize(Decimal("0.01")),
            last_rebalance_date=last_rebalance,
            currency="TWD",
            last_updated=datetime.now(timezone.utc)
        )

    async def _twd_rate(self, currency: str) -> Decimal:
        """Rate to TWD. Raises rather than guess: a wrong rate silently mis-sizes trades."""
        from app.utils.exchange_rate_service import get_exchange_rate_service

        try:
            rate = await get_exchange_rate_service(self.session).get_exchange_rate(currency, "TWD")
        except Exception as e:
            logger.warning(f"FX lookup {currency}->TWD failed: {e}")
            rate = None
        rate = safe_decimal(rate, Decimal("0"))
        if rate <= 0:
            raise AspiroException(
                f"Exchange rate {currency}/TWD unavailable, cannot value holdings",
                status_code=503,
                error_code="FX_UNAVAILABLE",
            )
        return rate

    async def calculate_rebalancing_plan(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None,
        contribution: Decimal = Decimal("0"),
    ) -> RebalancingPlan:
        """
        Generate a detailed rebalancing plan with recommended transactions.

        With a `contribution` (new TWD to invest) the plan only buys: the money goes
        to what is furthest below target, in whole shares, and nothing is sold.
        """
        # Get current allocation
        allocation_summary = await self.get_current_allocation(user_id, portfolio_id)

        if contribution > 0:
            return self._contribution_plan(allocation_summary, contribution)

        if allocation_summary.in_balance:
            # No rebalancing needed
            return RebalancingPlan(
                total_portfolio_value=allocation_summary.total_portfolio_value,
                available_funds=Decimal("0"),
                transactions=[],
                total_buy_amount=Decimal("0"),
                total_sell_amount=Decimal("0"),
                total_fees=Decimal("0"),
                net_cash_after=Decimal("0"),
                target_cash_after=Decimal("0"),
                currency="TWD"
            )

        # Separate buy and sell transactions
        transactions: List[RebalancingTransaction] = []
        total_buy = Decimal("0")
        total_sell = Decimal("0")
        total_fees = Decimal("0")

        # Calculate available funds from overweight assets
        available_funds = Decimal("0")

        # First pass: Calculate sells (generate funds)
        for alloc in allocation_summary.allocations:
            if alloc.action == ActionType.SELL and alloc.asset_type != "cash":
                # Amount to sell (negative delta means we have too much)
                sell_amount = abs(alloc.delta_amount)
                fee_rate = self._get_fee_rate(alloc.asset_type)
                estimated_fee = sell_amount * fee_rate

                transactions.append(RebalancingTransaction(
                    asset_symbol=alloc.asset_symbol,
                    asset_name=alloc.asset_name,
                    action=ActionType.SELL,
                    quantity=self._shares(sell_amount, alloc),
                    price=alloc.price,
                    amount=sell_amount.quantize(Decimal("0.01")),
                    estimated_fees=estimated_fee.quantize(Decimal("0.01")),
                    priority=1,
                    notes=f"Reduce from {alloc.current_percentage}% to {alloc.target_percentage}%"
                ))

                total_sell += sell_amount
                total_fees += estimated_fee
                available_funds += (sell_amount - estimated_fee)

        # Second pass: Calculate buys (use funds)
        for alloc in allocation_summary.allocations:
            # Cash is not bought; what is not spent simply stays cash.
            if alloc.action == ActionType.BUY and alloc.asset_type != "cash":
                # Amount to buy (positive delta means we need more)
                buy_amount = alloc.delta_amount
                fee_rate = self._get_fee_rate(alloc.asset_type)
                estimated_fee = buy_amount * fee_rate

                transactions.append(RebalancingTransaction(
                    asset_symbol=alloc.asset_symbol,
                    asset_name=alloc.asset_name,
                    action=ActionType.BUY,
                    quantity=self._shares(buy_amount, alloc),
                    price=alloc.price,
                    amount=buy_amount.quantize(Decimal("0.01")),
                    estimated_fees=estimated_fee.quantize(Decimal("0.01")),
                    priority=2,
                    notes=f"Increase from {alloc.current_percentage}% to {alloc.target_percentage}%"
                ))

                total_buy += buy_amount
                total_fees += estimated_fee

        # Calculate cash position after rebalancing
        cash_alloc = next((a for a in allocation_summary.allocations if a.asset_symbol == "CASH"), None)
        current_cash = cash_alloc.current_value if cash_alloc else Decimal("0")
        net_cash_after = current_cash + available_funds - total_buy
        target_cash = allocation_summary.total_portfolio_value * Decimal("0.10")  # 10% target

        return RebalancingPlan(
            total_portfolio_value=allocation_summary.total_portfolio_value,
            available_funds=available_funds.quantize(Decimal("0.01")),
            transactions=transactions,
            total_buy_amount=total_buy.quantize(Decimal("0.01")),
            total_sell_amount=total_sell.quantize(Decimal("0.01")),
            total_fees=total_fees.quantize(Decimal("0.01")),
            net_cash_after=net_cash_after.quantize(Decimal("0.01")),
            target_cash_after=target_cash.quantize(Decimal("0.01")),
            currency="TWD"
        )

    @staticmethod
    def _shares(amount: Decimal, alloc: CurrentAssetAllocation) -> Optional[Decimal]:
        """Units `amount` buys: whole shares, or to 8 places for crypto. None without a price."""
        if not alloc.price or alloc.price <= 0:
            return None
        step = Decimal("0.00000001") if alloc.asset_type in ("crypto", "cryptocurrency") else Decimal("1")
        return (amount / alloc.price).quantize(step, rounding=ROUND_DOWN)

    def _contribution_plan(self, summary: AssetAllocationSummary, cash: Decimal) -> RebalancingPlan:
        """Buy-only: split `cash` over each target's shortfall at the new total."""
        new_total = summary.total_portfolio_value + cash
        gaps = {
            a.asset_symbol: max(Decimal("0"), new_total * (a.target_percentage or 0) / 100 - a.current_value)
            for a in summary.allocations if a.asset_type != "cash"
        }
        gap_sum = sum(gaps.values(), Decimal("0"))
        # Not enough to close every gap: each gets the same share of its own.
        scale = min(Decimal("1"), cash / gap_sum) if gap_sum > 0 else Decimal("0")

        transactions: List[RebalancingTransaction] = []
        total_buy = total_fees = Decimal("0")
        for a in summary.allocations:
            want = gaps.get(a.asset_symbol, Decimal("0")) * scale
            if want <= 0:
                continue
            fee_rate = self._get_fee_rate(a.asset_type)
            budget = want / (1 + fee_rate)  # the fee comes out of the same money
            quantity = self._shares(budget, a)
            if quantity is not None:
                if quantity <= 0:
                    continue  # not enough for one share
                amount = quantity * a.price
            else:
                amount = budget
            fee = amount * fee_rate
            transactions.append(RebalancingTransaction(
                asset_symbol=a.asset_symbol,
                asset_name=a.asset_name,
                action=ActionType.BUY,
                quantity=quantity,
                price=a.price,
                amount=amount.quantize(Decimal("0.01")),
                estimated_fees=fee.quantize(Decimal("0.01")),
                priority=1,
                notes=f"Toward {a.target_percentage}% (now {a.current_percentage}%)",
            ))
            total_buy += amount
            total_fees += fee

        return RebalancingPlan(
            total_portfolio_value=summary.total_portfolio_value,
            available_funds=cash.quantize(Decimal("0.01")),
            transactions=transactions,
            total_buy_amount=total_buy.quantize(Decimal("0.01")),
            total_sell_amount=Decimal("0"),
            total_fees=total_fees.quantize(Decimal("0.01")),
            # What is left of the contribution after the buys and their fees.
            net_cash_after=(cash - total_buy - total_fees).quantize(Decimal("0.01")),
            target_cash_after=Decimal("0"),
            currency="TWD",
        )

    async def calculate_fx_accumulation(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None
    ) -> List[FXAccumulation]:
        """No FX tracking: nothing records foreign cash waiting to convert.

        This returned a hardcoded US$2,500 as if it were the user's; an empty
        list is the truth until there is a real balance to read.
        """
        return []

    async def get_rebalancing_alerts(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None
    ) -> List[RebalancingAlert]:
        """
        Generate rebalancing alerts based on current portfolio status.
        """
        allocation_summary = await self.get_current_allocation(user_id, portfolio_id)
        fx_accumulations = await self.calculate_fx_accumulation(user_id, portfolio_id)

        alerts: List[RebalancingAlert] = []

        # Check for rebalancing requirements
        if allocation_summary.requires_rebalancing:
            out_of_balance_assets = [
                alloc.asset_name for alloc in allocation_summary.allocations
                if alloc.action != ActionType.HOLD
            ]

            alerts.append(RebalancingAlert(
                alert_type=AlertType.REBALANCE_REQUIRED,
                severity="warning",
                title="Portfolio Rebalancing Required",
                message=f"Your portfolio has deviated {allocation_summary.largest_deviation:.1f}% from targets",
                affected_assets=out_of_balance_assets,
                deviation_percentage=allocation_summary.largest_deviation,
                suggested_action="Review the rebalancing plan and execute recommended transactions"
            ))

        # Check for FX conversion readiness
        for fx in fx_accumulations:
            if fx.ready_to_convert:
                alerts.append(RebalancingAlert(
                    alert_type=AlertType.FX_CONVERT_READY,
                    severity="info",
                    title=f"FX Conversion Ready: {fx.currency}",
                    message=f"You have accumulated NT${fx.accumulated_twd:,.0f} worth of {fx.currency} (≥ NT${fx.conversion_threshold:,.0f} threshold)",
                    affected_assets=[fx.currency],
                    suggested_action=f"Consider converting {fx.accumulated_amount:.2f} {fx.currency} to TWD for rebalancing"
                ))

        # Check for low cash warning
        cash_alloc = next((a for a in allocation_summary.allocations if a.asset_symbol == "CASH"), None)
        if cash_alloc and cash_alloc.current_percentage < Decimal("5.0"):
            alerts.append(RebalancingAlert(
                alert_type=AlertType.LOW_CASH,
                severity="warning",
                title="Low Cash Balance",
                message=f"Cash allocation is only {cash_alloc.current_percentage:.1f}% (target: {cash_alloc.target_percentage:.1f}%)",
                affected_assets=["CASH"],
                suggested_action="Consider selling overweight assets to increase cash reserves"
            ))

        return alerts

    async def get_dashboard_rebalancing_data(
        self,
        user_id: UUID,
        portfolio_id: Optional[UUID] = None,
        contribution: Decimal = Decimal("0"),
    ) -> DashboardRebalancingData:
        """
        Get complete rebalancing data for dashboard display.
        Combines metrics, allocation, plan, FX, and alerts into one response.
        """
        # Get portfolio for basic metrics
        if portfolio_id:
            portfolio = await self.portfolio_repo.get_by_id(portfolio_id, user_id)
        else:
            portfolio = await self.portfolio_repo.get_default_portfolio(user_id)

        if not portfolio:
            raise NotFoundException("Portfolio", "default")

        # Calculate all rebalancing components
        allocation_summary = await self.get_current_allocation(user_id, portfolio_id)
        rebalancing_plan = await self.calculate_rebalancing_plan(user_id, portfolio_id, contribution)
        fx_accumulation = await self.calculate_fx_accumulation(user_id, portfolio_id)
        alerts = await self.get_rebalancing_alerts(user_id, portfolio_id)

        # Calculate days since last rebalance
        days_since_rebalance = None
        if portfolio.last_rebalance_at:
            days_since_rebalance = (datetime.now(timezone.utc) - portfolio.last_rebalance_at).days

        # Sum FX accumulation
        total_fx_twd = sum(fx.accumulated_twd for fx in fx_accumulation)
        fx_ready = any(fx.ready_to_convert for fx in fx_accumulation)

        # Build enhanced metrics with safe decimal handling
        portfolio_total_value = safe_decimal(portfolio.total_value, Decimal("0"))
        portfolio_growth = safe_decimal(portfolio.total_gain_loss_percentage, Decimal("0"))

        metrics = DashboardMetricsEnhanced(
            total_balance=portfolio_total_value,
            monthly_income=Decimal("0"),  # Would calculate from transactions
            monthly_expenses=Decimal("0"),  # Would calculate from transactions
            net_worth=portfolio_total_value,
            savings_rate=Decimal("0"),
            portfolio_value=portfolio_total_value,
            portfolio_growth=portfolio_growth,
            available_funds=safe_decimal(rebalancing_plan.available_funds, Decimal("0")),
            fx_accumulation_twd=safe_decimal(total_fx_twd, Decimal("0")),
            fx_ready_to_convert=fx_ready,
            next_rebalance_date=None,  # Could calculate based on schedule
            days_since_rebalance=days_since_rebalance,
            rebalancing_required=allocation_summary.requires_rebalancing,
            largest_deviation=safe_decimal(allocation_summary.largest_deviation, Decimal("0")),
            currency="TWD",
            last_updated=datetime.now(timezone.utc)
        )

        return DashboardRebalancingData(
            metrics=metrics,
            allocation_summary=allocation_summary,
            rebalancing_plan=rebalancing_plan if allocation_summary.requires_rebalancing or contribution > 0 else None,
            fx_accumulation=fx_accumulation,
            alerts=alerts
        )

    def _get_target_allocations(self, portfolio: Portfolio) -> List[Dict]:
        """
        Get target allocations for a portfolio.
        Uses user-saved targets from metadata if available, otherwise returns defaults.
        Supports custom assets added by user.
        """
        # Check if user has customized target allocations in portfolio metadata
        meta = portfolio.item_metadata
        if meta and "target_allocations" in meta:
            saved_targets = meta["target_allocations"]
            logger.info(f"Using user-customized target allocations from portfolio {portfolio.id}")

            # Convert saved targets back to the format expected by the rest of the code
            target_list = []

            # Handle both old format (just percentage) and new format (with metadata)
            for asset_symbol, target_data in saved_targets.items():
                if isinstance(target_data, dict):
                    # New format with asset metadata
                    target_pct = Decimal(str(target_data["targetPct"])) * Decimal("100")  # 0.45 -> 45.0
                    asset_name = target_data.get("assetName", asset_symbol)
                    asset_type = target_data.get("assetType", "unknown")
                else:
                    # Old format (just percentage number)
                    target_pct = Decimal(str(target_data)) * Decimal("100")
                    asset_name = asset_symbol
                    asset_type = "unknown"

                target_list.append({
                    "asset_symbol": asset_symbol,
                    "asset_name": asset_name,
                    "asset_type": asset_type,
                    "target_percentage": target_pct,
                    "deviation_threshold": Decimal("5.0")  # Default threshold
                })

            return target_list
        # None saved: the caller derives targets from the holdings themselves.
        return []

    def _categorize_holding(self, holding: PortfolioHolding, target_symbols=frozenset()) -> str:
        """The bucket a holding counts toward: its own symbol, or CRYPTO when that is a target.

        Every symbol it did not recognise used to fall into "0050", so a US stock
        counted as Taiwan's index and a custom target always read 0%.
        """
        symbol = holding.symbol.upper()
        if symbol in target_symbols:
            return symbol
        asset_type = str(getattr(holding.type, "value", holding.type)).lower()
        if "CRYPTO" in target_symbols and asset_type in ("crypto", "cryptocurrency"):
            return "CRYPTO"
        return symbol

    def _get_fee_rate(self, asset_type: str) -> Decimal:
        """Get transaction fee rate based on asset type"""
        if asset_type == "etf" or asset_type == "stock":
            return self.TW_STOCK_FEE_RATE
        elif asset_type == "crypto":
            return self.CRYPTO_FEE_RATE
        else:
            return Decimal("0")


# Service factory function
def get_rebalancing_service(session: AsyncSession) -> RebalancingService:
    """Get Rebalancing service instance"""
    return RebalancingService(session)
