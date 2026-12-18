package com.pietrader.desk;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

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

    @GetMapping("/api/desk")
    @Operation(summary = "The trading day on one screen: broker, money, open positions, closed trades")
    public DeskService.Desk today() {
        return desk.today();
    }

    @GetMapping("/api/desk/journal")
    @Operation(summary = "Closed paper trades after charges, and what they add up to")
    public JournalService.Journal journal() {
        return journal.read();
    }
}
