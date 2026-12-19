package com.pietrader.desk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.server.ResponseStatusException;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Event;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.desk.CardBoard.BoardCard;
import com.pietrader.desk.CardBoard.Status;

/** Monday 14 to Friday 18 December 2026, and the week after with Christmas on its Friday. */
class CardBoardTest {

    private static final LocalDate MON = LocalDate.of(2026, 12, 14), TUE = MON.plusDays(1), NEXT = MON.plusWeeks(1);
    private final ObjectMapper json = new ObjectMapper();
    private final AuditLog audit = mock(AuditLog.class);
    private final PythonAnalyticsClient python = mock(PythonAnalyticsClient.class);
    private final CardBoard board = new CardBoard(audit, new Holidays(audit), python);
    private final ArrayNode cards = json.createArrayNode();
    private final List<Event> events = new ArrayList<>();

    @BeforeEach
    void stored() {
        when(audit.holidays()).thenReturn(Set.of(LocalDate.of(2026, 12, 25)));
        when(python.cards(any(), any())).thenAnswer(i -> {
            var out = json.createObjectNode();
            if (!cards.isEmpty()) out.put("oldest", MON.toString());
            var those = out.putArray("cards");
            for (var c : cards) if (within(LocalDateTime.parse(c.path("found_at").asText()).toLocalDate(), i.getArgument(0), i.getArgument(1))) those.add(c);
            return out;
        });
        when(audit.between(any(), any())).thenAnswer(i -> events.stream().filter(e -> within(LocalDate.ofInstant(e.at(), AuditLog.INDIA), i.getArgument(0), i.getArgument(1))).toList());
    }

    private static boolean within(LocalDate d, LocalDate first, LocalDate last) { return !d.isBefore(first) && !d.isAfter(last); }

    private void now(LocalDateTime at) { ReflectionTestUtils.setField(board, "clock", Clock.fixed(at.atZone(AuditLog.INDIA).toInstant(), AuditLog.INDIA)); }

    private void card(String id, LocalDateTime at, boolean sent, String reason, LocalDateTime broken) {
        var c = cards.addObject().put("id", id).put("symbol", "NIFTY").put("side", "CE").put("found_at", at.toString());
        if (broken != null) c.put("broken_at", broken.toString());
        c.putObject("card").put("traded", sent).put("reason", reason).put("valid_until", at.plusMinutes(5) + ":00.123");
    }

    private void event(String id, LocalDateTime at, String kind, String message, Map<String, ?> data) {
        events.add(new Event(events.size(), at.atZone(AuditLog.INDIA).toInstant(), kind, Severity.INFO, "NIFTY", id, message, json.valueToTree(data)));
    }

    private Map<String, Status> statuses(LocalDate day, LocalDate of) {
        return board.week(of).days().stream().filter(d -> d.day().equals(day)).flatMap(d -> d.cards().stream()).collect(Collectors.toMap(b -> b.card().path("id").asText(), BoardCard::status));
    }

    private void monday() {
        card("bought", MON.atTime(10, 0), true, "", null);
        event("bought", MON.atTime(10, 0), "PLAN_OPENED", "Bought 195 25700 CE at 200.00.", Map.of("mode", "PAPER", "option", "25700 CE", "entry", 200, "lots", 3, "quantity", 195));
        event("bought", MON.atTime(10, 30), "SOLD", "Sold 65", Map.of("quantity", 65, "price", 232, "last", false));
        event("bought", MON.atTime(11, 0), "SOLD", "Sold 130", Map.of("quantity", 130, "price", 248, "last", true, "gross", 8320, "charges", 180));
        card("rule", MON.atTime(10, 10), false, "Option writers are not moving our way.", null);
        card("risk", MON.atTime(11, 40), true, "", null);
        event("risk", MON.atTime(11, 40), "PLAN_REFUSED", "Daily loss limit of ₹5000 reached. No more trades today.", Map.of());
        card("late", MON.atTime(13, 40), true, "", null);
        event("late", MON.atTime(13, 41), "PLAN_REFUSED", "The price has already moved away from the plan.", Map.of());
        card("silent", MON.atTime(13, 50), true, "", null);
        card("broken", MON.atTime(14, 0), true, "", MON.atTime(14, 2));
        card("look", MON.atTime(14, 10), false, "Watch only. The rules are tested on past NIFTY days.", null);
        card("left", MON.atTime(14, 20), false, "Watch only. The rules are tested on past NIFTY days.", null);
        event("left", MON.atTime(14, 21), "CARD_SKIPPED", "Skipped by you.", Map.of());
    }

