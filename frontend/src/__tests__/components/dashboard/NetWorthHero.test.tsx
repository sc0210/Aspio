/** The phone hero: the figure follows a scrub, the period switch refetches, the milestone shows. */
import { fireEvent, render, screen } from '@testing-library/react';
import { NetWorthHero } from '@/components/dashboard/NetWorthHero';

const asked: string[] = [];
const row = (date: string, totalAsset: number) => ({ date, totalAsset, debtBalance: 0, lifeWallet: 0, portfolioWallet: 0, emergencyWallet: 0, investmentTotal: 0 });
jest.mock('@/hooks/useWalletTrends', () => ({
  useWalletTrends: (period: string) => {
    asked.push(period);
    return { data: [row('2026-12-01', 1_000_000), row('2026-12-06', 900_000), row('2026-12-12', 1_250_000)] };
  },
  useWalletTrendBaseline: () => ({ data: null }),
}));
jest.mock('@/hooks/useAppMode', () => ({ useAppMode: () => ({ isDemo: false }) }));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({
    t: (k: string, o?: { amount?: string } | string) => (typeof o === 'object' && o.amount ? `${k}:${o.amount}` : k),
    i18n: { language: 'en' },
  }),
}));

beforeEach(() => { asked.length = 0; });

it('shows net worth, the change over the period and the next milestone', () => {
  render(<NetWorthHero netWorth={1_250_000} />);
  expect(screen.getByText('NT$1,250,000')).toBeInTheDocument();
  expect(screen.getByText(/\+25\.0% · mobile\.rangeLabel\.month/)).toBeInTheDocument();
  expect(screen.getByText(/mobile\.milestoneLeft:/)).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
});

it('reads an earlier day while scrubbing, then returns to today', () => {
  render(<NetWorthHero netWorth={1_250_000} />);
  const chart = screen.getByRole('slider');
  fireEvent.keyDown(chart, { key: 'ArrowLeft' });
  expect(screen.getByText('NT$900,000')).toBeInTheDocument();
  expect(screen.getByText(/−10\.0% · mobile\.fromStart/)).toBeInTheDocument();
  expect(chart).toHaveAttribute('aria-valuenow', '1');
  fireEvent.keyDown(chart, { key: 'Escape' });
  expect(screen.getByText('NT$1,250,000')).toBeInTheDocument();
});

it('switches the period', () => {
  render(<NetWorthHero netWorth={1_250_000} />);
  fireEvent.click(screen.getByRole('button', { name: 'mobile.range.1y' }));
  expect(asked).toContain('1y');
  expect(screen.getByRole('button', { name: 'mobile.range.1y' })).toHaveAttribute('aria-pressed', 'true');
});
