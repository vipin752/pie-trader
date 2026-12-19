package com.pietrader.desk;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Event;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.client.PythonAnalyticsClient;

import lombok.RequiredArgsConstructor;

/**
 * Every trade card of a week, day by day, bought or not. Python keeps the cards for good and the record keeps what became of them;
 * this only puts both together. It orders nothing, and no card on it can be bought: a new chance is a new card with a new number.
 */
@Service
@RequiredArgsConstructor
public class CardBoard {

    /** A card that has no earlier end of its own is over at this time of its day. */
    private static final LocalTime DAY_OVER = LocalTime.of(21, 0);
    /** The trade was good enough, and the moment was gone. Everything else that Java refuses is a rule. */
    private static final List<String> TOO_LATE = List.of("The plan is too old", "already moved away", "No live price");

    private final AuditLog audit;
    private final Holidays holidays;
    private final PythonAnalyticsClient python;
    private Clock clock = Clock.system(AuditLog.INDIA);

    /** REFUSED: a rule or the Risk Engine said no. That is neither a missed chance nor an expired one. */
    public enum Status { AVAILABLE, EXECUTED_PAPER, EXECUTED_LIVE, SKIPPED, MISSED, REFUSED, INVALIDATED, EXPIRED }

    /** One step in the life of a card. */
    public record Step(LocalDateTime at, String what, String note) {}

    /** What was really bought and sold, from the record. {@code net} is null while the trade is open. */
    public record Execution(boolean open, String option, Double entry, Integer lots, Integer quantity, Integer sold, Double exit, Double gross, Double charges, Double net) {}

    public record BoardCard(JsonNode card, Status status, String why, LocalDateTime since, boolean maySkip, Execution execution, List<Step> steps) {}

    /** {@code trading} is false for a day outside the calendar that has cards all the same: they are never hidden. */
    public record Day(LocalDate day, boolean trading, List<BoardCard> cards) {}

    public record Week(LocalDate monday, LocalDate today, LocalDate selected, List<Day> days, LocalDate earlier, LocalDate later) {}

