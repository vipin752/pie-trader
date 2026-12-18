package com.pietrader.risk;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.LocalDateTime;

/** The most PIE Trader may use for one client. No row means no trading. */
@Entity
@Table(name = "client_approval")
public class ClientApprovalEntity {
    @Id
    @Column(name = "client_id")
    private String clientId;
    @Column(name = "approved_inr", nullable = false)
    private BigDecimal approvedInr;
    @Enumerated(EnumType.STRING)
    @Column(name = "style", nullable = false)
    private TradingStyle style = TradingStyle.FULL;
    @Column(name = "max_trades_per_day")
    private Integer maxTradesPerDay;
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    protected ClientApprovalEntity() {}

    public ClientApprovalEntity(String clientId, BigDecimal approvedInr, LocalDateTime updatedAt) {
        this.clientId = clientId;
        this.approvedInr = approvedInr;
        this.updatedAt = updatedAt;
    }

    /** Null leaves a choice as it is. */
    public void change(BigDecimal approvedInr, TradingStyle style, Integer maxTradesPerDay, LocalDateTime now) {
        this.approvedInr = approvedInr;
        if (style != null) this.style = style;
        if (maxTradesPerDay != null) this.maxTradesPerDay = maxTradesPerDay;
        this.updatedAt = now;
    }

    public BigDecimal getApprovedInr() { return approvedInr; }
    public TradingStyle getStyle() { return style; }

    /** The client may ask for fewer trades than the platform allows, never for more. */
    public int maxTrades(int platformMost) { return maxTradesPerDay == null ? platformMost : Math.min(platformMost, maxTradesPerDay); }
}
