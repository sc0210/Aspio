"""The spending report counts every row in its window, whatever moved the money.

A loan received, a transfer between the wallets and an investment purchase all
move the wallet balances /review shows beside these figures. An `everyday`
filter briefly left them out, and the two cards then could not explain each
other: August read NT$158k of income beside a Life wallet up NT$635k. This pins
the default, because that is the parity the page depends on.
"""

import uuid as uuid_module
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
import pytest_asyncio

from app.modules.reports.services import ReportsService
from app.modules.transactions.models import (
    CategoryType,
    Transaction,
    TransactionCategory,
    TransactionStatus,
    TransactionType,
    TransactionWalletType,
)


def _category(name, kind):
    return TransactionCategory(id=uuid_module.uuid4(), name=name, type=kind)


def _txn(user_id, amount, kind, category, *, wallet=TransactionWalletType.LIFE, **links):
    return Transaction(
        id=uuid_module.uuid4(),
        user_id=user_id,
        category_id=category.id,
        type=kind,
        status=TransactionStatus.COMPLETED,
        amount=Decimal(str(amount)),
        currency="TWD",
        description="test",
        transaction_date=datetime(2026, 8, 10, tzinfo=timezone.utc),
        wallet_type=wallet,
        is_deleted=False,
        **links,
    )


@pytest_asyncio.fixture
async def august(async_session):
    user_id = uuid_module.uuid4()
    salary = _category("Salary", CategoryType.INCOME)
    housing = _category("Housing", CategoryType.EXPENSE)
    loan = _category("Loan Receipt", CategoryType.INCOME)
    transfer_out = _category("Transfer", CategoryType.EXPENSE)
    buy = _category("Investment Purchase", CategoryType.EXPENSE)
    transfer = uuid_module.uuid4()
    async_session.add_all([salary, housing, loan, transfer_out, buy])
    async_session.add_all([
        _txn(user_id, 60_000, TransactionType.INCOME, salary),
        _txn(user_id, 30_000, TransactionType.EXPENSE, housing),
        _txn(user_id, 1_000_000, TransactionType.INCOME, loan, loan_id=uuid_module.uuid4()),
        _txn(user_id, 50_000, TransactionType.EXPENSE, transfer_out, transfer_group_id=transfer),
        _txn(user_id, 300_000, TransactionType.EXPENSE, buy, holding_id=uuid_module.uuid4()),
    ])
    await async_session.commit()
    return user_id


@pytest.mark.asyncio
@pytest.mark.database
async def test_borrowed_transferred_and_invested_money_all_count(async_session, august):
    report = await ReportsService(async_session).get_spending_report(
        str(august), date(2026, 8, 1), date(2026, 8, 31), detailed=False
    )

    assert report.total_income == pytest.approx(60_000 + 1_000_000)
    assert report.total_expenses == pytest.approx(30_000 + 50_000 + 300_000)
    assert {c.category for c in report.income_breakdown} == {"Salary", "Loan Receipt"}
    assert {c.category for c in report.category_breakdown} == {"Housing", "Transfer", "Investment Purchase"}


@pytest.mark.asyncio
@pytest.mark.database
async def test_own_money_leaves_out_what_only_moved_the_wallets(async_session, august):
    """The totals count every row; own income and living costs do not.

    The savings rate on /review is measured on these, so August's loan, its
    transfer to Emergency and its stock purchase must not read as a month that
    earned NT$1.06M and overspent.
    """
    transfer_in = _category("Transfer", CategoryType.INCOME)
    sale = _category("Investment Sale", CategoryType.INCOME)
    refund = _category("Others", CategoryType.INCOME)
    deposit = _category("Housing", CategoryType.EXPENSE)
    # Borrowed by hand: the loan-receipt category, but no loan linked.
    borrowed = _category("Loan Receipts", CategoryType.INCOME)
    async_session.add_all([transfer_in, sale, refund, deposit, borrowed])
    async_session.add_all([
        _txn(august, 50_000, TransactionType.INCOME, transfer_in,
             wallet=TransactionWalletType.EMERGENCY, transfer_group_id=uuid_module.uuid4()),
        _txn(august, 80_000, TransactionType.INCOME, sale, holding_id=uuid_module.uuid4()),
        _txn(august, 2_000, TransactionType.INCOME, refund, pass_through=True),
        _txn(august, 10_000, TransactionType.EXPENSE, deposit, pass_through=True),
        _txn(august, 200_000, TransactionType.INCOME, borrowed),
    ])
    await async_session.commit()

    report = await ReportsService(async_session).get_spending_report(
        str(august), date(2026, 8, 1), date(2026, 8, 31), detailed=False
    )

    assert report.total_income == pytest.approx(60_000 + 1_000_000 + 50_000 + 80_000 + 2_000 + 200_000)
    assert report.own_income == pytest.approx(60_000)
    assert report.living_expenses == pytest.approx(30_000)
