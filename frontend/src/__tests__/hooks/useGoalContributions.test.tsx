/** A goal's rows are read as numbers, and an edit or delete goes to the right endpoint. */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEditContribution, useGoalContributions, useLinkHolding } from '@/hooks/useGoals';
import { apiClient } from '@/lib/api-client';
import { toast } from 'react-hot-toast';

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));
jest.mock('react-hot-toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('@/hooks/useAppMode', () => ({ useAppMode: () => ({ isDemo: false }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (k: string) => k }),
}));

const api = apiClient as jest.Mocked<typeof apiClient>;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => jest.clearAllMocks());

it('reads the rows with decimal amounts as numbers', async () => {
  api.get.mockResolvedValue({ data: [{ id: 'r1', amount: '4000.00', kind: 'reserve' }] } as never);
  const { result } = renderHook(() => useGoalContributions('g1'), { wrapper });
  await waitFor(() => expect(result.current.data).toBeDefined());
  expect(api.get).toHaveBeenCalledWith('/goals/g1/contributions');
  expect(result.current.data?.[0].amount).toBe(4000);
});

it('patches an edit and deletes on null', async () => {
  api.patch.mockResolvedValue({} as never);
  api.delete.mockResolvedValue({} as never);
  const { result } = renderHook(() => useEditContribution(), { wrapper });

  await act(() => result.current.mutateAsync({ goalId: 'g1', id: 'r1', data: { amount: 800 } }));
  expect(api.patch).toHaveBeenCalledWith('/goals/g1/contributions/r1', { amount: 800 });
  expect(toast.success).toHaveBeenLastCalledWith('goals:history.updated');

  await act(() => result.current.mutateAsync({ goalId: 'g1', id: 'r1', data: null }));
  expect(api.delete).toHaveBeenCalledWith('/goals/g1/contributions/r1');
  expect(toast.success).toHaveBeenLastCalledWith('goals:history.deleted');
});

it('says why a refused edit failed', async () => {
  api.patch.mockRejectedValue({ response: { data: { detail: 'Only 6,000 is free' } } });
  const { result } = renderHook(() => useEditContribution(), { wrapper });
  await act(() => result.current.mutateAsync({ goalId: 'g1', id: 'r1', data: { amount: 9 } }).catch(() => undefined));
  expect(toast.error).toHaveBeenCalled();
});

it('links a holding to a goal with a POST and unlinks with a DELETE', async () => {
  api.post.mockResolvedValue({} as never);
  api.delete.mockResolvedValue({} as never);
  const { result } = renderHook(() => useLinkHolding(), { wrapper });

  await act(() => result.current.mutateAsync({ goalId: 'g1', holdingId: 'h1', link: true }));
  expect(api.post).toHaveBeenCalledWith('/goals/g1/holdings/h1', {});
  expect(toast.success).toHaveBeenLastCalledWith('goals:link.linked');

  await act(() => result.current.mutateAsync({ goalId: 'g1', holdingId: 'h1', link: false }));
  expect(api.delete).toHaveBeenCalledWith('/goals/g1/holdings/h1');
  expect(toast.success).toHaveBeenLastCalledWith('goals:link.unlinked');
});
