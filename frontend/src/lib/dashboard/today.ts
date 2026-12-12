import type { MonthlyTrend } from '@/services/reportsService';
import { localDateString } from '@/utils/formatters';

/**
 * The home page's 今天 card, as pure functions of the reports it reads.
 *
 * "Spending" here is living spending (`livingExpenses`): what the dashboard's
 * cash-flow card counts, without transfers or holding trades. Loan payments
 * are in it, so a payment still to come this month is held back from what
 * is left (see `committed`).
 */

/** "Due soon" for bills and loan payments: within a week, today included. */
export const SOON_DAYS = 7;

const day = (y: number, m: number, d: number) => localDateString(new Date(y, m, d));

/** The dates the card asks the reports for, from today's local date. */
export function todayWindows(today = new Date()) {
    const y = today.getFullYear();
    const m = today.getMonth();
    const d = today.getDate();
    return {
        today: localDateString(today),
        monthKey: `${y}-${String(m + 1).padStart(2, '0')}`,
        // Three whole months for "usual", and this month so far.
        trendsFrom: day(y, m - 3, 1),
        // Last month up to today's day (the 31st compares with a 30th).
        lastMonthFrom: day(y, m - 1, 1),
        lastMonthTo: day(y, m - 1, Math.min(d, new Date(y, m, 0).getDate())),
        soon: day(y, m, d + SOON_DAYS),
        monthEnd: day(y, m + 1, 0),
        // Today included: it can still be spent.
        daysLeft: new Date(y, m + 1, 0).getDate() - d + 1,
    };
}

export interface Allowance {
    /** Mean living spending of the whole months before this one that had any. */
    usual: number;
    spent: number;
    /** Unpaid loan payments and unrecorded bills still due this month. */
    committed: number;
    /** usual − spent − committed: negative once the month is past its usual. */
    left: number;
    perDay: number;
    daysLeft: number;
}

/** What is left of a usual month, spread over the days left. Null with no past month to go by. */
export function dailyAllowance(trends: MonthlyTrend[], monthKey: string, daysLeft: number, committed = 0): Allowance | null {
    const living = (t: MonthlyTrend) => Number(t.livingExpenses) || 0;
    const past = trends.filter((t) => t.month < monthKey && living(t) > 0);
    if (!past.length) return null;
    const usual = past.reduce((sum, t) => sum + living(t), 0) / past.length;
    const current = trends.find((t) => t.month === monthKey);
    const spent = current ? living(current) : 0;
    const left = usual - spent - committed;
    return { usual, spent, committed, left, perDay: left > 0 ? left / Math.max(1, daysLeft) : 0, daysLeft };
}

/** This month so far against last month by the same day: −0.12 is 12% less. Null with nothing to compare. */
export function paceVsLastMonth(spent: number, lastMonthToDate: number): number | null {
    return lastMonthToDate > 0 ? spent / lastMonthToDate - 1 : null;
}

/**
 * A loan's next due date and the days until it, today counting as 0 (the
 * backend's next_payment_date is strictly after today, so a payment due today
 * read as a month away). Paid: the latest payment falls after the midpoint
 * between the previous due date and this one, so a late payment for last cycle
 * does not count for this one. A due date already passed unpaid is not
 * chased: someone who never records loan payments would see every loan overdue.
 */
export function loanDue(dueDay: number, lastPayment: string | null | undefined, today = new Date()) {
    const y = today.getFullYear();
    const m = today.getMonth();
    const start = new Date(y, m, today.getDate());
    const on = (month: number) => new Date(y, month, Math.min(dueDay, new Date(y, month + 1, 0).getDate()));
    const month = on(m) >= start ? m : m + 1;
    const due = on(month);
    return {
        days: Math.round((due.getTime() - start.getTime()) / 86_400_000),
        date: localDateString(due),
        paid: !!lastPayment && lastPayment > localDateString(new Date((on(month - 1).getTime() + due.getTime()) / 2)),
    };
}

/** How many times a bill comes round from its next occurrence to `until`, both included. */
export function occurrencesUntil(bill: { nextOccurrence: string; frequency: string; interval: number }, until: string): number {
    if (bill.nextOccurrence > until) return 0;
    if (bill.frequency !== 'weekly') return 1; // monthly or longer: once a month at most
    const [y, m, d] = bill.nextOccurrence.split('-').map(Number);
    const [uy, um, ud] = until.split('-').map(Number);
    const days = Math.round((new Date(uy, um - 1, ud).getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000);
    return Math.floor(days / (7 * Math.max(1, bill.interval))) + 1;
}
