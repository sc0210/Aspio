"""
The home page's logging streak: days in a row with something recorded.

The rule is pure (logging_streak); the query (logged_days) runs on SQLite with
deleted, cancelled and partner-written rows that must not count.
"""
import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.modules.transactions.models import Transaction
from app.modules.transactions.repositories import TransactionRepository
from app.modules.transactions.services import logging_streak

TODAY = date(2026, 12, 12)


def _days(*offsets):
    return [TODAY - timedelta(days=n) for n in offsets]


@pytest.mark.unit
@pytest.mark.parametrize(
    "offsets, streak, logged_today",
    [
        ((0, 1, 2, 4), 3, True),       # today, yesterday, the day before; a gap
        ((1, 2), 2, False),           # nothing yet today: the streak still stands
        ((2, 3), 0, False),           # a whole day missed: broken
        ((), 0, False),
        ((0,), 1, True),
    ],
)
def test_logging_streak(offsets, streak, logged_today):
    assert logging_streak(_days(*offsets), TODAY) == {
        "current_streak": streak,
        "logged_today": logged_today,
    }


@pytest.mark.database
@pytest.mark.asyncio
async def test_logged_days_counts_only_rows_the_user_recorded(async_session, test_user, test_category):
    def row(on, deleted=False, status="completed", split_share=None):
        return Transaction(
            id=uuid.uuid4(), user_id=test_user.id, category_id=test_category.id, type="expense",
            wallet_type="life", amount=Decimal("100"), currency="TWD", description="x",
            transaction_date=on, status=status, is_deleted=deleted, peer_split_share_id=split_share,
        )

    async_session.add_all([
        row(TODAY), row(TODAY),                       # two rows, one day
        row(TODAY - timedelta(days=1), deleted=True),  # deleted: not a record
        row(TODAY - timedelta(days=2)),
        row(TODAY - timedelta(days=3), status="cancelled"),         # never happened
        row(TODAY - timedelta(days=4), split_share=uuid.uuid4()),   # a partner's split wrote it
        row(TODAY - timedelta(days=400)),              # before the window
    ])
    await async_session.commit()

    days = await TransactionRepository(async_session).logged_days(
        str(test_user.id), TODAY - timedelta(days=366)
    )
    assert days == [TODAY, TODAY - timedelta(days=2)]
    assert logging_streak(days, TODAY)["current_streak"] == 1
