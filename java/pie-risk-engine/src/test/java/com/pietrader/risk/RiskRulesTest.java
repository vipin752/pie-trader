package com.pietrader.risk;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class RiskRulesTest {

    /** The UI shows the same numbers: ui/src/engine/approvedCapital.ts. */
    @ParameterizedTest
    @CsvSource({"30000,3000", "99999,9999", "100000,5000", "200000,10000", "1000000,50000"})
    void daily_loss_limit_comes_from_the_approved_amount(BigDecimal approved, BigDecimal limit) {
        var rules = new RiskRules("k".repeat(32), 3, new BigDecimal(200_000), 6, new BigDecimal(300_000), new BigDecimal(200_000), 10, 25, 3, 2, 15, true, 3, BigDecimal.TEN, List.of(new RiskRules.Session(LocalTime.of(9, 20), LocalTime.of(15, 0))),
            new BigDecimal(100_000), BigDecimal.TEN, new BigDecimal(5), new BigDecimal(5));
        assertThat(rules.dailyLossLimit(approved)).isEqualByComparingTo(limit);
        assertThat(rules.weeklyLossLimit(approved)).as("never below one day's limit").isEqualByComparingTo(limit);
    }
}
