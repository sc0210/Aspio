import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { AuthSyncProvider } from '@/components/providers/AuthSyncProvider';

type Auth = { status: 'loading' | 'authenticated' | 'unauthenticated'; isAuthenticated: boolean; user: { id: string } | null };
let auth: Auth;
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => auth }));

const LOADING: Auth = { status: 'loading', isAuthenticated: false, user: null };
const SIGNED_OUT: Auth = { status: 'unauthenticated', isAuthenticated: false, user: null };
const signedIn = (id: string): Auth => ({ status: 'authenticated', isAuthenticated: true, user: { id } });

/** Like PremiumGate: a query that starts the moment the session says signed in. */
function Profile() {
  const { data } = useQuery({ queryKey: ['profile'], queryFn: async () => 'premium', enabled: auth.isAuthenticated });
  return <p>{data ?? 'waiting'}</p>;
}

function setup(start: Auth) {
  auth = start;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const clear = jest.spyOn(client, 'clear');
  const tree = () => <QueryClientProvider client={client}><AuthSyncProvider><Profile /></AuthSyncProvider></QueryClientProvider>;
  const view = render(tree());
  const to = (next: Auth) => { auth = next; view.rerender(tree()); };
  return { clear, to };
}

describe('AuthSyncProvider', () => {
  it('lets a query started as the session resolves on page load settle', async () => {
    const { clear, to } = setup(LOADING);
    to(signedIn('u1'));
    // Clearing here cancelled the query under the child's feet: it stayed "waiting".
    expect(await screen.findByText('premium')).toBeInTheDocument();
    expect(clear).not.toHaveBeenCalled();
  });

  it('still clears the cache on a real sign-in, sign-out and change of user', () => {
    const { clear, to } = setup(LOADING);
    to(SIGNED_OUT);
    expect(clear).not.toHaveBeenCalled();
    to(signedIn('u1'));
    expect(clear).toHaveBeenCalledTimes(1);
    to(signedIn('u2'));
    expect(clear).toHaveBeenCalledTimes(2);
    to(SIGNED_OUT);
    expect(clear).toHaveBeenCalledTimes(3);
  });
});
