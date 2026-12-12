"""
Goals API Router

Endpoints for managing financial goals and milestones.
"""

from typing import List, Optional
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.schemas import ApiResponse, PaginationMeta
from app.core.database import get_db
from app.modules.users.dependencies import CurrentUser, OptionalCurrentUser
from .schemas import (
    GoalCreate,
    GoalUpdate,
    GoalResponse,
    GoalContributionCreate,
    GoalContributionResponse,
    GoalContributionUpdate,
    LifeCashResponse,
)
from .service import get_goal_service

router = APIRouter()


@router.post(
    "/", response_model=ApiResponse[GoalResponse], status_code=status.HTTP_201_CREATED
)
async def create_goal(
    goal_data: GoalCreate,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Create a new financial goal"""
    import logging

    logger = logging.getLogger(__name__)

    try:
        logger.info(
            f"[GoalRouter] Received create goal request from user {current_user.id}"
        )
        logger.info(f"[GoalRouter] Request data: {goal_data.model_dump()}")

        goal_service = get_goal_service(session)
        goal = await goal_service.create_goal(current_user.id, goal_data)

        logger.info(f"[GoalRouter] Goal created successfully: {goal.id}")

        return ApiResponse.success_response(
            data=GoalResponse.model_validate(goal), message="Goal created successfully"
        )
    except Exception as e:
        logger.error(f"[GoalRouter] Error creating goal: {str(e)}", exc_info=True)
        raise


@router.get("/", response_model=ApiResponse[List[GoalResponse]])
async def list_goals(
    current_user: OptionalCurrentUser,
    status: Optional[str] = Query(
        None, description="Filter by status (active, completed, paused, cancelled)"
    ),
    category: Optional[str] = Query(None, description="Filter by category"),
    skip: int = Query(0, ge=0, description="Number of records to skip"),
    limit: int = Query(50, ge=1, le=200, description="Maximum records to return"),
    session: AsyncSession = Depends(get_db),
):
    """List all financial goals"""
    if not current_user:
        # Unauthenticated / demo mode — return empty list (not an error)
        return ApiResponse.success_response(
            data=[],
            message="Unauthenticated - no goals",
            meta=PaginationMeta.create(page=1, limit=limit, total=0),
        )

    goal_service = get_goal_service(session)
    goals, total = await goal_service.list_goals(
        current_user.id, status, category, skip=skip, limit=limit
    )

    return ApiResponse.success_response(
        data=[GoalResponse.model_validate(g) for g in goals],
        message=f"Retrieved {len(goals)} goals",
        meta=PaginationMeta.create(page=skip // limit + 1, limit=limit, total=total),
    )


@router.get("/life-cash", response_model=ApiResponse[LifeCashResponse])
async def get_life_cash(
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """The Life Wallet balance, what goals have reserved of it, and what is free."""
    cash = await get_goal_service(session).life_cash(current_user.id)
    return ApiResponse.success_response(
        data=LifeCashResponse(
            life_balance=cash.balance, reserved=cash.reserved, available=cash.available
        ),
        message="Life Wallet cash retrieved",
    )


@router.get("/{goal_id}", response_model=ApiResponse[GoalResponse])
async def get_goal(
    goal_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Get a specific goal"""
    goal_service = get_goal_service(session)
    goal = await goal_service.get_goal(goal_id, current_user.id)

    if not goal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found"
        )
    await goal_service.attach_money([goal], current_user.id)

    return ApiResponse.success_response(
        data=GoalResponse.model_validate(goal), message="Goal retrieved"
    )


@router.put("/{goal_id}", response_model=ApiResponse[GoalResponse])
async def update_goal(
    goal_id: UUID,
    goal_data: GoalUpdate,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Update a goal"""
    goal_service = get_goal_service(session)
    goal = await goal_service.update_goal(goal_id, current_user.id, goal_data)

    if not goal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found"
        )

    return ApiResponse.success_response(
        data=GoalResponse.model_validate(goal), message="Goal updated successfully"
    )


@router.delete("/{goal_id}", response_model=ApiResponse[None])
async def delete_goal(
    goal_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Delete a goal"""
    goal_service = get_goal_service(session)
    success = await goal_service.delete_goal(goal_id, current_user.id)

    if not success:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found"
        )

    return ApiResponse.success_response(message="Goal deleted successfully")


