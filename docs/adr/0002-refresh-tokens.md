# 0002: Short access tokens with rotating refresh tokens

Date: 2026-12-12

## Context

The API signs a JWT at login and the client sends it in the `Authorization` header. The token
lasted 60 minutes and there was no way to renew it, so every user had to log in again once an hour.
For an app that people open many times a day, that is a real problem.

Two facts limit the choices:

- The API uses no cookies, on purpose. With no cookie, a browser attaches nothing by itself, so
  there is no CSRF to defend against. The client and the API are also on different origins.
- A signed JWT cannot be taken back. The server does not store it, so "sign out" could only delete
  it from the browser.

## Options

1. **Make the JWT last longer** (days or weeks). One line of config. But a stolen token then works
   for weeks, and signing out still does nothing on the server.
2. **Move the session into an `httpOnly` cookie.** Scripts cannot read it, which is the best
   protection against XSS. But it brings CSRF back, needs `SameSite=None` because the two origins
   differ, and changes the CORS policy. It undoes a decision the rest of the API is built on.
3. **A refresh token.** The JWT gets shorter, and a second, long-lived token buys a new one. The
   refresh token is stored in the database, so the server can end a session.
   - 3a. The same refresh token is reused until it expires.
   - 3b. Each refresh token works once and is replaced on use (rotation).

## Decision

Option 3b.

- The access token (JWT) lasts **15 minutes** (`Jwt:ExpiryMinutes`).
- The refresh token lasts **30 days** (`Jwt:RefreshTokenDays`). Each use issues a new one with a new
  30 days, so a user logs in again only after 30 days away.
- The database stores a SHA-256 hash of the refresh token, never the token (`refresh_tokens`).
- `POST /api/auth/refresh` swaps a refresh token for a new pair. `POST /api/auth/logout` deletes the
  row, so signing out now works on the server.
- A token that was already used is refused. If it comes back more than 30 seconds after it was used,
  every session of that user ends, because the server cannot tell the owner from a thief.
- `used_at` is a concurrency token, the same pattern as `activity_logs.status`. Two requests with
  the same token cannot both get a replacement.
- The client renews by itself. On a 401, `baseApi` asks for a new pair once, then sends the request
  again. The user sees nothing.
- No clean-up job. Expired rows are removed when the same user logs in or refreshes, the same lazy
  style as competition settlement.

Why rotation and not 3a: the client keeps the refresh token in `localStorage`, where a script can
read it. Rotation limits what a copy is worth, and the reuse rule turns a theft into something the
server can notice.

## Consequences

- Users stay signed in. This was the goal.
- Both tokens are still readable by a script on the page. The defence is the same as before: React
  escapes every value, and the client never uses `dangerouslySetInnerHTML`.
- Two tabs of one browser share one refresh token, so they can race. Three things cover this:
  the client takes a Web Lock before it renews, a tab adopts the newer tokens it finds in
  `localStorage`, and the server gives a just-used token a 30-second grace period.
- Tabs also share `localStorage`, and a second tab can sign in as another person. A tab never takes
  tokens that belong to a different user. It signs itself out and leaves the other session stored.
- Removing rows (expired ones, or all of a user's on a replay) is a save of its own, apart from the
  save that uses a token. Two requests of one user can delete the same row, and PostgreSQL undoes
  the whole save of the slower one. In one save, that would refuse a valid token because of
  clean-up. So a lost delete reads the rows again and retries, up to three times.
- A signed-out access token still works until it expires. That is why it lasts 15 minutes.
- One more table, one migration (`RefreshTokens`), and two more endpoints.
- The EF in-memory provider has no transactions and no unique indexes. So tests cannot prove that
  the loser of a race leaves no row behind, or that two rows can never share a hash. PostgreSQL
  enforces both.
- A session saved in a browser before this change has no refresh token. It works until its JWT
  expires, then the user logs in once and gets one.
