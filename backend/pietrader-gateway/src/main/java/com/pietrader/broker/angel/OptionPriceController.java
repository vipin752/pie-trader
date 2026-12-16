package com.pietrader.broker.angel;

import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import com.pietrader.marketdata.WatchedIndices;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.util.Map;

/** Live prices of any option, and which strikes exist. */
@RestController
@RequestMapping("/api/broker")
@RequiredArgsConstructor
public class OptionPriceController {

    private final LiveStrikes       strikes;
    private final AngelTokenService tokens;
    private final WatchedIndices    indices;

    @GetMapping("/option")
    @Operation(summary = "Live price of any listed strike of any followed index")
    public ResponseEntity<?> option(@Parameter(example = "SENSEX") @RequestParam String symbol,
                                    @Parameter(example = "80100CE") @RequestParam String strike,
                                    @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate expiry) {
        String index = symbol.trim().toUpperCase(), option = strike.trim().toUpperCase();
        LiveOption price = strikes.waitForPrice(index, option, expiry).orElse(null);
        if (price == null) return ResponseEntity.status(404).body(Map.of("error", strikes.whyNoPrice(index, option, expiry)));
        return ResponseEntity.ok(Map.of("symbol", index, "strike", option, "expiry", price.expiry(),
            "price", price.ltp(), "bid", price.bid(), "ask", price.ask()));
    }

    @GetMapping("/strikes")
    @Operation(summary = "Every listed strike of an index for its nearest expiry")
    public ResponseEntity<?> strikes(@Parameter(example = "SENSEX") @RequestParam String symbol) {
        String index = symbol.trim().toUpperCase();
        LocalDate expiry = indices.contains(index) ? tokens.getNearestExpiry(index).orElse(null) : null;
        if (expiry == null) return ResponseEntity.status(404).body(Map.of("error", "No options of " + index + " are followed."));
        return ResponseEntity.ok(Map.of("symbol", index, "expiry", expiry, "strikes", tokens.getOptions(index).stream()
            .filter(o -> o.getExpiryDate().equals(expiry)).map(AngelInstrument::getStrikePrice).distinct().sorted().toList()));
    }
}
