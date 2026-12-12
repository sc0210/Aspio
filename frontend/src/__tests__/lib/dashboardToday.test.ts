import { dailyAllowance, loanDue, occurrencesUntil, paceVsLastMonth, todayWindows } from '@/lib/dashboard/today';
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
        expect(a).toEqual({ usual: 35000, spent: 15000, committed: 0, left: 20000, perDay: 1000, daysLeft: 20 });
    });

    it('holds back what is still to pay this month', () => {
        // A 35k usual month includes a 12k mortgage not yet paid.
        expect(dailyAllowance([trend('2026-11', 35000), trend('2026-12', 15000)], '2026-12', 20, 12000))
            .toMatchObject({ left: 8000, perDay: 400 });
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

describe('loanDue', () => {
    const today = new Date(2026, 11, 12);
    it('counts a payment due today as 0', () => {
        expect(loanDue(12, null, today)).toEqual({ days: 0, date: '2026-12-12', paid: false });
    });
    it('rolls past days into next month, clamped to its length', () => {
        expect(loanDue(10, null, today)).toMatchObject({ days: 29, date: '2027-01-10' });
        expect(loanDue(31, null, new Date(2027, 1, 1))).toMatchObject({ days: 27, date: '2027-02-28' });
    });
    it('is paid once a payment lands after the previous due date', () => {
        expect(loanDue(15, '2026-12-10', today).paid).toBe(true);   // paid early for the 15th
        expect(loanDue(15, '2026-11-15', today).paid).toBe(false);  // that was November's
        expect(loanDue(12, '2026-12-12', today).paid).toBe(true);   // paid on the day
        expect(loanDue(10, '2026-12-10', today).paid).toBe(false);  // December's; January's is next
        expect(loanDue(15, '2026-11-20', today).paid).toBe(false);  // November's, paid late
    });
});

it('occurrencesUntil counts a weekly bill each week, a monthly one once', () => {
    const bill = (frequency: string, interval = 1) => ({ nextOccurrence: '2026-12-03', frequency, interval });
    expect(occurrencesUntil(bill('weekly'), '2026-12-31')).toBe(5);    // 3, 10, 17, 24, 31
    expect(occurrencesUntil(bill('weekly', 2), '2026-12-31')).toBe(3); // 3, 17, 31
    expect(occurrencesUntil(bill('monthly'), '2026-12-31')).toBe(1);
    expect(occurrencesUntil(bill('monthly'), '2026-12-02')).toBe(0);
});
