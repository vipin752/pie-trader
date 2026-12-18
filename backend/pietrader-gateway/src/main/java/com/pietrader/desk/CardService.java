package com.pietrader.desk;

import com.pietrader.execution.Charges;
import com.pietrader.execution.OrderManager;
import com.pietrader.execution.PlayBook;
import com.pietrader.execution.PositionSizingEngine;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import com.pietrader.risk.RiskEngineClient;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** A trade card in lots and rupees before anybody buys. It sizes like OrderManager, asks the same Risk Engine, and buys nothing. */
@Service
@RequiredArgsConstructor
public class CardService {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

    private final LiveStrikes strikes;
    private final RiskEngineClient risk;
    private final PositionSizingEngine sizing;
    private Clock clock = Clock.system(INDIA);

    /**
     * {@code live}: the price is of this moment; otherwise it is the card's own entry price. {@code spreadCost}: lost between
     * buying and selling price, null when not known. {@code reward}: every step of the plan reached. {@code netRatio}: reward
     * after charges and spread for each rupee lost at the stop, with its charges and spread.
     */
    public record Card(boolean live, double price, double stop, double target, int play, int lots, int lotSize, int quantity, double cost,
                       double risk, double stopPercent, Double spreadCost, double chargesAtStop, double chargesAtTarget,
                       double reward, double netRatio, boolean allowed, List<String> reasons) {}

    public Card read(String symbol, String option, LocalDate expiry, double entry, double stop, int play) {
        if (!PlayBook.has(play) || !(stop > 0) || !(entry > stop)) throw new IllegalArgumentException("The card's prices make no sense.");
        LiveOption now = strikes.price(symbol, option, expiry).orElse(null);
        double price = round(now != null ? now.ltp() : entry), perUnit = price - stop;
        var size = risk.size(play, !expiry.isAfter(LocalDate.now(clock)));
        int lots = size.lots(), lotSize = sizing.lotSize(symbol), units = lots * lotSize;
        List<String> why = new ArrayList<>();
        if (size.refusal() != null) why.add(size.refusal());
        if (perUnit <= 0) why.add("The price is already at or below the stop.");
        else if (now != null && OrderManager.movedAway(price, entry, stop)) why.add(OrderManager.MOVED);
        if (now != null && OrderManager.spreadRefusal(now) != null) why.add(OrderManager.spreadRefusal(now));
        if (why.isEmpty()) {
            var order = new RiskEngineClient.Order("preview-" + UUID.randomUUID(), symbol, option, units, lotSize, money(price), money(stop),
                money(price + size.play() * perUnit), expiry, false, null);
            var answer = risk.preview(order);
            if (!answer.allowed()) why.addAll(answer.reasons());
        }
        if (lots == 0 || perUnit <= 0) {
            return new Card(now != null, price, stop, 0, size.play(), lots, lotSize, units, round(price * units), 0, 0, null, 0, 0, 0, 0, false, why);
        }
        double reward = 0;
        int left = lots, sales = 1;
        for (PlayBook.Step s : PlayBook.steps(size.play(), lots)) {
            if (s.lots() == 0) continue;
            reward += s.lots() * lotSize * s.atR() * perUnit;
            left -= s.lots();
            sales++;
        }
        reward += left * lotSize * size.play() * perUnit;
        double cost = price * units, loss = perUnit * units;
        Double spread = now != null && now.bid() > 0 && now.ask() > 0 ? round((now.ask() - now.bid()) * units) : null;
        double atStop = Charges.estimate(cost, cost - loss, 2), atTarget = Charges.estimate(cost, cost + reward, sales + 1), gap = spread == null ? 0 : spread;
        return new Card(now != null, price, stop, round(price + size.play() * perUnit), size.play(), lots, lotSize, units, round(cost), round(loss),
            round(perUnit / price * 100), spread, atStop, atTarget, round(reward), round((reward - atTarget - gap) / (loss + atStop + gap)), why.isEmpty(), why);
    }

    private static double round(double v) { return Math.round(v * 100) / 100.0; }

    private static BigDecimal money(double v) { return BigDecimal.valueOf(v).setScale(2, RoundingMode.HALF_UP); }
}
