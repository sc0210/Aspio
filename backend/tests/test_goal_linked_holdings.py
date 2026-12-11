"""A lot the user already owns can count toward a goal, with no cash moving.

Promise (goals/service.py link_holding / unlink_holding):
  * linking adds the lot's cost to progress and its market value to the goal's
    money; Life's balance and free cash do not move;
  * a sale of a linked lot returns its proceeds to the goal's reserve and moves
    progress by the gain, so progress equals the money, as for a goal-bought lot;
  * unlinking takes off the cost of the units still held;
  * a goal-bought lot cannot be unlinked, an Emergency lot cannot be linked, and
    a linked lot's entry is not edited from the goal's history;
  * the goal reports what its lots cost, so the card can show their gain.

Harm when broken: progress that no longer matches the money (a goal "done" with
nothing behind it), or an unlink that takes more off than the link added.
"""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.core.exceptions import BusinessLogicException
from app.modules.goals.models import ContributionKind, GoalContribution
from app.modules.goals.reservations import life_cash
from app.modules.goals.service import GoalService
from app.modules.portfolio.models import PortfolioHolding
from app.modules.portfolio.schemas import HoldingCreate
from sqlalchemy import select

from tests.test_goal_holdings import (  # noqa: F401  fixtures
    _buy, _money, _no_price_fetch, _sell, _stock, funded,
)

D = Decimal
pytestmark = [pytest.mark.asyncio, pytest.mark.database]


async def _progress(session, user, goal):
    stored = await GoalService(session).get_goal(goal, user)
    await session.refresh(stored)
    return stored.current_amount


async def _priced(session, lot_id, price):
    lot = await session.get(PortfolioHolding, lot_id)
    lot.current_price = D(price)
    lot.total_value = D(price) * lot.quantity
    await session.commit()


async def test_linking_counts_the_lot_without_moving_cash(async_session, funded):
    user, goal = funded                                    # 20,000 reserved
    lot = await _buy(async_session, user, _stock())        # the user's own 10 @ 500
    before = await life_cash(async_session, user)

    await GoalService(async_session).link_holding(goal, lot, user)

    after = await life_cash(async_session, user)
    assert (after.balance, after.available) == (before.balance, before.available)
    money = await _money(async_session, user, goal)
    assert money.reserved == D("20000") and money.invested == D("5000")
    assert money.invested_cost == D("5000")
    assert await _progress(async_session, user, goal) == D("25000")

    await _priced(async_session, lot, "550")               # the market moves the money,
    money = await _money(async_session, user, goal)
    assert money.value == D("25500") and money.invested - money.invested_cost == D("500")
    assert await _progress(async_session, user, goal) == D("25000")   # not the progress


async def test_selling_a_linked_lot_ends_with_progress_equal_to_the_money(async_session, funded):
    user, goal = funded
    lot = await _buy(async_session, user, _stock())
    await GoalService(async_session).link_holding(goal, lot, user)

    await _sell(async_session, user, lot, "10", "600")     # cost 5,000, proceeds 6,000

    money = await _money(async_session, user, goal)
    assert money.reserved == D("26000") and money.invested == D("0")
    assert await _progress(async_session, user, goal) == D("26000")


async def test_unlinking_takes_off_the_cost_of_what_is_left(async_session, funded):
    user, goal = funded
    lot = await _buy(async_session, user, _stock())
    goals = GoalService(async_session)
    await goals.link_holding(goal, lot, user)
    await _sell(async_session, user, lot, "4", "600")      # 2,400 back to the reserve, +400

    await goals.unlink_holding(goal, lot, user)             # 6 left, cost 3,000

    money = await _money(async_session, user, goal)
    assert money.reserved == D("22400") and money.invested == D("0")
    assert await _progress(async_session, user, goal) == D("22400")
    assert (await async_session.get(PortfolioHolding, lot)).goal_id is None


async def test_a_goal_bought_lot_cannot_be_unlinked(async_session, funded):
    user, goal = funded
    lot = await _buy(async_session, user, _stock(goal=goal))
    with pytest.raises(BusinessLogicException, match="sell it"):
        await GoalService(async_session).unlink_holding(goal, lot, user)


