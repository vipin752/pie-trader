package com.pietrader.desk;

import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.execution.ModeManager;
import com.pietrader.risk.RiskEngineClient;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class LiveGateTest {

    private final AngelSessionManager broker = mock(AngelSessionManager.class);
    private final RiskEngineClient risk = mock(RiskEngineClient.class);
    private final LiveGate gate = new LiveGate(new ModeManager("PAPER", false), broker, risk);

    @Test
    void a_connected_broker_and_a_risk_engine_do_not_open_live() {
        when(broker.getJwtToken()).thenReturn("token");
        var m = gate.read();
        assertThat(m.active()).isEqualTo("PAPER");
        assertThat(m.liveLocked()).isTrue();
        assertThat(m.broker()).isEqualTo(LiveGate.Session.CONNECTED);
        assertThat(m.needs()).filteredOn(n -> n.state() != LiveGate.State.YES).hasSize(6);
    }

    @Test
    void an_ended_login_and_a_silent_engine_are_told() {
        when(broker.getEndedAt()).thenReturn(1L);
        when(risk.todayIfApproved()).thenThrow(new IllegalStateException());
        assertThat(gate.read().broker()).isEqualTo(LiveGate.Session.ENDED);
        assertThat(gate.read().riskEngine()).isFalse();
    }
}
