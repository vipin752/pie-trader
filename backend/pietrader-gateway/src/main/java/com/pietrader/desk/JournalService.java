package com.pietrader.desk;

import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Service;

import com.pietrader.journal.entity.TradeJournalEntity;
import com.pietrader.journal.repository.TradeJournalRepository;

import lombok.RequiredArgsConstructor;

/** The owner's closed paper trades, and what they add up to after charges. Real trades of PIE Trader only, nothing simulated. */
@Service
@RequiredArgsConstructor
public class JournalService {

    private final TradeJournalRepository journal;

    /** {@code r}: the result before charges in units of the first risk. {@code charges} and {@code r} are null for old trades. */
    public record Entry(String symbol, String option, Integer lots, Integer play, boolean byHand, Double entry, Double stop, Double exit, String reason,
                        Long openedAt, Long closedAt, double gross, Double charges, double net, Double r) {}

    /** {@code profitFactor}: money won for each rupee lost; null without a loss. {@code largestFall}: from the best total so far, in rupees. */
    public record Summary(int trades, int won, int lost, double gross, double charges, double net, Double winRate, Double average, Double averageR,
                          Double profitFactor, double largestFall) {}

    /** The total after each trade, oldest first. */
    public record Point(Long at, double total) {}

    public record Journal(Summary summary, List<Point> curve, List<Entry> trades) {}

    public Journal read() {
        List<Entry> trades = journal.findClosedOnPaper().stream().map(JournalService::entry).toList();
        double total = 0, best = 0, fall = 0, wins = 0, losses = 0, gross = 0, charges = 0, rs = 0;
        int won = 0, lost = 0, withR = 0;
        List<Point> curve = new ArrayList<>();
        for (Entry e : trades.reversed()) {
            total += e.net();
            best = Math.max(best, total);
            fall = Math.max(fall, best - total);
            gross += e.gross();
            charges += e.charges() == null ? 0 : e.charges();
            if (e.net() > 0) { won++; wins += e.net(); }
            if (e.net() < 0) { lost++; losses -= e.net(); }
            if (e.r() != null) { withR++; rs += e.r(); }
            curve.add(new Point(e.closedAt(), money(total)));
        }
        int n = trades.size();
        return new Journal(new Summary(n, won, lost, money(gross), money(charges), money(total), n == 0 ? null : money(100.0 * won / n), n == 0 ? null : money(total / n),
            withR == 0 ? null : money(rs / withR), losses == 0 ? null : money(wins / losses), money(fall)), curve, trades);
    }

    private static Entry entry(TradeJournalEntity j) {
        Double risk = j.getFirstStop() == null || j.getQuantity() == null || j.getEntry() == null ? null : (j.getEntry() - j.getFirstStop()) * j.getQuantity();
        double cost = j.getCharges() == null ? 0 : j.getCharges();
        return new Entry(j.getSymbol(), j.getStrike(), j.getLots(), j.getPlay(), "MANUAL".equals(j.getStrategy()), j.getEntry(), j.getFirstStop(), j.getExitPrice(), j.getExitReason(),
            j.getRecordedAt(), j.getExitAt(), money(j.getPnl()), j.getCharges(), money(j.getPnl() - cost), risk == null || risk <= 0 ? null : money(j.getPnl() / risk));
    }

    private static double money(double v) { return Math.round(v * 100) / 100.0; }
}
