package com.pietrader.desk;

import java.time.LocalDate;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

/** For the owner only (trader.ops in SecurityConfig): it is their own broker account and money. */
@RestController
@RequiredArgsConstructor
@Tag(name = "Desk")
public class DeskController {

    private final DeskService desk;
    private final JournalService journal;
    private final CardService cards;
    private final LiveGate gate;

    @GetMapping("/api/desk")
    @Operation(summary = "The trading day on one screen: broker, money, open positions, closed trades")
    public DeskService.Desk today() {
        return desk.today();
    }

    @GetMapping("/api/desk/card")
    @Operation(summary = "A trade card in lots and rupees, with the Risk Engine's answer. Buys nothing")
    public CardService.Card card(@RequestParam String symbol, @RequestParam String option, @RequestParam LocalDate expiry,
                                 @RequestParam double entry, @RequestParam double stop, @RequestParam int play) {
        try {
            return cards.read(symbol.toUpperCase(), option.toUpperCase(), expiry, entry, stop, play);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    @GetMapping("/api/desk/modes")
    @Operation(summary = "Paper or live, and what live trading still needs. Changes nothing")
    public LiveGate.Modes modes() {
        return gate.read();
    }

    @GetMapping("/api/desk/journal")
    @Operation(summary = "Closed paper trades after charges, and what they add up to")
    public JournalService.Journal journal() {
        return journal.read();
    }
}
