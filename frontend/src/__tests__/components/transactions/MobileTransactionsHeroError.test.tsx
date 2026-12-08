/**
 * The phone transactions hero when its month query fails.
 *
 * The hero's totals come from this month's rows, so on a failed fetch it was
 * hidden (it would have read NT$0), but nothing took its place and `refetch`
 * was never wired: the month's cash flow vanished with no error and no way to
 * retry short of reloading the page.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MobileTransactions } from '@/components/transactions/MobileTransactions';

const mockHeroRefetch = jest.fn();
let mockHeroState: Record<string, unknown> = {};

jest.mock('@/hooks/useTransactions', () => ({
  useTransactions: (options: { dateRange?: unknown } = {}) =>
    options.dateRange
      ? { transactions: [], isLoading: false, isFetching: false, refetch: mockHeroRefetch, ...mockHeroState }
      : { transactions: [], isLoading: false, isFetching: false, refetch: jest.fn() },
}));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('@/components/dashboard/BiggerScreenHint', () => ({ BiggerScreenHint: () => null }));
jest.mock('@/components/transactions/DueBillsBanner', () => ({ DueBillsBanner: () => null }));
jest.mock('@/components/layout/DashboardLayout', () => ({
  DashboardLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (k: string, d?: unknown) => (typeof d === 'string' ? d : k),
    i18n: { language: 'en' },
  }),
}));

describe('MobileTransactions hero on a failed month query', () => {
  beforeEach(() => {
    mockHeroRefetch.mockClear();
    mockHeroState = {};
  });

  it('shows an error with a retry instead of dropping the hero silently', () => {
    mockHeroState = { error: new Error('network') };
    render(<MobileTransactions />);

    expect(screen.queryByText('Cash flow this month')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'errorState.tryAgain' }));
    expect(mockHeroRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows the hero, not an error, when the month loads', () => {
    render(<MobileTransactions />);

    expect(screen.getByText('Cash flow this month')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
