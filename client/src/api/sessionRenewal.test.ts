// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeStore } from '../app/store'
import { authApi } from '../features/auth/authApi'
import { signedIn } from '../features/auth/authSlice'
import { readSession, writeSession } from '../features/auth/authStorage'

/**
 * What happens when the 15-minute access token expires: `baseApi` trades the refresh token for a new
 * pair and sends the request again, and signs the user out only when the server refuses that trade.
 *
 * The stub is a tiny server with one rule: a request is accepted only with the access token it
 * currently considers valid.
 */

const USER = { id: 7, name: 'Alex' }
const ME = { id: 7, name: 'Alex', householdId: 10 }

type Refresh =
  | { status: 200; body: { token: string; refreshToken: string } }
  | { status: 400 | 401 | 500 | 503; body: { error: string } }
  | 'network-error'

function stubServer({
  validToken,
  refresh,
  onRefresh,
  hold,
}: {
  /** The access token the API accepts. Anything else gets a 401. */
  validToken: string
  refresh: Refresh
  /** Runs when the refresh request arrives, before it is answered. */
  onRefresh?: () => void
  /** Return a promise to keep an API request in flight until that promise settles. */
  hold?: (call: { path: string; authorization: string | null }) => Promise<void> | undefined
}) {
  const calls: { path: string; authorization: string | null; body: unknown }[] = []

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      const path = new URL(input.url).pathname
      const authorization = input.headers.get('Authorization')
      const body = input.method === 'POST' ? await input.clone().json() : null
      calls.push({ path, authorization, body })

      if (path === '/api/auth/refresh') {
        onRefresh?.()
        if (refresh === 'network-error') throw new TypeError('Failed to fetch')
        return json(refresh.status, refresh.body)
      }

      await hold?.({ path, authorization })

      return authorization === `Bearer ${validToken}`
        ? json(200, ME)
        : json(401, { error: 'Authentication is required.' })
    }),
  )

  return {
    calls,
    to: (path: string) => calls.filter((call) => call.path === path),
  }
}

const NEW_PAIR = { status: 200, body: { token: 'jwt.new', refreshToken: 'refresh-2' } } as const
const REFUSED = { status: 401, body: { error: 'Your session has ended. Log in again.' } } as const

