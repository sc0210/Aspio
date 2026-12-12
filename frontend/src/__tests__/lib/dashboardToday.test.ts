import { dailyAllowance, daysToDueDay, paceVsLastMonth, todayWindows } from '@/lib/dashboard/today';
import type { MonthlyTrend } from '@/services/reportsService';

const trend = (month: string, livingExpenses: number) =>
    ({ month, income: 0, expenses: 0, net: 0, amount: 0, livingExpenses }) as MonthlyTrend;

describe('todayWindows', () => {
    it('compares the 31st with the last day of a shorter month', () => {
        const w = todayWindows(new Date(2026, 2, 31)); // 31 March
        expect(w).toMatchObject({
            monthKey: '2026-03', trendsFrom: '2025-12-01',
            lastMonthFrom: '2026-02-01', lastMonthTo: '2026-02-28', daysLeft: 1,
        });
    });

    it('counts today among the days left', () => {
        expect(todayWindows(new Date(2026, 11, 12)).daysLeft).toBe(20);
    });
});

describe('dailyAllowance', () => {
    it('spreads what is left of a usual month over the days left', () => {
        const a = dailyAllowance([trend('2026-09', 30000), trend('2026-10', 0), trend('2026-11', 40000), trend('2026-12', 15000)], '2026-12', 20);
        // October (nothing recorded) is not a usual month.
        expect(a).toEqual({ usual: 35000, spent: 15000, left: 20000, perDay: 1000, daysLeft: 20 });
    });

    it('reads past the usual as nothing left, not a negative day', () => {
        expect(dailyAllowance([trend('2026-11', 10000), trend('2026-12', 12000)], '2026-12', 5)).toMatchObject({ left: -2000, perDay: 0 });
    });

    it('has nothing to say without a past month', () => {
        expect(dailyAllowance([trend('2026-12', 5000)], '2026-12', 20)).toBeNull();
    });
});

it('paceVsLastMonth', () => {
    expect(paceVsLastMonth(8800, 10000)).toBeCloseTo(-0.12);
    expect(paceVsLastMonth(500, 0)).toBeNull();
});

describe('daysToDueDay', () => {
    it('counts a payment due today as 0', () => {
        expect(daysToDueDay(12, new Date(2026, 11, 12))).toBe(0);
    });
    it('rolls past days into next month, clamped to its length', () => {
        expect(daysToDueDay(10, new Date(2026, 11, 12))).toBe(29); // 10 January
        expect(daysToDueDay(31, new Date(2027, 1, 1))).toBe(27);   // 28 February
    });
});
