package com.pietrader.history;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import com.pietrader.execution.Charges;

/** Puts buys and sells of one account together into trades: one contract, from nothing held back to nothing held. */
public final class Trips {

    private Trips() {}

    /**
     * {@code chargesFrom}: BROKER, ESTIMATE, or NOT_KNOWN, and then {@code net} is null.
     * {@code sure}: false when it began with a sale on an earlier day. That is either a sold option or a purchase
     * that is missing in the history, and the records cannot say which.
     */
    public record Trip(String contract, String underlying, boolean sold, int qty, LocalDate opened, LocalDate closed, int fills,
                       double bought, double soldFor, double gross, Double charges, String chargesFrom, Double net,
                       boolean sure, Set<String> openedBy, Set<String> closedBy) {}

    /** Bought and not sold in the records, or the other way round ({@code qty} below zero). {@code value}: what was paid or received. */
    public record Rest(String contract, int qty, double value, LocalDate since, LocalDate expiry) {}

    public record Result(List<Trip> trips, List<Rest> rest) {}

    private static final Pattern OPTION = Pattern.compile("(\\S+) (\\d{2} [A-Z]{3} \\d{4}) ([\\d.]+) (CE|PE)");
    private static final DateTimeFormatter DAY = new DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern("dd MMM yyyy").toFormatter(Locale.ENGLISH);

    public static Result of(List<Fill> fills) {
        Map<String, List<Fill>> byContract = new LinkedHashMap<>();
        for (Fill f : fills) byContract.computeIfAbsent(f.exchange() + "|" + f.contract(), k -> new ArrayList<>()).add(f);
        List<Trip> trips = new ArrayList<>();
        List<Rest> rest = new ArrayList<>();
        for (var list : byContract.values()) pair(inOrder(list), trips, rest);
        trips.sort(Comparator.comparing(Trip::closed).thenComparing(Trip::opened).thenComparing(Trip::contract));
        return new Result(trips, rest);
    }

    /** Within a day by the clock when every fill of that day has one, otherwise by the exchange's rising trade number. */
    private static List<Fill> inOrder(List<Fill> fills) {
        Set<LocalDate> withoutClock = new LinkedHashSet<>();
        for (Fill f : fills) if (f.time() == null) withoutClock.add(f.day());
        Comparator<Fill> byNumber = Comparator.comparingInt((Fill f) -> f.tradeId().length()).thenComparing(Fill::tradeId);
        return fills.stream().sorted(Comparator.comparing(Fill::day).thenComparing((a, b) -> {
            int clock = withoutClock.contains(a.day()) ? 0 : a.time().compareTo(b.time());
            return clock != 0 ? clock : byNumber.compare(a, b);
        })).toList();
    }

    private static final class Open {
        int held, most, fills;
        double bought, sold, charges;
        boolean allCharges = true;
        LocalDate since, last;
        final Set<String> in = new LinkedHashSet<>(), out = new LinkedHashSet<>();
        int orders() { var all = new LinkedHashSet<>(in); all.addAll(out); return all.isEmpty() ? 2 : all.size(); }
    }

    private static void pair(List<Fill> fills, List<Trip> trips, List<Rest> rest) {
        Open now = new Open();
        String contract = fills.getFirst().contract();
        for (Fill f : fills) {
            int left = f.qty();
            while (left > 0) {
                int way = f.buy() ? 1 : -1;
                boolean closes = now.held != 0 && Integer.signum(now.held) != way;
                // A sale of more than is held ends this trade and begins the next one.
                int part = closes ? Math.min(left, Math.abs(now.held)) : left;
                if (now.held == 0) now.since = f.day();
                now.held += way * part;
                now.most = Math.max(now.most, Math.abs(now.held));
                now.fills++;
                now.last = f.day();
                double value = f.price().doubleValue() * part;
                if (f.buy()) now.bought += value; else now.sold += value;
                if (f.charges() == null) now.allCharges = false;
                else now.charges += f.charges().doubleValue() * part / f.qty();
                if (f.orderId() != null) (closes ? now.out : now.in).add(f.orderId());
                left -= part;
                if (now.held == 0) {
                    trips.add(trip(contract, now, closes && f.buy()));
                    now = new Open();
                }
            }
        }
        if (now.held != 0) rest.add(new Rest(contract, now.held, money(Math.abs(now.bought - now.sold)), now.since, expiry(contract)));
    }

    private static Trip trip(String contract, Open o, boolean sold) {
        double gross = o.sold - o.bought;
        Double charges = null;
        String from = "NOT_KNOWN";
        if (o.allCharges) {
            charges = money(o.charges);
            from = "BROKER";
        } else if (expiry(contract) != null) { // the estimate is for options; shares have other rates
            charges = Charges.estimate(o.bought, o.sold, o.orders());
            from = "ESTIMATE";
        }
        return new Trip(contract, contract.split(" ")[0], sold, o.most, o.since, o.last, o.fills, money(o.bought), money(o.sold), money(gross), charges, from,
            charges == null ? null : money(gross - charges), !sold || o.since.equals(o.last), o.in, o.out);
    }

    /** Null when the contract is not an option. */
    static LocalDate expiry(String contract) {
        var m = OPTION.matcher(contract);
        return m.matches() ? LocalDate.parse(m.group(2), DAY) : null;
    }

    static double money(double v) { return BigDecimal.valueOf(v).setScale(2, java.math.RoundingMode.HALF_UP).doubleValue(); }
}
