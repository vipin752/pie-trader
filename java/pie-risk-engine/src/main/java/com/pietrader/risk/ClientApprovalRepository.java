package com.pietrader.risk;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;

public interface ClientApprovalRepository extends JpaRepository<ClientApprovalEntity, String> {

    /**
     * Locks the client's row until the transaction commits, so two orders for
     * one client can never both be measured against the same money, whichever
     * replica they reach. The earlier Redis lock was released before the commit.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select a from ClientApprovalEntity a where a.clientId = :clientId")
    Optional<ClientApprovalEntity> lock(String clientId);
}