function signedInStore() {
  const store = makeStore()
  store.dispatch(signedIn({ token: 'jwt.expired', refreshToken: 'refresh-1', user: USER }))
  return store
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an expired access token', () => {
  it('is renewed, and the request is sent again with the new token', async () => {
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    // The caller never sees the 401.
    expect(result.data).toEqual(ME)
    expect(server.calls.map((call) => call.path)).toEqual([
      '/api/auth/me',
      '/api/auth/refresh',
      '/api/auth/me',
    ])
    expect(server.to('/api/auth/me')[1].authorization).toBe('Bearer jwt.new')
  })

  it('sends the refresh token in the body and no Authorization header', async () => {
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()

    await store.dispatch(authApi.endpoints.me.initiate())

    const [refresh] = server.to('/api/auth/refresh')
    expect(refresh.body).toEqual({ refreshToken: 'refresh-1' })
    // The expired JWT is not a credential for this call, so it is not sent.
    expect(refresh.authorization).toBeNull()
  })

  it('stores the new pair in state and in storage, and keeps the user', async () => {
    stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()

    await store.dispatch(authApi.endpoints.me.initiate())

    expect(store.getState().auth).toEqual({
      token: 'jwt.new',
      refreshToken: 'refresh-2',
      user: USER,
    })
    expect(JSON.parse(localStorage.getItem('dwelloot.session')!)).toEqual({
      token: 'jwt.new',
      refreshToken: 'refresh-2',
      user: USER,
    })
  })

  /**
   * A dashboard polls several queries and their tokens expire in the same second. A refresh token
   * works once, so three refresh calls would mean two of them present a used token.
   */
  it('is renewed once when several requests fail together', async () => {
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()

    const results = await Promise.all([
      store.dispatch(authApi.endpoints.me.initiate(undefined, { forceRefetch: true })),
      store.dispatch(authApi.endpoints.setAvatar.initiate({ avatarKey: 'star' })),
      store.dispatch(authApi.endpoints.setAvatar.initiate({ avatarKey: 'cactus' })),
    ])

    expect(server.to('/api/auth/refresh')).toHaveLength(1)
    expect(results.every((result) => !('error' in result) || result.error === undefined)).toBe(true)
    expect(store.getState().auth.token).toBe('jwt.new')
  })

  /**
   * One slow request. It left with the old token, another request renewed the session while it was
   * in flight, and only then does its 401 arrive. The session is already renewed, so the request
   * only needs sending again. Giving up would show the caller a 401 the user did nothing to cause,
   * and renewing a second time would spend a refresh token for nothing.
   */
  it('resends a slow request whose 401 arrives after the renewal, without renewing again', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const server = stubServer({
      validToken: 'jwt.new',
      refresh: NEW_PAIR,
      hold: ({ path, authorization }) =>
        path === '/api/auth/me/avatar' && authorization === 'Bearer jwt.expired' ? held : undefined,
    })
    const store = signedInStore()

    const slow = store.dispatch(authApi.endpoints.setAvatar.initiate({ avatarKey: 'star' }))
    await store.dispatch(authApi.endpoints.me.initiate())
    // The renewal is over and the slow request has still not been answered.
    expect(store.getState().auth.token).toBe('jwt.new')
    expect(server.to('/api/auth/me/avatar')).toHaveLength(1)

    release()
    const result = await slow

    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/me/avatar').map((call) => call.authorization)).toEqual([
      'Bearer jwt.expired',
      'Bearer jwt.new',
    ])
    expect(server.to('/api/auth/refresh')).toHaveLength(1)
  })

  /**
   * Renewing is the same person carrying on. `sessionCacheReset` empties the cache when the
   * identity changes; doing that here would blank every screen four times an hour.
   */
  it('does not empty the query cache', async () => {
    // The token is still good: load `me` and keep it subscribed, as a mounted screen would.
    stubServer({ validToken: 'jwt.expired', refresh: NEW_PAIR })
    const store = signedInStore()
    const subscription = store.dispatch(authApi.endpoints.me.initiate())
    await subscription
    expect(authApi.endpoints.me.select()(store.getState()).data).toEqual(ME)

    // Now the token dies, and a different request renews the session.
    vi.unstubAllGlobals()
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    await store.dispatch(authApi.endpoints.setAvatar.initiate({ avatarKey: 'star' }))

    expect(store.getState().auth.token).toBe('jwt.new')
    expect(server.to('/api/auth/refresh')).toHaveLength(1)
    // Still there. A cache reset would have left this entry empty until its refetch landed.
    expect(authApi.endpoints.me.select()(store.getState()).data).toEqual(ME)

    subscription.unsubscribe()
  })
})

describe('a refresh the server refuses', () => {
  it.each([401, 400] as const)('signs the user out on %i', async (status) => {
    const server = stubServer({
      validToken: 'jwt.new',
      refresh: { status, body: { error: 'Your session has ended. Log in again.' } },
    })
    const store = signedInStore()

    await store.dispatch(authApi.endpoints.me.initiate())

    expect(store.getState().auth).toEqual({ token: null, refreshToken: null, user: null })
    expect(localStorage.getItem('dwelloot.session')).toBeNull()
    // Not retried: there is no new token to retry with.
    expect(server.to('/api/auth/me')).toHaveLength(1)
  })

  /**
   * The server accepted the refresh and then refused the token it had just issued. Renewing again
   * would loop for as long as the tab is open.
   */
  it('signs the user out, without a second renewal, when the new token is refused too', async () => {
    const server = stubServer({ validToken: 'jwt.something-else', refresh: NEW_PAIR })
    const store = signedInStore()

    await store.dispatch(authApi.endpoints.me.initiate())

    expect(server.to('/api/auth/refresh')).toHaveLength(1)
    expect(server.to('/api/auth/me')).toHaveLength(2)
    expect(store.getState().auth.token).toBeNull()
  })
})

