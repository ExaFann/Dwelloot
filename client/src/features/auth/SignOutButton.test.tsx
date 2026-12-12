// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Provider } from 'react-redux'
import { makeStore } from '../../app/store'
import { signedIn } from './authSlice'
import { SignOutButton } from './SignOutButton'

/**
 * Signing out has a server half: the refresh token must stop working there, not only be deleted
 * here. The gate's redirect and the cache reset are covered in `AuthGate.test.tsx`.
 */

const USER = { id: 7, name: 'Alex' }

function renderButton(session: { token: string; refreshToken?: string }) {
  const store = makeStore()
  store.dispatch(signedIn({ ...session, user: USER }))
  render(
    <Provider store={store}>
      <SignOutButton />
    </Provider>,
  )
  return store
}

const signOut = () => userEvent.setup().click(screen.getByRole('button', { name: /sign out/i }))

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('signing out', () => {
  it('tells the server which session to end', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
    vi.stubGlobal('fetch', fetchSpy)
    renderButton({ token: 'jwt.abc', refreshToken: 'refresh-1' })

    await signOut()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/api\/auth\/logout$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ refreshToken: 'refresh-1' })
    // So the request survives the tab closing straight after the click.
    expect(init.keepalive).toBe(true)
  })

  it('clears the session here without waiting for the server', async () => {
    // A server that never answers: an asleep API must not hold the user on the screen.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    )
    const store = renderButton({ token: 'jwt.abc', refreshToken: 'refresh-1' })

    await signOut()

    expect(store.getState().auth).toEqual({ token: null, refreshToken: null, user: null })
    expect(localStorage.getItem('dwelloot.session')).toBeNull()
  })

  it('still signs out when the server cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )
    const store = renderButton({ token: 'jwt.abc', refreshToken: 'refresh-1' })

    await signOut()

    expect(store.getState().auth.token).toBeNull()
  })

  /** A session saved before refresh tokens existed. There is nothing for the server to end. */
  it('makes no request when the session has no refresh token', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const store = renderButton({ token: 'jwt.abc' })

    await signOut()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(store.getState().auth.token).toBeNull()
  })
})
