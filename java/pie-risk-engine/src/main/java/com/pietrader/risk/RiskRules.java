package com.pietrader.risk;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.DayOfWeek;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import java.util.stream.Collectors;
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
    @NotEmpty List<Session> sessions,
    @Positive BigDecimal smallAmountBelow,
    @Positive BigDecimal smallAmountDailyLossPct,
    @Positive BigDecimal dailyLossPct,
    @Positive BigDecimal weeklyLossPct
) {
    /** New trades from {@code from} until just before {@code to}; one trade per index in each. */
    public record Session(LocalTime from, LocalTime to) {}

    /** The session running now, if any. */
    public Optional<Session> sessionAt(LocalDateTime now) {
        LocalTime time = now.toLocalTime();
        if (now.getDayOfWeek().compareTo(DayOfWeek.SATURDAY) >= 0) return Optional.empty();
        return sessions.stream().filter(s -> !time.isBefore(s.from()) && time.isBefore(s.to())).findFirst();
    }

    public String sessionsInWords() {
        return sessions.stream().map(s -> s.from() + " to " + s.to()).collect(Collectors.joining(", "));
    }

    /** The fewest lots a client trades, and what an automatic trade uses. */
    public int lotsFor(BigDecimal approvedInr) {
        return approvedInr.compareTo(largeAmountFrom) < 0 ? minLots : largeAmountMinLots;
    }

    /** Most a client may lose from Monday to Friday; never less than one day's limit, which would otherwise mean nothing. */
    public BigDecimal weeklyLossLimit(BigDecimal approvedInr) {
        return approvedInr.multiply(weeklyLossPct).divide(BigDecimal.valueOf(100), 0, RoundingMode.FLOOR).max(dailyLossLimit(approvedInr));
    }

    /** Most a client may lose in a day, from the amount they approved and nothing else. */
    public BigDecimal dailyLossLimit(BigDecimal approvedInr) {
        BigDecimal pct = approvedInr.compareTo(smallAmountBelow) < 0 ? smallAmountDailyLossPct : dailyLossPct;
        return approvedInr.multiply(pct).divide(BigDecimal.valueOf(100), 0, RoundingMode.FLOOR);
    }
}
