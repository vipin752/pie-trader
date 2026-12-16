package com.pietrader.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.dto.OptionAnalyticsDTO;
import com.pietrader.service.OptionService;
import com.pietrader.service.TradeSignalService;
import com.pietrader.state.TradeStateManager;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * OptionService — HTTP pull path (manual trigger / scheduler).
 * Kafka path is the primary execution path.
 * This is used by REST endpoint + scheduler for polling.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class OptionServiceImpl implements OptionService {

    private final PythonAnalyticsClient client;
    private final TradeSignalService    tradeSignalService;
    private final TradeStateManager     stateManager;
    private final ObjectMapper          objectMapper;

    @Override
    public String getOptionSummary(String symbol) {
        // CR-002: pure read — fetch + cache only. No signal persistence,
        // no execution. Safe for any GET endpoint to call unconditionally,
        // including on a cache miss. See triggerAnalyticsCycle() for the
        // one path that intentionally does more than read.
        try {
            log.info("🔍 Fetching analytics for {}", symbol);

            String response = client.getOptionSummary(symbol);
            if (response == null || response.isBlank()) {
                log.warn("⚠️ Empty response from analytics engine");
                return "{\"status\":\"EMPTY_RESPONSE\"}";
            }
            // "No data" is an answer for the caller, not a signal to keep.
            if (objectMapper.readTree(response).has("error")) return response;

            stateManager.cacheSignal(symbol, response);
            return response;

        } catch (Exception e) {
            log.error("❌ getOptionSummary failed for {}", symbol, e);
            return "{\"status\":\"ERROR\",\"message\":\"" + e.getMessage() + "\"}";
        }
    }

    @Override
    public String triggerAnalyticsCycle(String symbol) {
        // CR-002: the explicit command path. Everything getOptionSummary()
        // used to do unconditionally, now reachable only from a POST.
        try {
            log.info("🔍 Triggering analytics cycle for {}", symbol);

            if (stateManager.hasActivePosition(symbol)) {
                log.info("⚠️ Trade already active for {}", symbol);
                return "{\"status\":\"TRADE_ALREADY_ACTIVE\"}";
            }

            String response = client.getOptionSummary(symbol);
            if (response == null || response.isBlank()) {
                log.warn("⚠️ Empty response from analytics engine");
                return "{\"status\":\"EMPTY_RESPONSE\"}";
            }
            // "No data" is an answer for the caller, not a signal to keep.
            if (objectMapper.readTree(response).has("error")) return response;

            stateManager.cacheSignal(symbol, response);

            OptionAnalyticsDTO dto = objectMapper.readValue(response, OptionAnalyticsDTO.class);

            // Save to DB
            tradeSignalService.process(dto);

            return response;

        } catch (Exception e) {
            log.error("❌ triggerAnalyticsCycle failed for {}", symbol, e);
            return "{\"status\":\"ERROR\",\"message\":\"" + e.getMessage() + "\"}";
        }
    }

    @Override
    public OptionAnalyticsDTO getLatestSignal(String symbol) {
        try {
            String cached = stateManager.getCachedSignal(symbol);
            if (cached != null) return objectMapper.readValue(cached, OptionAnalyticsDTO.class);
        } catch (Exception e) {
            log.warn("Cache miss for {}", symbol);
        }
        return null;
    }
}
