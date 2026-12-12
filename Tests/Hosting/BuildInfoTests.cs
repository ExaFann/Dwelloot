using System.Text;
using API.Hosting;
using Microsoft.AspNetCore.Http;

namespace Dwelloot.Tests.Hosting;

public class BuildInfoTests
{
    [Theory]
    [InlineData("1.0.0+303e00e4c1d2", "303e00e4c1d2")]
    [InlineData("2.3.1-beta+abc123", "abc123")]
    [InlineData("1.0.0+ abc123 ", "abc123")]
    public void The_commit_is_the_part_after_the_plus_sign(string version, string expected) =>
        Assert.Equal(expected, BuildInfo.CommitFrom(version));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("1.0.0")]
    [InlineData("1.0.0+")]
    [InlineData("1.0.0+   ")]
    public void A_version_without_a_commit_gives_no_commit(string? version) =>
        // A build made outside a Git checkout has no commit to report. Null says so; a guessed
        // value would let the deploy check pass on the wrong build.
        Assert.Null(BuildInfo.CommitFrom(version));

    [Fact]
    public async Task The_health_body_names_the_commit()
    {
        var (context, body) = NewContext();

        await BuildInfo.WriteHealthBodyAsync(context, "303e00e4c1d2");

        Assert.Equal("""{"commit":"303e00e4c1d2"}""", Read(body));
        Assert.StartsWith("application/json", context.Response.ContentType);
    }

    [Fact]
    public async Task The_health_body_says_null_when_the_build_has_no_commit()
    {
        var (context, body) = NewContext();

        await BuildInfo.WriteHealthBodyAsync(context, null);

        Assert.Equal("""{"commit":null}""", Read(body));
    }

    [Fact]
    public async Task Writing_the_body_leaves_the_status_code_alone()
    {
        // The health check sets 200 or 503 before the body is written. The body must not turn a
        // 503 into a 200, or a broken database would look healthy.
        var (context, _) = NewContext();
        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;

        await BuildInfo.WriteHealthBodyAsync(context, "303e00e4c1d2");

        Assert.Equal(StatusCodes.Status503ServiceUnavailable, context.Response.StatusCode);
    }

    private static (DefaultHttpContext Context, MemoryStream Body) NewContext()
    {
        var body = new MemoryStream();
        var context = new DefaultHttpContext();
        context.Response.Body = body;
        return (context, body);
    }

    private static string Read(MemoryStream body) => Encoding.UTF8.GetString(body.ToArray());
}
