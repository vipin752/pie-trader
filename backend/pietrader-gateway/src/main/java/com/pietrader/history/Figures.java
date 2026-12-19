package com.pietrader.history;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import java.util.function.Function;

/**
 * What a list of results adds up to. Past, paper and live results all go through here, each list by itself:
 * one list never holds two kinds. The unit is rupees or R, whatever the list is in.
 *
 * @param profitFactor won for each 1 lost; null without a loss
 * @param low          with {@code high}: the likely 95% range of the average; null below two trades
 * @param largestFall  from the best total so far
 */
public record Figures(LocalDate from, LocalDate to, int trades, int won, int lost, int even, Double winRate, double gross, double costs, double net,
                      Double average, Double low, Double high, Double profitFactor, double largestFall) {

    /** One closed trade. {@code gross} is before charges, {@code net} after. */
    public record Closed(LocalDate day, double gross, double net) {}

    public record Period(LocalDate from, int trades, double gross, double net) {}

    /** {@code evenBand}: a result this close to zero is neither won nor lost. Oldest first. */
    public static Figures of(List<Closed> closed, double evenBand) {
        int won = 0, lost = 0, n = closed.size();
        double gross = 0, net = 0, best = 0, fall = 0, wins = 0, losses = 0;
        for (Closed c : closed) {
            gross += c.gross();
            net += c.net();
            best = Math.max(best, net);
            fall = Math.max(fall, best - net);
            if (c.net() > 0) wins += c.net(); else losses -= c.net();
            if (c.net() > evenBand) won++;
            else if (c.net() < -evenBand) lost++;
        }
        Double average = n == 0 ? null : net / n, low = null, high = null;
        if (n > 1) {
            double mean = net / n, spread = closed.stream().mapToDouble(c -> (c.net() - mean) * (c.net() - mean)).sum();
            double half = 1.96 * Math.sqrt(spread / (n - 1) / n);
            low = two(mean - half);
            high = two(mean + half);
        }
        return new Figures(n == 0 ? null : closed.getFirst().day(), n == 0 ? null : closed.getLast().day(), n, won, lost, n - won - lost, n == 0 ? null : two(100.0 * won / n),
            two(gross), two(gross - net), two(net), average == null ? null : two(average), low, high, losses == 0 ? null : two(wins / losses), two(fall));
    }

    /** Only periods with a trade. The day is the day the trade was closed, in India. */
    public static List<Period> by(Function<LocalDate, LocalDate> start, List<Closed> closed) {
        var sums = new TreeMap<LocalDate, double[]>();
        for (Closed c : closed) {
            var s = sums.computeIfAbsent(start.apply(c.day()), k -> new double[3]);
            s[0]++; s[1] += c.gross(); s[2] += c.net();
        }
        var out = new ArrayList<Period>();
        sums.forEach((day, s) -> out.add(new Period(day, (int) s[0], two(s[1]), two(s[2]))));
        return out;
    }

    public static LocalDate week(LocalDate d) { return d.with(DayOfWeek.MONDAY); }
    public static LocalDate month(LocalDate d) { return d.withDayOfMonth(1); }
    /** The Indian financial year begins on 1 April. */
    public static LocalDate year(LocalDate d) { return LocalDate.of(d.getMonthValue() >= 4 ? d.getYear() : d.getYear() - 1, 4, 1); }

    static double two(double v) { double r = Math.round(v * 100) / 100.0; return r == 0 ? 0 : r; }
}
