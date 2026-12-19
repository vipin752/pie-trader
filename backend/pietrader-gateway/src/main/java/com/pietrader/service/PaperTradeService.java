package com.pietrader.service;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.UUID;

/**
 * Simulates paper trades: no real money, no broker call. A purchase pays the price sellers ask and a sale gets
 * what buyers bid, as a market order would; the last price only when they are not known. The whole quantity is
 * always filled: how much waits at each price is not in our data, so a partial fill would be made up.
 */
@Service
@Slf4j
public class PaperTradeService {

    public static double buyingPrice(LiveOption o) { return o.ask() > 0 ? o.ask() : o.ltp(); }

    public static double sellingPrice(LiveOption o) { return o.bid() > 0 ? o.bid() : o.ltp(); }

    public OrderResponse placeOrder(String symbol, String strike, String direction, int quantity, double price) {
        String orderId = "PAPER_" + UUID.randomUUID();
        log.info("📄 PAPER TRADE → {} {} {} qty={} orderId={}", symbol, strike, direction, quantity, orderId);
        return OrderResponse.builder()
            .status("PAPER").orderId(orderId)
            .symbol(symbol).strike(strike).direction(direction)
            .quantity(quantity).price(price)
            .timestamp(System.currentTimeMillis()).build();
    }

    public OrderResponse squareOff(String symbol, String strike, int quantity, double ltp) {
        String orderId = "PAPER_EXIT_" + UUID.randomUUID();
        log.info("📄 PAPER EXIT → {} {} qty={} ltp={}", symbol, strike, quantity, ltp);
        return OrderResponse.builder()
            .status("PAPER").orderId(orderId)
            .symbol(symbol).strike(strike)
            .quantity(quantity).price(ltp)
            .timestamp(System.currentTimeMillis()).build();
    }
}
