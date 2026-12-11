/** A holding already owned can be linked to a goal, or unlinked, from its edit page. */
import { fireEvent, render, screen } from '@testing-library/react';
import { GoalLinkSection } from '@/components/goals/GoalLinkSection';

const mutateAsync = jest.fn().mockResolvedValue({});
jest.mock('@/hooks/useGoals', () => ({
  useGoals: () => ({
    data: [
      { id: 'g1', title: 'House', status: 'active' },
      { id: 'g2', title: 'Old trip', status: 'cancelled' },
      { id: 'g3', title: 'Emergency fund', status: 'active', tracksEmergency: true },
    ],
  }),
  useLinkHolding: () => ({ mutateAsync, isPending: false }),
}));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (k: string) => k }),
}));

beforeEach(() => mutateAsync.mockClear());

it('links to a goal that can hold investments, and reports the new goal', async () => {
  const onChange = jest.fn();
  render(<GoalLinkSection holdingId="h1" walletType="portfolio" onChange={onChange} />);
  const options = screen.getAllByRole('option').map((o) => o.textContent);
  expect(options).toEqual(['goals:link.choose', 'House']);   // not cancelled, not the emergency fund

  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'g1' } });
  fireEvent.click(screen.getByText('goals:link.link'));

  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', holdingId: 'h1', link: true });
  expect(await screen.findByText('goals:link.link')).toBeInTheDocument();
  expect(onChange).toHaveBeenCalledWith('g1');
});

it('unlinks a linked holding', () => {
  render(<GoalLinkSection holdingId="h1" goalId="g1" walletType="portfolio" />);
  expect(screen.getByText(/House/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('goals:link.unlink'));
  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', holdingId: 'h1', link: false });
});

it('is not offered in the Emergency wallet', () => {
  const { container } = render(<GoalLinkSection holdingId="h1" walletType="emergency" />);
  expect(container).toBeEmptyDOMElement();
});
