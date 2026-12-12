using API.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace API.Data.Configurations;

public class RefreshTokenConfiguration : IEntityTypeConfiguration<RefreshToken>
{
    public void Configure(EntityTypeBuilder<RefreshToken> builder)
    {
        builder.HasKey(t => t.Id);

        builder.Property(t => t.TokenHash)
            .IsRequired()
            .HasMaxLength(RefreshToken.TokenHashLength);

        // Every refresh looks a token up by its hash, and two rows must never share one.
        builder.HasIndex(t => t.TokenHash)
            .IsUnique();

        builder.Property(t => t.CreatedAt)
            .IsRequired();

        builder.Property(t => t.ExpiresAt)
            .IsRequired();

        // A concurrency token, like activity_logs.status: it adds used_at to the WHERE clause of the
        // UPDATE. Two requests that present the same token at the same moment both read it as unused;
        // only the first UPDATE matches a row, so only one replacement is ever issued.
        builder.Property(t => t.UsedAt)
            .IsConcurrencyToken();

        // Cascade, unlike the other user foreign keys. Those protect history (logs, redemptions);
        // a session has no meaning without its user.
        builder.HasOne(t => t.User)
            .WithMany()
            .HasForeignKey(t => t.UserId)
            .IsRequired()
            .OnDelete(DeleteBehavior.Cascade);
    }
}
