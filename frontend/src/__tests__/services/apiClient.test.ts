import { ApiClient, ApiError } from '@/lib/api-client';
import { getSession } from 'next-auth/react';

// Mock fetch globally
const mockFetch = jest.fn();
global.fetch = mockFetch;

const mockGetSession = getSession as jest.Mock;

/** A fetch Response shaped the way api-client actually reads it. */
function makeJsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: jest.fn().mockResolvedValue({ success: true, data: body }),
    text: jest.fn().mockResolvedValue(''),
  };
}

describe('ApiClient', () => {
  let apiClient: ApiClient;

  beforeEach(() => {
    // Reset fetch mock
    mockFetch.mockReset();

    // Reset the session too. Only the "session token caching" describe used to
    // reset this, so once it ran, its last mocked session (near-expiry-tok) stayed
    // resolved for every later test — they saw that Authorization header instead of
    // the token they set. Default to no session so the internal token is used.
    mockGetSession.mockReset();
    mockGetSession.mockResolvedValue(null);

    // Create new instance for each test
    apiClient = new ApiClient();
    
    // Set default successful response.
    //
    // `headers.get` and `text` are both required, not optional niceties: the
    // client branches on the content-type header, and without one reporting JSON
    // it falls into the non-JSON path and calls response.text() — surfacing as
    // "response.text is not a function" rather than anything about the header.
    mockFetch.mockResolvedValue(makeJsonResponse({ test: 'data' }));
  });

  describe('initialization', () => {
    // get() is async and awaits the session before it ever calls fetch, so these
    // must await the request. Asserting synchronously reports "Number of calls: 0",
    // which reads as a routing bug rather than a missing await.
    it('should initialize with default base URL when no env var is set', async () => {
      // next/jest loads frontend/.env, which sets this on a dev machine, so unset
      // it here rather than relying on the environment being clean (CI has no .env).
      const saved = process.env.NEXT_PUBLIC_API_URL;
      delete process.env.NEXT_PUBLIC_API_URL;
      try {
        await new ApiClient().get('/test');

        // Same-origin by default, so one prebuilt image works on any domain.
        expect(mockFetch).toHaveBeenCalledWith('/api/v1/test', expect.any(Object));
      } finally {
        if (saved !== undefined) process.env.NEXT_PUBLIC_API_URL = saved;
      }
    });

    it('should use environment variable for base URL', async () => {
      process.env.NEXT_PUBLIC_API_URL = 'https://api.example.com/v1';

      const customClient = new ApiClient();
      await customClient.get('/test');

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.example.com/v1/test',
        expect.any(Object)
      );

      delete process.env.NEXT_PUBLIC_API_URL;
    });
  });

  describe('session token caching', () => {
    beforeEach(() => mockGetSession.mockReset());

    it('calls getSession only once across multiple requests when token is fresh', async () => {
      mockGetSession.mockResolvedValue({ accessToken: 'fresh-token', accessTokenExpiresIn: 3600_000 });
      mockFetch.mockResolvedValue(makeJsonResponse({ ok: true }));

      await apiClient.get('/a');
      await apiClient.get('/b');
      await apiClient.get('/c');

      expect(mockGetSession).toHaveBeenCalledTimes(1);
    });

    it('uses session token over internal accessToken', async () => {
      mockGetSession.mockResolvedValue({ accessToken: 'session-tok', accessTokenExpiresIn: 3600_000 });
      apiClient.setAccessToken('internal-tok');
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      await apiClient.get('/test');

      const authHeader = mockFetch.mock.calls[0][1].headers['Authorization'];
      expect(authHeader).toBe('Bearer session-tok');
    });

    it('falls back to internal token when getSession returns null', async () => {
      mockGetSession.mockResolvedValue(null);
      apiClient.setAccessToken('fallback-tok');
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      await apiClient.get('/test');

      const authHeader = mockFetch.mock.calls[0][1].headers['Authorization'];
      expect(authHeader).toBe('Bearer fallback-tok');
    });

    it('invalidates session cache when clearAccessToken is called', async () => {
      mockGetSession.mockResolvedValue({ accessToken: 'tok', accessTokenExpiresIn: 3600_000 });
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      await apiClient.get('/a');
      apiClient.clearAccessToken();
      await apiClient.get('/b');

      // getSession must be called again after cache clear
      expect(mockGetSession).toHaveBeenCalledTimes(2);
    });

    it('re-fetches session once NextAuth is due to refresh the token', async () => {
      // auth.ts reports the lifetime with its refresh margin already taken off,
      // so a spent lifetime means a new token is waiting.
      mockGetSession.mockResolvedValue({ accessToken: 'near-expiry-tok', accessTokenExpiresIn: 0 });
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      await apiClient.get('/a');
      await apiClient.get('/b');

      expect(mockGetSession).toHaveBeenCalledTimes(2);
    });

    it('resends a rejected request once with the token NextAuth hands back', async () => {
      // The backend can refuse a token before the cache lets go of it. React
      // Query never retries a 4xx, so the request itself has to recover.
      mockGetSession
        .mockResolvedValueOnce({ accessToken: 'dead-tok', accessTokenExpiresIn: 3600_000 })
        .mockResolvedValueOnce({ accessToken: 'new-tok', accessTokenExpiresIn: 3600_000 });
      mockFetch
        .mockResolvedValueOnce({ ...makeJsonResponse({}), ok: false, status: 401 })
        .mockResolvedValueOnce(makeJsonResponse({ ok: 1 }));
      apiClient.setAccessToken('internal-tok');

      await expect(apiClient.get('/a')).resolves.toBeDefined();

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[1][1].headers['Authorization']).toBe('Bearer new-tok');
    });

    it('resends every request of a burst the backend refused, not just the first', async () => {
      mockGetSession
        .mockResolvedValueOnce({ accessToken: 'dead-tok', accessTokenExpiresIn: 3600_000 })
        .mockResolvedValue({ accessToken: 'new-tok', accessTokenExpiresIn: 3600_000 });
      mockFetch.mockImplementation((_url: string, init: { headers: Record<string, string> }) =>
        Promise.resolve(init.headers['Authorization'] === 'Bearer dead-tok'
          ? { ...makeJsonResponse({}), ok: false, status: 401 }
          : makeJsonResponse({})));
      apiClient.setAccessToken('internal-tok');

      await expect(Promise.all([apiClient.get('/a'), apiClient.get('/b'), apiClient.get('/c')])).resolves.toHaveLength(3);
      expect(mockGetSession).toHaveBeenCalledTimes(2);
    });

    it('does not resend when NextAuth returns the token that was just refused', async () => {
      mockGetSession.mockResolvedValue({ accessToken: 'dead-tok', accessTokenExpiresIn: 3600_000 });
      mockFetch.mockResolvedValue({ ...makeJsonResponse({}), ok: false, status: 401 });
      apiClient.setAccessToken('internal-tok');

      await expect(apiClient.get('/a')).rejects.toThrow();

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('shares one getSession call across concurrent requests', async () => {
      // A page's queries all fire at once on a cold cache; each used to make its
      // own /api/auth/session round-trip before the first data request went out.
      mockGetSession.mockResolvedValue({ accessToken: 'tok', accessTokenExpiresIn: 3600_000 });
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      await Promise.all([apiClient.get('/a'), apiClient.get('/b'), apiClient.get('/c')]);

      expect(mockGetSession).toHaveBeenCalledTimes(1);
      for (const call of mockFetch.mock.calls) {
        expect(call[1].headers['Authorization']).toBe('Bearer tok');
      }
    });

    it('does not cache a token whose lookup resolved after clearAccessToken', async () => {
      let resolveSession: (s: unknown) => void = () => {};
      mockGetSession.mockReturnValueOnce(new Promise((r) => { resolveSession = r; }));
      mockGetSession.mockResolvedValue(null);
      mockFetch.mockResolvedValue(makeJsonResponse({}));

      const inFlight = apiClient.get('/a');
      apiClient.clearAccessToken(); // signed out while the lookup was pending
      resolveSession({ accessToken: 'old-tok', accessTokenExpiresIn: 3600_000 });
      await inFlight;
      await apiClient.get('/b');

      expect(mockGetSession).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[1][1].headers['Authorization']).toBeUndefined();
    });
  });

  describe('setAccessToken', () => {
    it('should set access token for authenticated requests', async () => {
      const token = 'test-access-token';
      apiClient.setAccessToken(token);
      
      await apiClient.get('/test');
      
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            'Authorization': `Bearer ${token}`
          })
        })
      );
    });

    it('should clear access token', async () => {
      apiClient.setAccessToken('test-token');
      apiClient.clearAccessToken();
      
      await apiClient.get('/test');
      
      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers.Authorization).toBeUndefined();
    });
  });

  describe('HTTP methods', () => {
    describe('GET requests', () => {
      it('should make GET request with correct parameters', async () => {
        await apiClient.get('/users');
        
        expect(mockFetch).toHaveBeenCalledWith(
          '/api/v1/users',
          expect.objectContaining({
            method: 'GET',
            headers: expect.objectContaining({
              'Content-Type': 'application/json'
            })
          })        );
      });

      it('should return parsed response data', async () => {
        const mockData = { users: [{ id: 1, name: 'Test' }] };
        mockFetch.mockResolvedValue({
          headers: { get: () => 'application/json' },
          ok: true,
          json: jest.fn().mockResolvedValue({
            success: true,
            data: mockData
          }),
          text: jest.fn().mockResolvedValue(''),
        });

        const response = await apiClient.get('/users');
        
        expect(response.data).toEqual(mockData);
        expect(response.success).toBe(true);
      });
    });

    describe('POST requests', () => {
      it('should make POST request with data', async () => {
        const postData = { name: 'New User', email: 'test@example.com' };
        
        await apiClient.post('/users', postData);
        
        expect(mockFetch).toHaveBeenCalledWith(
          '/api/v1/users',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'Content-Type': 'application/json'
            }),
            body: JSON.stringify(postData)
          })        );
      });

      it('should make POST request without data', async () => {
        await apiClient.post('/users/logout');
        
        expect(mockFetch).toHaveBeenCalledWith(
          '/api/v1/users/logout',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'Content-Type': 'application/json'
            }),
            body: undefined
          })        );
      });
    });

    describe('PUT requests', () => {
      it('should make PUT request with data', async () => {
        const updateData = { name: 'Updated User' };
        
        await apiClient.put('/users/1', updateData);
        
        expect(mockFetch).toHaveBeenCalledWith(
          '/api/v1/users/1',
          expect.objectContaining({
            method: 'PUT',
            headers: expect.objectContaining({
              'Content-Type': 'application/json'
            }),
            body: JSON.stringify(updateData)
          })        );
      });
    });

    describe('DELETE requests', () => {
      it('should make DELETE request', async () => {
        await apiClient.delete('/users/1');
        
        expect(mockFetch).toHaveBeenCalledWith(
          '/api/v1/users/1',
          expect.objectContaining({
            method: 'DELETE',
            headers: expect.objectContaining({
              'Content-Type': 'application/json'
            })
          })        );
      });
    });
  });

  describe('error handling', () => {
    it('should throw error for non-ok response', async () => {
      mockFetch.mockResolvedValue({
        headers: { get: () => 'application/json' },
        ok: false,
        status: 400,
        json: jest.fn().mockResolvedValue({
          success: false,
          message: 'Bad Request'
        }),
        text: jest.fn().mockResolvedValue(''),
      });

      await expect(apiClient.get('/test')).rejects.toThrow('Bad Request');
    });

    it('should throw error with status when no message provided', async () => {
      mockFetch.mockResolvedValue({
        headers: { get: () => 'application/json' },
        ok: false,
        status: 500,
        json: jest.fn().mockResolvedValue({
          success: false
        }),
        text: jest.fn().mockResolvedValue(''),
      });

      await expect(apiClient.get('/test')).rejects.toThrow('HTTP error! status: 500');
    });

    it('rejects with an ApiError carrying the status, so a caller can tell a 429 apart', async () => {
      mockFetch.mockResolvedValue({
        headers: { get: () => 'application/json' },
        ok: false,
        status: 429,
        json: jest.fn().mockResolvedValue({ success: false, message: 'You already reminded them today' }),
        text: jest.fn().mockResolvedValue(''),
      });
      const err = await apiClient.remindPartner('conn-1').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toBeInstanceOf(Error); // handlers reading .message keep working
      expect((err as ApiError).status).toBe(429);
      expect((err as ApiError).message).toBe('You already reminded them today');
    });

    it('should handle network errors', async () => {
      mockFetch.mockRejectedValue(new Error('Network error'));

      await expect(apiClient.get('/test')).rejects.toThrow('Network error');
    });

    it('should handle JSON parsing errors', async () => {
      mockFetch.mockResolvedValue({
        headers: { get: () => 'application/json' },
        ok: true,
        json: jest.fn().mockRejectedValue(new Error('Invalid JSON')),
        text: jest.fn().mockResolvedValue(''),
      });

      // The client deliberately degrades rather than throwing: an unparseable
      // body becomes an empty ApiResponse carrying the HTTP outcome.
      const response = await apiClient.get('/test');
      expect(response.success).toBe(true);
    });
  });
});