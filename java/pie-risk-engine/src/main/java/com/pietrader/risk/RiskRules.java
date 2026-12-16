package com.pietrader.risk;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.math.RoundingMode;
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
    @Positive int maxLots,
    @Positive int maxTradesPerDay,
    @Positive int maxConsecutiveLosses,
    @PositiveOrZero int cooldownMinutes,
    boolean noExpiryDayEntries,
    @Positive double minRiskReward,
    @Positive BigDecimal smallAmountBelow,
    @Positive BigDecimal smallAmountDailyLossPct,
    @Positive BigDecimal dailyLossPct
) {
    /** Most a client may lose in a day, from the amount they approved and nothing else. */
    public BigDecimal dailyLossLimit(BigDecimal approvedInr) {
        BigDecimal pct = approvedInr.compareTo(smallAmountBelow) < 0 ? smallAmountDailyLossPct : dailyLossPct;
        return approvedInr.multiply(pct).divide(BigDecimal.valueOf(100), 0, RoundingMode.FLOOR);
    }
}
