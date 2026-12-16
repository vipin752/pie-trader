package com.pietrader.risk;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

/** Append-only audit row for every decision — approved or rejected
 * (spec §9, §14.10: every decision must be explainable and auditable). */
@Entity
@Table(name = "risk_decision_log")
public class RiskDecisionLogEntity {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "client_id") private String clientId;
    @Column(name = "trade_id") private String tradeId;
    @Column(nullable = false) private String underlying;
    @Column(nullable = false) private String symbol;
    @Column(nullable = false) private int qty;
    @Column(name = "risk_inr", nullable = false) private BigDecimal riskInr;
    @Column(nullable = false) private boolean allowed;
    @Column(nullable = false) private String reasons;
    @Column(name = "decided_at", nullable = false) private LocalDateTime decidedAt;

    protected RiskDecisionLogEntity() {}

    public RiskDecisionLogEntity(TradeCandidate c, List<String> reasons) {
        this.clientId = c.clientId();
        this.tradeId = c.tradeId();
        this.underlying = c.underlying();
        this.symbol = c.symbol();
        this.qty = c.qty();
        this.riskInr = c.risk();
        this.allowed = reasons.isEmpty();
        this.reasons = String.join("; ", reasons);
        this.decidedAt = c.now();
    }

    public String getReasons() { return reasons; }
}
