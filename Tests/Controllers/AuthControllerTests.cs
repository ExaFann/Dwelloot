using API.Controllers;
using API.Dtos.Auth;
using API.Entities;
using API.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace Dwelloot.Tests.Controllers;

/// <summary>
/// The one branch of <see cref="AuthController"/> that is pure controller logic.
/// </summary>
/// <remarks>
/// The rest of this controller is Identity: <c>Register</c>, <c>Login</c> and the body of <c>Me</c> all
/// go through <c>UserManager</c> and <c>SignInManager</c>, whose constructors between them want a user
/// store, options, a password hasher, validators, a normaliser, an error describer, a claims principal
/// factory and an <c>IHttpContextAccessor</c>. Standing up that much scaffolding to assert
/// "the controller passes the request to Identity" would be testing Identity, not this project.
/// <para>
/// Those paths are covered end to end instead, and thoroughly: every end-to-end run in this project
/// registers a user, logs in, and reads <c>/api/auth/me</c>, and log <c>032</c> additionally verified
/// that a padded password is neither trimmed on registration nor on login. Recorded here so the gap is
/// a decision rather than an oversight.
/// </para>
/// </remarks>
public class AuthControllerTests
{
    [Fact]
    public async Task Me_returns_401_without_a_user_id_and_never_touches_Identity()
    {
        // The services are null because this path must return before reaching them - which is exactly
        // what the test asserts. A NullReferenceException here would mean the guard had moved or gone.
        var controller = new AuthController(userManager: null!, signInManager: null!, tokenService: null!, refreshTokens: null!)
            .WithUser(userId: null);

        var result = await controller.Me();

        Assert.Equal(StatusCodes.Status401Unauthorized, result.StatusOf());
    }

    // Refresh and Logout do not go through Identity, so their mapping is testable here.

    [Fact]
    public async Task Refresh_returns_a_new_access_token_and_the_next_refresh_token()
    {
        var alex = new User { Id = 7, Name = "Alex", Email = "alex@example.com", UserName = "alex@example.com" };
        var refreshTokens = new StubRefreshTokens { Result = RefreshResult.Ok(alex, "next-refresh-token") };
        var controller = new AuthController(null!, null!, new StubTokens(), refreshTokens).WithUser(userId: null);

        var result = await controller.Refresh(new RefreshTokenRequest("current-refresh-token"), CancellationToken.None);

        var body = result.ValueOf();
        Assert.Equal("jwt-for-7", body.Token);
        Assert.Equal("next-refresh-token", body.RefreshToken);
        Assert.Equal(new AuthenticatedUser(7, "Alex"), body.User);
        Assert.Equal("current-refresh-token", refreshTokens.Rotated);
    }

    [Fact]
    public async Task Refresh_answers_401_in_the_shared_error_shape_and_issues_nothing()
    {
        var tokens = new StubTokens();
        var controller = new AuthController(null!, null!, tokens, new StubRefreshTokens { Result = RefreshResult.Invalid })
            .WithUser(userId: null);

        var result = await controller.Refresh(new RefreshTokenRequest("used-or-unknown"), CancellationToken.None);

        Assert.Equal(StatusCodes.Status401Unauthorized, result.StatusOf());
        Assert.Equal("Your session has ended. Log in again.", result.ErrorOf().Error);
        Assert.Equal(0, tokens.Created);
    }

    [Fact]
    public async Task Logout_revokes_the_token_and_answers_204()
    {
        var refreshTokens = new StubRefreshTokens();
        var controller = new AuthController(null!, null!, new StubTokens(), refreshTokens).WithUser(userId: null);

        var result = await controller.Logout(new RefreshTokenRequest("phone-session"), CancellationToken.None);

        Assert.IsType<NoContentResult>(result);
        Assert.Equal("phone-session", refreshTokens.Revoked);
    }

    private sealed class StubTokens : ITokenService
    {
        public int Created { get; private set; }

        public string CreateToken(User user)
        {
            Created++;
            return $"jwt-for-{user.Id}";
        }
    }

    private sealed class StubRefreshTokens : IRefreshTokenService
    {
        public RefreshResult Result { get; init; } = RefreshResult.Invalid;

        public string? Rotated { get; private set; }

        public string? Revoked { get; private set; }

        public Task<string> IssueAsync(int userId, DateTime now, CancellationToken ct = default) =>
            throw new InvalidOperationException("Not used by these tests.");

        public Task<RefreshResult> RotateAsync(string refreshToken, DateTime now, CancellationToken ct = default)
        {
            Rotated = refreshToken;
            return Task.FromResult(Result);
        }

        public Task RevokeAsync(string refreshToken, CancellationToken ct = default)
        {
            Revoked = refreshToken;
            return Task.CompletedTask;
        }
    }
}
