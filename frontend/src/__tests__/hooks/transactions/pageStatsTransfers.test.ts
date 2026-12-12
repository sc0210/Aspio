/**
 * Demo mode computes the transactions page's totals in the browser instead of
 * asking the aggregate query. Like it, the totals count every row: a transfer
 * leg and pass-through money each moved money in or out of a wallet, so the
 * totals add up to the list below them. One 500k move between the user's own wallets is
 * stored as an expense leaving Life and an income arriving in Emergency, and
 * counting it raised income AND spending by 500k while the net stayed right.
 */

import { computeClientPageStats } from '@/hooks/transactions/useTransactionPageStats';
import type { Transaction } from '@/shared/types';

const txn = (over: Partial<Transaction>): Transaction => ({
    id: Math.random().toString(36).slice(2),
    userId: 'u1',
    type: 'expense',
    amount: 1000,
    currency: 'TWD',
    category: 'Dining',
    description: 'test',
    date: '2026-09-21',
    createdAt: new Date('2026-09-21'),
    updatedAt: new Date('2026-09-21'),
    ...over,
} as Transaction);

const salary = txn({ type: 'income', category: 'Salary', amount: 85_000 });
const dinner = txn({ type: 'expense', category: 'Dining', amount: 6_000 });
const transferOut = txn({
    type: 'expense', category: 'Transfer', amount: 500_000,
    walletType: 'life', transferGroupId: 'grp-1',
});
const transferIn = txn({
    type: 'income', category: 'Transfer', amount: 500_000,
    walletType: 'emergency', transferGroupId: 'grp-1',
});

const rows = [salary, dinner, transferOut, transferIn];

describe('computeClientPageStats — wallet transfers', () => {
    it('counts both legs, so the totals add up to the list', () => {
        const stats = computeClientPageStats(rows, rows).stats;
        expect(stats.totalIncome).toBe(585_000);
        expect(stats.totalExpenses).toBe(506_000);
        expect(stats.netIncome).toBe(79_000);
    });

    it('counts pass-through money too', () => {
        const deposit = txn({ type: 'expense', category: 'Others', amount: 20_000, passThrough: true });
        const stats = computeClientPageStats([dinner, deposit], [dinner, deposit]).stats;
        expect(stats.totalExpenses).toBe(26_000);
    });

    it('puts a transfer leg in the top lists when it is among the biggest moves', () => {
        const { topExpenses, topIncome } = computeClientPageStats(rows, rows);
        expect(topExpenses[0].id).toBe(transferOut.id);
        expect(topIncome[0].id).toBe(transferIn.id);
    });

});
