/**
 * Where a month's income came from, by kind of money rather than by category.
 *
 * Income counts every row (the totals have to match the wallets), so a month's
 * income mixes the salary with money moved in from the other wallet, a stock
 * sale, a loan and a friend paying back a 代墊. Grouped this way, "Where it came
 * from" says how much was earned before it says how much merely arrived.
 *
 * Read off the stored category name, the same way the other category rules in
 * `utils/expenseGroups` are, since that is what the spending report groups by.
 */

import { isEarnedIncome, isTransferCategory } from '@/utils/expenseGroups';

export type IncomeSource = 'work' | 'investment' | 'sale' | 'other' | 'loan' | 'transfer' | 'passThrough';

/**
 * Each source's colour on the income card. Earned money in the prosperity green
 * (UI_CONVENTIONS: money growing); money that only moved in, greys.
 */
export const INCOME_SOURCE_COLOR: Record<IncomeSource, string> = {
    work: '#16a34a',
    investment: '#6366f1',
    sale: '#0ea5e9',
    other: '#f59e0b',
    loan: '#a855f7',
    transfer: '#94a3b8',
    passThrough: '#cbd5e1',
};

/** The breakdown slice the backend puts pass-through rows in (reports/services.py). */
export const PASS_THROUGH_SLICE = 'Pass-through';

// Bonuses are earned too; the averages' whitelist leaves them out only because
// they do not recur monthly.
const BONUS = /bonus|獎金|年終|分紅|津貼/i;
// Before INVESTMENT: "Investment Sale" also says "investment".
const SALE = /investment sale|sale proceeds|投資賣出|賣出/i;
const INVESTMENT = /investment return|dividend|interest|股利|股息|配息|利息|投資收益/i;
// The backend's LOAN_RECEIPT_PATTERNS (transactions/repositories.py), so a
// category the card calls "Borrowed" is never counted as own income.
const LOAN = /loan receipt|借款|借入|借貸/i;

export function incomeSourceOf(category: string | null | undefined): IncomeSource {
    const c = (category ?? '').trim();
    if (c === PASS_THROUGH_SLICE) return 'passThrough';
    if (isTransferCategory(c)) return 'transfer';
    if (SALE.test(c)) return 'sale';
    if (LOAN.test(c)) return 'loan';
    if (INVESTMENT.test(c)) return 'investment';
    if (isEarnedIncome(c) || BONUS.test(c)) return 'work';
    return 'other';
}