async def _move(goal_id, data, current_user, session, release: bool):
    goal_service = get_goal_service(session)
    action = goal_service.release if release else goal_service.reserve
    contribution = await action(goal_id, current_user.id, data)
    if not contribution:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found"
        )
    return contribution


@router.post(
    "/{goal_id}/reserve",
    response_model=ApiResponse[GoalContributionResponse],
    status_code=status.HTTP_201_CREATED,
)
@router.post(
    "/{goal_id}/contributions",
    response_model=ApiResponse[GoalContributionResponse],
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False,
)
async def reserve_for_goal(
    goal_id: UUID,
    contribution_data: GoalContributionCreate,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Set Life Wallet cash aside for a goal (no transaction, Life is unchanged)."""
    contribution = await _move(goal_id, contribution_data, current_user, session, release=False)
    return ApiResponse.success_response(
        data=GoalContributionResponse.model_validate(contribution),
        message="Money reserved for the goal",
    )


@router.post(
    "/{goal_id}/release",
    response_model=ApiResponse[GoalContributionResponse],
    status_code=status.HTTP_201_CREATED,
)
async def release_from_goal(
    goal_id: UUID,
    contribution_data: GoalContributionCreate,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Hand reserved cash back to the Life Wallet's free money."""
    contribution = await _move(goal_id, contribution_data, current_user, session, release=True)
    return ApiResponse.success_response(
        data=GoalContributionResponse.model_validate(contribution),
        message="Money released from the goal",
    )


@router.get(
    "/{goal_id}/contributions",
    response_model=ApiResponse[List[GoalContributionResponse]],
)
async def list_goal_contributions(
    goal_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """A goal's reserve, release, legacy and sale-gain rows, newest first."""
    rows = await get_goal_service(session).list_contributions(goal_id, current_user.id)
    if rows is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found")
    return ApiResponse.success_response(
        data=[GoalContributionResponse.model_validate(r) for r in rows]
    )


@router.patch(
    "/{goal_id}/contributions/{contribution_id}",
    response_model=ApiResponse[GoalContributionResponse],
)
async def update_goal_contribution(
    goal_id: UUID,
    contribution_id: UUID,
    data: GoalContributionUpdate,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Correct a row's amount, date or note."""
    row = await get_goal_service(session).update_contribution(goal_id, contribution_id, current_user.id, data)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contribution not found")
    return ApiResponse.success_response(
        data=GoalContributionResponse.model_validate(row), message="Contribution updated"
    )


@router.delete(
    "/{goal_id}/contributions/{contribution_id}",
    response_model=ApiResponse[None],
)
async def delete_goal_contribution(
    goal_id: UUID,
    contribution_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Remove a row."""
    if not await get_goal_service(session).delete_contribution(goal_id, contribution_id, current_user.id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contribution not found")
    return ApiResponse.success_response(message="Contribution deleted")


@router.post("/{goal_id}/holdings/{holding_id}", response_model=ApiResponse[GoalResponse])
async def link_goal_holding(
    goal_id: UUID,
    holding_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Count a Portfolio lot the user already owns toward this goal (no cash moves)."""
    service = get_goal_service(session)
    goal = await service.link_holding(goal_id, holding_id, current_user.id)
    if goal is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal or holding not found")
    await service.attach_money([goal], current_user.id)
    return ApiResponse.success_response(data=GoalResponse.model_validate(goal), message="Holding linked to the goal")


@router.delete("/{goal_id}/holdings/{holding_id}", response_model=ApiResponse[GoalResponse])
async def unlink_goal_holding(
    goal_id: UUID,
    holding_id: UUID,
    current_user: CurrentUser,
    session: AsyncSession = Depends(get_db),
):
    """Stop counting a linked lot toward this goal."""
    service = get_goal_service(session)
    goal = await service.unlink_holding(goal_id, holding_id, current_user.id)
    if goal is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal or linked holding not found")
    await service.attach_money([goal], current_user.id)
    return ApiResponse.success_response(data=GoalResponse.model_validate(goal), message="Holding unlinked from the goal")
