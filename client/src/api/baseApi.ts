import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react'
import type {
  BaseQueryApi,
  BaseQueryFn,
  FetchArgs,
  FetchBaseQueryError,
} from '@reduxjs/toolkit/query'
import { API_BASE_URL } from './config'
import { sessionRenewed, signedOut } from '../features/auth/authSlice'
import { readSession, type StoredSession } from '../features/auth/authStorage'

/**
 * The base RTK Query slice. Endpoints are added by feature files with `injectEndpoints`.
 *
 * Injection rather than one slice: every endpoint in a single module would be a very large file by
 * [56], and every feature task would edit it.
 */

/**
 * Cache tags, taken from `api-design.md`'s quick reference rather than invented.
 *
 * Declared in full here because `injectEndpoints` **cannot extend this list** — a tag an injected
 * endpoint uses but that is missing here is silently ignored, so the invalidation never fires and
 * the screen shows stale data with nothing logged.
 */
export const API_TAGS = [
  'Me',
  'Household',
  'Activity',
  'ActivityLog',
  'Competition',
  'Reward',
  'Redemption',
  'Badge',
  /** Proposed store changes waiting on the partner — task [68]. */
  'RewardChange',
] as const

/**
 * Endpoints where a 401 is a *rejected credential*, not an expired session.
 *
 * `POST /api/auth/login` answers **401 "Invalid email or password."** — the same status as the
 * **401 "Authentication is required."** an expired token produces. A blanket "401 means renew, then
 * log out" rule would therefore treat a mistyped password as a session expiry.
 *
 * Keyed on the endpoint name rather than the URL: RTK Query already knows which endpoint it is
 * running, and URL matching would break the moment a path changed.
 */
const CREDENTIAL_ENDPOINTS = new Set(['login', 'register'])

const rawBaseQuery = fetchBaseQuery({
  baseUrl: API_BASE_URL,
  /**
   * No `credentials` option, deliberately. Authentication is a bearer token in the `Authorization`
   * header, never a cookie — which is why the backend's CORS policy omits `AllowCredentials`.
   * Setting `credentials: 'include'` would ask the browser to send cookies cross-origin, the
   * preflight would fail against that policy, and the fix would look like a server problem.
   */
  prepareHeaders: (headers, { getState }) => {
    const token = authOf(getState()).token
    if (token) headers.set('Authorization', `Bearer ${token}`)
    return headers
  },
})

/** For `/api/auth/refresh` only: the refresh token in the body is the credential, not a header. */
const anonymousBaseQuery = fetchBaseQuery({ baseUrl: API_BASE_URL })

/**
 * Typed structurally rather than with `RootState`, which would be a cycle:
 * `store` → `baseApi` → `store`. This is the one place the store's shape is asserted instead of
 * inferred, and it is narrow enough to be obvious if it drifts.
 */
function authOf(state: unknown) {
  return (
    state as {
      auth: { token: string | null; refreshToken: string | null; user: { id: number } | null }
    }
  ).auth
}

/**
 * How a renewal ended.
 *
 * - `renewed` — there is a new access token; send the request again.
 * - `rejected` — the server refused the refresh token. The session is over.
 * - `unavailable` — the server could not be asked (offline, asleep, a 500). Nothing is known about
 *   the session, so it is kept and the next request tries again.
 */
type Renewal = 'renewed' | 'rejected' | 'unavailable'

/** One renewal at a time in this tab. A dashboard polls several queries, and they expire together. */
let renewing: Promise<Renewal> | null = null

const RENEW_LOCK = 'dwelloot.session-renewal'

/**
 * One renewal at a time across the tabs of this browser.
 *
 * A refresh token works once. Two tabs that sent the same one would leave the slower tab holding a
 * used token, and the server treats a used token as a possible theft. The Web Locks API queues the
 * second tab; by the time it runs, the first tab's new tokens are in `localStorage`, and `renew`
 * adopts them instead of asking the server. Where the API is missing the renewal simply runs, and
 * the server's short grace period for a just-used token covers the race.
 */
