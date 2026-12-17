package com.pietrader.execution;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import java.util.Set;

/**
 * What each play does on the way to its target. R is entry minus the first stop.
 * Must stay the same as PLAYS in pie_trader/live/plays.py, which measures how
 * often each one worked.
 */
public final class PlayBook {

    /** At {@code atR}: sell {@code lots}, then move the stop to {@code stopR}. */
    public record Step(double atR, int lots, int stopR) {
        /** "1:4" or "1:6.67" */
        public String label() {
            return "1:" + BigDecimal.valueOf(atR).setScale(2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString();
        }
    }

    private static final Set<Integer> PLAYS = Set.of(3, 6, 10);

    private PlayBook() {}

    public static boolean has(int play) { return PLAYS.contains(play); }

    /**
     * In the 1:6 and 1:10 plays, once half is booked, a three-minute index candle that closes
     * beyond the last higher low (calls) or lower high (puts) ends the trade.
     */
    public static boolean followsChart(int play, int stepsDone) { return play > 3 && stepsDone >= 2; }

    /** The bigger plays need six lots to be booked in three parts. With fewer it is always 1:3. */
    public static int playFor(int play, int lots) { return lots < 6 ? 3 : play; }

    /** The steps before the final target, where everything left is sold. */
    public static List<Step> steps(int play, int lots) {
        return switch (play) {
            case 3  -> List.of(new Step(1, 0, 0), new Step(2, Math.max(1, lots * 2 / 3), 0));
            case 6  -> inThreeParts(3, 5, 1, lots);
            case 10 -> inThreeParts(5, 8, 3, lots);
            default -> throw new IllegalArgumentException("Unknown play 1:" + play);
        };
    }

    /** Half, then two thirds of the rest, then the target. Six lots: 3, 2, 1. */
    private static List<Step> inThreeParts(int halfAt, int nextAt, int stopR, int lots) {
        int half = Math.max(1, lots / 2), rest = lots - half, last = Math.max(1, rest / 3);
        return List.of(new Step(1, 0, 0), new Step(halfAt, half, stopR), new Step(nextAt, rest - last, stopR));
    }
}
