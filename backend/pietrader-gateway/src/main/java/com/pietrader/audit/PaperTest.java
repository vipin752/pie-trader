package com.pietrader.audit;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.history.Figures;

import lombok.RequiredArgsConstructor;

/**
 * The two weeks of paper trading before anybody may think about real orders: what happened, and whether it was what should have
 * happened. It reads what other parts wrote down at the time and decides nothing. No outcome here opens live orders.
 */
@Service
@RequiredArgsConstructor
public class PaperTest {

    static final int SESSIONS = 10, MINUTES = 375, ENOUGH_MINUTES = 356; // 95% of a day
    /** A paper result this far from the calculated one, in R, has to be explained. */
    private static final double FAR = 0.5;
    private static final LocalTime SOLD_BY = LocalTime.of(15, 11);

    private final JdbcClient db;
    private final AuditLog audit;
    private final Holidays holidays;
    private final PythonAnalyticsClient python;
    private Clock clock = Clock.system(AuditLog.INDIA);

    public enum Verdict { NOT_STARTED, RUNNING, EXTEND, READY_FOR_REVIEW }

    public record Session(LocalDate day, int liveMinutes, int gaps, int longestGap, boolean counts, int setups, int plans, int trades) {}

    /** {@code ok} is null when there was nothing to check yet. */
    public record Check(String name, Boolean ok, String detail) {}

    public record Trade(LocalDate day, String option, int play, int lots, double gross, double charges, double net, Double r, String reason, boolean byHand,
                        Double expectedR, String expectedEnd, Double entrySlip, Double spreadPercent, Double exitSlip) {}

    public record Plan(int play, Figures rupees, Double averageR) {}

    /** {@code missed}: in the broker's finished candles and not found live on a day that counts. {@code notConfirmed}: the other way round. */
    public record Signals(boolean ready, int found, int refusedByRules, int sent, int bought, int refusedAfterwards, Map<String, Integer> reasons, int missed, int notConfirmed, List<String> missedAt) {}

    public record Costs(int purchases, Double averageSpreadPercent, Double averageEntrySlip, int sales, Double averageExitSlip, Double worstExitSlip) {}

    public record View(Verdict verdict, String says, LocalDate from, LocalDate to, int sessionsNeeded, int sessionsCounted, List<Session> sessions, Signals signals,
                       Figures result, Double averageR, List<Plan> plans, List<Trade> trades, Costs costs, List<Check> checks, List<AuditLog.Event> problems) {}

    private record Row(String orderId, Long recordedAt, Long exitAt, String symbol, String strike, Integer play, Integer lots, Integer quantity, Double entry, Double firstStop, Double pnl, Double charges,
                       String exitReason, String strategy, Boolean closed) {
        LocalDateTime opened() { return Instant.ofEpochMilli(recordedAt).atZone(AuditLog.INDIA).toLocalDateTime(); }
        LocalDateTime ended() { return exitAt == null ? null : Instant.ofEpochMilli(exitAt).atZone(AuditLog.INDIA).toLocalDateTime(); }
    }

    public void startToday() {
        LocalDate today = LocalDate.now(clock);
        audit.startPaperTest(today);
        audit.add("PAPER_TEST_STARTED", AuditLog.Severity.INFO, null, null, "The paper test counts from " + today + ".", Map.of());
    }

