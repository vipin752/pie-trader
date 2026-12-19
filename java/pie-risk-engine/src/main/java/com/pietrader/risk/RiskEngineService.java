package com.pietrader.risk;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.function.Function;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The one place that decides whether an order may go ahead, paper or live.
 * Every limit is per client and comes from the amount that client approved.
 */
@Service
public class RiskEngineService {

    private final RiskRules rules;
    private final ClientApprovalRepository approvals;
    private final RiskTradeRepository trades;
    private final RiskDecisionLogRepository decisions;
    private final OrderApprovalRepository orderApprovals;

    public RiskEngineService(RiskRules rules, ClientApprovalRepository approvals, RiskTradeRepository trades,
                             RiskDecisionLogRepository decisions, OrderApprovalRepository orderApprovals) {
        this.rules = rules;
        this.approvals = approvals;
        this.trades = trades;
        this.decisions = decisions;
        this.orderApprovals = orderApprovals;
    }

    /** Approving also reserves the trade's cost and risk, until it is closed. */
    @Transactional
    public RiskDecision approve(TradeCandidate c) {
        List<String> why = new ArrayList<>();
        approvals.lock(c.clientId()).ifPresentOrElse(
            approval -> check(c, approval, why),
            () -> why.add("This client has not approved an amount for PIE Trader to use."));
        if (why.isEmpty()) {
            trades.save(new RiskTradeEntity(c));
            if (c.approvalId() != null) orderApprovals.findById(c.approvalId()).ifPresent(a -> a.use(c.tradeId()));
        }
        decisions.save(new RiskDecisionLogEntity(c, why));
        return new RiskDecision(why.isEmpty(), why);
    }

    /** The same checks for a trade card, before anybody buys. Nothing is reserved or logged, and it is no permission: the order asks again. */
    @Transactional
    public RiskDecision preview(TradeCandidate c) {
        List<String> why = new ArrayList<>();
        approvals.lock(c.clientId()).ifPresentOrElse(
            approval -> check(c, approval, why),
            () -> why.add("This client has not approved an amount for PIE Trader to use."));
        return new RiskDecision(why.isEmpty(), why);
    }

