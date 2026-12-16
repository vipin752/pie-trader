package com.pietrader.execution;

import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * A trade the Python intelligence system found on the index chart and confirmed
 * on the option chart. {@code entry} and {@code stop} are option prices.
 */
public record TradePlan(String planId, String symbol, String option, LocalDate expiry, double entry, double stop,
                        int play, int score, LocalDateTime validUntil) {}