describe('a session with no refresh token', () => {
  /**
   * A session saved before refresh tokens existed. There is nothing to trade, so the server is not
   * asked. The stub would hand out a new pair to anyone who asked, so a renewal that went ahead
   * without a token would show up here as a user who is still signed in.
   */
  it('is signed out without asking the server', async () => {
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = makeStore()
    store.dispatch(signedIn({ token: 'jwt.expired', user: USER }))

    await store.dispatch(authApi.endpoints.me.initiate())

    expect(server.to('/api/auth/refresh')).toHaveLength(0)
    expect(store.getState().auth).toEqual({ token: null, refreshToken: null, user: null })
    expect(localStorage.getItem('dwelloot.session')).toBeNull()
  })
})

describe('when storage cannot be read', () => {
  /**
   * Safari private browsing and "block site data" make `localStorage` throw. Redux still holds the
   * pair from this page load, so the renewal has to fall back to that copy. Reading the refresh
   * token from storage only would sign these users out every 15 minutes.
   */
  it('renews with the refresh token held in memory', async () => {
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError')
    })

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/refresh')[0].body).toEqual({ refreshToken: 'refresh-1' })
    expect(store.getState().auth).toEqual({
      token: 'jwt.new',
      refreshToken: 'refresh-2',
      user: USER,
    })
  })
})

describe('a refresh that could not be asked', () => {
  /**
   * Offline, the API asleep, a 500. None of these says anything about the session, so signing out
   * here would throw away a good session because of a bad connection.
   */
  it.each([
    ['a network error', 'network-error'],
    ['a 500', { status: 500, body: { error: 'Something went wrong.' } }],
    ['a 503', { status: 503, body: { error: 'Unavailable.' } }],
  ] as [string, Refresh][])('keeps the session on %s', async (_name, refresh) => {
    const server = stubServer({ validToken: 'jwt.new', refresh })
    const store = signedInStore()

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(store.getState().auth).toEqual({
      token: 'jwt.expired',
      refreshToken: 'refresh-1',
      user: USER,
    })
    expect(localStorage.getItem('dwelloot.session')).not.toBeNull()
    // The original failure is what the caller gets, and nothing is retried with the dead token.
    expect(result.error).toMatchObject({ status: 401 })
    expect(server.to('/api/auth/me')).toHaveLength(1)
  })

  it('tries again on the next request', async () => {
    stubServer({ validToken: 'jwt.new', refresh: 'network-error' })
    const store = signedInStore()
    await store.dispatch(authApi.endpoints.me.initiate())

    vi.unstubAllGlobals()
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const result = await store.dispatch(
      authApi.endpoints.me.initiate(undefined, { forceRefetch: true }),
    )

    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/refresh')).toHaveLength(1)
  })
})

describe('two tabs of one browser', () => {
  /**
   * Redux is per tab; `localStorage` is shared. The other tab renewed first, so this tab's refresh
   * token is already used. Sending it would be refused, and after the grace period the server would
   * end every session. The new pair is in storage, so it is taken from there instead.
   */
  it('adopts tokens the other tab already fetched, without asking the server', async () => {
    const server = stubServer({ validToken: 'jwt.from-other-tab', refresh: REFUSED })
    const store = signedInStore()
    writeSession({ token: 'jwt.from-other-tab', refreshToken: 'refresh-other', user: USER })

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/refresh')).toHaveLength(0)
    expect(store.getState().auth).toEqual({
      token: 'jwt.from-other-tab',
      refreshToken: 'refresh-other',
      user: USER,
    })
  })

  /**
   * The same race, lost by a hair: both tabs sent the same refresh token and this one came second.
   * The server refuses it — and by then the winner's pair is in storage.
   */
  it('adopts the other tab’s tokens when its own refresh is refused', async () => {
    const server = stubServer({
      validToken: 'jwt.from-other-tab',
      refresh: REFUSED,
      onRefresh: () =>
        writeSession({ token: 'jwt.from-other-tab', refreshToken: 'refresh-other', user: USER }),
    })
    const store = signedInStore()

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/refresh')).toHaveLength(1)
    expect(store.getState().auth.token).toBe('jwt.from-other-tab')
    expect(store.getState().auth.user).toEqual(USER)
  })

  it('uses the refresh token in storage when it differs from the one in memory', async () => {
    // Same access token, newer refresh token: storage is what the tabs share, so it wins.
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()
    writeSession({ token: 'jwt.expired', refreshToken: 'refresh-from-storage', user: USER })

    await store.dispatch(authApi.endpoints.me.initiate())

    expect(server.to('/api/auth/refresh')[0].body).toEqual({ refreshToken: 'refresh-from-storage' })
  })
})

