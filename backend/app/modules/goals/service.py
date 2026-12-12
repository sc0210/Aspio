"""
Goals Service

Business logic for managing financial goals.
"""

import logging
from datetime import datetime, timezone
from types import SimpleNamespace
from decimal import Decimal
from typing import List, Optional, Tuple
from uuid import UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import case, literal

from app.core.exceptions import BusinessLogicException, ValidationException

from .models import (
    ContributionKind,
    Goal,
    GoalMilestone,
    GoalContribution,
    GoalStatus,
    GoalCategory,
    GoalPriority,
)
from .repositories import GoalRepository
from .reservations import GoalMoney, LifeCash, emergency_balance, goal_money, life_cash, live_statuses, lock_user_goals
from .schemas import (
    GoalCreate,
    GoalUpdate,
    GoalMilestoneCreate,
    GoalContributionCreate,
    GoalContributionUpdate,
)

logger = logging.getLogger(__name__)


def _is_emergency_goal(goal) -> bool:
    """An emergency-fund goal tracks the Emergency Wallet instead of reserving Life cash."""
    return getattr(goal.category, "value", goal.category) == GoalCategory.EMERGENCY_FUND.value


def _resolve_enum(enum_cls, value):
    """Convert a string value to the corresponding enum member.

    Handles both enum names ('SAVINGS') and values ('savings').
    Returns the enum instance (SQLAlchemy will handle value conversion).
    Returns None if value is None.
    """
    if value is None:
        return None
    if isinstance(value, enum_cls):
        return value  # Already an enum instance

    logger.debug(
        f"Resolving enum {enum_cls.__name__} with value: {value} (type: {type(value)})"
    )

    # Try by value first (frontend sends lowercase values)
    try:
        result = enum_cls(value)
        logger.debug(f"Resolved by value: {result}")
        return result  # Return the enum instance
    except ValueError as e:
        logger.debug(f"Failed to resolve by value: {e}")
        pass

    # Try by name (UPPERCASE)
    try:
        result = enum_cls[value.upper()]
        logger.debug(f"Resolved by name: {result}")
        return result  # Return the enum instance
    except (KeyError, AttributeError) as e:
        logger.debug(f"Failed to resolve by name: {e}")
        pass

    # Log error and return raw value as fallback
    logger.error(f"Failed to resolve enum {enum_cls.__name__} for value: {value}")
    logger.error(f"Available enum values: {[e.value for e in enum_cls]}")
    logger.error(f"Available enum names: {[e.name for e in enum_cls]}")
    return value  # Return raw value as fallback


