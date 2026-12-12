/** The phone rebalancing view: the hero's three states and the size of the trades. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MobileRebalancing } from '@/components/portfolio/MobileRebalancing';

const mockVisible = { value: true };
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: mockVisible.value }) }));
jest.mock('@/components/layout/DashboardLayout', () => ({ DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
jest.mock('@/components/dashboard/BiggerScreenHint', () => ({ BiggerScreenHint: () => null }));
jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    // Fallback text with {{vars}} filled in, else the key itself.
    t: (key: string, opt?: string | Record<string, unknown>) => {
      const text = typeof opt === 'string' ? opt : (opt?.defaultValue as string | undefined) ?? key;
      const vars = typeof opt === 'object' ? opt : {};
      return text.replace(/\{\{(\w+)\}\}/g, (_, v) => String(vars[v] ?? ''));
    },
  }),
}));

afterEach(() => { mockVisible.value = true; });

const alloc = (asset: string, currentPct: number, targetPct: number, currentValue = 100_000) =>
  ({ asset, currentPct, targetPct, currentValue });

const show = (props: Partial<React.ComponentProps<typeof MobileRebalancing>> = {}) =>
  render(<MobileRebalancing allocations={[]} actions={[]} onBack={() => {}} {...props} />);

it('counts assets more than 5 points off target and sizes the move from the trades', () => {
  show({
    allocations: [alloc('0050 (Yuanta Taiwan 50)', 60, 50), alloc('VT (Global stocks)', 20, 30), alloc('Cash', 20, 20)],
    // Buys larger than sells: idle cash funds the rest, and the move is the larger side.
    actions: [
      { asset: '0050 (Yuanta Taiwan 50)', action: 'SELL', amount: 100_000 },
      { asset: 'VT (Global stocks)', action: 'BUY', amount: 150_000 },
    ],
  });
  expect(screen.getByText('2 off target')).toBeInTheDocument();
  expect(screen.getByText('To move').nextSibling).toHaveTextContent('NT$15.0萬'); // the larger side (buys), compact like the rest of the page
  // Sells come first: they fund the buys.
  const badges = screen.getAllByText(/allocation\.action\.(sell|buy)/).map((el) => el.textContent);
  expect(badges).toEqual(['allocation.action.sell', 'allocation.action.buy']);
  // The label is split into code and name.
  expect(screen.getByText('Yuanta Taiwan 50')).toBeInTheDocument();
});

it('reads as balanced when every asset is within 5 points, with no trade list', () => {
  show({ allocations: [alloc('0050', 52, 50), alloc('VT', 48, 50)] });
  expect(screen.getByText(/rebalancing\.balanced\.title/)).toBeInTheDocument();
  expect(screen.queryByText('To move')).not.toBeInTheDocument();
  expect(screen.queryByText('Suggested trades')).not.toBeInTheDocument();
});

it('does not call an empty allocation "balanced"', () => {
  show();
  expect(screen.queryByText(/rebalancing\.balanced\.title/)).not.toBeInTheDocument();
  expect(screen.getByText(/No target allocation yet/)).toBeInTheDocument();
});

it('masks amounts when values are hidden', () => {
  mockVisible.value = false;
  show({
    allocations: [alloc('0050', 60, 50)],
    actions: [{ asset: '0050', action: 'SELL', amount: 100_000 }],
  });
  expect(screen.queryByText(/NT\$/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/••••/).length).toBeGreaterThan(0);
});

it('survives a row with no percentages', () => {
  show({ allocations: [{ asset: 'X', currentPct: undefined as unknown as number, targetPct: 10, currentValue: 0 }] });
  expect(screen.getByText('Target 10.0%')).toBeInTheDocument();
});

it('is not off target at exactly 5 points, where the backend plans no trade', () => {
  show({ allocations: [alloc('0050', 55, 50), alloc('VT', 45, 50)] });
  expect(screen.queryByText(/off target/)).not.toBeInTheDocument();
  expect(screen.getByText(/rebalancing\.balanced\.title/)).toBeInTheDocument();
});

it('hides the share estimate with the amount: shares x price gives it back', () => {
  const trade = { asset: '0050', action: 'SELL' as const, amount: 150_000, shares: 1000, currentPrice: 150 };
  show({ allocations: [alloc('0050', 60, 50)], actions: [trade] });
  expect(screen.getByText(/rebalancing\.plan\.shareEstimate/)).toBeInTheDocument();
  cleanup();
  mockVisible.value = false;
  show({ allocations: [alloc('0050', 60, 50)], actions: [trade] });
  expect(screen.queryByText(/rebalancing\.plan\.shareEstimate/)).not.toBeInTheDocument();
});

describe('editing targets on a phone', () => {
  const allocations = [
    { ...alloc('0050 (Yuanta Taiwan 50)', 60, 50), assetName: 'Yuanta Taiwan 50', assetType: 'etf' },
    alloc('VT (Global stocks)', 40, 50),
  ];

  it('saves the whole set once it totals 100%, names and types kept', async () => {
    const onTargetUpdate = jest.fn().mockResolvedValue(undefined);
    show({ allocations, onTargetUpdate });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.editTargets' }));
    const first = screen.getByLabelText(/0050/);
    expect(first).toHaveValue('50');
    fireEvent.change(first, { target: { value: '70' } });
    // 70 + 50 = 120: not saveable yet, and it says why.
    expect(screen.getByRole('button', { name: 'allocation.save' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('allocation.error.mustTotal100');
    fireEvent.change(screen.getByLabelText(/VT/), { target: { value: '30' } });
    expect(screen.getByRole('status')).toHaveTextContent('Total 100.0%');
    fireEvent.click(screen.getByRole('button', { name: 'allocation.save' }));
    await waitFor(() => expect(onTargetUpdate).toHaveBeenCalledWith([
      { asset: '0050 (Yuanta Taiwan 50)', targetPct: 70, assetName: 'Yuanta Taiwan 50', assetType: 'etf' },
      { asset: 'VT (Global stocks)', targetPct: 30, assetName: 'VT (Global stocks)', assetType: 'unknown' },
    ]));
    // Back to the bars once saved.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'allocation.save' })).toBeNull());
  });

  it('keeps the edits and says so when saving fails', async () => {
    const onTargetUpdate = jest.fn().mockRejectedValue(new Error('500'));
    show({ allocations, onTargetUpdate });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.editTargets' }));
    fireEvent.click(screen.getByRole('button', { name: 'allocation.save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('allocation.error.saveFailed');
    expect(screen.getByLabelText(/0050/)).toBeInTheDocument();
  });

  it('opens targets that do not round to one decimal as saveable, and saves untouched ones exactly', async () => {
    const onTargetUpdate = jest.fn().mockResolvedValue(undefined);
    show({ allocations: [alloc('A', 30, 33.3333), alloc('B', 30, 33.3333), alloc('C', 40, 33.3334)], onTargetUpdate });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.editTargets' }));
    expect(screen.getByLabelText(/^A/)).toHaveValue('33.33');
    expect(screen.getByRole('status')).toHaveTextContent('Total 100.0%');
    fireEvent.click(screen.getByRole('button', { name: 'allocation.save' }));
    await waitFor(() => expect(onTargetUpdate.mock.calls[0][0].map((u: { targetPct: number }) => u.targetPct)).toEqual([33.3333, 33.3333, 33.3334]));
  });

  it('accepts default targets that round to 99.99 (each share rounded on its own)', () => {
    show({ allocations: [alloc('A', 33.33, 33.33), alloc('B', 33.33, 33.33), alloc('C', 33.33, 33.33)], onTargetUpdate: jest.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.editTargets' }));
    expect(screen.getByRole('button', { name: 'allocation.save' })).toBeEnabled();
  });

  it('keeps the bar legend beside the edit button', () => {
    show({ allocations, onTargetUpdate: jest.fn() });
    expect(screen.getByText('Bar = now · Line = target')).toBeInTheDocument();
  });

  it('cancel drops the edits; no edit button without a way to save (demo)', () => {
    show({ allocations, onTargetUpdate: jest.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.editTargets' }));
    fireEvent.change(screen.getByLabelText(/0050/), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'allocation.cancel' }));
    expect(screen.getAllByText('Target 50.0%')).toHaveLength(2); // both back as they were
    cleanup();
    show({ allocations });
    expect(screen.queryByRole('button', { name: 'allocation.editTargets' })).toBeNull();
  });
});
