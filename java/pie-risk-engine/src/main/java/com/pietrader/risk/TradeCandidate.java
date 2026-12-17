package com.pietrader.risk;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;

/** One option purchase, as it reaches the risk gate right before the order. */
public record TradeCandidate(
    @NotBlank @Size(max = 100) String tradeId,
    @NotBlank @Size(max = 320) String clientId,
    @NotBlank @Size(max = 32) String underlying,
    @NotBlank @Size(max = 80) String symbol,
    @Positive int qty,
    @Positive int lotSize,
    @NotNull @Positive BigDecimal entryPremium,
    @NotNull @Positive BigDecimal stopPremium,
    @NotNull @Positive BigDecimal targetPremium,
    @NotNull LocalDate expiry,
    @NotNull LocalDateTime now
) {
    BigDecimal cost() {
        return entryPremium.multiply(BigDecimal.valueOf(qty));
    }

    BigDecimal reward() {
        return targetPremium.subtract(entryPremium).multiply(BigDecimal.valueOf(qty));
    }

    /** Aims at ten times its risk. */
    boolean isOneToTen() {
        return risk().signum() > 0 && reward().compareTo(risk().multiply(BigDecimal.TEN)) >= 0;
    }

    boolean onExpiryDay() {
        return !expiry.isAfter(now.toLocalDate());
    }

    /** Lost if the stop is hit. */
    BigDecimal risk() {
        return entryPremium.subtract(stopPremium).multiply(BigDecimal.valueOf(qty));
    }
}
