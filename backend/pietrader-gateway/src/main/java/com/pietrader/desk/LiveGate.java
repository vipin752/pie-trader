package com.pietrader.desk;

import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.execution.ModeManager;
import com.pietrader.risk.RiskEngineClient;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * What has to be true before a real order, and what is. It only tells: nothing here can open the lock, and being connected to a
 * broker is never a permission to trade there. The lock itself is trading.live.enabled, checked by OrderManager on every order.
 */
@Service
@RequiredArgsConstructor
public class LiveGate {

    private final ModeManager mode;
    private final AngelSessionManager broker;
    private final RiskEngineClient risk;
    @Value("${trading.live.enabled}") private boolean liveOrders;

    /** NOT_VERIFIED: written or planned, and never proven with a real broker. */
    public enum State { YES, NO, NOT_VERIFIED }
    public enum Session { CONNECTED, ENDED, NOT_CONNECTED }

    public record Need(String name, State state, String note) {}

    public record Modes(String active, boolean liveLocked, Session broker, boolean riskEngine, List<Need> needs) {}

    public Modes read() {
        Session session = broker.getJwtToken() != null ? Session.CONNECTED : broker.getEndedAt() != null ? Session.ENDED : Session.NOT_CONNECTED;
        boolean engine = engineAnswers();
        return new Modes(mode.currentMode().name(), !liveOrders, session, engine, List.of(
            new Need("Your own broker login", session == Session.CONNECTED ? State.YES : State.NO, "It gives prices. It is not a permission to trade."),
            new Need("Trading permission of the broker account", State.NOT_VERIFIED, "Not asked from the broker yet."),
            new Need("Your separate yes to live trading", State.NO, "There is no switch for it until everything below is proven."),
            new Need("Account, option, lots and largest loss confirmed for each order", State.NO, "Not built for real orders."),
            new Need("Risk Engine", engine ? State.YES : State.NO, engine ? "It decides on every order, on paper too." : "It does not answer, so nothing can be bought."),
            new Need("Fills, part fills, refusals and cancelling at the broker", State.NOT_VERIFIED, "Never tried with a real order."),
            new Need("Comparison with the broker's own order book", State.NOT_VERIFIED, "Built for reading trades, not for orders."),
            new Need("Lock opened on the server", liveOrders ? State.YES : State.NO, "A restart, a new login or a request can never open it.")));
    }

    private boolean engineAnswers() {
        try {
            risk.todayIfApproved();
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }
}
