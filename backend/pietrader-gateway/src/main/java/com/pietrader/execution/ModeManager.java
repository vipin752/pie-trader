package com.pietrader.execution;

import com.pietrader.execution.model.TradeMode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.util.concurrent.atomic.AtomicReference;

@Component
@Slf4j
public class ModeManager {

    private final AtomicReference<TradeMode> currentMode = new AtomicReference<>(TradeMode.PAPER);
    private final boolean liveEnabled;

    public ModeManager(@Value("${trading.mode:PAPER}") String configured, @Value("${trading.live.enabled:false}") boolean liveEnabled) {
        this.liveEnabled = liveEnabled;
        try {
            setMode(configured);
        } catch (IllegalArgumentException | IllegalStateException e) {
            currentMode.set(TradeMode.PAPER);
        }
        log.info("⚙️ TradingMode = {}", currentMode.get());
    }

    public TradeMode currentMode()  { return currentMode.get(); }
    public boolean   isManualMode() { return currentMode.get() == TradeMode.MANUAL; }
    public boolean   isPaperMode()  { return currentMode.get() == TradeMode.PAPER; }

    /** @throws IllegalStateException for a mode with real orders while live orders are locked: without this, paper buying would stop and nothing would tell why */
    public void setMode(TradeMode mode) {
        if (real(mode) && !liveEnabled) throw new IllegalStateException("Live trading is locked. The mode stays " + currentMode.get() + ".");
        TradeMode prev = currentMode.getAndSet(mode);
        log.warn("🔄 Mode {} → {}", prev, mode);
    }
    /** LIVE is another word for AUTO. */
    public void setMode(String s) { setMode("LIVE".equalsIgnoreCase(s) ? TradeMode.AUTO : TradeMode.valueOf(s.toUpperCase())); }

    private static boolean real(TradeMode mode) { return mode == TradeMode.AUTO || mode == TradeMode.SEMI_AUTO; }
}
