/** From a goal: its linked holdings can be unlinked, and a free Portfolio holding linked. */
import { fireEvent, render, screen } from '@testing-library/react';
import { GoalHoldings } from '@/components/goals/GoalHoldings';

const mutateAsync = jest.fn().mockResolvedValue({});
const lot = (id: string, symbol: string, extra: Record<string, unknown> = {}) => ({
  id, symbol, name: symbol, quantity: 10, totalValue: 5000, currency: 'TWD',
  purchaseDate: '2026-01-05T04:00:00Z', walletType: 'portfolio', goalId: null, ...extra,
});
jest.mock('@/hooks/usePortfolio', () => ({
  usePortfolio: () => ({
    holdings: [
      lot('mine', '0050', { goalId: 'g1' }),
      lot('free', '006208'),
      lot('other', 'VT', { goalId: 'g2' }),
      lot('fund', 'TWD', { walletType: 'emergency' }),
    ],
  }),
}));
jest.mock('@/hooks/useGoals', () => ({ useLinkHolding: () => ({ mutateAsync, isPending: false }) }));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (k: string) => k }),
}));

beforeEach(() => mutateAsync.mockClear());

it("lists the goal's holdings and unlinks one", () => {
  render(<GoalHoldings goalId="g1" />);
  expect(screen.getByText(/^0050 · × 10 · 2026-01-05$/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('goals:link.unlink'));
  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', holdingId: 'mine', link: false });
});

it("offers only free Portfolio holdings to link, not another goal's or the emergency fund's", () => {
  render(<GoalHoldings goalId="g1" />);
  const options = screen.getAllByRole('option').map((o) => o.getAttribute('value'));
  expect(options).toEqual(['', 'free']);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'free' } });
  fireEvent.click(screen.getByText('goals:link.link'));
  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', holdingId: 'free', link: true });
});