    public View view() {
        LocalDate from = audit.paperTestStart(), today = LocalDate.now(clock);
        if (from == null || from.isAfter(today))
            return new View(Verdict.NOT_STARTED, "It starts by itself with the first market day that has live prices.", from, null, SESSIONS, 0, List.of(), null, null, null, List.of(), List.of(), null, List.of(), List.of());

        List<AuditLog.Event> events = audit.between(from, today);
        List<Row> rows = trades(from);
        JsonNode setups = python.validation("NIFTY", from, today);
        Map<String, AuditLog.Event> opened = new LinkedHashMap<>();   // by order number
        Map<String, List<AuditLog.Event>> sales = new HashMap<>();
        for (var e : events) {
            if (e.kind().equals("PLAN_OPENED")) opened.put(e.data().path("orderId").asText(), e);
            if (e.kind().equals("SOLD")) sales.computeIfAbsent(e.data().path("orderId").asText(), k -> new ArrayList<>()).add(e);
        }
        Map<String, JsonNode> bySetup = new HashMap<>();
        if (setups != null) for (JsonNode s : setups.path("setups")) bySetup.put(s.path("id").asText(), s);

        List<Session> sessions = sessions(from, today, setups, rows);
        Set<LocalDate> counting = sessions.stream().filter(Session::counts).map(Session::day).collect(Collectors.toSet());
        List<Trade> trades = rows.stream().filter(r -> Boolean.TRUE.equals(r.closed()) && r.pnl() != null).map(r -> trade(r, opened.get(r.orderId()), sales.getOrDefault(r.orderId(), List.of()), bySetup)).toList();
        List<Trade> own = trades.stream().filter(t -> !t.byHand()).toList();
        List<Check> checks = checks(events, rows, opened, setups, own, today);

        boolean failed = checks.stream().anyMatch(c -> Boolean.FALSE.equals(c.ok()));
        boolean enough = counting.size() >= SESSIONS;
        Verdict verdict = !enough ? Verdict.RUNNING : failed ? Verdict.EXTEND : Verdict.READY_FOR_REVIEW;
        String says = switch (verdict) {
            case RUNNING -> "%d of %d sessions so far.%s".formatted(counting.size(), SESSIONS, failed ? " A check has failed; it has to be repaired, and the test may have to be longer." : "");
            case EXTEND -> "There are enough sessions, but a check has failed. Repair it and go on with paper trading.";
            default -> "Enough sessions and no failed check. The owner and the team now read the report. Live orders stay locked: opening them is a separate decision.";
        };
        return new View(verdict, says, from, today, SESSIONS, counting.size(), sessions, signals(setups, events, counting), own.isEmpty() ? null : Figures.of(closed(own), 0), average(own.stream().map(Trade::r)),
            plans(own), trades.reversed(), costs(opened.values(), sales), checks,
            events.stream().filter(e -> e.severity() != AuditLog.Severity.INFO).sorted(Comparator.comparingLong(AuditLog.Event::id).reversed()).limit(100).toList());
    }

    private List<Row> trades(LocalDate from) {
        return db.sql("""
                SELECT trade_id AS order_id, recorded_at, exit_at, symbol, strike, play, lots, quantity, entry, first_stop, pnl, charges, exit_reason, strategy, is_closed AS closed
                FROM public.trade_journal WHERE mode = 'PAPER' AND recorded_at >= :from ORDER BY recorded_at""")
            .param("from", from.atStartOfDay(AuditLog.INDIA).toInstant().toEpochMilli()).query(Row.class).list();
    }

    private List<Session> sessions(LocalDate from, LocalDate today, JsonNode setups, List<Row> rows) {
        Map<LocalDate, int[]> found = new HashMap<>();
        if (setups != null) for (JsonNode s : setups.path("setups")) {
            if (!s.path("live").asBoolean()) continue;
            int[] n = found.computeIfAbsent(day(s), k -> new int[2]);
            n[0]++;
            if (s.path("sent").asBoolean()) n[1]++;
        }
        boolean over = !LocalTime.now(clock).isBefore(LocalTime.of(15, 30));
        return audit.marketDays(from).stream().map(d -> {
            int[] n = found.getOrDefault(d.day(), new int[2]);
            boolean finished = d.day().isBefore(today) || over;
            return new Session(d.day(), d.liveMinutes(), d.gaps(), d.longestGap(), finished && d.liveMinutes() >= ENOUGH_MINUTES && holidays.isTradingDay(d.day()), n[0], n[1],
                (int) rows.stream().filter(r -> r.opened().toLocalDate().equals(d.day())).count());
        }).toList();
    }

