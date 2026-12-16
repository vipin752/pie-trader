package com.pietrader.risk;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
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
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    protected ClientApprovalEntity() {}

    public ClientApprovalEntity(String clientId, BigDecimal approvedInr, LocalDateTime updatedAt) {
        this.clientId = clientId;
        this.approvedInr = approvedInr;
        this.updatedAt = updatedAt;
    }

    public BigDecimal getApprovedInr() { return approvedInr; }
}
