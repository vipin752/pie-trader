package com.pietrader.history;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import com.pietrader.access.AccessException;

import lombok.RequiredArgsConstructor;

/** One person's own broker results. Every call names the person, who comes from their login and never from the request. */
@Service
@RequiredArgsConstructor
public class MyPerformance {

    static final int TRADES_A_PAGE = 50;

    private final HistoryRepository history;
    private final Reconciliation reconciliation;
    Clock clock = Clock.system(HistoryImport.INDIA);

    public record Gap(LocalDate from, LocalDate to, int weekdays) {}

    /** {@code missing}: weekdays from the first covered day until now without a full record. Market holidays are among them. */
    public record Coverage(LocalDate from, LocalDate to, int missingWeekdays, List<Gap> missing, Instant lastRead, Instant lastStatement, int unreadableRows) {}

    public record Account(String id, String provider, String mask, Coverage coverage) {}

    public enum By { PIE_TRADER, EXTERNAL }

    /** {@code r} only for PIE Trader's own trades: a broker does not know the first stop. */
    public record Trade(LocalDate opened, LocalDate closed, String contract, boolean sold, int qty, int fills, double bought, double soldFor, double gross, Double charges,
                        String chargesFrom, Double net, By by, Double r) {}

    /** Both for the same trades: those where the broker's own figure is known. */
    public record ChargesCheck(int trades, double broker, double estimate) {}

    public record NotCounted(int expired, double expiredPaid, int stillOpen, int soldWithoutPurchase, int notSure, double notSureGross, int withoutCharges, double withoutChargesGross) {}

    public record Part(By by, Figures figures, Double averageR, int tradesWithR) {}

    public record Unrealised(List<HistoryRepository.Open> positions, Double total, Instant readAt) {}

    public record View(List<Account> accounts, boolean consent, String account, List<String> underlyings, List<Part> parts, List<Double> curve, List<LocalDate> curveDays,
                       List<Figures.Period> daily, List<Figures.Period> weekly, List<Figures.Period> monthly, List<Figures.Period> yearly, Unrealised open,
                       NotCounted notCounted, ChargesCheck charges, int partlyFilledOrders, List<Reconciliation.Check> liveOrders, int trades, int page, int pages, List<Trade> list) {}

    /** {@code by}: null for all. The figures of PIE Trader's and other trades are always apart; nothing adds them up as one result of PIE Trader. */
    public View view(String email, String wanted, LocalDate from, LocalDate to, String underlying, By by, int page) {
        List<HistoryRepository.Account> accounts = history.accounts(email);
        List<Account> shown = accounts.stream().map(a -> new Account(a.id(), a.provider(), a.mask(), coverage(a.id()))).toList();
        if (accounts.isEmpty()) {
            return new View(List.of(), history.hasConsented(email), null, List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                new Unrealised(List.of(), null, null), new NotCounted(0, 0, 0, 0, 0, 0, 0, 0), null, 0, List.of(), 0, 0, 0, List.of());
        }
        String id = wanted == null ? accounts.getFirst().id()
            : accounts.stream().map(HistoryRepository.Account::id).filter(wanted::equals).findFirst().orElseThrow(() -> new AccessException(HttpStatus.NOT_FOUND, "That account is not yours or has no history."));
        List<Fill> fills = history.fills(id);
        var result = Trips.of(fills);
        Map<String, Reconciliation.PieOrder> pie = new HashMap<>();
        for (var o : reconciliation.ordersOf(email)) pie.put(o.orderId(), o);

        List<Trips.Trip> chosen = result.trips().stream()
            .filter(t -> from == null || !t.closed().isBefore(from)).filter(t -> to == null || !t.closed().isAfter(to))
            .filter(t -> underlying == null || t.underlying().equals(underlying))
            .filter(t -> by == null || by == (Reconciliation.byPie(t, pie.keySet()) ? By.PIE_TRADER : By.EXTERNAL)).toList();
        List<Trade> trades = chosen.stream().map(t -> trade(t, pie)).toList();
        List<Trade> counted = new ArrayList<>();
        for (int i = 0; i < chosen.size(); i++) if (chosen.get(i).sure() && trades.get(i).net() != null) counted.add(trades.get(i));

        List<Figures.Closed> closed = counted.stream().map(MyPerformance::closed).toList();
        List<Part> parts = new ArrayList<>();
        for (By b : By.values()) {
            var own = counted.stream().filter(t -> t.by() == b).toList();
            var rs = own.stream().map(Trade::r).filter(Objects::nonNull).mapToDouble(Double::doubleValue).toArray();
            if (!own.isEmpty()) parts.add(new Part(b, Figures.of(own.stream().map(MyPerformance::closed).toList(), 0), rs.length == 0 ? null : Figures.two(java.util.Arrays.stream(rs).average().orElseThrow()), rs.length));
        }
        List<Double> curve = new ArrayList<>();
        double total = 0;
        for (var c : closed) curve.add(Figures.two(total += c.net()));

        LocalDate today = LocalDate.now(clock);
        var rest = result.rest().stream().filter(r -> underlying == null || r.contract().startsWith(underlying + " ") || r.contract().equals(underlying)).toList();
        var expired = rest.stream().filter(r -> r.qty() > 0 && r.expiry() != null && r.expiry().isBefore(today)).toList();
        var unsure = chosen.stream().filter(t -> !t.sure()).toList();
        var noCharges = chosen.stream().filter(t -> t.sure() && t.net() == null).toList();
        var exact = chosen.stream().filter(t -> t.chargesFrom().equals("BROKER") && Trips.expiry(t.contract()) != null).toList();
        var open = history.positions(id);
        int pages = Math.max(1, (trades.size() + TRADES_A_PAGE - 1) / TRADES_A_PAGE), at = Math.clamp(page, 1, pages);
        return new View(shown, history.hasConsented(email), id, result.trips().stream().map(Trips.Trip::underlying).collect(Collectors.toCollection(TreeSet::new)).stream().toList(), parts, curve,
            closed.stream().map(Figures.Closed::day).toList(), Figures.by(d -> d, closed), Figures.by(Figures::week, closed), Figures.by(Figures::month, closed), Figures.by(Figures::year, closed),
            new Unrealised(open, open.isEmpty() || open.stream().anyMatch(p -> p.unrealised() == null) ? null : Figures.two(open.stream().mapToDouble(p -> p.unrealised().doubleValue()).sum()),
                open.isEmpty() ? null : open.getFirst().readAt()),
            new NotCounted(expired.size(), Figures.two(expired.stream().mapToDouble(Trips.Rest::value).sum()), (int) rest.stream().filter(r -> r.qty() > 0).count() - expired.size(),
                (int) rest.stream().filter(r -> r.qty() < 0).count(), unsure.size(), sum(unsure), noCharges.size(), sum(noCharges)),
            exact.isEmpty() ? null : new ChargesCheck(exact.size(), Figures.two(exact.stream().mapToDouble(Trips.Trip::charges).sum()),
                Figures.two(exact.stream().mapToDouble(t -> com.pietrader.execution.Charges.estimate(t.bought(), t.soldFor(), orders(t))).sum())),
            history.partlyFilled(id), Reconciliation.check(List.copyOf(pie.values()), fills, covered(history.finished(id))), trades.size(), at, pages,
            trades.reversed().stream().skip((at - 1L) * TRADES_A_PAGE).limit(TRADES_A_PAGE).toList());
    }

