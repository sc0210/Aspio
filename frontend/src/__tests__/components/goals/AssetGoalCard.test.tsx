import React from 'react';
import { render, screen } from '@testing-library/react';
import { AssetGoalCard } from '@/components/goals/AssetGoalCard';

jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
// Echo the key plus the amount, so the test reads which line rendered.
jest.mock('react-i18next', () => ({
    ...jest.requireActual('react-i18next'),
    useTranslation: () => ({
        t: (key: string, opts?: { amount?: string }) => (opts?.amount ? `${key}:${opts.amount}` : key),
    }),
}));

describe('AssetGoalCard progress', () => {
    it('caps an overfunded goal at 100% and states the surplus', () => {
        // The review case: an emergency fund 10× its target read "1000.0%".
        render(<AssetGoalCard title="Emergency" currentAmount={250_000} targetAmount={25_000} currency="TWD" />);
        expect(screen.getByText('100.0%')).toBeInTheDocument();
        expect(screen.queryByText('1000.0%')).toBeNull();
        expect(screen.getByText(/^goals:card\.over:/)).toBeInTheDocument();
        expect(screen.queryByText(/^goals:card\.left:/)).toBeNull();
    });

    it('shows the true percentage and what is left below target', () => {
        render(<AssetGoalCard title="House" currentAmount={45_000} targetAmount={100_000} currency="TWD" />);
        expect(screen.getByText('45.0%')).toBeInTheDocument();
        expect(screen.getByText(/^goals:card\.left:/)).toBeInTheDocument();
        expect(screen.queryByText(/^goals:card\.over:/)).toBeNull();
    });

    it('caps the dense card too', () => {
        render(<AssetGoalCard title="Emergency" currentAmount={250_000} targetAmount={25_000} currency="TWD" dense />);
        expect(screen.getByText('100%')).toBeInTheDocument();
    });
});

describe('AssetGoalCard surplus line', () => {
    it('is not shown for an invested goal over target by market value alone', () => {
        // Saved 80k of 100k, now worth 130k: not reached, so no "over target".
        render(<AssetGoalCard title="Fund" currentAmount={80_000} targetAmount={100_000} investedAmount={80_000}
            valueAmount={130_000} currency="TWD" />);
        expect(screen.queryByText(/^goals:card\.over:/)).toBeNull();
        // Nor a "NT$0 left" beside a full bar.
        expect(screen.queryByText(/^goals:card\.left:/)).toBeNull();
    });
});

describe('AssetGoalCard surplus basis', () => {
    it('counts money put in, not market gains, as over target', () => {
        // Reached on contributions (100k of 100k), now worth 130k: no NT$30k "over".
        render(<AssetGoalCard title="Fund" currentAmount={100_000} targetAmount={100_000} investedAmount={100_000}
            valueAmount={130_000} currency="TWD" />);
        expect(screen.queryByText(/^goals:card\.over:/)).toBeNull();
    });
});

describe('AssetGoalCard target day', () => {
    afterEach(() => jest.useRealTimers());
    const due = new Date('2026-12-01'); // as the API sends it: UTC midnight

    it('says "today" all through the target day in Taipei', () => {
        // 04:00 on Dec 1 in Taipei: the clock-based count said "1 day left".
        jest.useFakeTimers().setSystemTime(new Date('2026-11-30T20:00:00Z'));
        const { unmount } = render(<AssetGoalCard title="Trip" currentAmount={1} targetAmount={10} currency="TWD" targetDate={due} />);
        expect(screen.getByText('goals:card.date.today')).toBeInTheDocument();
        unmount();
        // 23:00 on Dec 1 in Taipei.
        jest.setSystemTime(new Date('2026-12-01T15:00:00Z'));
        render(<AssetGoalCard title="Trip" currentAmount={1} targetAmount={10} currency="TWD" targetDate={due} />);
        expect(screen.getByText('goals:card.date.today')).toBeInTheDocument();
    });

    it('is overdue from the next Taipei day, not still "today"', () => {
        jest.useFakeTimers().setSystemTime(new Date('2026-12-01T20:00:00Z')); // 04:00 on Dec 2
        render(<AssetGoalCard title="Trip" currentAmount={1} targetAmount={10} currency="TWD" targetDate={due} />);
        expect(screen.getByText('goals:card.date.overdue')).toBeInTheDocument();
    });

    it('does not mark the dense card overdue on its own target day', () => {
        jest.useFakeTimers().setSystemTime(new Date('2026-12-01T06:00:00Z')); // 14:00 on Dec 1
        const { container } = render(
            <AssetGoalCard title="Trip" currentAmount={1} targetAmount={10} currency="TWD" targetDate={due} dense />,
        );
        expect(container.querySelector('.text-amber-700')).toBeNull();
    });
});

describe('AssetGoalCard invested gain', () => {
    it("shows what the goal's holdings gained since bought", () => {
        render(<AssetGoalCard title="House" currentAmount={100_000} targetAmount={1_000_000}
            investedAmount={110_000} investedCost={100_000} currency="TWD" />);
        expect(screen.getByText(/\+NT\$10,000.*\(\+10\.0%\)/)).toBeInTheDocument();
    });

    it('shows a loss with a minus sign, and nothing without a cost', () => {
        const { rerender } = render(<AssetGoalCard title="House" currentAmount={100_000} targetAmount={1_000_000}
            investedAmount={90_000} investedCost={100_000} currency="TWD" />);
        expect(screen.getByText(/−NT\$10,000.*\(−10\.0%\)/)).toBeInTheDocument();
        rerender(<AssetGoalCard title="House" currentAmount={100_000} targetAmount={1_000_000}
            investedAmount={90_000} currency="TWD" />);
        expect(screen.queryByText(/NT\$10,000/)).toBeNull();
    });
});

describe('AssetGoalCard invest link', () => {
    it('opens Portfolio → Add with the goal chosen, when the goal holds cash', () => {
        render(<AssetGoalCard title="House" goalId="g1" currentAmount={20_000} targetAmount={1_000_000}
            reservedAmount={20_000} currency="TWD" />);
        expect(screen.getByRole('link', { name: /goals:invest\.investThis/ }))
            .toHaveAttribute('href', '/portfolio/add?goalId=g1');
    });

    it('is not offered with no reserved cash, or for the emergency fund', () => {
        const { rerender } = render(<AssetGoalCard title="House" goalId="g1" currentAmount={0}
            targetAmount={1_000_000} currency="TWD" />);
        expect(screen.queryByRole('link')).toBeNull();
        rerender(<AssetGoalCard title="Emergency" goalId="g1" currentAmount={20_000} targetAmount={100_000}
            reservedAmount={20_000} tracksEmergency currency="TWD" />);
        expect(screen.queryByRole('link')).toBeNull();
    });
});

describe('AssetGoalCard entries link', () => {
    it("opens the goal's entries and investments", () => {
        const onDetails = jest.fn();
        render(<AssetGoalCard title="House" currentAmount={20_000} targetAmount={1_000_000} currency="TWD" onDetails={onDetails} />);
        screen.getByRole('button', { name: 'goals:details.openFor' }).click();
        expect(onDetails).toHaveBeenCalled();
    });
});
