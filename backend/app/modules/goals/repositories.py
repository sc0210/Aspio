"""
Repository layer for goals database operations in the Aspiro personal finance application.

Handles all raw database interactions for goals, milestones and contributions using
SQLAlchemy 2.0 async patterns. Business logic (gamification rules, milestone/streak
calculations, enum resolution, status transitions) lives in the service layer.

Convention: repository methods persist via ``flush()`` and never ``commit()``.
The service layer owns transaction boundaries and is responsible for committing.
"""

from datetime import datetime, timezone
from decimal import Decimal
from typing import List, Optional
from uuid import UUID

from sqlalchemy import select, func, and_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from .models import (
    Goal,
    GoalMilestone,
    GoalContribution,
    GoalStatus,
)


class GoalRepository:
    """Repository for goal, milestone and contribution database operations."""

    def __init__(self, db: AsyncSession):
        self.db = db

    # ------------------------------------------------------------------
    # Goals
    # ------------------------------------------------------------------

    def add_goal(self, goal: Goal) -> Goal:
        """Stage a new goal in the session (no flush/commit)."""
        self.db.add(goal)
        return goal

    async def flush(self) -> None:
        """Flush pending changes to the database without committing."""
        await self.db.flush()

    async def refresh(self, instance, attribute_names: Optional[List[str]] = None) -> None:
        """Refresh an instance, optionally loading specific relationships."""
        await self.db.refresh(instance, attribute_names)

    async def get_goal_by_id(self, goal_id: UUID, user_id: UUID) -> Optional[Goal]:
        """Get a single goal for a user, eager-loading milestones and contributions."""
        query = (
            select(Goal)
            .where(and_(Goal.id == goal_id, Goal.user_id == user_id))
            .options(selectinload(Goal.milestones), selectinload(Goal.contributions))
        )
        result = await self.db.execute(query)
        return result.scalar_one_or_none()

    async def list_goals_for_user(
        self,
        user_id: UUID,
        conditions: list,
        priority_order,
        skip: int = 0,
        limit: int = 50,
    ) -> List[Goal]:
        """List goals for a user with pre-built filter conditions and ordering.

        ``conditions`` and ``priority_order`` are constructed by the service so that
        all business rules (enum resolution, priority ranking) stay in the service.
        """
        query = (
            select(Goal)
            .where(and_(*conditions))
            .options(selectinload(Goal.milestones), selectinload(Goal.contributions))
            .order_by(priority_order, Goal.target_date.asc())
            .offset(skip)
            .limit(limit)
        )
        result = await self.db.execute(query)
        return list(result.scalars().all())

    async def count_goals_for_user(self, conditions: list) -> int:
        """Count goals matching the same pre-built filter conditions as the list query."""
        result = await self.db.execute(
            select(func.count(Goal.id)).where(and_(*conditions))
        )
        return int(result.scalar_one())

    async def delete_goal(self, goal: Goal) -> None:
        """Delete a goal (cascade removes milestones/contributions)."""
        await self.db.delete(goal)


    # ------------------------------------------------------------------
    # Milestones
    # ------------------------------------------------------------------

    def add_milestone(self, milestone: GoalMilestone) -> GoalMilestone:
        """Stage a new milestone in the session (no flush/commit)."""
        self.db.add(milestone)
        return milestone

    # ------------------------------------------------------------------
    # Contributions
    # ------------------------------------------------------------------

    async def contributions(self, goal_id: UUID) -> List[GoalContribution]:
        """A goal's rows, newest first."""
        result = await self.db.execute(
            select(GoalContribution)
            .where(GoalContribution.goal_id == goal_id)
            .order_by(GoalContribution.contribution_date.desc(), GoalContribution.created_at.desc())
        )
        return list(result.scalars().all())

    async def get_contribution(self, goal_id: UUID, contribution_id: UUID) -> Optional[GoalContribution]:
        """One row of this goal (None if it belongs to another goal)."""
        return await self.db.scalar(
            select(GoalContribution).where(
                GoalContribution.id == contribution_id, GoalContribution.goal_id == goal_id
            )
        )

    async def delete_contribution(self, contribution: GoalContribution) -> None:
        """Remove a row (caller commits)."""
        await self.db.delete(contribution)

    def add_contribution(self, contribution: GoalContribution) -> GoalContribution:
        """Stage a new contribution in the session (no flush/commit)."""
        self.db.add(contribution)
        return contribution

    async def open_emergency_goals(self, user_id: UUID) -> List[Goal]:
        """The user's active or completed emergency-fund goals, read fresh (over any loaded copy)."""
        from .models import GoalCategory

        await self.db.flush()  # populate_existing must not drop a staged edit
        result = await self.db.execute(
            select(Goal)
            .where(Goal.user_id == user_id, Goal.category == GoalCategory.EMERGENCY_FUND,
                   Goal.status.in_((GoalStatus.ACTIVE, GoalStatus.COMPLETED)))
            .execution_options(populate_existing=True)
        )
        return list(result.scalars().all())

    async def linked_goal_id(self, user_id: UUID, shared_goal_id: UUID) -> Optional[UUID]:
        """The user's open goal backing their side of a shared goal, if any."""
        return await self.db.scalar(
            select(Goal.id).where(
                Goal.user_id == user_id, Goal.shared_goal_id == shared_goal_id,
                Goal.status != GoalStatus.CANCELLED,
            )
        )

    async def linked_to_shared(self, shared_goal_ids: List[UUID]) -> list:
        """(goal id, owner, shared goal id, target) of every open goal backing these shared goals."""
        if not shared_goal_ids:
            return []
        return (await self.db.execute(
            select(Goal.id, Goal.user_id, Goal.shared_goal_id, Goal.target_amount).where(
                Goal.shared_goal_id.in_(shared_goal_ids), Goal.status != GoalStatus.CANCELLED,
            )
        )).all()

    async def unlink_shared(self, shared_goal_id: UUID) -> None:
        """Every goal that was a part of this shared goal stands alone again (caller commits)."""
        await self.db.execute(
            update(Goal).where(Goal.shared_goal_id == shared_goal_id).values(shared_goal_id=None)
        )

    async def contribution_rows(self, goal_ids: List[UUID]) -> list:
        """(goal id, when, signed amount) of every contribution row of these goals, oldest first."""
        if not goal_ids:
            return []
        return (await self.db.execute(
            select(GoalContribution.goal_id, GoalContribution.contribution_date, GoalContribution.amount)
            .where(GoalContribution.goal_id.in_(goal_ids))
            .order_by(GoalContribution.contribution_date)
        )).all()

    async def contribution_total(self, goal_id: UUID) -> Decimal:
        """Σ every contribution row of a goal, the ones staged in this session included."""
        # The app's sessions do not autoflush (core/database.py), so a row just
        # added would otherwise be missing from the sum.
        await self.db.flush()
        total = await self.db.scalar(
            select(func.coalesce(func.sum(GoalContribution.amount), 0))
            .where(GoalContribution.goal_id == goal_id)
        )
        return Decimal(str(total))
