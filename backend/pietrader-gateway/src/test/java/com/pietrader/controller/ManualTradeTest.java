package com.pietrader.controller;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.execution.TradingOrchestrator;
import com.pietrader.execution.model.TradeMode;
import com.pietrader.execution.ModeManager;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ManualTradeTest {

    @Test
    void a_refused_trade_answers_with_its_reason() {
        var orders = mock(TradingOrchestrator.class);
        var mode = mock(ModeManager.class);
        when(mode.currentMode()).thenReturn(TradeMode.PAPER);
        when(orders.forceExecute("NIFTY", "26000 CE", "BUY", 0, null))
            .thenReturn(OrderResponse.builder().status("FAILED").errorMessage("No live price.").build());
        var controller = new DashboardController(null, null, mode, orders, null, null, null, null, null, null, null, null, null);

        var body = controller.manualTrade(Map.of("symbol", "NIFTY", "strike", "26000 CE")).getBody();

        assertThat(body).containsEntry("status", "FAILED").containsEntry("message", "No live price.").containsEntry("entryPrice", 0.0);
        assertThat(controller.manualTrade(Map.of("symbol", "NIFTY", "strike", "26000 CE", "lots", "-3")).getStatusCode().value()).isEqualTo(400);
        assertThat(controller.quote(Map.of("symbol", "NIFTY", "strike", "26000 CE", "lots", "many")).getStatusCode().value()).isEqualTo(400);
        verify(orders, times(1)).forceExecute(any(), any(), any(), anyInt(), any());
    }
}