    private static LocalDate day(JsonNode setup) { return LocalDate.parse(setup.path("at").asText().substring(0, 10)); }

    private Trade trade(Row r, AuditLog.Event open, List<AuditLog.Event> sales, Map<String, JsonNode> setups) {
        double charges = r.charges() == null ? 0 : r.charges(), risk = r.entry() == null || r.firstStop() == null || r.quantity() == null ? 0 : (r.entry() - r.firstStop()) * r.quantity();
        JsonNode setup = open == null || open.planId() == null ? null : setups.get(open.planId());
        JsonNode d = open == null ? null : open.data();
        // The calculated result belongs to the plan that Python asked for. Java may have made it smaller for lack of money.
        boolean comparable = setup != null && setup.hasNonNull("expectedR") && setup.path("plan").asInt() == (r.play() == null ? 0 : r.play());
        return new Trade(r.ended().toLocalDate(), r.symbol() + " " + r.strike(), r.play() == null ? 0 : r.play(), r.lots() == null ? 0 : r.lots(), two(r.pnl()), two(charges), two(r.pnl() - charges),
            risk <= 0 ? null : two((r.pnl() - charges) / risk), r.exitReason(), "MANUAL".equals(r.strategy()), comparable ? two(setup.path("expectedR").asDouble()) : null,
            comparable ? setup.path("expectedEnd").asText() : null, d == null || !d.hasNonNull("lastPrice") ? null : two(d.path("entry").asDouble() - d.path("lastPrice").asDouble()),
            d == null || !d.hasNonNull("spreadPercent") ? null : d.path("spreadPercent").asDouble(), average(slips(sales).stream()));
    }

    /** What a sale brought less than its stop or target, for each unit. Negative: more. */
    private static List<Double> slips(List<AuditLog.Event> sales) {
        return sales.stream().map(AuditLog.Event::data).filter(d -> d.hasNonNull("level")).map(d -> d.path("level").asDouble() - d.path("price").asDouble()).toList();
    }

    private static List<Plan> plans(List<Trade> own) {
        Map<Integer, List<Trade>> by = own.stream().collect(Collectors.groupingBy(Trade::play, TreeMap::new, Collectors.toList()));
        return by.entrySet().stream().map(e -> new Plan(e.getKey(), Figures.of(closed(e.getValue()), 0), average(e.getValue().stream().map(Trade::r)))).toList();
    }

    private static List<Figures.Closed> closed(List<Trade> trades) { return trades.stream().map(t -> new Figures.Closed(t.day(), t.gross(), t.net())).toList(); }

    private Signals signals(JsonNode setups, List<AuditLog.Event> events, Set<LocalDate> counting) {
        if (setups == null) return new Signals(false, 0, 0, 0, 0, 0, Map.of(), 0, 0, List.of());
        int found = 0, rules = 0, sent = 0, missed = 0, unconfirmed = 0;
        Map<String, Integer> why = new TreeMap<>();
        List<String> missedAt = new ArrayList<>();
        LocalDate today = LocalDate.now(clock);
        for (JsonNode s : setups.path("setups")) {
            boolean live = s.path("live").asBoolean(), replayed = s.path("replayed").asBoolean();
            if (live) {
                found++;
                if (s.path("sent").asBoolean()) sent++;
                else { rules++; why.merge(s.path("reason").asText("No reason was given."), 1, Integer::sum); }
            }
            // Today's finished candles are read again only at the next connection.
            if (!counting.contains(day(s)) || !day(s).isBefore(today)) continue;
            if (!live) { missed++; missedAt.add(s.path("at").asText()); }
            if (live && !replayed) unconfirmed++;
        }
        int bought = 0, refused = 0;
        for (var e : events) {
            if (e.data().path("byHand").asBoolean()) continue;
            if (e.kind().equals("PLAN_OPENED")) bought++;
            if (e.kind().equals("PLAN_REFUSED")) { refused++; why.merge(e.message(), 1, Integer::sum); }
        }
        return new Signals(true, found, rules, sent, bought, refused, why, missed, unconfirmed, missedAt);
    }

