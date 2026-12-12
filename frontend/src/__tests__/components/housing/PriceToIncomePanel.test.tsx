/** 房價所得比 card: own income from the page, family income typed in, verdicts follow the band. */
import { fireEvent, render, screen } from '@testing-library/react';
import { PriceToIncomePanel } from '@/components/housing/PriceToIncomePanel';

jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown> | string) =>
      typeof o === 'object' ? `${k}|${Object.entries(o).filter(([n]) => n !== 'defaultValue').map(([n, v]) => `${n}=${v}`).join(',')}` : k,
    i18n: { language: 'zh-TW' },
  }),
}));

// The page's loan and cash flow; every render passes them.
const page = {
  terms: { downPaymentPct: 30, buyingCostPct: 3, mortgageRatePct: 2.1, mortgageTermYears: 30 },
  monthlyExpenses: 60_000,
  saved: 3_000_000,
};

// The card remembers what was typed; each test starts with nothing saved.
beforeEach(() => localStorage.clear());

it("scores the page's price against a year of your income, then with a partner's", () => {
  // 10萬/month = 120萬 a year; 1500萬 is 12.5×.
  render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={100_000} cashFlowBasisMonths={11} />);
  expect(screen.getByText('12.5')).toBeInTheDocument();
  expect(screen.getByText('housing.pir.band.unreachable')).toBeInTheDocument();
  expect(screen.getByText(/housing\.pir\.fitIncome\|income=/)).toBeInTheDocument();

  // A partner earning 80萬: 1500萬 / 200萬 = 7.5×, reasonable, and no "income needed" line.
  fireEvent.change(screen.getByLabelText('housing.pir.otherIncome'), { target: { value: '80' } });
  expect(screen.getByText('7.5')).toBeInTheDocument();
  expect(screen.getByText('housing.pir.band.reasonable')).toBeInTheDocument();
  expect(screen.queryByText(/housing\.pir\.fitIncome/)).not.toBeInTheDocument();
  expect(screen.getByRole('meter', { name: 'housing.pir.title' })).toHaveAttribute('aria-valuenow', '7.5');
});

it('follows a typed price instead of the page price', () => {
  render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={100_000} />);
  fireEvent.change(screen.getByLabelText('housing.pir.price'), { target: { value: '600' } });
  expect(screen.getByText('5.0')).toBeInTheDocument();
  expect(screen.getByText('housing.pir.band.easy')).toBeInTheDocument();
});

it('asks for income instead of showing a ratio over nothing', () => {
  render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={0} />);
  expect(screen.getByText('housing.pir.noIncome')).toBeInTheDocument();
  expect(screen.queryByRole('meter', { name: 'housing.pir.title' })).not.toBeInTheDocument();
});

describe('remembering what was typed', () => {
  it('keeps a typed price and family income for the next visit', () => {
    const { unmount } = render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={100_000} />);
    fireEvent.change(screen.getByLabelText('housing.pir.price'), { target: { value: '2500' } });
    fireEvent.change(screen.getByLabelText('housing.pir.otherIncome'), { target: { value: '80' } });
    unmount();

    render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={100_000} />);
    expect(screen.getByLabelText('housing.pir.price')).toHaveValue(2500);
    expect(screen.getByLabelText('housing.pir.otherIncome')).toHaveValue(80);
    expect(screen.getByText('12.5')).toBeInTheDocument(); // 2500萬 / (120萬 + 80萬)
  });

  it('goes back to following the page price, and forgets the typed one', () => {
    render(<PriceToIncomePanel {...page} housePrice={15_000_000} monthlyIncome={100_000} />);
    fireEvent.change(screen.getByLabelText('housing.pir.price'), { target: { value: '2500' } });
    fireEvent.click(screen.getByText(/housing\.pir\.usePagePrice/));
    expect(screen.getByLabelText('housing.pir.price')).toHaveValue(1500);
    expect(localStorage.getItem('aspiro-pir-price')).toBeNull();
    expect(screen.queryByText(/housing\.pir\.usePagePrice/)).not.toBeInTheDocument();
  });
});

describe('房貸負擔率', () => {
  it("prices the page's loan against household monthly income, with the official band", () => {
    // 1000萬, 30% down: 700萬 at 2.1% over 30 years ≈ 26,225/month; income 10萬/month → 26%.
    render(<PriceToIncomePanel {...page} housePrice={10_000_000} monthlyIncome={100_000} />);
    expect(screen.getByText('26.2')).toBeInTheDocument();
    expect(screen.getByText('housing.burden.band.reasonable')).toBeInTheDocument();
    expect(screen.getAllByRole('meter')[1]).toHaveAttribute('aria-valuenow', '26.2');
    expect(screen.getByText(/housing\.burden\.grace\|years=5,first=NT\$12,250/)).toBeInTheDocument();
  });
});

describe('追得上房價嗎', () => {
  it('says how many years until savings cover a rising target', () => {
    // 2500萬: cash needed 825萬 (30% + 3%); saving (10萬 − 6萬) × 12 = 48萬/yr from 300萬.
    render(<PriceToIncomePanel {...page} housePrice={25_000_000} monthlyIncome={100_000} />);
    expect(screen.getByText(/housing\.race\.years\|years=/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '36');
  });

  it('says plainly when the target moves away faster than saving', () => {
    render(<PriceToIncomePanel {...page} housePrice={25_000_000} monthlyIncome={65_000} />);
    fireEvent.click(screen.getByRole('button', { name: '4%' }));
    expect(screen.getByText('housing.race.never')).toBeInTheDocument();
  });
});
