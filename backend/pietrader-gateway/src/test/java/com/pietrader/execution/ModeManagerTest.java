package com.pietrader.execution;

import com.pietrader.execution.model.TradeMode;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ModeManagerTest {

    @Test
    void live_is_refused_while_locked_and_paper_goes_on() {
        var mode = new ModeManager("PAPER", false);
        for (String real : new String[]{"AUTO", "SEMI_AUTO"})
            assertThatThrownBy(() -> mode.setMode(real)).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> mode.setMode("live")).isInstanceOf(IllegalStateException.class).hasMessageContaining("locked");
        assertThat(mode.currentMode()).isEqualTo(TradeMode.PAPER);
        assertThatThrownBy(() -> mode.setMode("other")).isInstanceOf(IllegalArgumentException.class);
        mode.setMode("MANUAL");
        assertThat(mode.isManualMode()).isTrue();
    }

    @Test
    void a_locked_gateway_set_to_live_starts_on_paper() {
        assertThat(new ModeManager("LIVE", false).currentMode()).isEqualTo(TradeMode.PAPER);
        assertThat(new ModeManager("", false).currentMode()).isEqualTo(TradeMode.PAPER);
    }
}
