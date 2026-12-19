package com.pietrader.service;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.execution.Charges;
import com.pietrader.execution.PlayBook;
import com.pietrader.execution.PositionManager;
import com.pietrader.execution.PositionSizingEngine;
import com.pietrader.execution.TradeJournalFacade;
import com.pietrader.kafka.AlertProducer;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.state.TradeState;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/** The only way out of a position, in part or in full. One sale at a time. */
@Service
@RequiredArgsConstructor
@Slf4j
public class SquareOffService {

    private final PositionManager      positionManager;
    private final BrokerOrderService   brokerOrderService;
    private final PaperTradeService    paperTradeService;
    private final AlertProducer        alertProducer;
    private final TradeJournalFacade   journal;
    private final PositionSizingEngine sizing;
    private final LiveStrikes          strikes;

    public synchronized OrderResponse squareOff(String symbol, String reason) {
        TradeState p = positionManager.getPosition(symbol);
        if (p == null || !p.isTradeActive()) {
            log.info("ℹ️ No active position for {}", symbol);
            return OrderResponse.builder().status("NO_POSITION").symbol(symbol).build();
        }
        OrderResponse resp = sell(p, p.getQuantity(), reason);
        if (sold(resp)) {
            double exit = priceOf(resp, p);
            double pnl  = p.getBookedPnl() + (exit - p.getEntryPrice()) * p.getQuantity();
            double charges = chargesOf(p, pnl);
            positionManager.closePosition(symbol, exit, reason, pnl, charges);
            journal.recordExit(symbol, exit, reason, pnl);
            journal.recordCosts(p, charges);
            alertProducer.warn("SQUAREOFF", symbol + " closed → " + reason + " pnl=₹" + String.format("%.2f", pnl));
        } else {
            alertProducer.critical("SQUAREOFF_FAILED", symbol + " exit FAILED: " + resp.getErrorMessage());
        }
        return resp;
    }

    /** Here, and not outside, so that a price can never bring back a position that is being closed. @return false if it is closed */
    public synchronized boolean updatePrice(String symbol, double price) {
        if (!positionManager.hasActivePosition(symbol)) return false;
        positionManager.updatePnl(symbol, price);
        return true;
    }

    /** Never throws: the position is already sold, and must be closed whatever happens here. */
    private double chargesOf(TradeState p, double pnl) {
        long booked = p.getStepsDone();
        try {
            booked = stepsOf(p).stream().limit(booked).filter(s -> s.lots() > 0).count();
        } catch (RuntimeException e) {
            log.warn("⚠️ Sales of {} not known, counting every step: {}", p.getSymbol(), e.getMessage());
        }
        double bought = p.getEntryPrice() * p.getInitialQuantity();
        return Charges.estimate(bought, bought + pnl, (int) booked + 2);
    }

    /** Every step of this position's play, worked out from the lots it opened with. */
    public List<PlayBook.Step> stepsOf(TradeState p) {
        return PlayBook.steps(p.getPlay(), p.getInitialQuantity() / sizing.lotSize(p.getSymbol()));
    }

    /** Books part of the position and moves the stop up. @return false if the sale failed; the stop then stays. */
    public synchronized boolean takeStep(String symbol, PlayBook.Step step) {
        TradeState p = positionManager.getPosition(symbol);
        if (p == null || !p.isTradeActive()) return false;
        if (step.lots() > 0) {
            int quantity = step.lots() * sizing.lotSize(symbol);
            if (quantity < p.getQuantity()) { // a single lot stays whole until its target or stop
                OrderResponse resp = sell(p, quantity, "BOOK_AT_" + step.label());
                if (!sold(resp)) {
                    alertProducer.critical("BOOKING_FAILED", symbol + ": " + resp.getErrorMessage());
                    return false;
                }
                p.setBookedPnl(p.getBookedPnl() + (priceOf(resp, p) - p.getEntryPrice()) * quantity);
                p.setQuantity(p.getQuantity() - quantity);
            }
        }
        p.setSl(Math.round((p.getEntryPrice() + step.stopR() * p.getRiskPerUnit()) * 100) / 100.0);
        p.setStepsDone(p.getStepsDone() + 1);
        positionManager.save(p);
        log.info("🪜 [{}] {} reached → stop {} | {} left | booked ₹{}", symbol, step.label(), p.getSl(), p.getQuantity(), p.getBookedPnl());
        return true;
    }

    public List<OrderResponse> squareOffAll(String reason) {
        log.warn("🚨 SQUAREOFF ALL → reason={}", reason);
        List<OrderResponse> results = new ArrayList<>();
        for (String symbol : positionManager.getActiveSymbols())
            results.add(squareOff(symbol, reason));
        alertProducer.critical("SQUAREOFF_ALL", "All positions closed → " + reason);
        return results;
    }

    private OrderResponse sell(TradeState p, int quantity, String reason) {
        log.warn("🚪 SELL → {} {} qty={} reason={}", p.getSymbol(), p.getStrike(), quantity, reason);
        return p.getMode() == null || "PAPER".equals(p.getMode())
            ? paperTradeService.squareOff(p.getSymbol(), p.getStrike(), quantity,
                strikes.price(p.getSymbol(), p.getStrike(), p.getExpiry()).map(PaperTradeService::sellingPrice).orElse(p.getCurrentPrice()))
            : brokerOrderService.squareOff(p.getSymbol(), p.getStrike(), quantity);
    }

    public static boolean sold(OrderResponse r) {
        return "SUCCESS".equals(r.getStatus()) || "PAPER".equals(r.getStatus());
    }

    private static double priceOf(OrderResponse r, TradeState p) {
        return r.getPrice() > 0 ? r.getPrice() : p.getCurrentPrice();
    }
}
