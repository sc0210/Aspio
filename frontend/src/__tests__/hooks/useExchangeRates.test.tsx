/**
 * The rates query fills toTWD's table before anything renders with its data.
 *
 * ExchangeRatesLoader used to do it in an effect after that render, so a figure
 * memoised off toTWD (the mobile donut) kept the bootstrap 31.50 while the rate
 * chip beside it, which read the query, showed the fetched rate.
 */
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useExchangeRates } from '@/hooks/useExchangeRates';
import { __resetExchangeRates, toTWD } from '@/utils/formatters';

jest.mock('@/services/portfolioService', () => ({
    portfolioService: {
        getExchangeRates: jest.fn(async () => ({ base_currency: 'TWD', rates: { TWD: 1, USD: 32.97 } })),
    },
}));

afterEach(() => __resetExchangeRates());

it('converts at the fetched rate in the first render that has it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const seen: Array<[boolean, number]> = [];
    renderHook(() => {
        const q = useExchangeRates('TWD');
        seen.push([Boolean(q.data), toTWD(1, 'USD')]);
        return q;
    }, { wrapper });

    await waitFor(() => expect(seen.some(([has]) => has)).toBe(true));
    for (const [has, usd] of seen) {
        if (has) expect(usd).toBeCloseTo(32.97);
    }
});