class GoalService:
    """Service for managing goals"""

    def __init__(self, session: AsyncSession):
        self.session = session
        self.repository = GoalRepository(session)

    async def create_goal(
        self, user_id: UUID, goal_data: GoalCreate, *, shared_goal_id: Optional[UUID] = None
    ) -> Goal:
        """Create a new goal (``shared_goal_id``: backing a side of a shared goal)."""
        try:
            goal = Goal(
                shared_goal_id=shared_goal_id,
                user_id=user_id,
                title=goal_data.title,
                description=goal_data.description,
                category=_resolve_enum(GoalCategory, goal_data.category),
                priority=_resolve_enum(GoalPriority, goal_data.priority),
                target_amount=goal_data.target_amount,
                current_amount=Decimal("0.00"),
                currency="TWD",
                target_date=goal_data.target_date,
                status=GoalStatus.ACTIVE,
            )

            self.repository.add_goal(goal)
            await self.repository.flush()

            # Add milestones if provided
            if goal_data.milestones:
                for milestone_data in goal_data.milestones:
                    milestone = GoalMilestone(
                        goal_id=goal.id,
                        title=milestone_data.title,
                        description=milestone_data.description,
                        amount=milestone_data.amount,
                        target_date=milestone_data.target_date,
                    )
                    self.repository.add_milestone(milestone)

            # Cash already saved for the goal is reserved out of Life, like
            # any later contribution: it has to be there to be set aside.
            if goal_data.current_amount and goal_data.current_amount > 0:
                await self.repository.refresh(goal, ["milestones"])
                await self._reserve(
                    goal, goal_data.current_amount, None, "Already saved when the goal was created"
                )

            await self.session.commit()
            await self.repository.refresh(goal, ["milestones", "contributions"])
            await self.attach_money([goal], user_id)

            logger.info(f"Goal created successfully: {goal.id}")
            return goal

        except Exception as e:
            logger.error(f"Error creating goal: {str(e)}", exc_info=True)
            await self.session.rollback()
            raise

    async def get_goal(self, goal_id: UUID, user_id: UUID) -> Optional[Goal]:
        """Get a specific goal"""
        return await self.repository.get_goal_by_id(goal_id, user_id)

    async def attach_money(self, goals: List[Goal], user_id: UUID) -> List[Goal]:
        """Set reserved/spent/legacy (TWD) on each goal for GoalResponse."""
        money = await goal_money(self.session, user_id, [g.id for g in goals], with_holdings=True)
        # An emergency-fund goal follows the Emergency Wallet (emergency_balance).
        emergency = None
        if any(_is_emergency_goal(g) for g in goals):
            emergency = await emergency_balance(self.session, user_id)
        for goal in goals:
            m = money.get(goal.id) or GoalMoney()
            goal.reserved_amount = m.reserved
            goal.spent_amount = m.spent
            goal.legacy_amount = m.legacy
            goal.invested_amount = m.invested
            goal.at_risk_amount = m.at_risk
            goal.invested_cost = m.invested_cost
            goal.tracks_emergency = _is_emergency_goal(goal)
            goal.value_amount = emergency if goal.tracks_emergency else m.value
        return goals

    async def life_cash(self, user_id: UUID) -> LifeCash:
        """The Life Wallet balance, what goals hold of it and what is left."""
        return await life_cash(self.session, user_id)

    async def list_goals(
        self,
        user_id: UUID,
        status: Optional[str] = None,
        category: Optional[str] = None,
        skip: int = 0,
        limit: int = 50,
    ) -> Tuple[List[Goal], int]:
        """List goals for a user along with the total count matching the filters."""
        # Before the status filter, so an emergency fund lands in the right list.
        await self.settle_emergency_goals(user_id)
        conditions = [Goal.user_id == user_id]

        if status:
            conditions.append(Goal.status == _resolve_enum(GoalStatus, status))
        if category:
            conditions.append(Goal.category == _resolve_enum(GoalCategory, category))

        # Sort by business priority (high → medium → low) then by target date.
        # GoalPriority is a string enum ("high", "medium", "low"); a plain .desc()
        # sorts lexicographically, giving the wrong order ("medium" > "low" > "high").
        # A CASE expression maps each value to an integer rank instead.
        priority_order = case(
            (Goal.priority == GoalPriority.HIGH, literal(1)),
            (Goal.priority == GoalPriority.MEDIUM, literal(2)),
            else_=literal(3),
        )

        goals = await self.repository.list_goals_for_user(
            user_id,
            conditions,
            priority_order,
            skip=skip,
            limit=limit,
        )
        total = await self.repository.count_goals_for_user(conditions)
        await self.attach_money(goals, user_id)
        return goals, total

    async def settle_emergency_goals(self, user_id: UUID) -> None:
        """An emergency fund is completed exactly while the Emergency Wallet covers it.

        Nothing writes to such a goal when the wallet moves (a transfer, a
        holding), so its stored status is settled when goals are listed, before
        any status filter: it completes once the wallet reaches the target and
        reopens when the wallet falls below it. A paused or cancelled fund is
        left alone, and update_goal refuses marking one done by hand below its
        target, so no manual choice is undone here. Decided again under the
        goals' lock on fresh rows, so a concurrent edit or cancel is not
        overwritten.

        The goal list, summary and edits settle here; readers that must not
        lock or write (achievements, the month review) read the same rule
        through reservations.live_statuses.
        """
        async def due() -> List[Goal]:
            funds = await self.repository.open_emergency_goals(user_id)
            if not funds:
                return []
            live = await live_statuses(self.session, user_id, funds)
            return [g for g in funds if live[g.id] != g.status]

        if not await due():
            return
        await lock_user_goals(self.session, user_id)
        settled = await due()  # fresh rows, after the lock
        for goal in settled:
            if goal.status == GoalStatus.COMPLETED:
                goal.status, goal.completed_at = GoalStatus.ACTIVE, None
            else:
                goal.status, goal.completed_at = GoalStatus.COMPLETED, datetime.now(timezone.utc)
        backed = {g.shared_goal_id for g in settled if g.shared_goal_id is not None}
        if backed:
            # Those sides changed status: re-judge the shared goals they back.
            from app.modules.peers.service import PeerService

            await self.session.flush()
            for shared_goal_id in backed:
                await PeerService(self.session).sync_backed_goal(shared_goal_id, user_id)
        await self.session.commit()

    async def update_goal(
        self, goal_id: UUID, user_id: UUID, goal_data: GoalUpdate
    ) -> Optional[Goal]:
        """Update a goal"""
        update_data = goal_data.model_dump(exclude_unset=True)
        # Cancelling releases the goal's cash, and a new target or status
        # re-judges completion from its progress, so these read the goal under
        # the same lock as a reserve or release (see _locked_goal); otherwise a
        # concurrent reserve's progress could be judged, and written, stale.
        if {"status", "target_amount"} & update_data.keys():
            goal = await self._locked_goal(goal_id, user_id)
        else:
            goal = await self.get_goal(goal_id, user_id)
        if not goal:
            logger.warning(f"Goal {goal_id} not found for user {user_id}")
            return None

        # Convert enum string values to proper enum members
        enum_fields = {
            "category": GoalCategory,
            "priority": GoalPriority,
            "status": GoalStatus,
        }
        for field, enum_cls in enum_fields.items():
            if field in update_data and update_data[field] is not None:
                update_data[field] = _resolve_enum(enum_cls, update_data[field])

        if (
            update_data.get("status") == GoalStatus.COMPLETED
            and goal.status != GoalStatus.COMPLETED
            and _is_emergency_goal(SimpleNamespace(category=update_data.get("category") or goal.category))
            and await emergency_balance(self.session, user_id)
            < Decimal(str(update_data.get("target_amount") or goal.target_amount))
        ):
            # It completes by itself once the Emergency Wallet covers it, and
            # would reopen at the next look; a smaller target is the honest edit.
            raise ValidationException(
                "An emergency fund completes when your Emergency Wallet reaches its "
                "target. Lower the target to finish it sooner."
            )

        cancelling = (
            update_data.get("status") == GoalStatus.CANCELLED
            and goal.status != GoalStatus.CANCELLED
        )

        for key, value in update_data.items():
            setattr(goal, key, value)

        # A cancelled goal gives its cash back to Life: nothing is set aside
        # for a goal that is no longer pursued.
        unlinked_from = None
        if cancelling:
            # No longer pursued, so no longer anyone's side of a shared goal; the
            # user may link a new goal to it.
            unlinked_from, goal.shared_goal_id = goal.shared_goal_id, None
            held = (await goal_money(self.session, user_id, [goal.id])).get(goal.id)
            if held and held.reserved > 0:
                await self._record(goal, ContributionKind.RELEASE, -held.reserved, None,
                             "Released when the goal was cancelled")
            if unlinked_from is not None:
                # That side's money has left the shared goal: re-judge it.
                from app.modules.peers.service import PeerService

                await self.session.flush()
                await PeerService(self.session).sync_backed_goal(unlinked_from, user_id)

        # Auto-complete if target reached. An emergency fund is judged on the
        # wallet it follows instead, after the commit below.
        if (
            not _is_emergency_goal(goal)
            and goal.current_amount >= goal.target_amount
            and goal.status == GoalStatus.ACTIVE
        ):
            goal.status = GoalStatus.COMPLETED
            goal.completed_at = datetime.now(timezone.utc)
            # Notify the user their goal is complete (best-effort).
            try:
                from app.modules.notifications.services import create_notification
                from app.modules.notifications.models import (
                    NotificationType as _NType,
                    NotificationPriority as _NPri,
                )
                await create_notification(
                    self.session,
                    user_id=goal.user_id,
                    type=_NType.ACHIEVEMENT_UNLOCKED,
                    priority=_NPri.HIGH,
                    title="🎯 Goal reached!",
                    message=f"You completed your goal “{goal.title}”!",
                    related_entity_type="goal",
                    related_entity_id=goal.id,
                )
            except Exception:
                import logging
                logging.getLogger(__name__).warning(
                    "Failed to create goal-completion notification", exc_info=True
                )

        if update_data and goal.shared_goal_id is not None:
            # This goal is the user's part of a shared goal, whose target and
            # amount are the sums of both parts. A new target moves the sum, and
            # so can another edit (a category switch to or from emergency_fund
            # changes what the part is worth): re-judge it.
            from app.modules.peers.service import PeerService

            await self.session.flush()
            await PeerService(self.session).sync_backed_goal(goal.shared_goal_id, user_id)

        await self.session.commit()
        if _is_emergency_goal(goal):
            await self.settle_emergency_goals(user_id)
        await self.repository.refresh(goal, ["milestones", "contributions"])
        await self.attach_money([goal], user_id)
        return goal

    async def delete_goal(self, goal_id: UUID, user_id: UUID) -> bool:
        """Delete a goal"""
        goal = await self.get_goal(goal_id, user_id)
        if not goal:
            return False

        shared_goal_id = goal.shared_goal_id
        await self.repository.delete_goal(goal)
        if shared_goal_id is not None:
            # The deleted goal backed a side of a shared goal: re-judge it.
            from app.modules.peers.service import PeerService

            await self.session.flush()
            await PeerService(self.session).sync_backed_goal(shared_goal_id, user_id)
        await self.session.commit()
        return True

    async def reserve(
        self, goal_id: UUID, user_id: UUID, data: GoalContributionCreate
    ) -> Optional[GoalContribution]:
        """Set Life Wallet cash aside for a goal. No transaction, no wallet move."""
        goal = await self._locked_goal(goal_id, user_id)
        if not goal:
            return None
        try:
            contribution = await self._reserve(goal, data.amount, data.contribution_date, data.notes)
            if goal.shared_goal_id is not None:
                # This goal is the user's part of a shared goal: tell the partner.
                from app.modules.peers.service import PeerService

                await PeerService(self.session).notify_set_aside(goal.shared_goal_id, user_id, data.amount)
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        await self.repository.refresh(contribution)
        return contribution

    # The old name: POST /goals/{id}/contributions reserves.
    add_contribution = reserve

    async def release(
        self, goal_id: UUID, user_id: UUID, data: GoalContributionCreate
    ) -> Optional[GoalContribution]:
        """Hand reserved cash back to the Life Wallet's available money."""
        goal = await self._locked_goal(goal_id, user_id)
        if not goal:
            return None
        try:
            held = (await goal_money(self.session, user_id, [goal.id])).get(goal.id)
            reserved = held.reserved if held else Decimal("0")
            if data.amount > reserved:
                raise ValidationException(
                    f"Only NT${reserved:,.0f} is reserved for {goal.title}",
                    details={"reserved": str(reserved), "amount": str(data.amount)},
                )
            contribution = await self._record(
                goal, ContributionKind.RELEASE, -data.amount, data.contribution_date, data.notes
            )
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        await self.repository.refresh(contribution)
        return contribution

    async def list_contributions(self, goal_id: UUID, user_id: UUID) -> Optional[List[GoalContribution]]:
        """A goal's rows, newest first; None when the goal is not the user's."""
        if not await self.get_goal(goal_id, user_id):
            return None
        return await self.repository.contributions(goal_id)

    async def update_contribution(
        self, goal_id: UUID, contribution_id: UUID, user_id: UUID, data: GoalContributionUpdate
    ) -> Optional[GoalContribution]:
        """Correct a row's amount, date or note, under the rules the original move obeyed."""
        goal, row = await self._editable_row(goal_id, contribution_id, user_id)
        if row is None:
            return None
        try:
            if data.amount is not None:
                sign = Decimal("-1") if row.kind == ContributionKind.RELEASE.value else Decimal("1")
                await self._check_cash_change(goal, row, sign * data.amount - row.amount)
                row.amount = sign * data.amount
            if data.contribution_date is not None:
                row.contribution_date = data.contribution_date
            if "notes" in data.model_fields_set:
                row.notes = data.notes
            await self._settle(goal)
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        await self.repository.refresh(row)
        return row

    async def delete_contribution(self, goal_id: UUID, contribution_id: UUID, user_id: UUID) -> bool:
        """Remove a row, as if that reservation, release or old entry never happened."""
        goal, row = await self._editable_row(goal_id, contribution_id, user_id)
        if row is None:
            return False
        try:
            await self._check_cash_change(goal, row, -row.amount)
            await self.repository.delete_contribution(row)
            await self._settle(goal)
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        return True

    async def _editable_row(self, goal_id: UUID, contribution_id: UUID, user_id: UUID):
        goal = await self._locked_goal(goal_id, user_id)
        row = await self.repository.get_contribution(goal_id, contribution_id) if goal else None
        if row is not None and row.kind == ContributionKind.GAIN.value:
            # It mirrors a sale of the goal's holdings; change the sale instead.
            raise BusinessLogicException("A sale's gain or loss follows the sale and cannot be edited here")
        if row is not None and row.kind == ContributionKind.ASSIGN.value:
            raise BusinessLogicException("A linked holding is undone by unlinking it, not by editing its entry")
        return goal, row

    async def _check_cash_change(self, goal: Goal, row: GoalContribution, delta: Decimal) -> None:
        """A change to what a goal holds obeys the rules of reserving or releasing that much.

        `delta` is the change in the row's signed amount. A legacy row holds no
        cash, so only reserve and release rows are checked.
        """
        if row.kind not in (ContributionKind.RESERVE.value, ContributionKind.RELEASE.value) or delta == 0:
            return
        if delta > 0:
            cash = await life_cash(self.session, goal.user_id)
            if delta > cash.available:
                raise ValidationException(
                    f"Only NT${max(cash.available, Decimal('0')):,.0f} of your Life Wallet is free to set aside",
                    details={"available": str(cash.available), "amount": str(delta)},
                )
        else:
            held = (await goal_money(self.session, goal.user_id, [goal.id])).get(goal.id)
            reserved = held.reserved if held else Decimal("0")
            if -delta > reserved:
                raise ValidationException(
                    f"Only NT${reserved:,.0f} is reserved for {goal.title}",
                    details={"reserved": str(reserved), "amount": str(-delta)},
                )

    async def record_sale_gain(
        self, goal_id: UUID, user_id: UUID, amount: Decimal, when: datetime, notes: str
    ) -> None:
        """Move a goal's progress by a sale's realized gain or loss (caller commits).

        The proceeds already returned to the reserve; this keeps progress (Σ
        rows) equal to the money the goal has, so releasing it all ends at 0.
        """
        goal = await self._locked_goal(goal_id, user_id)
        if goal is not None:
            await self._record(goal, ContributionKind.GAIN, amount.quantize(Decimal("0.01")), when, notes)

    async def link_holding(self, goal_id: UUID, holding_id: UUID, user_id: UUID) -> Optional[Goal]:
        """Count a lot the user already owns toward a goal, without moving cash.

        Progress gains the lot's cost (an `assign` row); the goal's money gains
        the lot's market value from then on, and a sale's proceeds return to the
        goal's reserve, exactly as for a lot the goal bought. None: not found.
        """
        from app.modules.portfolio.models import HoldingWalletType
        from app.modules.portfolio.repositories import HoldingRepository

        # The lot's position lock first, then the goals': the order a sale takes.
        lot = await HoldingRepository(self.session).get_by_id_locked(holding_id, user_id)
        goal = await self._locked_goal(goal_id, user_id) if lot is not None else None
        if lot is None or goal is None or not lot.is_active:
            return None
        if lot.goal_id is not None:
            raise BusinessLogicException("This holding already counts toward a goal")
        if getattr(lot.wallet_type, "value", lot.wallet_type) != HoldingWalletType.PORTFOLIO.value:
            raise BusinessLogicException("Only Portfolio wallet holdings can count toward a goal; the Emergency wallet is the emergency fund")
        if goal.status == GoalStatus.CANCELLED or _is_emergency_goal(goal):
            raise BusinessLogicException("This goal cannot hold investments")
        try:
            cost = (Decimal(str(lot.total_cost or 0)) * await self._twd_rate(lot.currency)).quantize(Decimal("0.01"))
            lot.goal_id = goal.id
            row = await self._record(goal, ContributionKind.ASSIGN, cost, None, f"Linked {lot.symbol}")
            row.extra_data = {"holding_id": str(lot.id), "quantity": str(lot.quantity)}
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        return goal

    async def unlink_holding(self, goal_id: UUID, holding_id: UUID, user_id: UUID) -> Optional[Goal]:
        """Stop counting a linked lot toward the goal: progress loses the cost of what is left."""
        from app.modules.portfolio.repositories import HoldingRepository

        lot = await HoldingRepository(self.session).get_by_id_locked(holding_id, user_id)
        goal = await self._locked_goal(goal_id, user_id) if lot is not None else None
        if lot is None or goal is None or not lot.is_active or lot.goal_id != goal.id:
            return None
        link = next((  # newest first: the latest link or unlink is the one in force
            r for r in await self.repository.contributions(goal.id)
            if r.kind == ContributionKind.ASSIGN.value
            and (r.extra_data or {}).get("holding_id") == str(lot.id)
        ), None)
        if link is None or link.amount <= 0:
            # Its buy leg spent the goal's reserve: the money is the goal's.
            raise BusinessLogicException("The goal bought this holding with its own money; sell it to free the money")
        linked_qty = Decimal(str(link.extra_data.get("quantity") or 0))
        held = Decimal(str(lot.quantity))
        if linked_qty <= 0 or held > linked_qty:
            # A goal-funded buy of the same symbol merged into it (_same_position).
            raise BusinessLogicException("This holding now also holds units the goal bought; sell them instead")
        # A sale since the link already moved progress by its gain or loss, so
        # what leaves now is the cost of the units still held.
        try:
            lot.goal_id = None
            row = await self._record(
                goal, ContributionKind.ASSIGN,
                -(link.amount * held / linked_qty).quantize(Decimal("0.01")), None, f"Unlinked {lot.symbol}",
            )
            row.extra_data = {"holding_id": str(lot.id), "quantity": str(-held)}
            await self.session.commit()
        except Exception:
            await self.session.rollback()
            raise
        return goal

    async def _twd_rate(self, currency: Optional[str]) -> Decimal:
        """Rate to TWD; refuses rather than record a foreign cost as if it were TWD."""
        currency = (currency or "TWD").upper()
        if currency == "TWD":
            return Decimal("1")
        from app.utils.exchange_rate_service import get_exchange_rate_service

        rate = await get_exchange_rate_service(self.session).get_exchange_rate(currency, "TWD")
        if not rate or Decimal(str(rate)) <= 0:
            raise BusinessLogicException(f"No {currency}→TWD rate is available right now; try again later")
        return Decimal(str(rate))

    async def _locked_goal(self, goal_id: UUID, user_id: UUID) -> Optional[Goal]:
        """The goal, read after its owner's goals are locked.

        Loading it first would let two quick moves both add to the same stale
        progress figure and lose one of them.
        """
        await lock_user_goals(self.session, user_id)
        return await self.get_goal(goal_id, user_id)

    async def _reserve(
        self, goal: Goal, amount: Decimal, when: Optional[datetime], notes: Optional[str]
    ) -> GoalContribution:
        """Check the cash is free and record the reservation (caller commits)."""
        if goal.status == GoalStatus.CANCELLED:
            raise BusinessLogicException("A cancelled goal cannot hold money")
        if _is_emergency_goal(goal):
            raise BusinessLogicException(
                "An emergency-fund goal follows your Emergency Wallet. Move money "
                "there with a Life → Emergency transfer instead of reserving it."
            )
        await lock_user_goals(self.session, goal.user_id)
        cash = await life_cash(self.session, goal.user_id)
        if amount > cash.available:
            raise ValidationException(
                f"Only NT${max(cash.available, Decimal('0')):,.0f} of your Life Wallet is free to set aside",
                details={"available": str(cash.available), "amount": str(amount)},
            )
        return await self._record(goal, ContributionKind.RESERVE, amount, when, notes)

    async def _record(
        self,
        goal: Goal,
        kind: ContributionKind,
        amount: Decimal,
        when: Optional[datetime],
        notes: Optional[str],
    ) -> GoalContribution:
        """Stage one signed contribution row and move the goal's progress with it."""
        contribution = GoalContribution(
            goal_id=goal.id,
            kind=kind.value,
            amount=amount,
            contribution_date=when or datetime.now(timezone.utc),
            notes=notes,
        )
        self.repository.add_contribution(contribution)
        await self._settle(goal)
        return contribution

    async def _settle(self, goal: Goal) -> None:
        """Bring the goal's progress, status and milestones in line with its rows (caller commits)."""
        # Progress is every contribution row (reservations.py). Re-read the sum
        # rather than adding to the loaded figure, so the column cannot drift
        # from the rows whatever ran before.
        goal.current_amount = await self.repository.contribution_total(goal.id)
        if _is_emergency_goal(goal):
            pass  # its status follows the Emergency Wallet (settle_emergency_goals)
        elif goal.current_amount >= goal.target_amount and goal.status == GoalStatus.ACTIVE:
            goal.status = GoalStatus.COMPLETED
            goal.completed_at = datetime.now(timezone.utc)
        elif goal.current_amount < goal.target_amount and goal.status == GoalStatus.COMPLETED:
            # Releasing below the target reopens it.
            goal.status = GoalStatus.ACTIVE
            goal.completed_at = None
        self._check_milestones_sync(goal)
        if goal.shared_goal_id is not None:
            # This goal backs a side of a shared goal: its stored status and
            # "reached" alert follow the money (peers PeerService).
            from app.modules.peers.service import PeerService

            await PeerService(self.session).sync_backed_goal(goal.shared_goal_id, goal.user_id)

    @staticmethod
    def _check_milestones_sync(goal: Goal):
        """Check and auto-complete milestones based on current amount"""
        for milestone in goal.milestones:
            if not milestone.is_completed and goal.current_amount >= milestone.amount:
                milestone.is_completed = True
                milestone.completed_at = datetime.now(timezone.utc)


def get_goal_service(session: AsyncSession) -> GoalService:
    """Dependency injection for goal service"""
    return GoalService(session)
