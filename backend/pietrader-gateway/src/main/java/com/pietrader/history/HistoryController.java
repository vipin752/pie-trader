package com.pietrader.history;

import java.time.LocalDate;
import java.util.Map;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.access.AccessException;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

/**
 * /mine is for the person who is signed in; the email comes from the login and no request can name another one.
 * /intake and /public are for the website itself. /preview, /study, /open and /read are the owner's. See SecurityConfig.
 */
@RestController
@RequestMapping("/api/history")
@RequiredArgsConstructor
@Tag(name = "Broker history and performance")
public class HistoryController {

    /** The text a person agreed to. A new wording needs a new answer. */
    static final String WORDING = "2026-12-19";

    private final HistoryImport history;
    private final MyPerformance mine;
    private final PublicPerformance everybody;
    private final BrokerReading reading;
    private final HistoryRepository stored;

    public record Books(String email, String provider, String clientCode, JsonNode trades, JsonNode orders, JsonNode positions) {
        @Override public String toString() { return "Books[hidden]"; }
    }

    public record StatementPart(String email, String provider, String clientCode, HistoryImport.Page page) {
        @Override public String toString() { return "StatementPart[hidden]"; }
    }

    @PostMapping("/intake/today")
    @Operation(summary = "The website hands over today's trade book, order book and positions of one account")
    public HistoryImport.Result today(@RequestBody Books b) {
        return history.today(new HistoryImport.Owner(b.email(), b.provider(), b.clientCode()), b.trades(), b.orders(), b.positions());
    }

    @PostMapping("/intake/statement")
    @Operation(summary = "The website hands over one part of a broker statement, at most 1,000 trades")
    public HistoryImport.Result statement(@RequestBody StatementPart s) {
        if (s.page() == null) throw HistoryImport.refused("The statement is empty.");
        return history.statement(new HistoryImport.Owner(s.email(), s.provider(), s.clientCode()), s.page());
    }

    @GetMapping("/mine")
    @Operation(summary = "Your own broker results")
    public MyPerformance.View mine(@AuthenticationPrincipal Jwt jwt, @RequestParam(required = false) String account, @RequestParam(required = false) LocalDate from,
                                   @RequestParam(required = false) LocalDate to, @RequestParam(required = false) String underlying, @RequestParam(required = false) MyPerformance.By by,
                                   @RequestParam(defaultValue = "1") int page) {
        return mine.view(emailOf(jwt), account, from, to, underlying, by, page);
    }

    @DeleteMapping("/mine/{account}")
    @Operation(summary = "Deletes the history of one of your accounts here. Nothing changes at the broker")
    public Map<String, Boolean> delete(@AuthenticationPrincipal Jwt jwt, @PathVariable String account) {
        mine.delete(emailOf(jwt), account);
        return Map.of("deleted", true);
    }

    public record Consent(Boolean given) {}

    @PostMapping("/mine/consent")
    @Operation(summary = "Allow, or stop allowing, that your results are counted without your name in a study")
    public Map<String, Boolean> consent(@AuthenticationPrincipal Jwt jwt, @RequestBody Consent c) {
        if (c.given() == null) throw HistoryImport.refused("Say yes or no.");
        if (c.given()) stored.consent(emailOf(jwt), WORDING); else stored.revoke(emailOf(jwt));
        return Map.of("consent", c.given());
    }

    /** Closed means closed: the figures do not leave this service. */
    @GetMapping("/public")
    @Operation(summary = "PIE Trader's own results, only while the owner has opened them")
    public ResponseEntity<PublicPerformance.View> everybody() {
        return stored.isPublic() ? ResponseEntity.ok(everybody.view()) : ResponseEntity.noContent().build();
    }

    @GetMapping("/preview")
    public PublicPerformance.View preview() { return everybody.view(); }

    @GetMapping("/study")
    public PublicPerformance.Study study() { return everybody.study(); }

    public record Open(Boolean open) {}

    @PostMapping("/open")
    public PublicPerformance.View open(@AuthenticationPrincipal Jwt jwt, @RequestBody Open o) {
        if (o.open() == null) throw HistoryImport.refused("Say open or closed.");
        everybody.open(o.open(), emailOf(jwt));
        return everybody.view();
    }

    @PostMapping("/read")
    @Operation(summary = "Reads today's trades of the owner's own Angel One login")
    public HistoryImport.Result read(@AuthenticationPrincipal Jwt jwt) { return reading.read(emailOf(jwt)); }

    private static String emailOf(Jwt jwt) {
        String email = jwt.getClaimAsString("email");
        if (email == null || email.isBlank()) throw new AccessException(HttpStatus.FORBIDDEN, "This login has no email address.");
        return email.trim().toLowerCase();
    }

    @ExceptionHandler(AccessException.class)
    ResponseEntity<Map<String, String>> refused(AccessException e) {
        return ResponseEntity.status(e.status()).body(Map.of("error", e.getMessage()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, String>> unreadable() {
        return ResponseEntity.badRequest().body(Map.of("error", "That request could not be read."));
    }
}
