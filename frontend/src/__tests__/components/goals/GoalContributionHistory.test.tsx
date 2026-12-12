/** A goal's rows can be corrected one by one; a sale's gain row cannot. */
import { fireEvent, render, screen } from '@testing-library/react';
import { GoalContributionHistory } from '@/components/goals/GoalContributionHistory';

const mutateAsync = jest.fn().mockResolvedValue({});
let rows: unknown[] = [];
jest.mock('@/hooks/useGoals', () => ({
  useGoalContributions: () => ({ data: rows }),
  useEditContribution: () => ({ mutateAsync, isPending: false }),
}));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (k: string, o?: Record<string, string>) => (o?.date ? `${k} ${o.date}` : k) }),
}));

const row = (id: string, kind: string, amount: number, date: string) =>
  ({ id, goalId: 'g1', kind, amount, contributionDate: `${date}T00:00:00Z`, createdAt: date });

beforeEach(() => {
  mutateAsync.mockClear();
  rows = [row('r2', 'release', -500, '2026-02-01'), row('r1', 'reserve', 4000, '2026-01-05'), row('g', 'gain', 120, '2026-01-20')];
});

it('says so when a goal has no rows yet', () => {
  rows = [];
  render(<GoalContributionHistory goalId="g1" currency="TWD" />);
  expect(screen.getByText('goals:history.empty')).toBeInTheDocument();
});

it('edits a row: a release is shown as its positive amount and saved that way', async () => {
  render(<GoalContributionHistory goalId="g1" currency="TWD" />);
  fireEvent.click(screen.getByLabelText('goals:history.editAria 2026-02-01'));

  const amount = screen.getByDisplayValue('500');
  fireEvent.change(amount, { target: { value: '800' } });
  fireEvent.change(screen.getByDisplayValue('2026-02-01'), { target: { value: '2026-02-03' } });
  fireEvent.click(screen.getByText('goals:history.save'));

  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', id: 'r2', data: { amount: 800, contributionDate: '2026-02-03' } });
});

it('deletes only after the second tap', async () => {
  render(<GoalContributionHistory goalId="g1" currency="TWD" />);
  fireEvent.click(screen.getByLabelText('goals:history.deleteAria 2026-01-05'));
  expect(mutateAsync).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('goals:history.confirmDelete'));
  expect(mutateAsync).toHaveBeenCalledWith({ goalId: 'g1', id: 'r1', data: null });
});

it("offers no edit for a sale's gain row", () => {
  render(<GoalContributionHistory goalId="g1" currency="TWD" />);
  expect(screen.queryByLabelText('goals:history.editAria 2026-01-20')).not.toBeInTheDocument();
  expect(screen.getByText('goals:history.kind.gain')).toBeInTheDocument();
});
