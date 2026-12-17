package com.pietrader.risk;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.LocalDateTime;

/** One approved manual order; see V3__order_approval.sql. */
@Entity
@Table(name = "order_approval")
public class OrderApprovalEntity {
    @Id @Column(name = "approval_id") private String approvalId;
    @Column(name = "client_id", nullable = false) private String clientId;
    @Column(nullable = false) private String underlying;
    @Column(nullable = false) private String symbol;
    @Column(nullable = false) private int lots;
    @Column(name = "max_cost_inr", nullable = false) private BigDecimal maxCostInr;
    @Column(name = "expires_at", nullable = false) private LocalDateTime expiresAt;
    @Column(name = "used_by") private String usedBy;

    protected OrderApprovalEntity() {}

    public OrderApprovalEntity(String approvalId, String clientId, String underlying, String symbol, int lots,
                               BigDecimal maxCostInr, LocalDateTime expiresAt) {
        this.approvalId = approvalId;
        this.clientId = clientId;
        this.underlying = underlying;
        this.symbol = symbol;
        this.lots = lots;
        this.maxCostInr = maxCostInr;
        this.expiresAt = expiresAt;
    }

    boolean fits(TradeCandidate c) {
        return usedBy == null && clientId.equals(c.clientId()) && underlying.equals(c.underlying()) && symbol.equals(c.symbol())
            && lots * c.lotSize() == c.qty() && c.now().isBefore(expiresAt) && c.cost().compareTo(maxCostInr) <= 0;
    }

    void use(String tradeId) { usedBy = tradeId; }
}
