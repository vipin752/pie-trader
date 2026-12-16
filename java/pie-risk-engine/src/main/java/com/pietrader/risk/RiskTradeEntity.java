package com.pietrader.risk;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.LocalDateTime;

/**
 * One approved trade. While it is open its full stop-loss counts against the
 * client's day; once closed, the real result does. The whole day's state is
 * read from these rows, so a restart loses nothing.
 */
@Entity
@Table(name = "risk_trade")
public class RiskTradeEntity {
    @Id
    @Column(name = "trade_id")
    private String tradeId;
    @Column(name = "client_id", nullable = false)
    private String clientId;
    @Column(nullable = false)
    private String underlying;
    @Column(name = "cost_inr", nullable = false)
    private BigDecimal costInr;
    @Column(name = "risk_inr", nullable = false)
    private BigDecimal riskInr;
    @Column(name = "opened_at", nullable = false)
    private LocalDateTime openedAt;
    @Column(name = "closed_at")
    private LocalDateTime closedAt;
    @Column(name = "pnl_inr")
    private BigDecimal pnlInr;

    protected RiskTradeEntity() {}

    public RiskTradeEntity(TradeCandidate c) {
        this.tradeId = c.tradeId();
        this.clientId = c.clientId();
        this.underlying = c.underlying();
        this.costInr = c.cost();
        this.riskInr = c.risk();
        this.openedAt = c.now();
    }

    public void close(BigDecimal pnl, LocalDateTime at) {
        this.pnlInr = pnl;
        this.closedAt = at;
    }

    public String getClientId() { return clientId; }
    public String getUnderlying() { return underlying; }
    public BigDecimal getCostInr() { return costInr; }
    public BigDecimal getRiskInr() { return riskInr; }
    public LocalDateTime getClosedAt() { return closedAt; }
    public BigDecimal getPnlInr() { return pnlInr; }
}
