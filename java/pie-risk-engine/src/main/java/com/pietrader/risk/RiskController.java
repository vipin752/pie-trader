package com.pietrader.risk;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Called by PIE Trader's own services only; see {@link ApiKeyFilter}. */
@RestController
public class RiskController {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

    private final RiskEngineService engine;

    public RiskController(RiskEngineService engine) {
        this.engine = engine;
    }

    @PostMapping("/api/risk/decision")
    public RiskDecision decide(@Valid @RequestBody TradeCandidate candidate) {
        return engine.approve(candidate);
    }

    @PostMapping("/api/risk/preview")
    public RiskDecision preview(@Valid @RequestBody TradeCandidate candidate) {
        return engine.preview(candidate);
    }

    /** {@code pnlInr} before charges. No {@code chargesInr}: a report from before charges were counted. */
    public record Close(@NotNull BigDecimal pnlInr, @PositiveOrZero BigDecimal chargesInr, @NotNull LocalDateTime closedAt) {}

    @PostMapping("/api/risk/trades/{tradeId}/close")
    public ResponseEntity<Map<String, Object>> close(@PathVariable String tradeId, @Valid @RequestBody Close body) {
        var outcome = engine.close(tradeId, body.pnlInr(), body.chargesInr() == null ? BigDecimal.ZERO : body.chargesInr(), body.closedAt());
        var status = outcome == RiskEngineService.CloseOutcome.UNKNOWN_TRADE ? HttpStatus.NOT_FOUND : HttpStatus.OK;
        return ResponseEntity.status(status).body(Map.of("outcome", outcome));
    }

    public record Approval(@NotNull @Positive @Digits(integer = 12, fraction = 2) BigDecimal approvedInr,
                           TradingStyle style, @Positive Integer maxTradesPerDay) {}

    @PutMapping("/api/risk/clients/{clientId}/approval")
    public ResponseEntity<Map<String, Object>> approval(@PathVariable String clientId, @Valid @RequestBody Approval body) {
        BigDecimal limit = engine.setApproval(clientId, body.approvedInr(), body.style(), body.maxTradesPerDay(), LocalDateTime.now(INDIA));
        if (limit == null) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(Map.of("error", "Open trades already use more than this amount."));
        }
        return ResponseEntity.ok(Map.of("dailyLossLimitInr", limit));
    }

    public record OrderApproval(@NotBlank @Size(max = 100) String approvalId, @NotBlank @Size(max = 32) String underlying,
                                @NotBlank @Size(max = 80) String symbol, @Positive int lots, @NotNull @Positive BigDecimal maxCostInr) {}

    /** The client entered the emailed code for one manual order. It has to follow within two minutes. */
    @PostMapping("/api/risk/clients/{clientId}/order-approvals")
    public ResponseEntity<Map<String, Object>> approveOrder(@PathVariable String clientId, @Valid @RequestBody OrderApproval body) {
        boolean saved = engine.approveOrder(body.approvalId(), clientId, body.underlying(), body.symbol(), body.lots(), body.maxCostInr(),
            LocalDateTime.now(INDIA).plusMinutes(2));
        return ResponseEntity.status(saved ? HttpStatus.OK : HttpStatus.CONFLICT).body(Map.of("saved", saved));
    }

    @GetMapping("/api/risk/clients/{clientId}/today")
    public ResponseEntity<RiskEngineService.Today> today(@PathVariable String clientId) {
        return ResponseEntity.of(engine.today(clientId, LocalDateTime.now(INDIA)));
    }

    /** For the gateway, to compare with the positions it really has. */
    @GetMapping("/api/risk/clients/{clientId}/reserved")
    public java.util.List<RiskEngineService.Reserved> reserved(@PathVariable String clientId) {
        return engine.reserved(clientId);
    }
}
