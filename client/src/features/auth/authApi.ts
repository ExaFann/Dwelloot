import { baseApi } from '../../api/baseApi'
import { API_BASE_URL } from '../../api/config'
import { signedIn, type AuthUser } from './authSlice'

/**
 * Auth endpoints. Payload shapes are from `api-design.md` and were confirmed against the running API
 * in task [42].
 */

export type RegisterRequest = { name: string; email: string; password: string }
/** Registration returns **no token** — confirmed. `register` chains into `login` for that reason. */
export type RegisterResponse = { id: number; name: string; email: string }

export type LoginRequest = { email: string; password: string }
/** `refreshToken` renews the session when the 15-minute `token` expires — see `baseApi`. */
export type LoginResponse = { token: string; refreshToken: string; user: AuthUser }

/** `householdId: null` is what routes a user to the pairing screen — [43]/[44] act on it. */
export type MeResponse = {
  id: number
  name: string
  email: string
  householdId: number | null
  lifetimePoints: number
  coins: number
  currentWinStreak: number
  /** Chosen preset avatar, or null for the generated identicon — task [72]. */
  avatarKey: string | null
}

export const authApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    register: build.mutation<RegisterResponse, RegisterRequest>({
      query: (body) => ({ url: '/api/auth/register', method: 'POST', body }),
    }),

    login: build.mutation<LoginResponse, LoginRequest>({
      query: (body) => ({ url: '/api/auth/login', method: 'POST', body }),
      /**
       * The `catch` is not error handling — it is the reason `npm test` exits 0.
       *
       * `queryFulfilled` rejects on a failed login, and this lifecycle function's own promise is
       * one nobody can reach: `LoginPage` awaits the promise returned by `login()`, and the tests
       * await the one returned by `dispatch(...)`. Neither of those is this one. So a rejection
       * here became an **unhandled rejection** — eight of them across the login-failure tests,
       * enough to make the runner exit 1 while every one of its assertions passed.
       *
       * A failed login is already handled where it is visible: `LoginPage` catches it and renders
       * the server's message, and `baseApi` deliberately does not sign the user out on a 401 from
       * `login`/`register` (a wrong password returns the same status as an expired session). There
       * is nothing left for this branch to do but decline to sign anyone in, which is what
       * returning does.
       */
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled
          dispatch(
            signedIn({ token: data.token, refreshToken: data.refreshToken, user: data.user }),
          )
        } catch {
          return
        }
      },
      /**
       * Signing in makes every cached response from a previous session wrong. `Me` is invalidated
       * explicitly; the rest follow once their endpoints exist.
       */
      invalidatesTags: ['Me'],
    }),

    me: build.query<MeResponse, void>({
      query: () => '/api/auth/me',
      providesTags: ['Me'],
    }),

    /**
     * Pick a preset avatar, or clear it — task [72].
     *
     * **`Household` is invalidated as well as `Me`.** Your avatar is drawn twice: from `/me` on your
     * own side, and from the household's `members` on the head-to-head card. Invalidating only `Me`
     * would leave the card showing your old avatar until something else happened to refetch the
     * household — which is exactly the kind of half-updated screen that reads as a bug.
     */
    setAvatar: build.mutation<MeResponse, { avatarKey: string | null }>({
      query: (body) => ({ url: '/api/auth/me/avatar', method: 'PUT', body }),
      invalidatesTags: ['Me', 'Household'],
    }),
  }),
})

export const { useRegisterMutation, useLoginMutation, useMeQuery, useSetAvatarMutation } = authApi

/**
 * Tells the server to forget this session, so its refresh token stops working.
 *
 * **A plain `fetch`, not an RTK Query mutation** — the one request in the app that is. Signing out
 * resets the query cache in the same tick, and that reset aborts every request RTK Query has in
 * flight, this one included. `keepalive` lets it finish even if the tab closes straight after.
 *
 * Fire-and-forget: signing out must work offline and must not wait for a sleeping API. If the call
 * never arrives, the token is still unusable from this device (it is deleted locally) and expires on
 * its own.
 */
export function revokeSession(refreshToken: string): void {
  void fetch(`${API_BASE_URL}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
    keepalive: true,
  }).catch(() => undefined)
}