    /** @param in any day of the week; null for the week of the newest trading day */
    public Week week(LocalDate in) {
        LocalDateTime now = LocalDateTime.now(clock);
        LocalDate today = now.toLocalDate(), current = latestTradingDay(today);
        LocalDate monday = (in == null ? current : in).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)), sunday = monday.plusDays(6);
        JsonNode found = cards(monday, sunday);

        Map<String, List<Event>> events = new HashMap<>();
        for (Event e : audit.between(monday, sunday)) if (e.planId() != null) events.computeIfAbsent(e.planId(), k -> new ArrayList<>()).add(e);
        Map<LocalDate, List<BoardCard>> byDay = new TreeMap<>();
        for (LocalDate d = monday; !d.isAfter(sunday); d = d.plusDays(1)) if (holidays.isTradingDay(d)) byDay.put(d, new ArrayList<>());
        for (JsonNode c : found.path("cards"))
            byDay.computeIfAbsent(LocalDateTime.parse(c.path("found_at").asText()).toLocalDate(), d -> new ArrayList<>()).add(read(c, events.getOrDefault(c.path("id").asText(), List.of()), now));

        List<Day> days = byDay.entrySet().stream().map(d -> new Day(d.getKey(), holidays.isTradingDay(d.getKey()), d.getValue())).toList();
        LocalDate selected = byDay.containsKey(current) ? current
            : days.stream().filter(d -> !d.cards().isEmpty()).map(Day::day).reduce((a, b) -> b).orElse(days.isEmpty() ? null : days.getLast().day());
        LocalDate thisMonday = current.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        String oldest = found.path("oldest").asText("");
        return new Week(monday, today, selected, days,
            !oldest.isEmpty() && !oldest.equals("null") && LocalDate.parse(oldest).isBefore(monday) ? monday.minusWeeks(1) : null, monday.isBefore(thisMonday) ? monday.plusWeeks(1) : null);
    }

    /** The owner leaves a card alone on purpose. Only for a card of today that was not bought; it is kept in the record, and nothing else changes. */
    public void skip(String id) {
        LocalDateTime now = LocalDateTime.now(clock);
        for (JsonNode c : cards(now.toLocalDate(), now.toLocalDate()).path("cards")) {
            if (!c.path("id").asText().equals(id)) continue;
            var events = audit.between(now.toLocalDate(), now.toLocalDate()).stream().filter(e -> id.equals(e.planId())).toList();
            if (!read(c, events, now).maySkip()) throw new ResponseStatusException(HttpStatus.CONFLICT, "This card is over or was bought, so it cannot be skipped.");
            audit.add("CARD_SKIPPED", Severity.INFO, c.path("symbol").asText(), id, "Skipped by you.", Map.of());
            return;
        }
        throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Only a card of today can be skipped.");
    }

    private JsonNode cards(LocalDate first, LocalDate last) {
        JsonNode found = python.cards(first, last);
        if (found == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "The intelligence service does not answer, so the cards cannot be read.");
        return found;
    }

    private LocalDate latestTradingDay(LocalDate day) {
        while (!holidays.isTradingDay(day)) day = day.minusDays(1);
        return day;
    }

    static BoardCard read(JsonNode c, List<Event> events, LocalDateTime now) {
        JsonNode card = c.path("card");
        LocalDateTime found = LocalDateTime.parse(c.path("found_at").asText()), dayEnd = found.toLocalDate().atTime(DAY_OVER);
        LocalDateTime until = time(card.path("valid_until"), dayEnd), broken = time(c.path("broken_at"), null);
        if (until.isAfter(dayEnd)) until = dayEnd;
        boolean sent = card.path("traded").asBoolean();
        Event opened = last(events, "PLAN_OPENED"), refused = last(events, "PLAN_REFUSED"), skipped = last(events, "CARD_SKIPPED");
        List<Step> steps = new ArrayList<>();
        steps.add(new Step(found, "Setup confirmed", "A closed candle met every rule of the chart."));
        if (sent) steps.add(new Step(found, "Plan sent", "To the Risk Engine, valid until " + until.toLocalTime() + "."));
        for (Event e : events) {
            LocalDateTime at = LocalDateTime.ofInstant(e.at(), AuditLog.INDIA);
            switch (e.kind()) {
                case "PLAN_OPENED" -> steps.add(new Step(at, "Risk approved and filled", e.message()));
                case "PLAN_REFUSED" -> steps.add(new Step(at, "Refused", e.message()));
                case "CARD_SKIPPED" -> steps.add(new Step(at, "Skipped", e.message()));
                case "SOLD" -> steps.add(new Step(at, e.data().path("last").asBoolean(true) ? "Closed" : "Partly booked", e.message()));
                default -> { }
            }
        }

        String reason = card.path("reason").asText("");
        // Never bought by a rule's choice, or only to look at: the first has its answer at once, the second waits out its time.
        boolean onlyLook = !sent && reason.startsWith("Watch only");
        Status status;
        String why;
        LocalDateTime since;
        if (opened != null) {
            status = "PAPER".equals(opened.data().path("mode").asText("PAPER")) ? Status.EXECUTED_PAPER : Status.EXECUTED_LIVE;
            why = opened.message();
            since = at(opened);
        } else if (skipped != null) {
            status = Status.SKIPPED;
            why = skipped.message();
            since = at(skipped);
        } else if (refused != null) {
            String said = refused.message();
            status = TOO_LATE.stream().anyMatch(said::contains) ? Status.MISSED : Status.REFUSED;
            why = said;
            since = at(refused);
        } else if (!sent && !onlyLook) {
            status = Status.REFUSED;
            why = reason.isBlank() ? "A rule said no." : reason;
            since = found;
        } else if (broken != null && broken.isBefore(until)) {
            status = Status.INVALIDATED;
            why = "The index went through the stop before anything was bought.";
            since = broken;
            steps.add(new Step(broken, "Invalidated", why));
        } else if (now.isBefore(until)) {
            status = Status.AVAILABLE;
            why = onlyLook ? reason : "Waiting for the Risk Engine and a price.";
            since = found;
        } else if (onlyLook) {
            status = Status.EXPIRED;
            why = "Only to look at. Its time was over at " + until.toLocalTime() + ".";
            since = until;
            steps.add(new Step(until, "Expired", why));
        } else {
            status = Status.MISSED;
            why = "The plan was sent and no answer came before " + until.toLocalTime() + ".";
            since = until;
            steps.add(new Step(until, "Missed", why));
        }
        steps.sort(java.util.Comparator.comparing(Step::at));
        return new BoardCard(c, status, why, since, status == Status.AVAILABLE && now.isBefore(until), opened == null ? null : execution(opened, events), steps);
    }

    private static Execution execution(Event opened, List<Event> events) {
        var o = opened.data();
        int sold = 0;
        Event end = null;
        for (Event e : events) {
            if (!e.kind().equals("SOLD")) continue;
            sold += e.data().path("quantity").asInt();
            if (e.data().path("last").asBoolean(true)) end = e;
        }
        Double gross = end == null ? null : number(end, "gross"), charges = end == null ? null : number(end, "charges");
        return new Execution(end == null, o.path("option").asText(), number(opened, "entry"), o.path("lots").asInt(), o.path("quantity").asInt(), sold, end == null ? null : number(end, "price"),
            gross, charges, gross == null || charges == null ? null : Math.round((gross - charges) * 100) / 100.0);
    }

    private static Double number(Event e, String name) { return e.data().path(name).isNumber() ? e.data().path(name).asDouble() : null; }

    private static Event last(List<Event> events, String kind) { return events.stream().filter(e -> e.kind().equals(kind)).reduce((a, b) -> b).orElse(null); }

    private static LocalDateTime at(Event e) { return LocalDateTime.ofInstant(e.at(), AuditLog.INDIA); }

    /** Python writes India's time, sometimes with fractions. */
    private static LocalDateTime time(JsonNode value, LocalDateTime otherwise) { return value.isTextual() ? LocalDateTime.parse(value.asText()) : otherwise; }
}
