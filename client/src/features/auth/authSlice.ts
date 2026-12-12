import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import { clearSession, readSession, writeSession } from './authStorage'

export type AuthUser = { id: number; name: string }

export type AuthState = {
  /** The access token: a short-lived JWT, sent on every request. */
  token: string | null
  /** Buys the next access token. Sent only to `/api/auth/refresh` and `/api/auth/logout`. */
  refreshToken: string | null
  user: AuthUser | null
}

/**
 * Hydrated from storage at module load, so a page reload keeps the session.
 *
 * The token is **not** validated or decoded here. A stored access token is usually expired by the
 * time the app is opened again — it lives 15 minutes — and checking `exp` client-side would only be
 * a guess about the server's clock. The server is the authority: the first request with a dead
 * token gets a 401, and `baseApi` renews the session on that.
 */
const stored = readSession()

const initialState: AuthState = {
  token: stored?.token ?? null,
  refreshToken: stored?.refreshToken ?? null,
  user: stored?.user ?? null,
}

/** Storage omits a missing refresh token rather than writing `null`. */
function persist(state: AuthState) {
  if (state.token === null || state.user === null) return
  writeSession({
    token: state.token,
    ...(state.refreshToken ? { refreshToken: state.refreshToken } : {}),
    user: { ...state.user },
  })
}

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    signedIn(
      state,
      action: PayloadAction<{ token: string; refreshToken?: string | null; user: AuthUser }>,
    ) {
      state.token = action.payload.token
      state.refreshToken = action.payload.refreshToken ?? null
      state.user = action.payload.user
      persist(state)
    },
    /**
     * The same person, with new tokens. Separate from `signedIn` on purpose: `sessionCacheReset`
     * empties the whole query cache on `signedIn`, which is right when the identity changes and
     * would blank every screen every 15 minutes if a renewal did it too.
     *
     * Ignored when signed out. A renewal that lands after the user pressed Sign out must not sign
     * them back in.
     */
    sessionRenewed(state, action: PayloadAction<{ token: string; refreshToken: string | null }>) {
      if (state.user === null) return
      state.token = action.payload.token
      state.refreshToken = action.payload.refreshToken
      persist(state)
    },
    signedOut(state) {
      // Storage is shared by every tab, and another tab may have signed in as someone else since
      // this one loaded. That stored session is theirs, so it stays.
      const stored = readSession()
      if (!stored || stored.user.id === state.user?.id) clearSession()

      state.token = null
      state.refreshToken = null
      state.user = null
    },
  },
  selectors: {
    selectToken: (state) => state.token,
    selectRefreshToken: (state) => state.refreshToken,
    selectUser: (state) => state.user,
    selectIsSignedIn: (state) => state.token !== null,
  },
})

export const { signedIn, sessionRenewed, signedOut } = authSlice.actions
export const { selectToken, selectRefreshToken, selectUser, selectIsSignedIn } = authSlice.selectors
export const authReducer = authSlice.reducer

/** Exposed for tests, which need to build a state without touching module-load hydration. */
export const initialAuthState: AuthState = { token: null, refreshToken: null, user: null }
