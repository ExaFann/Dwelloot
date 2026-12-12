using System.Linq.Expressions;
using System.Security.Cryptography;
using System.Text;
using API.Data;
using API.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace API.Services;

public enum RefreshStatus
{
    Ok,

    /// <summary>
    /// Unknown, expired, already used, or signed out — the caller cannot tell which, and is not told.
    /// </summary>
    Invalid
}

public sealed record RefreshResult(RefreshStatus Status, User? User, string? RefreshToken)
{
    public static RefreshResult Ok(User user, string refreshToken) =>
        new(RefreshStatus.Ok, user, refreshToken);

    public static readonly RefreshResult Invalid = new(RefreshStatus.Invalid, null, null);
}

public interface IRefreshTokenService
{
    /// <summary>Starts a session: stores a new token for the user and returns its raw value.</summary>
    Task<string> IssueAsync(int userId, DateTime now, CancellationToken ct = default);

    /// <summary>Exchanges a valid token for the next one. Each token works once.</summary>
    Task<RefreshResult> RotateAsync(string refreshToken, DateTime now, CancellationToken ct = default);

    /// <summary>Ends one session. Safe to call with a token that is already gone.</summary>
    Task RevokeAsync(string refreshToken, CancellationToken ct = default);
}

/// <summary>
/// Keeps a user signed in after the short-lived access token expires.
/// </summary>
/// <remarks>
/// <b>Why rotate.</b> The browser keeps this token in <c>localStorage</c>, where a script can read
/// it. Rotation limits what a copy is worth: each token works once, so a thief and the real user
/// cannot both keep using the same one. Whoever comes second presents a used token, and that is the
/// signal to end every session the user has.
/// <para>
/// <b>Why a grace period.</b> Two tabs of one browser can present the same token in the same second.
/// That is a race, not a theft. A token that was used within <see cref="ReuseGrace"/> is refused
/// without ending the other sessions, and the losing tab picks up the winner's new token.
/// </para>
/// <para>
/// <b>No clean-up job.</b> Like competition settlement, expired rows are removed lazily, whenever the
/// same user signs in or refreshes.
/// </para>
/// <para>
/// <b>Removing rows is its own save.</b> Two requests of one user can try to delete the same row. The
/// slower one gets a concurrency error, and PostgreSQL undoes that whole save. If the delete shared a
/// save with the token update, a valid token would be refused because of housekeeping. See
/// <see cref="RemoveWhereAsync"/>.
/// </para>
/// </remarks>
public class RefreshTokenService(AppDbContext db, IOptions<JwtOptions> options) : IRefreshTokenService
{
    /// <summary>How long a just-used token is treated as a lost race rather than a replay.</summary>
    public static readonly TimeSpan ReuseGrace = TimeSpan.FromSeconds(30);

    /// <summary>
    /// How often a removal reads the rows again after losing a race. Each loss means another request
    /// removed at least one of them, so the work left gets smaller every time.
    /// </summary>
    private const int RemovalAttempts = 3;

    private readonly JwtOptions _options = options.Value;

    public async Task<string> IssueAsync(int userId, DateTime now, CancellationToken ct = default)
    {
        await RemoveExpiredAsync(userId, now, ct);

        var raw = Add(userId, now);
        await db.SaveChangesAsync(ct);
        return raw;
    }

    public async Task<RefreshResult> RotateAsync(
        string refreshToken,
        DateTime now,
        CancellationToken ct = default)
    {
        var hash = Hash(refreshToken);
        var stored = await db.RefreshTokens
            .Include(t => t.User)
            .SingleOrDefaultAsync(t => t.TokenHash == hash, ct);

        if (stored is null || stored.ExpiresAt <= now)
        {
            return RefreshResult.Invalid;
        }

        if (stored.UsedAt is { } usedAt)
        {
            if (now - usedAt > ReuseGrace)
            {
                // A used token coming back long after its replacement was issued. Either the user or
                // someone else holds a stale copy, and the server cannot tell which, so everyone
                // signs in again.
                await RemoveAllAsync(stored.UserId, ct);
            }

            return RefreshResult.Invalid;
        }

        await RemoveExpiredAsync(stored.UserId, now, ct);

        stored.UsedAt = now;
        var raw = Add(stored.UserId, now);

        try
        {
            // Only this token and its replacement are in this save, so a conflict can mean one thing.
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            // Another request used or removed this token between the read and the write. If it used
            // it, it holds the replacement, and issuing a second one here would fork the session.
            return RefreshResult.Invalid;
        }

        return RefreshResult.Ok(stored.User, raw);
    }

    public async Task RevokeAsync(string refreshToken, CancellationToken ct = default)
    {
        var hash = Hash(refreshToken);
        await RemoveWhereAsync(t => t.TokenHash == hash, ct);
    }

    /// <summary>Hex SHA-256. Public so tests can look a raw token up the same way the service does.</summary>
    public static string Hash(string refreshToken) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(refreshToken)));

    private string Add(int userId, DateTime now)
    {
        var raw = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

        db.RefreshTokens.Add(new RefreshToken
        {
            UserId = userId,
            TokenHash = Hash(raw),
            CreatedAt = now,
            ExpiresAt = now.AddDays(_options.RefreshTokenDays)
        });

        return raw;
    }

    private Task RemoveExpiredAsync(int userId, DateTime now, CancellationToken ct) =>
        RemoveWhereAsync(t => t.UserId == userId && t.ExpiresAt <= now, ct);

    private Task RemoveAllAsync(int userId, CancellationToken ct) =>
        RemoveWhereAsync(t => t.UserId == userId, ct);

    /// <summary>
    /// Removes the matching rows in a save of their own, and reads them again if another request
    /// removed some of them first.
    /// </summary>
    /// <remarks>
    /// "They are gone either way" is only true for the row that caused the conflict. PostgreSQL undoes
    /// the whole save, so the other rows in it are still there. For "end every session" that would
    /// mean the replay signal did nothing. So a lost race forgets the rows and starts again from what
    /// is in the table now.
    /// <para>
    /// A loop over tracked rows rather than <c>ExecuteDeleteAsync</c>, which would be one statement
    /// with no race: the in-memory provider the tests run on does not support it.
    /// </para>
    /// </remarks>
    private async Task RemoveWhereAsync(Expression<Func<RefreshToken, bool>> matches, CancellationToken ct)
    {
        for (var attempt = 0; attempt < RemovalAttempts; attempt++)
        {
            var rows = await db.RefreshTokens.Where(matches).ToListAsync(ct);
            if (rows.Count == 0)
            {
                return;
            }

            db.RefreshTokens.RemoveRange(rows);

            try
            {
                await db.SaveChangesAsync(ct);
                return;
            }
            catch (DbUpdateConcurrencyException)
            {
                // Stop tracking them, or the next save in this request would try the same deletes.
                foreach (var row in rows)
                {
                    db.Entry(row).State = EntityState.Detached;
                }
            }
        }
    }
}