function withTabLock<T>(work: () => Promise<T>): Promise<T> {
  const locks: LockManager | undefined = globalThis.navigator?.locks
  return locks ? locks.request(RENEW_LOCK, work) : work()
}

/**
 * What `localStorage` holds, as seen from a tab where `userId` is signed in.
 *
 * Storage is shared by every tab, and another tab can sign in as a different person. That session
 * is `foreign`: its tokens belong to someone else's account, and this tab must not send them.
 */
function sharedSession(userId: number | undefined): {
  own: StoredSession | null
  foreign: boolean
} {
  const stored = readSession()
  if (!stored) return { own: null, foreign: false }
  return stored.user.id === userId ? { own: stored, foreign: false } : { own: null, foreign: true }
}

async function renew(api: BaseQueryApi, failedToken: string): Promise<Renewal> {
  const inMemory = authOf(api.getState())
  if (inMemory.token === null) return 'rejected'
  // An earlier renewal in this tab finished while this request was in flight.
  if (inMemory.token !== failedToken) return 'renewed'

  const userId = inMemory.user?.id

  /** Takes tokens another tab already fetched, if they are newer than `failedToken`. */
  const adopt = (stored: StoredSession | null): boolean => {
    if (!stored || stored.token === failedToken) return false
    api.dispatch(sessionRenewed({ token: stored.token, refreshToken: stored.refreshToken ?? null }))
    return true
  }

  const shared = sharedSession(userId)
  // Someone else signed in from another tab. This tab's session is over, and `signedOut` leaves
  // theirs in storage.
  if (shared.foreign) return 'rejected'
  if (adopt(shared.own)) return 'renewed'

  // Storage can be blocked (private browsing); then this tab's own copy is all there is.
  const refreshToken = shared.own ? shared.own.refreshToken : inMemory.refreshToken
  if (!refreshToken) return 'rejected'

  const result = await anonymousBaseQuery(
    { url: '/api/auth/refresh', method: 'POST', body: { refreshToken } },
    api,
    {},
  )

  if (result.error) {
    const refused = result.error.status === 401 || result.error.status === 400
    if (!refused) return 'unavailable'
    // Refused because another tab used the same token a moment ago? Then its tokens are in storage.
    return adopt(sharedSession(userId).own) ? 'renewed' : 'rejected'
  }

  const data = result.data as { token: string; refreshToken: string }
  api.dispatch(sessionRenewed({ token: data.token, refreshToken: data.refreshToken }))
  return 'renewed'
}

function renewSession(api: BaseQueryApi, failedToken: string): Promise<Renewal> {
  renewing ??= withTabLock(() => renew(api, failedToken)).finally(() => {
    renewing = null
  })
  return renewing
}

/**
 * Keeps the user signed in when the access token expires.
 *
 * The access token is a 15-minute JWT. When it dies the server answers 401, and this trades the
 * refresh token for a new pair and sends the same request again — the caller never sees the 401.
 * The user is signed out only when the server refuses the refresh token itself: it expired after 30
 * days away, it was signed out elsewhere, or it was used twice.
 *
 * Resending is safe for mutations too. A 401 comes from the authentication step, before the
 * controller runs, so the first attempt changed nothing.
 */
const baseQueryWithAuth: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = async (
  args,
  api,
  extraOptions,
) => {
  const tokenSent = authOf(api.getState()).token
  let result = await rawBaseQuery(args, api, extraOptions)

  if (result.error?.status !== 401 || CREDENTIAL_ENDPOINTS.has(api.endpoint)) return result

  const renewal = tokenSent === null ? 'rejected' : await renewSession(api, tokenSent)

  if (renewal === 'renewed') {
    result = await rawBaseQuery(args, api, extraOptions)
    // A brand-new token refused as well. Renewing again would loop; the session is not usable.
    if (result.error?.status === 401) api.dispatch(signedOut())
  } else if (renewal === 'rejected') {
    api.dispatch(signedOut())
  }

  return result
}

export const baseApi = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithAuth,
  tagTypes: API_TAGS,
  endpoints: () => ({}),
})
