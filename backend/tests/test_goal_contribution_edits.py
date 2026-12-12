"""Correcting a goal's rows: an edit or delete obeys the rules the original move did.

A reserve that grows needs that much free Life cash; one that shrinks or goes
cannot hand back more than the goal still holds (spending may have used it);
progress and status follow the rows. A sale's gain row follows the sale and is
not edited here.
"""

from datetime import datetime, timezone
from decimal import Decimal

import pytest

from app.core.exceptions import BusinessLogicException, ValidationException
from app.modules.goals.models import ContributionKind, GoalContribution, GoalStatus
from app.modules.goals.schemas import GoalContributionCreate, GoalContributionUpdate

from tests.test_goal_reservations import (  # noqa: F401  fixtures
    _goal, _pay, _reserve, _state, api, api_user, cat, funded, goals, txns, _post_txn,
)

D = Decimal
pytestmark = pytest.mark.asyncio


async def test_raising_a_reserve_needs_free_cash(async_session, goals, funded):
    goal = await _goal(goals, funded)
    row = (await _reserve(goals, funded, goal, "4000")).id  # an id: a refusal expires rows

    with pytest.raises(ValidationException):  # 6,000 is free: 4,000 → 10,000.01 needs 6,000.01
        await goals.update_contribution(goal, row, funded, GoalContributionUpdate(amount=D("10000.01")))
    await goals.update_contribution(goal, row, funded, GoalContributionUpdate(amount=D("10000")))

    cash, money = await _state(async_session, funded, goal)
    assert money.reserved == D("10000") and cash.available == D("0")
    assert (await goals.get_goal(goal, funded)).current_amount == D("10000")


async def test_lowering_a_reserve_cannot_undo_money_already_spent(async_session, goals, txns, funded, cat):
    goal = await _goal(goals, funded)
    row = (await _reserve(goals, funded, goal, "4000")).id
    await _pay(txns, funded, cat, "3000", goal=goal)  # 1,000 is left reserved

    with pytest.raises(ValidationException):
        await goals.update_contribution(goal, row, funded, GoalContributionUpdate(amount=D("2999")))
    with pytest.raises(ValidationException):
        await goals.delete_contribution(goal, row, funded)
    await goals.update_contribution(goal, row, funded, GoalContributionUpdate(amount=D("3000")))

    _, money = await _state(async_session, funded, goal)
    assert money.reserved == D("0") and money.spent == D("3000")


async def test_a_release_keeps_its_sign_and_reopens_a_goal(async_session, goals, funded):
    goal = await _goal(goals, funded, target="3000")
    await _reserve(goals, funded, goal, "3000")
    release = await goals.release(goal, funded, GoalContributionCreate(amount=D("500")))
    assert (await goals.get_goal(goal, funded)).status is GoalStatus.ACTIVE

    # Deleting the release gives the goal its 3,000 back: done again.
    assert await goals.delete_contribution(goal, release.id, funded)
    assert (await goals.get_goal(goal, funded)).status is GoalStatus.COMPLETED

    release = await goals.release(goal, funded, GoalContributionCreate(amount=D("500")))
    edited = await goals.update_contribution(goal, release.id, funded, GoalContributionUpdate(amount=D("800")))
    assert edited.amount == D("-800")
    with pytest.raises(ValidationException):  # only 2,200 left to release
        await goals.update_contribution(goal, release.id, funded, GoalContributionUpdate(amount=D("3000.01")))
    assert (await goals.get_goal(goal, funded)).current_amount == D("2200")


async def test_the_date_and_note_change_alone(async_session, goals, funded):
    goal = await _goal(goals, funded)
    row = await _reserve(goals, funded, goal, "4000")
    when = datetime(2026, 3, 15, tzinfo=timezone.utc)

    edited = await goals.update_contribution(
        goal, row.id, funded, GoalContributionUpdate(contribution_date=when, notes="March bonus"))

    assert edited.contribution_date.date() == when.date() and edited.notes == "March bonus"
    assert edited.amount == D("4000")


async def test_a_sale_gain_is_not_edited_here(async_session, goals, funded):
    goal = await _goal(goals, funded)
    row = GoalContribution(goal_id=goal, kind=ContributionKind.GAIN.value, amount=D("120"))
    async_session.add(row)
    await async_session.commit()

    with pytest.raises(BusinessLogicException):
        await goals.update_contribution(goal, row.id, funded, GoalContributionUpdate(amount=D("1")))
    with pytest.raises(BusinessLogicException):
        await goals.delete_contribution(goal, row.id, funded)


async def test_a_legacy_row_holds_no_cash_so_needs_none(async_session, goals, funded):
    goal = await _goal(goals, funded)
    row = GoalContribution(goal_id=goal, kind=ContributionKind.LEGACY.value, amount=D("1500"))
    async_session.add(row)
    await async_session.commit()

    await goals.update_contribution(goal, row.id, funded, GoalContributionUpdate(amount=D("50000")))
    assert (await goals.get_goal(goal, funded)).current_amount == D("50000")


async def test_another_goals_row_is_not_found(async_session, goals, funded):
    trip = await _goal(goals, funded)
    house = await _goal(goals, funded, title="House")
    row = await _reserve(goals, funded, trip, "100")

    assert await goals.update_contribution(house, row.id, funded, GoalContributionUpdate(amount=D("1"))) is None
    assert await goals.delete_contribution(house, row.id, funded) is False


def test_api_list_edit_delete(api):
    assert _post_txn(api).status_code in (200, 201)
    goal = api.post("/api/v1/goals/", json={
        "title": "Japan trip", "category": "vacation", "targetAmount": 60000, "currency": "TWD",
    }).json()["data"]
    base = f"/api/v1/goals/{goal['id']}/contributions"
    api.post(f"/api/v1/goals/{goal['id']}/reserve", json={"amount": 4000, "contributionDate": "2026-01-05"})
    api.post(f"/api/v1/goals/{goal['id']}/reserve", json={"amount": 1000, "contributionDate": "2026-02-05"})

    rows = api.get(base).json()["data"]
    assert [D(str(r["amount"])) for r in rows] == [D("1000"), D("4000")]  # newest first
    first = rows[1]["id"]

    r = api.patch(f"{base}/{first}", json={"amount": 2500, "contributionDate": "2026-01-10"})
    assert r.status_code == 200, r.text
    assert r.json()["data"]["contributionDate"].startswith("2026-01-10")
    assert api.patch(f"{base}/{first}", json={"amount": 99999}).status_code == 422

    assert api.delete(f"{base}/{rows[0]['id']}").status_code == 200
    body = api.get(f"/api/v1/goals/{goal['id']}").json()["data"]
    assert D(str(body["currentAmount"])) == D("2500")
    assert api.delete(f"{base}/{rows[0]['id']}").status_code == 404
