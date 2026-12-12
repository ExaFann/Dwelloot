using System.ComponentModel.DataAnnotations;
using API.Entities;
using API.Validation;

namespace API.Dtos.Auth;

/// <remarks>
/// The annotations here are the shallow layer — presence, shape and length. Task [32] owns the
/// fuller validation and sanitisation pass across every endpoint.
/// <para>
/// Attributes target the <b>constructor parameters</b>, not the generated properties. MVC's
/// validator throws at request time on a record whose validation metadata sits on the properties
/// instead — a <c>[property:]</c> target here produces a 500, not a 400.
/// </para>
/// </remarks>
public record RegisterRequest(
    [Required, CleanText(User.NameMaxLength)]
    string Name,
    [Required, EmailAddress, StringLength(256)]
    string Email,
    [Required, StringLength(128, MinimumLength = 8)]
    string Password);

public record LoginRequest(
    [Required, EmailAddress]
    string Email,
    [Required]
    string Password);

/// <summary>Shape of <c>POST /api/auth/register</c>'s 201 response.</summary>
public record RegisteredUserResponse(int Id, string Name, string Email);

/// <summary>
/// Shape of the 200 response from <c>POST /api/auth/login</c> and <c>POST /api/auth/refresh</c>.
/// </summary>
/// <remarks>
/// <c>Token</c> is the short-lived JWT sent on every request. <c>RefreshToken</c> is sent only to
/// <c>/refresh</c> and <c>/logout</c>, and is replaced each time it is used.
/// </remarks>
public record AuthResponse(string Token, string RefreshToken, AuthenticatedUser User);

/// <summary>Body of <c>POST /api/auth/refresh</c> and <c>POST /api/auth/logout</c>.</summary>
public record RefreshTokenRequest(
    [Required, StringLength(200)]
    string RefreshToken);

public record AuthenticatedUser(int Id, string Name);

/// <summary>
/// Shape of <c>GET /api/auth/me</c>. <c>HouseholdId</c> being null is what routes the frontend to
/// the pairing screen rather than the main app.
/// </summary>
public record CurrentUserResponse(
    int Id,
    string Name,
    string? Email,
    int? HouseholdId,
    int LifetimePoints,
    int Coins,
    int CurrentWinStreak,
    /// <summary>Chosen preset, or null for the generated identicon — task [72].</summary>
    string? AvatarKey);

/// <summary>
/// Body of <c>PUT /api/auth/me/avatar</c>. Null clears the choice — task [72].
/// </summary>
/// <remarks>
/// Deliberately **not** <c>[Required]</c>: null is the instruction to go back to the generated
/// identicon, and it is the column's default. Validated against the allow-list in the controller
/// rather than by an attribute, because the valid set lives in <see cref="Entities.AvatarPresets"/>
/// and duplicating it into a `RegularExpression` would be a second copy to drift.
/// </remarks>
public record SetAvatarRequest(string? AvatarKey);
