package com.pietrader.marketdata;

import java.util.Map;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

/** For the owner only (trader.ops in SecurityConfig): the prices come from their own broker account. */
@RestController
@RequiredArgsConstructor
@Tag(name = "Market")
public class MarketWideController {

    private final MarketWide market;

    @GetMapping("/api/market/wide")
    @Operation(summary = "Sectors, big shares up and down, crude oil, gold and the dollar")
    public ResponseEntity<?> wide() {
        try {
            return ResponseEntity.ok(market.now());
        } catch (IllegalStateException e) {
            return ResponseEntity.status(503).body(Map.of("error", e.getMessage()));
        }
    }
}