async def test_a_linked_lot_that_a_goal_buy_merged_into_cannot_be_unlinked(async_session, funded):
    user, goal = funded
    lot = await _buy(async_session, user, _stock())
    await GoalService(async_session).link_holding(goal, lot, user)
    from app.modules.portfolio.services import get_portfolio_service

    merged = await get_portfolio_service(async_session).add_holding(   # same day, same goal
        user, _stock(qty="2", goal=goal), aggregate=True)
    assert merged.id == lot
    with pytest.raises(BusinessLogicException, match="units the goal bought"):
        await GoalService(async_session).unlink_holding(goal, lot, user)


async def test_link_refusals(async_session, funded):
    user, goal = funded
    goals = GoalService(async_session)
    cash = await _buy(async_session, user, _stock(symbol="TWD", name="Savings", type_="cash",
                                                  wallet_type="emergency"))
    with pytest.raises(BusinessLogicException, match="Emergency"):
        await goals.link_holding(goal, cash, user)

    lot = await _buy(async_session, user, _stock())
    await goals.link_holding(goal, lot, user)
    with pytest.raises(BusinessLogicException, match="already"):
        await goals.link_holding(goal, lot, user)

    row = (await async_session.execute(select(GoalContribution.id).where(
        GoalContribution.goal_id == goal, GoalContribution.kind == ContributionKind.ASSIGN.value,
    ))).scalar_one()
    with pytest.raises(BusinessLogicException, match="unlinking"):
        await goals.delete_contribution(goal, row, user)


def test_the_emergency_wallet_takes_no_market_assets():
    base = dict(symbol="0050", name="Yuanta 50", exchange="TWSE", currency="TWD",
                quantity=D("1"), average_cost=D("100"))
    with pytest.raises(ValidationError, match="cash or fixed deposits"):
        HoldingCreate(type="etf", wallet_type="emergency", **base)
    HoldingCreate(type="bond", wallet_type="emergency", **base)
    HoldingCreate(type="etf", wallet_type="portfolio", **base)


async def test_moving_a_stock_into_the_emergency_wallet_is_refused(async_session, funded):
    from types import SimpleNamespace

    from fastapi import HTTPException

    from app.modules.portfolio.routers.holdings import update_holding
    from app.modules.portfolio.schemas import HoldingUpdate

    user, _ = funded
    lot = await _buy(async_session, user, _stock())
    with pytest.raises(HTTPException) as refused:
        await update_holding(holding_id=lot, holding_updates=HoldingUpdate(wallet_type="emergency"),
                             current_user=SimpleNamespace(id=user), session=async_session)
    assert refused.value.status_code == 400


async def test_a_market_lot_already_in_the_emergency_wallet_still_takes_edits(async_session, funded):
    from types import SimpleNamespace

    from app.modules.portfolio.models import HoldingWalletType
    from app.modules.portfolio.routers.holdings import update_holding
    from app.modules.portfolio.schemas import HoldingUpdate

    user, _ = funded
    lot = await _buy(async_session, user, _stock())
    row = await async_session.get(PortfolioHolding, lot)
    row.wallet_type = HoldingWalletType.EMERGENCY        # parked there before the rule
    await async_session.commit()
    await update_holding(holding_id=lot, holding_updates=HoldingUpdate(notes="still mine", wallet_type="emergency"),
                         current_user=SimpleNamespace(id=user), session=async_session)


async def test_relinking_after_an_unlink_uses_the_latest_link(async_session, funded):
    user, goal = funded
    lot = await _buy(async_session, user, _stock())
    goals = GoalService(async_session)
    await goals.link_holding(goal, lot, user)
    await goals.unlink_holding(goal, lot, user)
    assert await _progress(async_session, user, goal) == D("20000")
    with pytest.raises(BusinessLogicException):           # unlinked: nothing to undo
        row = await async_session.get(PortfolioHolding, lot)
        row.goal_id = goal                                 # as if the goal held it again
        await async_session.commit()
        await goals.unlink_holding(goal, lot, user)
    row = await async_session.get(PortfolioHolding, lot)
    row.goal_id = None
    await async_session.commit()
    await goals.link_holding(goal, lot, user)
    await goals.unlink_holding(goal, lot, user)
    assert await _progress(async_session, user, goal) == D("20000")