    private static Costs costs(java.util.Collection<AuditLog.Event> opened, Map<String, List<AuditLog.Event>> sales) {
        List<Double> out = slips(sales.values().stream().flatMap(List::stream).toList());
        return new Costs(opened.size(), average(opened.stream().map(AuditLog.Event::data).filter(d -> d.hasNonNull("spreadPercent")).map(d -> d.path("spreadPercent").asDouble())),
            average(opened.stream().map(AuditLog.Event::data).filter(d -> d.hasNonNull("lastPrice")).map(d -> d.path("entry").asDouble() - d.path("lastPrice").asDouble())), out.size(), average(out.stream()),
            out.stream().max(Comparator.naturalOrder()).map(PaperTest::two).orElse(null));
    }

    // ---------- What must never happen ----------

    private List<Check> checks(List<AuditLog.Event> events, List<Row> rows, Map<String, AuditLog.Event> opened, JsonNode setups, List<Trade> own, LocalDate today) {
        List<Check> out = new ArrayList<>();
        var bought = List.copyOf(opened.values());
        boolean any = !bought.isEmpty();

        int live = db.sql("SELECT count(*) FROM public.trade_execution WHERE mode = 'LIVE' AND entry_time >= :from").param("from", audit.paperTestStart().atStartOfDay(AuditLog.INDIA).toInstant().toEpochMilli()).query(Integer.class).single();
        out.add(new Check("No live order was placed", live == 0, live == 0 ? "None." : live + " live orders are in the record."));

        var ids = bought.stream().map(AuditLog.Event::planId).filter(Objects::nonNull).toList();
        int twice = ids.size() - new HashSet<>(ids).size();
        List<String> overlap = new ArrayList<>();
        Map<String, Row> last = new HashMap<>();
        for (Row r : rows) {
            Row before = last.put(r.symbol(), r);
            if (before != null && (before.ended() == null || before.ended().isAfter(r.opened()))) overlap.add(r.symbol() + " " + r.opened());
        }
        out.add(new Check("No trade was opened twice", any ? twice == 0 && overlap.isEmpty() : null, !any ? "No trade yet." : twice == 0 && overlap.isEmpty() ? bought.size() + " purchases, each once and one at a time."
            : twice + " plans were bought twice; two open at once: " + overlap));

        List<String> notAllowed = new ArrayList<>(), overLimit = new ArrayList<>();
        int withLimits = 0;
        for (var e : bought) {
            Integer yes = db.sql("SELECT count(*) FROM risk.risk_decision_log WHERE trade_id = :id AND allowed").param("id", e.planId()).query(Integer.class).single();
            if (yes != 1) notAllowed.add(e.data().path("option").asText() + " " + time(e));
            JsonNode l = e.data().path("limits");
            if (!l.hasNonNull("dailyLimit")) continue;
            withLimits++;
            double day = l.path("dailyLimit").asDouble() + Math.min(0, l.path("today").asDouble()) - l.path("openRisk").asDouble(), week = l.path("weeklyLimit").asDouble() + Math.min(0, l.path("week").asDouble()) - l.path("openRisk").asDouble();
            // The week's limit binds only after a loss in it, as in the Risk Engine.
            if (day < -1 || l.path("week").asDouble() < 0 && week < -1 || l.path("trades").asInt() > l.path("maxTrades").asInt()) overLimit.add(e.data().path("option").asText() + " " + time(e));
        }
        out.add(new Check("The Risk Engine allowed every purchase", any ? notAllowed.isEmpty() : null, !any ? "No trade yet." : notAllowed.isEmpty() ? "One yes for each of " + bought.size() + "." : "Without exactly one yes: " + notAllowed));
        out.add(new Check("Daily limit, weekly limit and trades a day were kept", withLimits > 0 ? overLimit.isEmpty() : null, withLimits == 0 ? "No trade yet." : overLimit.isEmpty() ? "Checked at each of " + withLimits + " purchases." : "Over a limit: " + overLimit));

        List<String> money = new ArrayList<>();
        int compared = 0;
        for (Row r : rows) {
            var e = opened.get(r.orderId());
            if (!Boolean.TRUE.equals(r.closed()) || r.pnl() == null || e == null) continue;
            var kept = db.sql("SELECT pnl_inr, charges_inr FROM risk.risk_trade WHERE trade_id = :id AND closed_at IS NOT NULL").param("id", e.planId()).query((x, n) -> new double[] {x.getDouble(1), x.getDouble(2)}).optional();
            compared++;
            if (kept.isEmpty() || Math.abs(kept.get()[0] - r.pnl()) > 0.01 || Math.abs(kept.get()[1] - (r.charges() == null ? 0 : r.charges())) > 0.01) money.add(r.symbol() + " " + r.strike() + " " + r.opened().toLocalDate());
        }
        out.add(new Check("Journal and Risk Engine have the same results", compared > 0 ? money.isEmpty() : null, compared == 0 ? "No closed trade yet." : money.isEmpty() ? compared + " trades agree, also in charges." : "Different: " + money));

        List<String> late = rows.stream().filter(r -> r.ended() == null ? r.opened().toLocalDate().isBefore(today) : !r.ended().toLocalDate().equals(r.opened().toLocalDate()) || r.ended().toLocalTime().isAfter(SOLD_BY))
            .map(r -> r.symbol() + " " + r.strike() + " " + r.opened().toLocalDate()).toList();
        out.add(new Check("Everything was sold by 3:10 pm the same day", rows.isEmpty() ? null : late.isEmpty(), rows.isEmpty() ? "No trade yet." : late.isEmpty() ? "Yes." : "Not: " + late));

        if (setups != null) {
            Set<String> answered = events.stream().filter(e -> e.kind().startsWith("PLAN_")).map(AuditLog.Event::planId).filter(Objects::nonNull).collect(Collectors.toSet());
            List<String> silent = new ArrayList<>();
            int sent = 0;
            for (JsonNode s : setups.path("setups")) if (s.path("sent").asBoolean()) { sent++; if (!answered.contains(s.path("id").asText())) silent.add(s.path("at").asText()); }
            out.add(new Check("Every plan of Python got an answer", sent == 0 ? null : silent.isEmpty(), sent == 0 ? "No plan yet." : silent.isEmpty() ? sent + " plans, all answered." : "No answer to: " + silent));
        }

        var measured = own.stream().filter(t -> t.expectedR() != null && t.r() != null).toList();
        var far = measured.stream().filter(t -> Math.abs(t.r() - t.expectedR()) > FAR).map(t -> "%s %s: %.2f R, calculated %.2f R".formatted(t.day(), t.option(), t.r(), t.expectedR())).toList();
        out.add(new Check("Paper results are near the calculated ones", measured.isEmpty() ? null : far.isEmpty(), measured.isEmpty() ? "The calculation follows with the next connection after the trade."
            : far.isEmpty() ? measured.size() + " trades within " + FAR + " R." : "To be explained: " + String.join("; ", far)));
        return out;
    }

    private static String time(AuditLog.Event e) { return LocalDateTime.ofInstant(e.at(), AuditLog.INDIA).withNano(0).toString(); }

    private static Double average(java.util.stream.Stream<Double> values) {
        var v = values.filter(Objects::nonNull).toList();
        return v.isEmpty() ? null : two(v.stream().mapToDouble(Double::doubleValue).average().orElseThrow());
    }

    private static double two(double v) { double r = Math.round(v * 100) / 100.0; return r == 0 ? 0 : r; }
}
