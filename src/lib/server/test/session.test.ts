import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { getRequestSession } from '#lib/server/session.js'
import { handle } from '../../../hooks.server.js'
import { load as loadCanvas } from '../../../routes/canvas/[canvasId]/+page.server.js'

vi.mock('$app/env/private', () => ({
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SECRET_KEY: 'test-key',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'test-only',
  WORKFLOW_ENABLED: ''
}))

function sessionRequest(tokens = ['access', 'refresh']) {
  const cookie = `sb-test-auth-token=${encodeURIComponent(JSON.stringify(tokens))}`
  return new Request('https://example.com/login', { headers: { cookie } })
}

function mockAuthFetch() {
  // Reject unexpected refreshes immediately so the SDK cannot retry for 30s.
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () =>
      Response.json({ message: 'Invalid refresh token' }, { status: 400 })
    )
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('getRequestSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([526, 429, 'offline'] as const)(
    'does not refresh when user verification fails with %s',
    async (failure) => {
      const fetch = mockAuthFetch()
      if (failure === 'offline') {
        fetch.mockRejectedValueOnce(new TypeError('Load failed'))
      } else {
        fetch.mockResolvedValueOnce(
          failure === 526
            ? new Response('<html>Invalid SSL certificate</html>', {
                status: failure
              })
            : Response.json({ message: 'Rate limited' }, { status: failure })
        )
      }

      expect(await getRequestSession(sessionRequest())).toBe('unavailable')
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith(
        'https://test.supabase.co/auth/v1/user',
        expect.objectContaining({ method: 'GET' })
      )
    }
  )

  it('keeps an unverified account from being replaced with a guest session', async () => {
    const fetch = mockAuthFetch().mockResolvedValueOnce(
      new Response('Invalid SSL certificate', { status: 526 })
    )
    const event = {
      request: sessionRequest(),
      locals: {},
      params: { canvasId: 'public-canvas' },
      cookies: { set: vi.fn() },
      depends: vi.fn()
    }
    await expect(
      handle({
        event: event as unknown as Parameters<typeof handle>[0]['event'],
        resolve: async () => {
          await loadCanvas(event as unknown as Parameters<typeof loadCanvas>[0])
          return new Response()
        }
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(event.cookies.set).not.toHaveBeenCalled()
  })

  it('uses the verified user without refreshing a valid session', async () => {
    const fetch = mockAuthFetch().mockResolvedValueOnce(
      Response.json({ id: 'user' })
    )

    expect(await getRequestSession(sessionRequest())).toMatchObject({
      user: { id: 'user' }
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([400, 401, 403])(
    'refreshes an invalid access token rejected with %i',
    async (status) => {
      const fetch = mockAuthFetch()
        .mockResolvedValueOnce(
          Response.json({ error_code: 'bad_jwt' }, { status })
        )
        .mockResolvedValueOnce(
          Response.json({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
            user: { id: 'user' }
          })
        )

      expect(await getRequestSession(sessionRequest())).toMatchObject({
        user: { id: 'user' },
        refreshedTokens: {
          accessToken: 'new-access',
          refreshToken: 'new-refresh'
        }
      })
      expect(fetch).toHaveBeenCalledTimes(2)
    }
  )

  it('does not attempt to refresh without a refresh token', async () => {
    const fetch = mockAuthFetch().mockResolvedValueOnce(
      Response.json({}, { status: 401 })
    )
    expect(await getRequestSession(sessionRequest(['access']))).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('returns no session when the refresh token is rejected', async () => {
    const fetch = mockAuthFetch().mockResolvedValueOnce(
      Response.json({}, { status: 401 })
    )
    expect(await getRequestSession(sessionRequest())).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