    private void check(TradeCandidate c, ClientApprovalEntity client, List<String> why) {
        BigDecimal approved = client.getApprovedInr();
        if (trades.existsById(c.tradeId())) {
            why.add("This trade was already sent once.");
            return;
        }
        if (c.qty() % c.lotSize() != 0) {
            why.add("Quantity %d is not a whole multiple of the lot size %d.".formatted(c.qty(), c.lotSize()));
        }
        int lots = c.qty() / c.lotSize();
        if (lots < rules.lotsFor(approved)) {
            why.add("%d lots is below the minimum of %d.".formatted(lots, rules.lotsFor(approved)));
        }
        // The client's lock above means two orders cannot use the same approval.
        boolean approvedByHand = c.byHand() && c.approvalId() != null
            && orderApprovals.findById(c.approvalId()).filter(a -> a.fits(c)).isPresent();
        int most = approvedByHand ? rules.maxApprovedLots() : rules.maxLots();
        if (lots > most) {
            why.add("%d lots is above the maximum of %d.".formatted(lots, most));
        }
        if (c.byHand() && lots > rules.lotsFor(approved) && !approvedByHand) {
            why.add("%d lots is more than your usual %d, so this order needs your approval.".formatted(lots, rules.lotsFor(approved)));
        }
        if (c.isOneToTen()) {
            BigDecimal needed = c.onExpiryDay() ? rules.tenLotsFromOnExpiry() : rules.tenLotsFrom();
            if (approved.compareTo(needed) < 0) {
                why.add("A 1:10 trade needs ₹%.0f approved.".formatted(needed));
            }
            if (lots < 10) {
                why.add("A 1:10 trade needs 10 lots.");
            }
        } else if (rules.noExpiryDayEntries() && c.onExpiryDay()) {
            why.add("On a contract's expiry day only a 1:10 trade is allowed.");
        }

        // Also for orders by hand: the rule belongs to the client, not to who found the trade.
        rules.sessionAt(c.now()).ifPresentOrElse(
            s -> {
                LocalDate day = c.now().toLocalDate();
                if (trades.existsByClientIdAndUnderlyingAndOpenedAtGreaterThanEqualAndOpenedAtLessThan(c.clientId(), c.underlying(), day.atTime(s.from()), day.atTime(s.to()))) {
                    why.add("This session already had its %s trade.".formatted(c.underlying()));
                }
            },
            () -> why.add("New trades only Monday to Friday, in the sessions %s.".formatted(rules.sessionsInWords())));

        if (c.risk().signum() <= 0) {
            why.add("The stop must be below the entry price.");
            return; // Nothing below means anything without a real stop.
        }
        // Half a paisa more, because prices are rounded.
        BigDecimal widest = c.entryPremium().multiply(rules.maxStopPct()).movePointLeft(2).add(new BigDecimal("0.005"));
        if (c.entryPremium().subtract(c.stopPremium()).compareTo(widest) > 0) {
            why.add("The stop risks more than %s%% of the option price.".formatted(rules.maxStopPct().toPlainString()));
        }
        if (c.reward().compareTo(c.risk().multiply(BigDecimal.valueOf(rules.minRiskReward()))) < 0) {
            why.add("Risk to reward is below 1:%.0f.".formatted(rules.minRiskReward()));
        }
        // A little more than 1:3, because prices are rounded.
        if (client.getStyle() == TradingStyle.SCALP && c.reward().compareTo(c.risk().multiply(new BigDecimal("3.5"))) > 0) {
            why.add("You chose scalping, so only 1:3 trades.");
        }

        LocalDateTime dayStart = c.now().toLocalDate().atStartOfDay();
        LocalDateTime dayEnd = dayStart.plusDays(1);
        List<RiskTradeEntity> open = trades.findByClientIdAndClosedAtIsNull(c.clientId());
        List<RiskTradeEntity> closedToday = trades
            .findByClientIdAndClosedAtGreaterThanEqualAndClosedAtLessThanOrderByClosedAtDesc(c.clientId(), dayStart, dayEnd);

        BigDecimal free = approved.subtract(sum(open, RiskTradeEntity::getCostInr));
        if (c.cost().compareTo(free) > 0) {
            why.add("This trade costs ₹%.0f, but only ₹%.0f of the approved amount is free.".formatted(c.cost(), free.max(BigDecimal.ZERO)));
        }

        BigDecimal limit = rules.dailyLossLimit(approved);
        BigDecimal realised = sum(closedToday, RiskTradeEntity::getNetInr);
        if (realised.compareTo(limit.negate()) <= 0) {
            why.add("Daily loss limit of ₹%.0f reached. No more trades today.".formatted(limit));
        } else {
            // A profit is not added to what may be lost.
            BigDecimal left = limit.add(realised.min(BigDecimal.ZERO)).subtract(sum(open, RiskTradeEntity::getRiskInr));
            if (c.risk().compareTo(left) > 0) {
                why.add("This trade could lose ₹%.0f, but only ₹%.0f of today's ₹%.0f limit is left."
                    .formatted(c.risk(), left.max(BigDecimal.ZERO), limit));
            }
        }

        BigDecimal weekLimit = rules.weeklyLossLimit(approved);
        BigDecimal week = realisedInWeek(c.clientId(), c.now());
        if (week.compareTo(weekLimit.negate()) <= 0) {
            why.add("Weekly loss limit of ₹%.0f reached. No more trades until Monday.".formatted(weekLimit));
        } else {
            BigDecimal left = weekLimit.add(week.min(BigDecimal.ZERO)).subtract(sum(open, RiskTradeEntity::getRiskInr));
            if (week.signum() < 0 && c.risk().compareTo(left) > 0) {
                why.add("This trade could lose ₹%.0f, but only ₹%.0f of this week's ₹%.0f limit is left.".formatted(c.risk(), left.max(BigDecimal.ZERO), weekLimit));
            }
        }

        if (trades.countByClientIdAndOpenedAtGreaterThanEqualAndOpenedAtLessThan(c.clientId(), dayStart, dayEnd) >= client.maxTrades(rules.maxTradesPerDay())) {
            why.add("%d trades already taken today.".formatted(client.maxTrades(rules.maxTradesPerDay())));
        }
        // Before charges: a trade stopped at its buying price is not a loss, here and for the pause.
        long lossesInARow = closedToday.stream().filter(t -> t.getPnlInr().signum() != 0).takeWhile(t -> t.getPnlInr().signum() < 0).count();
        if (lossesInARow >= rules.maxConsecutiveLosses()) {
            why.add("%d losses in a row. No more trades today.".formatted(lossesInARow));
        }
        Optional.ofNullable(coolingDown(closedToday, c.now()).get(c.underlying()))
            .ifPresent(minutes -> why.add("Cooling down after a loss on %s: %d min left.".formatted(c.underlying(), minutes)));
    }

    private BigDecimal realisedInWeek(String clientId, LocalDateTime now) {
        LocalDateTime monday = now.toLocalDate().with(java.time.DayOfWeek.MONDAY).atStartOfDay();
        return sum(trades.findByClientIdAndClosedAtGreaterThanEqualAndClosedAtLessThanOrderByClosedAtDesc(clientId, monday, monday.plusDays(7)), RiskTradeEntity::getNetInr);
    }

