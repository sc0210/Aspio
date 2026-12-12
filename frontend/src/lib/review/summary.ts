/**
 * The month's figures, reduced to what the review page actually says.
 *
 * All of it is derived here rather than in the page so the arithmetic is
 * testable without mounting anything, and so the same rule is applied to every
 * figure on the screen — a month-over-month change means one thing on this
 * page, not four things that happen to look alike.
 *
 * Inputs are structural on purpose: the shapes below are the fields this
 * module reads off `SpendingReport`, not the whole report. That keeps the
 * tests free of fixture ceremony and keeps this file from depending on the
 * service layer.
 */

import type { MonthRange } from './monthRange';
import { INCOME_SOURCE_COLOR, incomeSourceOf, type IncomeSource } from './incomeSources';

export interface CategoryAmount {
    category: string;
    amount: number;
    transactionCount?: number;
    color?: string;
}

export interface SpendingLike {
    totalIncome: number;
    totalExpenses: number;
    categoryBreakdown?: CategoryAmount[];
    incomeBreakdown?: CategoryAmount[];
    topMerchants?: Array<{ name?: string; amount?: number }>;
    /**
     * The month on the user's own money: income without transfers in, sale
     * proceeds, loans or pass-through money, and spending without transfers
     * out, holding purchases or pass-through. Absent from an older response
     * (and from demo fixtures), when the totals stand in for them.
     */
    ownIncome?: number;
    livingExpenses?: number;
}

/**
 * A change against the month before.
 *
 * `percent` is undefined when the previous month was zero or negative — the
 * same rule `lib/dashboard/periodChange` applies to balances, for the same
 * reason: there is no meaningful percentage of a non-positive base, and the
 * sign of one against a negative base is nonsense. The money that moved is
 * still real, so `amount` is always reported.
 */
export interface Delta {
    amount: number;
    percent: number | undefined;
}

export function delta(current: number, previous: number): Delta {
    const amount = current - previous;
    return { amount, percent: previous > 0 ? (amount / previous) * 100 : undefined };
}

/** One category — of spending or of income — this month beside last. */
export interface CategoryLine {
    category: string;
    /** This month's amount. Zero for a category only last month had. */
    amount: number;
    /** Last month's amount. Zero for one that is new this month. */
    previous: number;
    /** `amount - previous`. Positive means more than last month. */
    change: number;
    /** Share of this month's total of its kind (expenses or income), 0–100. */
    share: number;
    transactionCount: number;
    color?: string;
}

/**
 * How the month went, in one word — the page picks its headline from this.
 *
 * Thresholds are the savings-rate rules of thumb the rest of the app already
 * states (`MonthlyInsightCard` colours the same figure at 20%); the point of
 * naming them once here is that the verdict sentence and the colour beside it
 * cannot disagree.
 */
export type Verdict = 'over' | 'tight' | 'steady' | 'strong';

export function verdictFor(net: number, savingsRate: number | undefined): Verdict {
    if (net < 0) return 'over';
    if (savingsRate === undefined) return 'steady';
    if (savingsRate < 10) return 'tight';
    if (savingsRate < 30) return 'steady';
    return 'strong';
}

/** One kind of income (see `incomeSources`), this month beside last. */
export interface IncomeSourceLine extends CategoryLine {
    source: IncomeSource;
    /** The stored category names this month's amount came from. */
    categories: string[];
}

export interface MonthReview {
    range: MonthRange;
    /** Every row's income and spending: the money that actually moved. */
    income: number;
    expenses: number;
    /** Income minus expenses, every row. */
    net: number;
    /** Income the user earned or was given (see `SpendingLike.ownIncome`). */
    ownIncome: number;
    /** What the user lived on (see `SpendingLike.livingExpenses`). */
    livingExpenses: number;
    /**
     * Own income less living costs: what the month saved. Buying stock or
     * topping up Emergency moves money without spending it, so a month is
     * judged on this rather than on `net`. Negative ate into savings.
     */
    kept: number;
    /**
     * `kept` as a share of own income, 0–100 — undefined when no income was
     * earned, because a percentage of nothing is not zero, it is unanswerable.
     */
    savingsRate: number | undefined;
    incomeChange: Delta;
    expensesChange: Delta;
    netChange: Delta;
    keptChange: Delta;
    livingExpensesChange: Delta;
    /** Spending per day *elapsed*, so a month in progress is not flattered. */
    perDay: number;
    transactionCount: number;
    /** Every category either month saw, biggest spend first. */
    categories: CategoryLine[];
    /** The category that moved most, if anything moved enough to be worth saying. */
    biggestMover: CategoryLine | undefined;
    /** Every income category either month saw, biggest first. */
    incomeCategories: CategoryLine[];
    /** Income grouped by kind (work, investment, transfers in…), biggest first. */
    incomeSources: IncomeSourceLine[];
    /** The income source that moved most, under the same floor as spending. */
    biggestIncomeMover: IncomeSourceLine | undefined;
    /** This month's income from work: salary, bonus, freelance. */
    earned: number;
    topMerchant: { name: string; amount: number } | undefined;
    verdict: Verdict;
    /** False when there is no previous month to compare against. */
    hasPrevious: boolean;
    /** Nothing was recorded — the page shows an empty state, not zeroes. */
    isEmpty: boolean;
}

/** The category's change, under the same rule as every other delta on the page. */
export function lineDelta(line: CategoryLine): Delta {
    return delta(line.amount, line.previous);
}

const num = (value: unknown): number => Number(value) || 0;

