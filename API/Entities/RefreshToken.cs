namespace API.Entities;

/// <summary>
/// One long-lived credential that buys a new access token without the password.
/// </summary>
/// <remarks>
/// The access token (a JWT) is short-lived and cannot be taken back once issued. This row is the part
/// of a session the server <em>can</em> take back: deleting it ends the session.
/// <para>
/// Only a hash is stored. The raw value is 256 random bits, so a plain SHA-256 is enough — there is
/// nothing to brute-force — and a leaked database holds no usable token.
/// </para>
/// <para>
/// Each token works once. Using it sets <see cref="UsedAt"/> and issues a replacement, so a row is in
/// one of three states: unused (valid), used (a replay if it shows up again), or gone (signed out).
/// </para>
/// </remarks>
public class RefreshToken
{
    /// <summary>Hex SHA-256 of the raw token.</summary>
    public const int TokenHashLength = 64;

    public int Id { get; set; }

    public int UserId { get; set; }

    public User User { get; set; } = null!;

    public required string TokenHash { get; set; }

    public DateTime CreatedAt { get; set; }

    public DateTime ExpiresAt { get; set; }

    /// <summary>When this token was exchanged for the next one. Null while it is still valid.</summary>
    public DateTime? UsedAt { get; set; }
}
