package com.pietrader.client;

import com.fasterxml.jackson.databind.JsonNode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.client.RestTemplateBuilder;
import org.springframework.http.client.ClientHttpRequestInterceptor;
import org.springframework.stereotype.Service;
import org.springframework.util.CollectionUtils;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;

/**
 * PIE TRADER — PythonAnalyticsClient
 *
 * Calls Python analytics engine via HTTP (REST pull path).
 * Primary path is Kafka (Python publishes to pie.analytics.results automatically).
 * This HTTP path is used by:
 *   - /api/options/summary (manual trigger / testing)
 *   - TradingScheduler for pre-market fetch
 *
 * Python endpoint: GET /option-summary?symbol=NIFTY  (analytics2 app.py)
 * Python base URL: http://localhost:8000 (PYTHON_ANALYTICS_URL in application.properties)
 */
@Service
@Slf4j
public class PythonAnalyticsClient {

    @Value("${PYTHON_ANALYTICS_URL:http://localhost:8000}")
    private String baseUrl;

    private final RestTemplate restTemplate;
    private final RestTemplate quick;

    /** Python answers only with this key; scripts/setup-keycloak.sh writes it to .env. */
    public PythonAnalyticsClient(@Value("${PIE_ANALYTICS_KEY:}") String key) {
        ClientHttpRequestInterceptor withKey = (request, body, next) -> {
            request.getHeaders().set("X-PIE-Key", key);
            return next.execute(request, body);
        };
        restTemplate = new RestTemplateBuilder().additionalInterceptors(withKey).build();
        quick = new RestTemplateBuilder().additionalInterceptors(withKey).connectTimeout(Duration.ofSeconds(2)).readTimeout(Duration.ofSeconds(4)).build();
    }

    /**
     * Fetch full OptionAnalyticsDTO JSON from Python engine.
     * Python auto-selects LIVE (Angel ticks) or NSE fallback.
     */
    public String getOptionSummary(String symbol) {
	String url = baseUrl + "/option-summary?symbol=" + symbol.toUpperCase();
	log.info("📡 Calling Python analytics: {}", url);
	try {
	    String result = restTemplate.getForObject(url, String.class);
	    log.info("✅ Python response received for {} ({} chars)",
		    symbol, result != null ? result.length() : 0);
	    return result;
	} catch (Exception e) {
	    log.error("❌ Python analytics call failed for {}: {}", symbol, e.getMessage());
	    return null;
	}
    }

    /** What option writers show in a chain; null when Python does not answer, because the prices are useful without it. */
    public JsonNode readChain(JsonNode chain) {
        try {
            return quick.postForObject(baseUrl + "/chain/read", chain, JsonNode.class);
        } catch (Exception e) {
            log.warn("⚠️ Option chain shown without its reading: {}", e.getMessage());
            return null;
        }
    }

    /** The newest finished minute in Python's charts; empty when it has none or does not answer. */
    public java.util.Optional<java.time.LocalDateTime> lastCandle(String symbol) {
        try {
            JsonNode at = quick.getForObject(baseUrl + "/last-candle/" + symbol, JsonNode.class);
            return at == null || !at.path("at").isTextual() ? java.util.Optional.empty() : java.util.Optional.of(java.time.LocalDateTime.parse(at.path("at").asText()));
        } catch (Exception e) {
            return java.util.Optional.empty();
        }
    }

    /** Every stored trade card of these days; null when Python does not answer. */
    public JsonNode cards(java.time.LocalDate first, java.time.LocalDate last) {
        try {
            return quick.getForObject(baseUrl + "/cards?first=" + first + "&last=" + last, JsonNode.class);
        } catch (Exception e) {
            log.warn("⚠️ The trade cards are not available: {}", e.getMessage());
            return null;
        }
    }

    /** Python's side of the paper test; null when it does not answer. */
    public JsonNode validation(String symbol, java.time.LocalDate first, java.time.LocalDate last) {
        try {
            return quick.getForObject(baseUrl + "/validation/" + symbol + "?first=" + first + "&last=" + last, JsonNode.class);
        } catch (Exception e) {
            log.warn("⚠️ Python's side of the paper test is not available: {}", e.getMessage());
            return null;
        }
    }

    /** The past trades of the rules as rows; null while Python is reading them or when it does not answer. */
    public JsonNode performance(String symbol) {
        try {
            return quick.getForObject(baseUrl + "/performance/" + symbol, JsonNode.class);
        } catch (Exception e) {
            log.warn("⚠️ Past results not available: {}", e.getMessage());
            return null;
        }
    }

    /**
     * Health check — returns true if Python engine is reachable.
     */
    public boolean isHealthy() {
	try {
	    String response = restTemplate.getForObject(baseUrl + "/health", String.class);
	    return response != null && response.contains("UP");
	} catch (Exception e) {
	    return false;
	}
    }

    /**
     * Force-publish a result to Kafka from Python (for integration testing).
     * Python runs analytics then publishes to pie.analytics.results.
     */
    public String testKafkaPublish(String symbol) {
	String url = baseUrl + "/test-kafka?symbol=" + symbol.toUpperCase();
	log.info("🧪 Triggering Python Kafka test: {}", url);
	try {
	    return restTemplate.getForObject(url, String.class);
	} catch (Exception e) {
	    log.error("❌ Kafka test failed: {}", e.getMessage());
	    return null;
	}
    }
}
