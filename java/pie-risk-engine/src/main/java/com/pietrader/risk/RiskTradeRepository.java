package com.pietrader.risk;

import java.time.LocalDateTime;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

public interface RiskTradeRepository extends JpaRepository<RiskTradeEntity, String> {
    List<RiskTradeEntity> findByClientIdAndClosedAtIsNull(String clientId);

    List<RiskTradeEntity> findByClientIdAndClosedAtGreaterThanEqualAndClosedAtLessThanOrderByClosedAtDesc(
        String clientId, LocalDateTime from, LocalDateTime to);

    boolean existsByClientIdAndUnderlyingAndOpenedAtGreaterThanEqualAndOpenedAtLessThan(
        String clientId, String underlying, LocalDateTime from, LocalDateTime to);

    int countByClientIdAndOpenedAtGreaterThanEqualAndOpenedAtLessThan(String clientId, LocalDateTime from, LocalDateTime to);
}
