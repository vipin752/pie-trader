package com.pietrader.history;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.access.AccessException;

/** Takes trades in from the broker or from its statement. The same trade twice is one trade, wherever it came from. */
@Service
public class HistoryImport {

    static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    /** Options trade until 15:45. A reading before that does not cover its day. */
    static final LocalTime DAY_IS_OVER = LocalTime.of(15, 45);
    static final int PAGE = 1_000;

    private final HistoryRepository history;
    Clock clock = Clock.system(INDIA);

    public HistoryImport(HistoryRepository history) {
        this.history = history;
    }

    public record Owner(String email, String provider, String clientCode) {
        @Override public String toString() { return "Owner[hidden]"; }
    }

    /** One part of a statement. The same {@code importId} in every part; the days count as covered only after the {@code last} one. */
    public record Page(UUID importId, LocalDate from, LocalDate to, List<Fill> rows, int skipped, boolean last) {}

    public record Result(String accountId, int added, int known, int changed, int skipped, boolean finished) {}

    @Transactional
    public Result statement(Owner owner, Page page) {
        if (page.importId() == null || page.from() == null || page.to() == null || page.to().isBefore(page.from())) throw refused("The statement does not say which days it covers.");
        if (page.rows() == null || page.rows().size() > PAGE) throw refused("At most " + PAGE + " trades at a time.");
        if (page.to().isAfter(LocalDate.now(clock))) throw refused("The statement ends in the future.");
        for (Fill f : page.rows())
            if (f.day() == null || f.day().isBefore(page.from()) || f.day().isAfter(page.to()) || f.qty() <= 0 || f.price() == null || f.price().signum() < 0 || blank(f.tradeId()) || blank(f.contract())
                || blank(f.exchange()) || f.side() == null || !f.side().matches("BUY|SELL")) throw refused("A trade in this statement is not complete, so nothing of this part was taken.");
        String account = account(owner);
        var before = history.anImport(page.importId());
        if (before.isPresent() && (!before.get().accountId().equals(account) || before.get().finishedAt() != null)) throw refused("This statement was already read.");
        // The last day of a file that was downloaded during that day may be half a day.
        boolean whole = page.to().isBefore(LocalDate.now(clock)) || !LocalTime.now(clock).isBefore(DAY_IS_OVER);
        history.startImport(page.importId(), account, "STATEMENT", page.from(), page.to(), whole);
        return take(account, page.importId(), "STATEMENT", page.rows(), page.skipped(), page.last());
    }

    /** What the broker's API holds now: the trades, orders and positions of today. */
    @Transactional
    public Result today(Owner owner, JsonNode trades, JsonNode orders, JsonNode positions) {
        if (!"angel".equals(owner.provider())) throw refused("Only Angel One can be read so far.");
        var books = AngelBooks.read(trades, orders, positions);
        LocalDate today = LocalDate.now(clock);
        boolean tradingDay = today.getDayOfWeek() != DayOfWeek.SATURDAY && today.getDayOfWeek() != DayOfWeek.SUNDAY;
        String account = account(owner);
        UUID id = UUID.randomUUID();
        // A row that could not be read may be a missing trade, so that day does not count as covered.
        history.startImport(id, account, "BROKER_API", today, today, tradingDay && books.skipped() == 0 && !LocalTime.now(clock).isBefore(DAY_IS_OVER));
        books.orders().forEach(o -> history.saveOrder(account, o));
        history.replacePositions(account, books.positions());
        return take(account, id, "BROKER_API", books.fills(), books.skipped(), true);
    }

    private Result take(String account, UUID id, String source, List<Fill> rows, int skipped, boolean last) {
        int added = 0, known = 0, changed = 0;
        if (!rows.isEmpty()) {
            LocalDate from = rows.stream().map(Fill::day).min(LocalDate::compareTo).orElseThrow(), to = rows.stream().map(Fill::day).max(LocalDate::compareTo).orElseThrow();
            Map<Fill.Key, HistoryRepository.Stored> stored = new HashMap<>();
            for (var s : history.between(account, from, to)) stored.put(s.key(), s);
            Map<Fill.Key, Fill> seen = new HashMap<>();
            for (Fill f : rows) {
                if (seen.putIfAbsent(f.key(), f) != null) { known++; continue; }
                var before = stored.get(f.key());
                if (before == null) {
                    history.add(account, source, f);
                    added++;
                    continue;
                }
                boolean differs = before.qty() != f.qty() || before.price().compareTo(f.price()) != 0;
                // The statement is the broker's last word; a later look at the API never changes it.
                boolean replace = differs && source.equals("STATEMENT");
                history.complete(before.id(), f, replace);
                if (replace) changed++; else known++;
            }
        }
        history.count(id, added, known, changed, skipped, last);
        return new Result(account, added, known, changed, skipped, last);
    }

    private String account(Owner o) {
        if (blank(o.email()) || blank(o.provider()) || blank(o.clientCode())) throw refused("It is not known whose account this is.");
        String email = o.email().trim().toLowerCase(), code = o.clientCode().trim().toUpperCase(), id = accountId(email, o.provider(), code);
        history.lockAccount(id, email, o.provider(), mask(code));
        return id;
    }

    /** As connectionId() in the website's connections.ts, so that both name an account alike without its client code. */
    static String accountId(String email, String provider, String code) {
        try {
            String text = new ObjectMapper().writeValueAsString(List.of(email, provider, code));
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8))).substring(0, 24);
        } catch (NoSuchAlgorithmException | JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    static String mask(String code) { return code.length() < 5 ? "****" : code.substring(0, 2) + "****" + code.substring(code.length() - 2); }

    private static boolean blank(String s) { return s == null || s.isBlank(); }
    static AccessException refused(String why) { return new AccessException(HttpStatus.BAD_REQUEST, why); }
}