    /** Minutes left per index after a loss on it. */
    private Map<String, Long> coolingDown(List<RiskTradeEntity> closedToday, LocalDateTime now) {
        Map<String, Long> left = new TreeMap<>();
        for (RiskTradeEntity t : closedToday) {
            long minutes = rules.cooldownMinutes() - Duration.between(t.getClosedAt(), now).toMinutes();
            if (t.getPnlInr().signum() < 0 && minutes > 0) left.merge(t.getUnderlying(), minutes, Math::max);
        }
        return left;
    }

    public record Today(BigDecimal approvedInr, BigDecimal dailyLossLimitInr, BigDecimal realisedInr, BigDecimal openRiskInr,
                        int trades, int maxTrades, int lots,
                        BigDecimal tenLotsFromInr, BigDecimal tenLotsFromOnExpiryInr, Map<String, Long> coolingDownMinutes,
                        TradingStyle style, BigDecimal weeklyLossLimitInr, BigDecimal realisedInWeekInr, BigDecimal inUseInr) {}

    /** Money and risk kept for one trade that is not closed here. */
    public record Reserved(String tradeId, String underlying, LocalDateTime openedAt, BigDecimal costInr, BigDecimal riskInr) {}

    @Transactional(readOnly = true)
    public List<Reserved> reserved(String clientId) {
        return trades.findByClientIdAndClosedAtIsNull(clientId).stream().map(t -> new Reserved(t.getTradeId(), t.getUnderlying(), t.getOpenedAt(), t.getCostInr(), t.getRiskInr())).toList();
    }

    @Transactional(readOnly = true)
    public Optional<Today> today(String clientId, LocalDateTime now) {
        return approvals.findById(clientId).map(a -> {
            LocalDateTime start = now.toLocalDate().atStartOfDay();
            var closed = trades.findByClientIdAndClosedAtGreaterThanEqualAndClosedAtLessThanOrderByClosedAtDesc(
                clientId, start, start.plusDays(1));
            var open = trades.findByClientIdAndClosedAtIsNull(clientId);
            return new Today(a.getApprovedInr(), rules.dailyLossLimit(a.getApprovedInr()), sum(closed, RiskTradeEntity::getNetInr),
                sum(open, RiskTradeEntity::getRiskInr),
                trades.countByClientIdAndOpenedAtGreaterThanEqualAndOpenedAtLessThan(clientId, start, start.plusDays(1)),
                a.maxTrades(rules.maxTradesPerDay()), rules.lotsFor(a.getApprovedInr()), rules.tenLotsFrom(), rules.tenLotsFromOnExpiry(), coolingDown(closed, now),
                a.getStyle(), rules.weeklyLossLimit(a.getApprovedInr()), realisedInWeek(clientId, now), sum(open, RiskTradeEntity::getCostInr));
        });
    }

    /** @return false if this client has not approved an amount yet. The same id again changes nothing. */
    @Transactional
    public boolean approveOrder(String approvalId, String clientId, String underlying, String symbol, int lots, BigDecimal maxCost, LocalDateTime expiresAt) {
        if (approvals.lock(clientId).isEmpty()) return false;
        if (!orderApprovals.existsById(approvalId)) {
            orderApprovals.save(new OrderApprovalEntity(approvalId, clientId, underlying, symbol, lots, maxCost, expiresAt));
        }
        return true;
    }

    private static BigDecimal sum(List<RiskTradeEntity> trades, Function<RiskTradeEntity, BigDecimal> value) {
        return trades.stream().map(value).reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    public enum CloseOutcome { APPLIED, ALREADY_CLOSED, UNKNOWN_TRADE }

    /** {@code closedAt} is when it really closed: a late report belongs to that day, once. */
    @Transactional
    public CloseOutcome close(String tradeId, BigDecimal pnl, BigDecimal charges, LocalDateTime closedAt) {
        RiskTradeEntity trade = trades.findById(tradeId).orElse(null);
        if (trade == null) return CloseOutcome.UNKNOWN_TRADE;
        approvals.lock(trade.getClientId());
        if (trade.getClosedAt() != null) return CloseOutcome.ALREADY_CLOSED;
        trade.close(pnl, charges, closedAt);
        return CloseOutcome.APPLIED;
    }

    /** Null for a choice leaves it as it is. @return the new daily loss limit, or null if open trades already use more than this amount. */
    @Transactional
    public BigDecimal setApproval(String clientId, BigDecimal approvedInr, TradingStyle style, Integer maxTradesPerDay, LocalDateTime now) {
        ClientApprovalEntity client = approvals.lock(clientId).orElseGet(() -> new ClientApprovalEntity(clientId, approvedInr, now));
        if (sum(trades.findByClientIdAndClosedAtIsNull(clientId), RiskTradeEntity::getCostInr).compareTo(approvedInr) > 0) {
            return null;
        }
        client.change(approvedInr, style, maxTradesPerDay, now);
        approvals.save(client);
        return rules.dailyLossLimit(approvedInr);
    }
}
