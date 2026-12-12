using System.Reflection;

namespace API.Hosting;

/// <summary>
/// Which commit this build was made from, so <c>GET /health</c> can say which version is answering.
/// </summary>
/// <remarks>
/// The deploy workflow needs this. A deploy replaces the files while the old process is still
/// running, and for about a minute the old process is the one that answers. A health check that only
/// looks at the status code passes on the old process. The workflow now waits until the commit in
/// the body is the commit it deployed.
/// <para>
/// The .NET SDK writes the commit into the assembly's informational version, as
/// <c>1.0.0+&lt;commit&gt;</c>. The repository is public, so the commit is not a secret.
/// </para>
/// </remarks>
public static class BuildInfo
{
    /// <summary>The commit of the running build, or null when the build was made outside Git.</summary>
    public static string? Commit { get; } = CommitFrom(
        typeof(BuildInfo).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion);

    /// <summary>
    /// The part of an informational version after the plus sign, or null when there is none.
    /// </summary>
    public static string? CommitFrom(string? informationalVersion)
    {
        if (string.IsNullOrWhiteSpace(informationalVersion))
        {
            return null;
        }

        var plus = informationalVersion.IndexOf('+');
        if (plus < 0)
        {
            return null;
        }

        var commit = informationalVersion[(plus + 1)..].Trim();
        return commit.Length == 0 ? null : commit;
    }

    /// <summary>
    /// Writes the health body: the commit and nothing else. It never changes the status code, and
    /// it never sees the health report, so it cannot say why a check failed.
    /// </summary>
    public static Task WriteHealthBodyAsync(HttpContext context, string? commit) =>
        context.Response.WriteAsJsonAsync(new HealthBody(commit));

    private sealed record HealthBody(string? Commit);
}
