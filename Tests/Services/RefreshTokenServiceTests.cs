using API.Data;
using API.Entities;
using API.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Options;

namespace Dwelloot.Tests.Services;

/// <summary>
/// Refresh tokens: issue, rotate, replay and sign-out.
/// </summary>
/// <remarks>
/// The in-memory provider does not enforce the unique index on <c>token_hash</c>. Nothing here relies
/// on it: a clash needs two equal 256-bit random values. The concurrency token on <c>used_at</c> is
/// honoured by the provider, so the race test below is a real conflict.
/// </remarks>
public class RefreshTokenServiceTests
{
    private static readonly DateTime Now = new(2026, 12, 1, 9, 0, 0, DateTimeKind.Utc);

    private static RefreshTokenService ServiceFor(AppDbContext db, int refreshTokenDays = 30) =>
        new(db, Options.Create(new JwtOptions { RefreshTokenDays = refreshTokenDays }));

    private static async Task<User> AddUserAsync(AppDbContext db, string email)
    {
        var user = new User { Name = email.Split('@')[0], Email = email, UserName = email };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    [Fact]
    public async Task Issue_stores_a_hash_and_never_the_raw_token()
    {
        var name = TestDbContextFactory.NewDatabaseName();
        string raw;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            raw = await ServiceFor(db).IssueAsync(alex.Id, Now);
        }

        using var verify = TestDbContextFactory.Create(name);
        var stored = await verify.RefreshTokens.SingleAsync();

        Assert.NotEqual(raw, stored.TokenHash);
        Assert.Equal(RefreshTokenService.Hash(raw), stored.TokenHash);
        Assert.Equal(RefreshToken.TokenHashLength, stored.TokenHash.Length);
        Assert.Null(stored.UsedAt);
        Assert.Equal(Now, stored.CreatedAt);
    }

    [Fact]
    public async Task Issue_takes_the_lifetime_from_configuration()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");

        await ServiceFor(db, refreshTokenDays: 7).IssueAsync(alex.Id, Now);