/**
 * A mover has to clear 1% of the larger month's spending to be called one.
 *
 * Without a floor the "biggest change" line reports whichever category drifted
 * by NT$40, which is true and worthless.
 */
const MOVER_FLOOR = 0.01;

function mergeCategories(
    current: CategoryAmount[],
    previous: CategoryAmount[],
    /** This month's total of the same kind, for each line's share. */
    total: number,
): CategoryLine[] {
    const lines = new Map<string, CategoryLine>();

    for (const entry of current) {
        const amount = num(entry.amount);
        lines.set(entry.category, {
            category: entry.category,
            amount,
            previous: 0,
            change: amount,
            share: total > 0 ? (amount / total) * 100 : 0,
            transactionCount: num(entry.transactionCount),
            color: entry.color,
        });
    }

    for (const entry of previous) {
        const was = num(entry.amount);
        const line = lines.get(entry.category);
        if (line) {
            line.previous = was;
            line.change = line.amount - was;
        } else {
            // A category that stopped: nothing this month, so it sorts last by
            // amount, but its disappearance is often the month's real story.
            lines.set(entry.category, {
                category: entry.category,
                amount: 0,
                previous: was,
                change: -was,
                share: 0,
                transactionCount: 0,
                color: entry.color,
            });
        }
    }

    return [...lines.values()].sort(
        (a, b) => b.amount - a.amount || Math.abs(b.change) - Math.abs(a.change),
    );
}

/** Category amounts summed per income source; `category` becomes the source key. */
function bySource(entries: CategoryAmount[]): CategoryAmount[] {
    const sums = new Map<IncomeSource, CategoryAmount>();
    for (const entry of entries) {
        const source = incomeSourceOf(entry.category);
        const sum = sums.get(source) ?? {
            category: source,
            amount: 0,
            transactionCount: 0,
            color: INCOME_SOURCE_COLOR[source],
        };
        sum.amount += num(entry.amount);
        sum.transactionCount = num(sum.transactionCount) + num(entry.transactionCount);
        sums.set(source, sum);
    }
    return [...sums.values()];
}

function incomeSourceLines(current: CategoryAmount[], previous: CategoryAmount[], income: number): IncomeSourceLine[] {
    return mergeCategories(bySource(current), bySource(previous), income).map((line) => {
        const source = line.category as IncomeSource;
        return {
            ...line,
            source,
            categories: current
                .filter((entry) => num(entry.amount) > 0 && incomeSourceOf(entry.category) === source)
                .map((entry) => entry.category),
        };
    });
}

function findMover<L extends CategoryLine>(lines: L[], expenses: number, previousExpenses: number): L | undefined {
    const floor = Math.max(expenses, previousExpenses) * MOVER_FLOOR;
    let biggest: L | undefined;

    for (const line of lines) {
        if (Math.abs(line.change) < floor) continue;
        if (!biggest || Math.abs(line.change) > Math.abs(biggest.change)) biggest = line;
    }

    return biggest;
}

export function buildMonthReview(
    range: MonthRange,
    current: SpendingLike | undefined,
    previous: SpendingLike | undefined,
): MonthReview {
    const income = num(current?.totalIncome);
    const expenses = num(current?.totalExpenses);
    const net = income - expenses;
    const ownIncome = current?.ownIncome !== undefined ? num(current.ownIncome) : income;
    const livingExpenses = current?.livingExpenses !== undefined ? num(current.livingExpenses) : expenses;
    const kept = ownIncome - livingExpenses;
    const savingsRate = ownIncome > 0 ? (kept / ownIncome) * 100 : undefined;

    const previousIncome = num(previous?.totalIncome);
    const previousExpenses = num(previous?.totalExpenses);
    const previousLiving =
        previous?.livingExpenses !== undefined ? num(previous.livingExpenses) : previousExpenses;
    const previousKept =
        (previous?.ownIncome !== undefined ? num(previous.ownIncome) : previousIncome) - previousLiving;

    const categories = mergeCategories(
        current?.categoryBreakdown ?? [],
        previous?.categoryBreakdown ?? [],
        expenses,
    );

    const incomeCategories = mergeCategories(
        current?.incomeBreakdown ?? [],
        previous?.incomeBreakdown ?? [],
        income,
    );

    const incomeSources = incomeSourceLines(
        current?.incomeBreakdown ?? [],
        previous?.incomeBreakdown ?? [],
        income,
    );

    const merchant = current?.topMerchants?.[0];

    return {
        range,
        income,
        expenses,
        net,
        ownIncome,
        livingExpenses,
        kept,
        savingsRate,
        incomeChange: delta(income, previousIncome),
        expensesChange: delta(expenses, previousExpenses),
        netChange: delta(net, previousIncome - previousExpenses),
        keptChange: delta(kept, previousKept),
        livingExpensesChange: delta(livingExpenses, previousLiving),
        perDay: range.days > 0 ? expenses / range.days : 0,
        transactionCount: categories.reduce((sum, line) => sum + line.transactionCount, 0),
        categories,
        biggestMover: findMover(categories, expenses, previousExpenses),
        incomeCategories,
        incomeSources,
        biggestIncomeMover: findMover(incomeSources, income, previousIncome),
        earned: incomeSources.find((line) => line.source === 'work')?.amount ?? 0,
        topMerchant:
            merchant?.name !== undefined
                ? { name: merchant.name, amount: num(merchant.amount) }
                : undefined,
        verdict: verdictFor(kept, savingsRate),
        hasPrevious: previousIncome > 0 || previousExpenses > 0,
        isEmpty: income === 0 && expenses === 0,
    };
}
