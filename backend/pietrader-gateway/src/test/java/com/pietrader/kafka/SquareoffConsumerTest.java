package com.pietrader.kafka;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.PositionManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * PIE TRADER — SquareoffConsumerTest
 *
 * Validates contract §9 squareoff flow:
 *   - Single symbol squareoff
 *   - ALL symbols squareoff
 *   - Unknown action ignored
 *   - Malformed JSON handled gracefully
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("SquareoffConsumer — Contract §9 Tests")
class SquareoffConsumerTest {

    @Mock PositionManager positionManager;
    @Mock com.pietrader.service.SquareOffService squareOffService;
    @Mock AlertProducer   alertProducer;

    @InjectMocks
    SquareoffConsumer consumer;

    @BeforeEach
    void setUp() {
        // inject real ObjectMapper
        try {
            var field = SquareoffConsumer.class.getDeclaredField("objectMapper");
            field.setAccessible(true);
            field.set(consumer, new ObjectMapper());
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    @Test @DisplayName("SQUAREOFF single symbol → closed through SquareOffService")
    void singleSymbol() {
        consumer.consume("{\"symbol\":\"NIFTY\",\"action\":\"SQUAREOFF\",\"reason\":\"MAX_LOSS\"}");
        verify(squareOffService).squareOff("NIFTY", "SQUAREOFF_MAX_LOSS");
    }

    @Test @DisplayName("SQUAREOFF ALL → closes every active symbol, even if one fails")
    void squareoffAll() {
        when(positionManager.getActiveSymbols()).thenReturn(List.of("NIFTY", "BANKNIFTY"));
        when(squareOffService.squareOff(eq("NIFTY"), any())).thenThrow(new RuntimeException("broker down"));
        consumer.consume("{\"symbol\":\"ALL\",\"action\":\"SQUAREOFF\",\"reason\":\"RISK_BREACH\"}");
        verify(squareOffService).squareOff("BANKNIFTY", "SQUAREOFF_RISK_BREACH");
        verify(alertProducer).critical(eq("SQUAREOFF_ALL"), any());
    }

    @Test @DisplayName("Unknown action → ignored")
    void unknownAction() {
        consumer.consume("{\"symbol\":\"NIFTY\",\"action\":\"HOLD\",\"reason\":\"TEST\"}");
        verifyNoInteractions(positionManager, squareOffService);
    }

    @Test @DisplayName("Malformed JSON → does not throw")
    void malformedJson() {
        consumer.consume("not-valid-json{{{");
        verifyNoInteractions(positionManager, squareOffService);
    }
}