        Assert.Equal(Now.AddDays(7), (await db.RefreshTokens.SingleAsync()).ExpiresAt);
    }

    [Fact]
    public async Task Two_tokens_for_one_user_are_different()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        var service = ServiceFor(db);

        var phone = await service.IssueAsync(alex.Id, Now);
        var laptop = await service.IssueAsync(alex.Id, Now);

        Assert.NotEqual(phone, laptop);
        Assert.Equal(2, await db.RefreshTokens.CountAsync());
    }

    [Fact]
    public async Task Rotate_returns_the_user_and_a_new_token_and_uses_up_the_old_one()
    {
        var name = TestDbContextFactory.NewDatabaseName();
        string first;
        RefreshResult result;
        int alexId;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            alexId = alex.Id;
            first = await ServiceFor(db).IssueAsync(alex.Id, Now);
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            result = await ServiceFor(db).RotateAsync(first, Now.AddMinutes(15));
        }

        Assert.Equal(RefreshStatus.Ok, result.Status);
        Assert.Equal(alexId, result.User!.Id);
        Assert.Equal("alex", result.User.Name);
        Assert.NotEqual(first, result.RefreshToken);

        using var verify = TestDbContextFactory.Create(name);
        var old = await verify.RefreshTokens.SingleAsync(t => t.TokenHash == RefreshTokenService.Hash(first));
        var next = await verify.RefreshTokens.SingleAsync(t => t.TokenHash == RefreshTokenService.Hash(result.RefreshToken!));

        Assert.Equal(Now.AddMinutes(15), old.UsedAt);
        Assert.Null(next.UsedAt);
        Assert.Equal(alexId, next.UserId);
        // A fresh lifetime from the moment of use, which is what keeps an active user signed in.
        Assert.Equal(Now.AddMinutes(15).AddDays(30), next.ExpiresAt);
    }

    [Fact]
    public async Task The_new_token_can_be_rotated_in_turn()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        var service = ServiceFor(db);

        var first = await service.IssueAsync(alex.Id, Now);
        var second = (await service.RotateAsync(first, Now.AddMinutes(15))).RefreshToken!;
        var third = await service.RotateAsync(second, Now.AddMinutes(30));

        Assert.Equal(RefreshStatus.Ok, third.Status);
    }

    [Fact]
    public async Task Rotate_refuses_a_token_it_never_issued()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        await ServiceFor(db).IssueAsync(alex.Id, Now);

        var result = await ServiceFor(db).RotateAsync("not-a-real-token", Now);

        Assert.Equal(RefreshStatus.Invalid, result.Status);
        Assert.Null(result.User);
        Assert.Null(result.RefreshToken);
        Assert.Equal(1, await db.RefreshTokens.CountAsync());
    }

    [Fact]
    public async Task Rotate_accepts_a_token_until_the_instant_it_expires()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        var service = ServiceFor(db, refreshTokenDays: 30);

        var lastMoment = await service.IssueAsync(alex.Id, Now);
        var tooLate = await service.IssueAsync(alex.Id, Now);

        var justInside = await service.RotateAsync(lastMoment, Now.AddDays(30).AddTicks(-1));
        var onTheBoundary = await service.RotateAsync(tooLate, Now.AddDays(30));

        Assert.Equal(RefreshStatus.Ok, justInside.Status);
        Assert.Equal(RefreshStatus.Invalid, onTheBoundary.Status);
    }

    [Fact]
    public async Task A_used_token_inside_the_grace_period_is_refused_but_ends_nothing()
    {
        // Two tabs sending the same token in the same second. The loser must not sign the winner out.
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        var service = ServiceFor(db);

        var first = await service.IssueAsync(alex.Id, Now);
        var winner = await service.RotateAsync(first, Now);
        var loser = await service.RotateAsync(first, Now + RefreshTokenService.ReuseGrace);

        Assert.Equal(RefreshStatus.Invalid, loser.Status);

        var stillGood = await service.RotateAsync(winner.RefreshToken!, Now.AddMinutes(15));
        Assert.Equal(RefreshStatus.Ok, stillGood.Status);
    }

    [Fact]
    public async Task A_used_token_after_the_grace_period_ends_every_session_of_that_user_only()
    {
        // A stale copy coming back. The server cannot tell the owner from a thief, so both are out.
        var name = TestDbContextFactory.NewDatabaseName();
        string stolen, current, otherDevice, partners;
        int samId;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            var sam = await AddUserAsync(db, "sam@example.com");
            samId = sam.Id;
            var service = ServiceFor(db);

            stolen = await service.IssueAsync(alex.Id, Now);
            otherDevice = await service.IssueAsync(alex.Id, Now);
            partners = await service.IssueAsync(sam.Id, Now);
            current = (await service.RotateAsync(stolen, Now)).RefreshToken!;
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            var replay = await ServiceFor(db).RotateAsync(
                stolen,
                Now + RefreshTokenService.ReuseGrace + TimeSpan.FromTicks(1));

            Assert.Equal(RefreshStatus.Invalid, replay.Status);
        }

        using var verify = TestDbContextFactory.Create(name);
        var service2 = ServiceFor(verify);

        Assert.Equal(RefreshStatus.Invalid, (await service2.RotateAsync(current, Now.AddMinutes(1))).Status);
        Assert.Equal(RefreshStatus.Invalid, (await service2.RotateAsync(otherDevice, Now.AddMinutes(1))).Status);

        // The partner did nothing wrong and stays signed in.
        var partner = await service2.RotateAsync(partners, Now.AddMinutes(1));
        Assert.Equal(RefreshStatus.Ok, partner.Status);
        Assert.Equal(samId, partner.User!.Id);
    }

    [Fact]
    public async Task Two_requests_racing_on_one_token_give_only_the_first_a_replacement()
    {
        // What this cannot show: that the loser leaves no row behind. On PostgreSQL its INSERT and
        // its failed UPDATE are one transaction, so the INSERT is rolled back. The in-memory provider
        // has no transactions and keeps the row. Nobody was ever given its raw value, so it is dead
        // weight until it expires, but "exactly one unused row" is only true on the real database.
        var name = TestDbContextFactory.NewDatabaseName();
        string raw;

        using (var setup = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(setup, "alex@example.com");
            raw = await ServiceFor(setup).IssueAsync(alex.Id, Now);
        }

        // Two independent contexts, both holding the token as unused before either writes.
        using var first = TestDbContextFactory.Create(name);
        using var second = TestDbContextFactory.Create(name);
        await first.RefreshTokens.SingleAsync();
        await second.RefreshTokens.SingleAsync();

        var winner = await ServiceFor(first).RotateAsync(raw, Now.AddMinutes(15));
        var loser = await ServiceFor(second).RotateAsync(raw, Now.AddMinutes(16));

        Assert.Equal(RefreshStatus.Ok, winner.Status);
        Assert.Equal(RefreshStatus.Invalid, loser.Status);
        Assert.Null(loser.User);
        Assert.Null(loser.RefreshToken);

        using var verify = TestDbContextFactory.Create(name);

        // The winner's write stands: the loser did not overwrite when the token was used.
        var original = await verify.RefreshTokens.SingleAsync(t => t.TokenHash == RefreshTokenService.Hash(raw));
        Assert.Equal(Now.AddMinutes(15), original.UsedAt);

        // And the winner's replacement still works.
        var next = await ServiceFor(verify).RotateAsync(winner.RefreshToken!, Now.AddMinutes(30));
        Assert.Equal(RefreshStatus.Ok, next.Status);
    }

    [Fact]
    public async Task Revoke_ends_that_session_and_leaves_the_others()
    {
        var name = TestDbContextFactory.NewDatabaseName();
        string phone, laptop;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            phone = await ServiceFor(db).IssueAsync(alex.Id, Now);
            laptop = await ServiceFor(db).IssueAsync(alex.Id, Now);

            await ServiceFor(db).RevokeAsync(phone);
        }

        using var verify = TestDbContextFactory.Create(name);
        var service = ServiceFor(verify);

        Assert.False(await verify.RefreshTokens.AnyAsync(t => t.TokenHash == RefreshTokenService.Hash(phone)));

        // Long after any grace period: a signed-out token is simply unknown, not a replay, so it
        // must not take the laptop's session down with it.
        Assert.Equal(RefreshStatus.Invalid, (await service.RotateAsync(phone, Now.AddHours(1))).Status);
        Assert.Equal(RefreshStatus.Ok, (await service.RotateAsync(laptop, Now.AddHours(1))).Status);
    }

    [Fact]
    public async Task Revoke_is_quiet_about_a_token_that_does_not_exist()
    {
        using var db = TestDbContextFactory.Create();
        var alex = await AddUserAsync(db, "alex@example.com");
        await ServiceFor(db).IssueAsync(alex.Id, Now);

        await ServiceFor(db).RevokeAsync("never-issued");

        Assert.Equal(1, await db.RefreshTokens.CountAsync());
    }

    [Fact]
    public async Task Signing_in_and_refreshing_clear_out_that_users_expired_tokens()
    {
        var name = TestDbContextFactory.NewDatabaseName();
        int alexId, samId;
        string live;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            var sam = await AddUserAsync(db, "sam@example.com");
            (alexId, samId) = (alex.Id, sam.Id);
            var service = ServiceFor(db, refreshTokenDays: 30);

            await service.IssueAsync(alex.Id, Now.AddDays(-40));
            await service.IssueAsync(sam.Id, Now.AddDays(-40));
            live = await service.IssueAsync(alex.Id, Now.AddDays(-29));
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            // Issued 40 days ago with a 30-day life: expired, and removed by the next sign-in.
            await ServiceFor(db).IssueAsync(alexId, Now);
        }

        using (var verify = TestDbContextFactory.Create(name))
        {
            Assert.Equal(2, await verify.RefreshTokens.CountAsync(t => t.UserId == alexId));
            Assert.DoesNotContain(await verify.RefreshTokens.ToListAsync(), t => t.UserId == alexId && t.ExpiresAt <= Now);
            // Someone else's rows are theirs to clear.
            Assert.Equal(1, await verify.RefreshTokens.CountAsync(t => t.UserId == samId));
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            // Two days on, the token from 29 days ago has expired too. Refreshing with the newer
            // one removes it.
            var newest = await db.RefreshTokens.SingleAsync(t => t.UserId == alexId && t.CreatedAt == Now);
            newest.TokenHash = RefreshTokenService.Hash("known-raw-value");
            await db.SaveChangesAsync();

            var result = await ServiceFor(db).RotateAsync("known-raw-value", Now.AddDays(2));
            Assert.Equal(RefreshStatus.Ok, result.Status);
        }

        using var after = TestDbContextFactory.Create(name);
        Assert.False(await after.RefreshTokens.AnyAsync(t => t.TokenHash == RefreshTokenService.Hash(live)));
        Assert.Equal(2, await after.RefreshTokens.CountAsync(t => t.UserId == alexId));
    }

    [Fact]
    public async Task Clean_up_draws_the_line_at_the_same_instant_Rotate_does()
    {
        // Rotate refuses a token from the instant it expires. Clean-up written with "<" instead of
        // "<=" would keep that row for one more round, although nobody can use it any more.
        var name = TestDbContextFactory.NewDatabaseName();
        int alexId;
        string old;

        using (var db = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(db, "alex@example.com");
            alexId = alex.Id;
            old = await ServiceFor(db, refreshTokenDays: 30).IssueAsync(alex.Id, Now);
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            // One tick before the expiry the token still works, so it stays.
            await ServiceFor(db, refreshTokenDays: 30).IssueAsync(alexId, Now.AddDays(30).AddTicks(-1));
        }

        using (var verify = TestDbContextFactory.Create(name))
        {
            Assert.True(await verify.RefreshTokens.AnyAsync(t => t.TokenHash == RefreshTokenService.Hash(old)));
        }

        using (var db = TestDbContextFactory.Create(name))
        {
            await ServiceFor(db, refreshTokenDays: 30).IssueAsync(alexId, Now.AddDays(30));
        }

        using var after = TestDbContextFactory.Create(name);
        Assert.False(await after.RefreshTokens.AnyAsync(t => t.TokenHash == RefreshTokenService.Hash(old)));
        Assert.Equal(2, await after.RefreshTokens.CountAsync(t => t.UserId == alexId));
    }

    /// <summary>
    /// Runs <paramref name="hook"/> once, just before the context's first save. That is the gap
    /// between a request's read and its write, which is where another request can get in.
    /// </summary>
    private sealed class BeforeFirstSave(Func<Task> hook) : SaveChangesInterceptor
    {
        private bool _ran;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData,
            InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            if (!_ran)
            {
                _ran = true;
                await hook();
            }

            return result;
        }
    }

    private static AppDbContext CreateInterrupted(string name, Func<Task> betweenReadAndWrite) =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(name)
            .AddInterceptors(new BeforeFirstSave(betweenReadAndWrite))
            .Options);

    /// <summary>Alex with a phone session, a laptop session, and one session abandoned long ago.</summary>
    private static async Task<(string Name, int AlexId, string Phone, string Laptop)> TwoDevicesAndAnExpiredRowAsync()
    {
        var name = TestDbContextFactory.NewDatabaseName();
        using var setup = TestDbContextFactory.Create(name);
        var alex = await AddUserAsync(setup, "alex@example.com");
        var service = ServiceFor(setup);

        var phone = await service.IssueAsync(alex.Id, Now.AddDays(-1));
        var laptop = await service.IssueAsync(alex.Id, Now.AddDays(-1));
        // Issued last, so the two sign-ins above do not clear it away.
        await service.IssueAsync(alex.Id, Now.AddDays(-40));

        return (name, alex.Id, phone, laptop);
    }

    [Fact]
    public async Task Two_devices_refreshing_together_both_succeed_when_both_clear_the_same_expired_row()
    {
        // Clearing expired rows is housekeeping. Losing that race to another device says nothing
        // about this device's own token, which nobody else has used.
        var (name, alexId, phone, laptop) = await TwoDevicesAndAnExpiredRowAsync();

        using var db = CreateInterrupted(name, async () =>
        {
            using var other = TestDbContextFactory.Create(name);
            var laptopResult = await ServiceFor(other).RotateAsync(laptop, Now);
            Assert.Equal(RefreshStatus.Ok, laptopResult.Status);
        });

        var phoneResult = await ServiceFor(db).RotateAsync(phone, Now);

        Assert.Equal(RefreshStatus.Ok, phoneResult.Status);

        using var verify = TestDbContextFactory.Create(name);
        var rows = await verify.RefreshTokens.Where(t => t.UserId == alexId).ToListAsync();
        Assert.DoesNotContain(rows, t => t.ExpiresAt <= Now);
        // Each device has its used token and its replacement.
        Assert.Equal(2, rows.Count(t => t.UsedAt == Now));
        Assert.Equal(2, rows.Count(t => t.UsedAt is null));
        Assert.Contains(rows, t => t.TokenHash == RefreshTokenService.Hash(phoneResult.RefreshToken!));
    }

    [Fact]
    public async Task A_sign_in_succeeds_while_another_device_clears_the_same_expired_row()
    {
        var (name, alexId, _, laptop) = await TwoDevicesAndAnExpiredRowAsync();

        using var db = CreateInterrupted(name, async () =>
        {
            using var other = TestDbContextFactory.Create(name);
            await ServiceFor(other).RotateAsync(laptop, Now);
        });

        var raw = await ServiceFor(db).IssueAsync(alexId, Now);

        using var verify = TestDbContextFactory.Create(name);
        Assert.True(await verify.RefreshTokens.AnyAsync(t => t.TokenHash == RefreshTokenService.Hash(raw)));
    }

    [Fact]
    public async Task A_replay_ends_every_session_even_when_another_request_removes_some_of_them_first()
    {
        // PostgreSQL undoes a whole save when one of its deletes finds the row already gone. So
        // "someone else removed it, fine" is only true for one row. For "end every session" the
        // rows that are left have to be read again and removed, or the replay signal does nothing.
        var name = TestDbContextFactory.NewDatabaseName();
        int alexId, samId;
        string replayed;

        using (var setup = TestDbContextFactory.Create(name))
        {
            var alex = await AddUserAsync(setup, "alex@example.com");
            var sam = await AddUserAsync(setup, "sam@example.com");
            (alexId, samId) = (alex.Id, sam.Id);
            var service = ServiceFor(setup);

            replayed = await service.IssueAsync(alex.Id, Now.AddDays(-1));
            await service.RotateAsync(replayed, Now.AddDays(-1));
            await service.IssueAsync(alex.Id, Now.AddDays(-1));
            await service.IssueAsync(alex.Id, Now.AddDays(-1));
            await service.IssueAsync(sam.Id, Now.AddDays(-1));
        }

        using var db = CreateInterrupted(name, async () =>
        {
            // Another request removes Alex's oldest and newest rows: whichever end the save starts
            // from, it meets a row that is already gone before it reaches the ones in the middle.
            using var other = TestDbContextFactory.Create(name);
            var rows = await other.RefreshTokens.Where(t => t.UserId == alexId).OrderBy(t => t.Id).ToListAsync();
            Assert.Equal(4, rows.Count);
            other.RefreshTokens.RemoveRange(rows[0], rows[^1]);
            await other.SaveChangesAsync();
        });

        var result = await ServiceFor(db).RotateAsync(replayed, Now);

        Assert.Equal(RefreshStatus.Invalid, result.Status);

        using var verify = TestDbContextFactory.Create(name);
        Assert.False(await verify.RefreshTokens.AnyAsync(t => t.UserId == alexId));
        Assert.Equal(1, await verify.RefreshTokens.CountAsync(t => t.UserId == samId));
    }
}
