/**
 * 自備款達成率: how much of a house's cash at purchase (down payment + buying
 * costs) your house fund already holds, and whether your monthly saving gets
 * the rest there by the fund's target date.
 */
export interface FundInputs {
    /** What the house goal(s) hold now: reserved cash + linked holdings at market value. */
    fund: number;
    /** Cash the house asks for at purchase. */
    cashNeeded: number;
    /** Months to the goal's target date (fractional); null with no date. */
    months: number | null;
    /** What you save a month now: income − spending. */
    monthlySaving: number;
}

export interface FundProgress {
    pct: number;
    gap: number;
    reached: boolean;
    /** Saving a month the target date asks for; null with no date or nothing left. */
    perMonth: number | null;
    /** The target date has passed with money still to find. */
    overdue: boolean;
    /** perMonth against what you save now; null when there is no perMonth. */
    onPace: boolean | null;
    /** Months to close the gap at today's saving; null if you don't save at all. */
    monthsAtPace: number | null;
}

export function fundProgress({ fund, cashNeeded, months, monthlySaving }: FundInputs): FundProgress {
    const have = Math.max(0, fund);
    const gap = Math.max(0, cashNeeded - have);
    const reached = cashNeeded > 0 && gap === 0;
    const overdue = !reached && months != null && months <= 0;
    // At least one month: a date a week away still asks for the whole gap, not 4×.
    const perMonth = !reached && months != null && months > 0 ? gap / Math.max(1, months) : null;
    return {
        pct: cashNeeded > 0 ? Math.min(100, (have / cashNeeded) * 100) : 0,
        gap,
        reached,
        perMonth,
        overdue,
        onPace: perMonth == null ? null : monthlySaving >= perMonth,
        monthsAtPace: reached ? 0 : monthlySaving > 0 ? gap / monthlySaving : null,
    };
}
