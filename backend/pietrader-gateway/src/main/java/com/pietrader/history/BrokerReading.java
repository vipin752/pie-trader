package com.pietrader.history;

import java.time.LocalDate;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.access.AccessException;
import com.pietrader.broker.angel.AngelRestClient;
import com.pietrader.broker.angel.AngelSessionManager;

import lombok.extern.slf4j.Slf4j;

/**
 * Reads the trades of the owner's own Angel One login after each market day: three GET calls, no order call.
 * Other people's accounts are read by the website, which holds their sealed broker sessions.
 */
@Service
@Slf4j
public class BrokerReading {

    private final AngelRestClient angel;
    private final AngelSessionManager session;
    private final HistoryImport history;
    private final String trader;
    private LocalDate done;

    public BrokerReading(AngelRestClient angel, AngelSessionManager session, HistoryImport history, @Value("${pie.trading.client-id:}") String trader) {
        this.angel = angel;
        this.session = session;
        this.history = history;
        this.trader = trader.trim().toLowerCase();
    }

    /** Angel One keeps today's trades only until the next day, so it is tried again until it worked. */
    @Scheduled(cron = "0 47/10 15-23 * * MON-FRI", zone = "Asia/Kolkata")
    void afterTheMarket() {
        LocalDate today = LocalDate.now(HistoryImport.INDIA);
        if (trader.isEmpty() || today.equals(done) || session.getJwtToken() == null) return;
        try {
            var result = read(trader);
            done = today;
            log.info("Broker history of the owner: {} new trades, {} known", result.added(), result.known());
        } catch (RuntimeException e) {
            log.warn("Broker history of the owner not read yet: {}", e.getMessage());
        }
    }

    public HistoryImport.Result read(String email) {
        if (session.getJwtToken() == null) throw new AccessException(HttpStatus.CONFLICT, "Connect Angel One first.");
        JsonNode trades = book(AngelBooks.TRADES), orders = book(AngelBooks.ORDERS), positions = book(AngelBooks.POSITIONS);
        return history.today(new HistoryImport.Owner(email, "angel", session.getClientId()), trades, orders, positions);
    }

    /** No trades is an answer (data is null). No answer is a failure, and must not look like a day without trades. */
    private JsonNode book(String path) {
        JsonNode answer = angel.get(path);
        if (answer == null || !answer.path("status").asBoolean()) throw new AccessException(HttpStatus.SERVICE_UNAVAILABLE, "Angel One did not give today's trades. Try again in a minute.");
        return answer.path("data");
    }
}
