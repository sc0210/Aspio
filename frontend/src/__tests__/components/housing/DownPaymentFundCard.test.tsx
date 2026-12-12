/** 買房基金進度: the house goal's money against this house's cash, and the pace to its date. */
import { render, screen } from '@testing-library/react';
import { DownPaymentFundCard } from '@/components/housing/DownPaymentFundCard';
import { useGoals } from '@/hooks/useGoals';

jest.mock('@/hooks/useGoals', () => ({ useGoals: jest.fn() }));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown> | string) =>
      typeof o === 'object' ? `${k}|${Object.entries(o).filter(([n]) => n !== 'defaultValue').map(([n, v]) => `${n}=${v}`).join(',')}` : k,
    i18n: { language: 'zh-TW' },
  }),
}));

const goals = (list: object[], extra: object = {}) =>
  (useGoals as jest.Mock).mockReturnValue({ data: list, isPlaceholderData: false, isError: false, refetch: jest.fn(), ...extra });
const inMonths = (m: number) => new Date(Date.now() + m * 30.44 * 864e5).toISOString().slice(0, 10);
const house = (o: object) => ({ id: 'h', category: 'house_down_payment', status: 'active', targetAmount: 5_000_000, currentAmount: 1_000_000, ...o });
// 1500萬 at 30% down + 3% costs = 495萬 in cash.
const props = { housePrice: 15_000_000, terms: { downPaymentPct: 30, buyingCostPct: 3 }, monthlySaving: 100_000 };

it("scores the house goal's money against the cash this house needs", () => {
  goals([house({ targetDate: inMonths(24) }), { id: 'v', category: 'vacation', status: 'active', targetAmount: 1, currentAmount: 9e6 }]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByText('20%')).toBeInTheDocument(); // 100萬 of 495萬; the vacation goal doesn't count
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '20');
  // 395萬 over ~24 months ≈ 16.5萬 a month, more than the 10萬 saved.
  expect(screen.getByText(/housing\.fund\.behind\|/)).toBeInTheDocument();
});

it('counts linked holdings at market value, as the goal card does', () => {
  goals([house({ currentAmount: 1_000_000, investedAmount: 2_000_000, valueAmount: 2_475_000 })]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByText('50%')).toBeInTheDocument();
  expect(screen.getByText(/housing\.fund\.pace\|/)).toBeInTheDocument(); // no date: the pace
});

it('counts only house goals still saving in TWD, and takes the date from an active one', () => {
  goals([
    house({ targetDate: inMonths(24) }),
    house({ id: 'old', status: 'completed', currentAmount: 3_000_000, targetAmount: 3_000_000, targetDate: '2024-06-01' }),
    house({ id: 'usd', currency: 'USD', currentAmount: 50_000 }),
  ]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByText('20%')).toBeInTheDocument(); // only the active TWD goal's 100萬
  expect(screen.queryByText(/housing\.fund\.overdue/)).toBeNull();
});

it('a goal completed by reaching its target still counts what it holds', () => {
  goals([house({ status: 'completed', currentAmount: 5_000_000, reservedAmount: 4_950_000, targetAmount: 4_950_000 })]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByText('100%')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'housing.fund.create' })).toBeNull();
});

it('a renamed retirement goal in the house category is not the house fund', () => {
  goals([house({ title: 'Retirement Fund' })]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByRole('link', { name: 'housing.fund.create' })).toBeInTheDocument();
});

it('on the target day itself the goal is not overdue', () => {
  goals([house({ targetDate: new Date().toISOString().slice(0, 10) })]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.queryByText(/housing\.fund\.overdue/)).toBeNull();
});

it('shows nothing until the page has a price', () => {
  goals([house({ targetDate: inMonths(24) })]);
  const { container } = render(<DownPaymentFundCard {...props} housePrice={0} />);
  expect(container).toBeEmptyDOMElement();
});

it('flags a goal target below what the house needs', () => {
  goals([house({ targetAmount: 3_000_000 })]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByText(/housing\.fund\.targetLow\|/)).toBeInTheDocument();
});

it('with no house goal, offers one sized to this house', () => {
  goals([]);
  render(<DownPaymentFundCard {...props} />);
  expect(screen.getByRole('link', { name: 'housing.fund.create' })).toHaveAttribute('href', '/goals?create=house:4950000');
});

it('says nothing while goals load, and shows an error card if they fail', () => {
  goals([], { isPlaceholderData: true });
  const { container, unmount } = render(<DownPaymentFundCard {...props} />);
  expect(container).toBeEmptyDOMElement();
  unmount();
  goals([], { isError: true });
  render(<DownPaymentFundCard {...props} />);
  expect(screen.queryByRole('link', { name: 'housing.fund.create' })).toBeNull();
});
