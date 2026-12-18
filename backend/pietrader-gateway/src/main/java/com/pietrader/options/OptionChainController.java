package com.pietrader.options;

import java.time.LocalDate;
import java.util.Map;

import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

/** For the owner only (trader.ops in SecurityConfig): the prices come from their own broker account. */
@RestController
@RequiredArgsConstructor
@Tag(name = "Option chain")
public class OptionChainController {

    private final OptionChainService chains;

    @GetMapping("/api/options/chain")
    @Operation(summary = "The option chain of an index for one expiry, with what option writers show")
    public ResponseEntity<?> chain(@Parameter(example = "NIFTY") @RequestParam String symbol,
                                   @Parameter(description = "Left out: the nearest") @RequestParam(required = false)
                                   @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate expiry) {
        try {
            return ResponseEntity.ok(chains.chain(symbol.trim().toUpperCase(), expiry));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(503).body(Map.of("error", e.getMessage()));
        }
    }
}
