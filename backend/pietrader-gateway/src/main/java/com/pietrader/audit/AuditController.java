package com.pietrader.audit;

import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/** The owner's record of the trading days. /alerts is for the website, which can send email. See SecurityConfig. */
@RestController
@RequestMapping("/api/audit")
@Tag(name = "Record and paper test")
public class AuditController {

    private final AuditLog audit;
    private final PaperTest test;
    private final String owner;

    public AuditController(AuditLog audit, PaperTest test, @Value("${pie.trading.client-id:}") String owner) {
        this.audit = audit;
        this.test = test;
        this.owner = owner.trim().toLowerCase();
    }

    @GetMapping("/paper-test")
    @Operation(summary = "The paper test so far: sessions, signals, results and checks")
    public PaperTest.View paperTest() { return test.view(); }

    @PostMapping("/paper-test/start")
    @Operation(summary = "Counts the paper test from today, for example after a change of the rules")
    public PaperTest.View start() {
        test.startToday();
        return test.view();
    }

    @GetMapping("/events")
    @Operation(summary = "The newest 200 entries of the record")
    public List<AuditLog.Event> events() { return audit.newest(200); }

    public record Answer(String state, String message) {}

    @GetMapping("/plans")
    @Operation(summary = "What became of today's plans, by plan number")
    public Map<String, Answer> plans() {
        LocalDate today = LocalDate.now(AuditLog.INDIA);
        Map<String, Answer> out = new HashMap<>();
        for (var e : audit.between(today, today))
            if (e.planId() != null && e.kind().startsWith("PLAN_")) out.put(e.planId(), new Answer(e.kind().substring(5), e.message()));
        return out;
    }

    public record Alerts(String owner, List<AuditLog.Event> events) {}

    @GetMapping("/alerts")
    public Alerts alerts() { return new Alerts(owner, owner.isEmpty() ? List.of() : audit.toEmail()); }

    public record Sent(List<Long> ids) {}

    @PostMapping("/alerts/sent")
    public void sent(@RequestBody Sent s) { audit.emailed(s.ids() == null ? List.of() : s.ids()); }
}
