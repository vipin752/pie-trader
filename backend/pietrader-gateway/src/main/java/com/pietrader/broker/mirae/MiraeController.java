package com.pietrader.broker.mirae;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

/** The owner's own Mirae Asset account, for testing this broker. Reading only. */
@RestController
@RequestMapping("/api/broker/mirae")
@RequiredArgsConstructor
@Tag(name = "Mirae Asset")
public class MiraeController {

    private final MiraeClient mirae;

    public record MiraeLogin(String clientCode, String password, String apiKey, String totp) {
        /** So that no log can show them. */
        @Override public String toString() { return "MiraeLogin[hidden]"; }
    }

    @GetMapping("/status")
    public Map<String, Object> status() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("connected", mirae.connectedSince() != null);
        out.put("since", mirae.connectedSince());
        return out;
    }

    @PostMapping("/login")
    @Operation(summary = "Connect Mirae Asset with the authenticator code. Nothing sent here is stored")
    public Map<String, Object> login(@RequestBody MiraeLogin r) {
        for (String given : new String[] {r.clientCode(), r.password(), r.apiKey()})
            if (given == null || given.isBlank()) throw new IllegalArgumentException("Send clientCode, password, apiKey and totp.");
        if (r.totp() == null || !r.totp().matches("\\d{6}")) throw new IllegalArgumentException("totp is the 6-digit code from your authenticator app.");
        mirae.login(r.clientCode().trim(), r.password(), r.apiKey().trim(), r.totp());
        return status();
    }

    @GetMapping("/quotes")
    @Operation(summary = "Prices exactly as Mirae Asset sends them, for at most 50 tokens")
    public JsonNode quotes(@RequestParam(defaultValue = "NFO") String exchange, @RequestParam List<String> tokens) {
        if (!exchange.matches("NSE|NFO|BSE|BFO") || tokens.size() > 50 || !tokens.stream().allMatch(t -> t.matches("\\d{1,9}")))
            throw new IllegalArgumentException("Use NSE, NFO, BSE or BFO, and up to 50 numeric tokens.");
        return mirae.quotes("FULL", exchange, tokens);
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<Map<String, String>> wrong(IllegalArgumentException e) { return ResponseEntity.badRequest().body(Map.of("error", e.getMessage())); }

    @ExceptionHandler(IllegalStateException.class)
    ResponseEntity<Map<String, String>> refused(IllegalStateException e) { return ResponseEntity.status(502).body(Map.of("error", e.getMessage())); }
}