    private static final Map<String, Status> MONDAY = Map.of("bought", Status.EXECUTED_PAPER, "rule", Status.REFUSED, "risk", Status.REFUSED, "late", Status.MISSED, "silent", Status.MISSED,
        "broken", Status.INVALIDATED, "look", Status.EXPIRED, "left", Status.SKIPPED);

    @Test
    void every_card_stays_under_its_day_with_its_own_status_after_nine_and_in_the_next_week() {
        monday();
        now(MON.atTime(20, 59));
        assertThat(statuses(MON, null)).isEqualTo(MONDAY);
        now(MON.atTime(21, 1));
        assertThat(statuses(MON, null)).isEqualTo(MONDAY);

        card("tuesday", TUE.atTime(9, 40), true, "", null);
        now(TUE.atTime(9, 42));
        assertThat(statuses(TUE, null)).isEqualTo(Map.of("tuesday", Status.AVAILABLE));
        assertThat(statuses(MON, null)).isEqualTo(MONDAY);
        assertThat(board.week(null).selected()).isEqualTo(TUE);

        now(NEXT.atTime(9, 0));
        var fresh = board.week(null);
        assertThat(fresh.monday()).isEqualTo(NEXT);
        assertThat(fresh.days()).allSatisfy(d -> assertThat(d.cards()).isEmpty());
        assertThat(fresh.earlier()).isEqualTo(MON);
        assertThat(fresh.later()).isNull();
        assertThat(statuses(MON, MON)).isEqualTo(MONDAY);
        assertThat(board.week(MON).later()).isEqualTo(NEXT);
        assertThat(board.week(MON).earlier()).as("nothing is older").isNull();
    }

    @Test
    void weekends_and_holidays_have_no_tab_and_a_day_off_opens_the_last_trading_day() {
        now(LocalDate.of(2026, 12, 25).atTime(11, 0));
        assertThat(board.week(null).days()).extracting(CardBoard.Day::day).containsExactly(NEXT, NEXT.plusDays(1), NEXT.plusDays(2), NEXT.plusDays(3));
        assertThat(board.week(null).selected()).isEqualTo(NEXT.plusDays(3));
        now(MON.plusDays(6).atTime(11, 0));
        assertThat(board.week(null).monday()).isEqualTo(MON);
        assertThat(board.week(null).selected()).isEqualTo(MON.plusDays(4));
        card("special", MON.plusDays(5).atTime(11, 0), false, "x", null);
        assertThat(board.week(null).days().getLast()).as("a special Saturday session is never hidden").satisfies(d -> assertThat(d.trading()).isFalse());
    }

    @Test
    void only_a_bought_card_has_a_result() {
        monday();
        now(TUE.atTime(9, 0));
        for (BoardCard b : board.week(MON).days().getFirst().cards()) {
            assertThat(b.maySkip()).isFalse();
            if (b.status() != Status.EXECUTED_PAPER) assertThat(b.execution()).isNull();
            else {
                assertThat(b.execution()).isEqualTo(new CardBoard.Execution(false, "25700 CE", 200.0, 3, 195, 195, 248.0, 8320.0, 180.0, 8140.0));
                assertThat(b.steps()).extracting(CardBoard.Step::what).containsExactly("Setup confirmed", "Plan sent", "Risk approved and filled", "Partly booked", "Closed");
            }
        }
    }

    @Test
    void only_a_waiting_card_of_today_can_be_skipped() {
        monday();
        now(TUE.atTime(9, 42));
        assertThatThrownBy(() -> board.skip("look")).isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        card("open", TUE.atTime(9, 40), false, "Watch only. x", null);
        card("no", TUE.atTime(9, 40), false, "Option writers are not moving our way.", null);
        assertThatThrownBy(() -> board.skip("no")).hasMessageContaining("409");
        board.skip("open");
        verify(audit).add(eq("CARD_SKIPPED"), any(), eq("NIFTY"), eq("open"), any(), any());
        now(TUE.atTime(9, 46));
        assertThatThrownBy(() -> board.skip("open")).hasMessageContaining("409");
    }

    @Test
    void without_python_there_is_no_empty_board() {
        now(TUE.atTime(9, 0));
        doReturn(null).when(python).cards(any(), any());
        assertThatThrownBy(() -> board.week(null)).hasMessageContaining("503");
    }
}