    public void delete(String email, String account) {
        if (!history.delete(account, email)) throw new AccessException(HttpStatus.NOT_FOUND, "That account is not yours or has no history.");
    }

    private static int orders(Trips.Trip t) {
        var all = new HashSet<>(t.openedBy());
        all.addAll(t.closedBy());
        return all.isEmpty() ? 2 : all.size();
    }

    private static double sum(List<Trips.Trip> trips) { return Figures.two(trips.stream().mapToDouble(Trips.Trip::gross).sum()); }
    private static Figures.Closed closed(Trade t) { return new Figures.Closed(t.closed(), t.gross(), t.net()); }

    private static Trade trade(Trips.Trip t, Map<String, Reconciliation.PieOrder> pie) {
        boolean own = Reconciliation.byPie(t, pie.keySet());
        Double r = null;
        if (own && t.net() != null && !t.sold()) {
            Double stop = pie.get(t.openedBy().iterator().next()).firstStop();
            double risk = stop == null ? 0 : t.bought() - stop * t.qty();
            if (t.openedBy().size() == 1 && risk > 0) r = Figures.two(t.net() / risk);
        }
        return new Trade(t.opened(), t.closed(), t.contract(), t.sold(), t.qty(), t.fills(), t.bought(), t.soldFor(), t.gross(), t.charges(), t.chargesFrom(), t.net(), own ? By.PIE_TRADER : By.EXTERNAL, r);
    }

    // ---------- Which days the records cover ----------

    static Set<LocalDate> covered(List<HistoryRepository.Import> imports) {
        Set<LocalDate> days = new HashSet<>();
        for (var i : imports) {
            LocalDate last = i.whole() ? i.toDay() : i.toDay().minusDays(1);
            for (LocalDate d = i.fromDay(); !d.isAfter(last); d = d.plusDays(1)) days.add(d);
        }
        return days;
    }

    private Coverage coverage(String account) {
        var imports = history.finished(account);
        Set<LocalDate> days = covered(imports);
        Instant api = last(imports, "BROKER_API"), file = last(imports, "STATEMENT");
        int unreadable = imports.isEmpty() ? 0 : imports.getFirst().skipped(); // of the newest reading; an old row would be counted at each one
        if (days.isEmpty()) return new Coverage(null, null, 0, List.of(), api, file, unreadable);
        LocalDate first = days.stream().min(Comparator.naturalOrder()).orElseThrow(), today = LocalDate.now(clock);
        LocalDate until = LocalTime.now(clock).isBefore(HistoryImport.DAY_IS_OVER) ? today.minusDays(1) : today;
        List<Gap> gaps = new ArrayList<>();
        LocalDate start = null, end = null;
        int count = 0, all = 0;
        for (LocalDate d = first; !d.isAfter(until.plusDays(1)); d = d.plusDays(1)) {
            boolean weekend = d.getDayOfWeek() == DayOfWeek.SATURDAY || d.getDayOfWeek() == DayOfWeek.SUNDAY;
            if (!d.isAfter(until) && weekend) continue;
            if (!d.isAfter(until) && !days.contains(d)) {
                start = start == null ? d : start;
                end = d;
                count++;
            } else if (start != null) {
                gaps.add(new Gap(start, end, count));
                all += count;
                start = null;
                count = 0;
            }
        }
        return new Coverage(first, days.stream().max(Comparator.naturalOrder()).orElseThrow(), all, gaps.reversed(), api, file, unreadable);
    }

    private static Instant last(List<HistoryRepository.Import> imports, String source) {
        return imports.stream().filter(i -> i.source().equals(source)).map(HistoryRepository.Import::finishedAt).max(Comparator.naturalOrder()).orElse(null);
    }
}
