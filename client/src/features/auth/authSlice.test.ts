// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authReducer, initialAuthState, sessionRenewed, signedIn, signedOut } from './authSlice'
import { readSession, writeSession } from './authStorage'

const USER = { id: 7, name: 'Alex' }

beforeEach(() => {
  localStorage.clear()
})

describe('signedIn', () => {
  it('puts the token and user in state', () => {
    const next = authReducer(initialAuthState, signedIn({ token: 'jwt.abc', user: USER }))
    expect(next).toEqual({ token: 'jwt.abc', refreshToken: null, user: USER })
  })

  it('keeps the refresh token beside the access token, in state and in storage', () => {
    const next = authReducer(
      initialAuthState,
      signedIn({ token: 'jwt.abc', refreshToken: 'refresh-1', user: USER }),
    )

    expect(next).toEqual({ token: 'jwt.abc', refreshToken: 'refresh-1', user: USER })
    expect(readSession()).toEqual({ token: 'jwt.abc', refreshToken: 'refresh-1', user: USER })
  })

  it('persists, so a refresh keeps the session', () => {
    authReducer(initialAuthState, signedIn({ token: 'jwt.abc', user: USER }))
    // Through storage, not through state — the whole point of the reducer's side effect.
    expect(readSession()).toEqual({ token: 'jwt.abc', user: USER })
  })
})

describe('signedOut', () => {
  const signedInState = { token: 'jwt.abc', refreshToken: null, user: USER }

  it('drops the refresh token as well', () => {
    const withRefresh = { token: 'jwt.abc', refreshToken: 'refresh-1', user: USER }
    expect(authReducer(withRefresh, signedOut()).refreshToken).toBeNull()
  })

  it('empties state', () => {
    expect(authReducer(signedInState, signedOut())).toEqual({
      token: null,
      refreshToken: null,
      user: null,
    })
  })

  it('empties storage too', () => {
    authReducer(initialAuthState, signedIn({ token: 'jwt.abc', user: USER }))
    expect(readSession()).not.toBeNull()

    authReducer(signedInState, signedOut())
    // Both directions: asserting only the "after" would pass against a reducer that never wrote.
    expect(readSession()).toBeNull()
  })

  it('leaves a session that another person stored from a second tab', () => {
    // Storage is shared by every tab. Sam signed in from another one, so what is stored is Sam's
    // session, and Alex signing out here must not sign Sam out on the next reload.
    const sams = { token: 'jwt.sam', refreshToken: 'refresh-sam', user: { id: 8, name: 'Sam' } }
    writeSession(sams)

    const next = authReducer(signedInState, signedOut())

    expect(next).toEqual({ token: null, refreshToken: null, user: null })
    expect(readSession()).toEqual(sams)
  })

  it('is safe when already signed out', () => {
    expect(authReducer(initialAuthState, signedOut())).toEqual({
      token: null,
      refreshToken: null,
      user: null,
    })
  })
})

describe('sessionRenewed', () => {
  const before = { token: 'jwt.old', refreshToken: 'refresh-1', user: USER }

  it('swaps both tokens and keeps the user', () => {
    const next = authReducer(
      before,
      sessionRenewed({ token: 'jwt.new', refreshToken: 'refresh-2' }),
    )
    expect(next).toEqual({ token: 'jwt.new', refreshToken: 'refresh-2', user: USER })
  })

  it('persists the new pair, so a reload and the other tabs get it', () => {
    authReducer(before, sessionRenewed({ token: 'jwt.new', refreshToken: 'refresh-2' }))
    expect(readSession()).toEqual({ token: 'jwt.new', refreshToken: 'refresh-2', user: USER })
  })

  /**
   * A renewal that was in flight when the user pressed Sign out. Applying it would sign them back
   * in with nothing on screen to say so.
   */
  it('does nothing once signed out', () => {
    const next = authReducer(
      initialAuthState,
      sessionRenewed({ token: 'jwt.new', refreshToken: 'refresh-2' }),
    )

    expect(next).toEqual(initialAuthState)
    expect(readSession()).toBeNull()
  })
})

/**
 * The slice reads storage once, when the module loads. Each test here loads a fresh copy of the
 * module, which is what a page reload does.
 */
describe('a page reload', () => {
  async function stateAfterReload() {
    vi.resetModules()
    const reloaded = await import('./authSlice')
    return reloaded.authReducer(undefined, { type: 'app/started' })
  }

  /**
   * Losing the refresh token here would go unnoticed until the access token expired, up to 15
   * minutes after the reload, and then sign the user out. Losing the user would make every later
   * renewal be ignored, because `sessionRenewed` does nothing without one.
   */
  it('starts from the stored session, refresh token and user included', async () => {
    writeSession({ token: 'jwt.abc', refreshToken: 'refresh-1', user: USER })

    expect(await stateAfterReload()).toEqual({
      token: 'jwt.abc',
      refreshToken: 'refresh-1',
      user: USER,
    })
  })

  // A session saved before refresh tokens existed. `null`, not `undefined`: the rest of the app
  // compares against `null`.
  it('starts with a null refresh token when the stored session has none', async () => {
    writeSession({ token: 'jwt.abc', user: USER })

    expect(await stateAfterReload()).toEqual({ token: 'jwt.abc', refreshToken: null, user: USER })
  })

  it('starts signed out when nothing is stored', async () => {
    expect(await stateAfterReload()).toEqual({ token: null, refreshToken: null, user: null })
  })
})
