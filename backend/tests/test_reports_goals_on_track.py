"""The goals report's on-track count, as /review's goals card shows it.

A goal past its target date skipped the on-track check entirely, so an open
goal that missed its date unfunded was counted "On track" (and, alone, earned
the "All Goals On Track" insight).
"""

from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.modules.goals.models import GoalCategory, GoalStatus
from app.modules.reports.services import ReportsService
from app.utils.datetime_helpers import business_today


def _goal(days_left, current, target="100000"):
    return SimpleNamespace(
        id=uuid4(),
        title="Trip",
        category=GoalCategory.VACATION,
        status=GoalStatus.ACTIVE,
        current_amount=Decimal(current),
        target_amount=Decimal(target),
        target_date=business_today() + timedelta(days=days_left),
    )


async def _report(*goals):
    db = MagicMock()
    result = MagicMock()
    result.scalars.return_value.all.return_value = list(goals)
    db.execute = AsyncMock(return_value=result)
    today = business_today()
    return await ReportsService(db).get_goals_report(
        str(uuid4()), today, today, portfolio_total_twd=0.0
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("days_left, current, on_track", [
    (-30, "10000", False),   # missed its date at 10%: behind
    (-1, "99999", False),    # a day late and a dollar short is still behind
    (-30, "100000", True),   # got there, just not marked complete
    (0, "10000", False),     # the target day, under half way: behind, as with a day left
    (1, "10000", False),
    (0, "60000", True),
    (365, "10000", True),    # far off: the simplified rule doesn't judge it yet
])
async def test_on_track_follows_the_target_date(days_left, current, on_track):
    report = await _report(_goal(days_left, current))

    assert report.goal_progress[0].on_track is on_track
    assert (report.goals_on_track, report.goals_behind) == ((1, 0) if on_track else (0, 1))


@pytest.mark.asyncio
async def test_an_overdue_goal_does_not_earn_all_goals_on_track():
    report = await _report(_goal(-10, "5000"))

    titles = [i.title for i in report.insights]
    assert "All Goals On Track" not in titles
    assert "1 Goal Behind Schedule" in titles


@pytest.mark.asyncio
async def test_monthly_required_is_unchanged_ahead_of_the_date_and_zero_after():
    ahead, overdue = await _report(_goal(60, "40000")), await _report(_goal(-5, "40000"))

    assert ahead.goal_progress[0].monthly_required == pytest.approx(30000)  # 60,000 over 2 months
    assert overdue.goal_progress[0].monthly_required == 0
