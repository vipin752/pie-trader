package com.pietrader.risk;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.DayOfWeek;
import java.time.LocalDateTime;
import java.time.LocalTime;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

/**
 * The rules every order passes, paper or live ({@code pie.risk.*} in
 * application.yml). They are the same in every Spring profile on purpose: a
 * paper result only means something if live runs under the same rules.
 */
@Validated
@ConfigurationProperties(prefix = "pie.risk")
public record RiskRules(
    @NotBlank @Size(min = 32) String apiKey,
    @Positive int minLots,
    @Positive BigDecimal largeAmountFrom,
    @Positive int largeAmountMinLots,
    @Positive BigDecimal tenLotsFrom,
    @Positive BigDecimal tenLotsFromOnExpiry,
    @Positive int maxLots,
    @Positive int maxApprovedLots,
    @Positive int maxTradesPerDay,
    @Positive int maxConsecutiveLosses,
    @PositiveOrZero int cooldownMinutes,
    boolean noExpiryDayEntries,
    @Positive double minRiskReward,
    @Positive BigDecimal maxStopPct,
    @NotNull LocalTime firstEntry,
    @NotNull LocalTime lastEntry,
    @Positive BigDecimal smallAmountBelow,
    @Positive BigDecimal smallAmountDailyLossPct,
    @Positive BigDecimal dailyLossPct
) {
    public boolean canEnterAt(LocalDateTime now) {
        LocalTime time = now.toLocalTime();
        return now.getDayOfWeek().compareTo(DayOfWeek.SATURDAY) < 0 && !time.isBefore(firstEntry) && time.isBefore(lastEntry);
    }

    /** The fewest lots a client trades, and what an automatic trade uses. */
    public int lotsFor(BigDecimal approvedInr) {
        return approvedInr.compareTo(largeAmountFrom) < 0 ? minLots : largeAmountMinLots;
    }

    /** Most a client may lose in a day, from the amount they approved and nothing else. */
    public BigDecimal dailyLossLimit(BigDecimal approvedInr) {
        BigDecimal pct = approvedInr.compareTo(smallAmountBelow) < 0 ? smallAmountDailyLossPct : dailyLossPct;
        return approvedInr.multiply(pct).divide(BigDecimal.valueOf(100), 0, RoundingMode.FLOOR);
    }
}
