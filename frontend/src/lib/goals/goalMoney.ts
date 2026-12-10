/**
 * How a goal's money reads on a card (backend: goals/reservations.py).
 *
 * Decimals arrive as strings, so every figure goes through Number().
 */

import { businessToday } from '@/lib/portfolio/businessDate';

/** Money needed within this many months should not ride a market: a fall may
 *  not recover in time. */
export const HORIZON_MONTHS = 36;

const MONTH_MS = 30.44 * 86_400_000;

interface GoalMoneyFields {
  currentAmount: number | string;
  targetAmount: number | string;
  reservedAmount?: number | string;
  investedAmount?: number | string;
  atRiskAmount?: number | string;
  valueAmount?: number | string | null;
  /** An emergency-fund goal, whose valueAmount is the Emergency Wallet. */
  tracksEmergency?: boolean;
  targetDate?: string | Date | null;
  status?: string;
}

/**
 * Progress to show: at market value once some of the goal's money is invested,
 * else what was put in. The two are equal while nothing is invested (a sale's
 * gain or loss is a contribution row), so the switch never jumps; keeping
 * `currentAmount` then also keeps a figure set upstream, such as a retirement
 * goal's portfolio value.
 */
export function goalProgressAmount(goal: GoalMoneyFields): number {
  const invested = Number(goal.investedAmount) || 0;
  return (invested > 0 || goal.tracksEmergency) && goal.valueAmount != null
    ? Number(goal.valueAmount)
    : Number(goal.currentAmount) || 0;
}

/** Whole months to the target date, or null without one. */
export function monthsUntil(targetDate: GoalMoneyFields['targetDate']): number | null {
  if (!targetDate) return null;
  return (new Date(targetDate).getTime() - Date.now()) / MONTH_MS;
}

/**
 * Calendar days from the app day to the target day: 0 on the day itself,
 * negative once it has passed. A target date is a calendar day stored at UTC
 * midnight ("2026-12-01" or "2026-12-01T00:00:00+00:00"), so its UTC date is
 * the day. Timing it against the clock instead put the count a day off for
 * part of every day and called a goal overdue on its own target day.
 */
export function daysUntilTarget(targetDate: string | Date, today: string = businessToday()): number {
  const target = typeof targetDate === 'string' ? new Date(targetDate) : targetDate;
  const targetDay = Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate());
  const [y, m, d] = today.split('-').map(Number);
  return Math.round((targetDay - Date.UTC(y, m - 1, d)) / 86_400_000);
}

/**
 * Whether the goal is reached: on money put in (a market rise is not money
 * saved), or, for an emergency fund, on the Emergency Wallet it follows.
 */
export function goalReached(goal: GoalMoneyFields): boolean {
  const amount = goal.tracksEmergency ? goalProgressAmount(goal) : Number(goal.currentAmount) || 0;
  return goal.status === 'completed' || amount >= Number(goal.targetAmount);
}

/**
 * Whether Reserve / Release has anything to do: an open goal can take cash,
 * and any goal holding reserved cash can give it back. An emergency fund
 * takes none (it follows the Emergency Wallet).
 */
export function canMoveGoalCash(goal: GoalMoneyFields): boolean {
  const reserved = Number(goal.reservedAmount) || 0;
  // A cancelled goal holds nothing new; it can only give back what it holds.
  if (goal.tracksEmergency || goal.status === 'cancelled') return reserved > 0;
  return !goalReached(goal) || reserved > 0;
}

/** A goal not yet reached, due within HORIZON_MONTHS, with money in stocks,
 *  funds or crypto. */
export function goalHorizonRisk(goal: GoalMoneyFields): boolean {
  const reached = goalReached(goal);
  const months = monthsUntil(goal.targetDate);
  return !reached && (Number(goal.atRiskAmount) || 0) > 0 && months !== null && months < HORIZON_MONTHS;
}