describe('another person signed in from a second tab', () => {
  /**
   * `localStorage` now holds Sam's session, and this tab still shows Alex's screens. Taking tokens
   * from storage here would run Alex's tab on Sam's account, with Alex's name in state and Alex's
   * data in the cache. The stored session is not this tab's to use, so this tab is signed out.
   */
  const SAM = { id: 8, name: 'Sam' }
  const SAMS_SESSION = { token: 'jwt.sam', refreshToken: 'refresh-sam', user: SAM }

  it('does not take the other person’s tokens, and signs this tab out', async () => {
    const server = stubServer({ validToken: 'jwt.sam', refresh: NEW_PAIR })
    const store = signedInStore()
    writeSession(SAMS_SESSION)

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(result.data).toBeUndefined()
    expect(store.getState().auth).toEqual({ token: null, refreshToken: null, user: null })
    // Neither Sam's access token nor Sam's refresh token left this tab.
    expect(server.calls.map((call) => call.authorization)).not.toContain('Bearer jwt.sam')
    expect(server.to('/api/auth/refresh')).toHaveLength(0)
    // Sam's tab reads this on its next reload.
    expect(readSession()).toEqual(SAMS_SESSION)
  })

  it('does not take them when they arrive while its own refresh is being refused', async () => {
    const server = stubServer({
      validToken: 'jwt.sam',
      refresh: REFUSED,
      onRefresh: () => writeSession(SAMS_SESSION),
    })
    const store = signedInStore()

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(result.data).toBeUndefined()
    expect(store.getState().auth).toEqual({ token: null, refreshToken: null, user: null })
    expect(server.calls.map((call) => call.authorization)).not.toContain('Bearer jwt.sam')
    expect(server.to('/api/auth/refresh')[0].body).toEqual({ refreshToken: 'refresh-1' })
  })
})

describe('when the browser has the Web Locks API', () => {
  it('renews inside a lock, so a second tab waits its turn', async () => {
    const request = vi.fn((_name: string, work: () => Promise<unknown>) => work())
    vi.stubGlobal('navigator', { ...navigator, locks: { request } })
    const server = stubServer({ validToken: 'jwt.new', refresh: NEW_PAIR })
    const store = signedInStore()

    const result = await store.dispatch(authApi.endpoints.me.initiate())

    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toBe('dwelloot.session-renewal')
    expect(result.data).toEqual(ME)
    expect(server.to('/api/auth/refresh')).toHaveLength(1)
  })
})

describe('credentials, not sessions', () => {
  /** A wrong password is a 401 too. It must not spend the refresh token of whoever is signed in. */
  it('does not try to renew when a login is rejected', async () => {
    const server = stubServer({ validToken: 'never', refresh: NEW_PAIR })
    const store = signedInStore()

    await store
      .dispatch(authApi.endpoints.login.initiate({ email: 'a@b.c', password: 'wrong' }))
      .catch(() => undefined)

    expect(server.to('/api/auth/refresh')).toHaveLength(0)
    expect(store.getState().auth.token).toBe('jwt.expired')
  })
})
