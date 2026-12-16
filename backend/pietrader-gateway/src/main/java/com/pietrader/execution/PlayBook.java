package com.pietrader.execution;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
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

    /** The steps before the final target, where everything left is sold. */
    public static List<Step> steps(int play, int lots) {
        return switch (play) {
            case 3  -> List.of(new Step(1, 0, 0), new Step(2, Math.max(1, lots / 3), 1));
            case 6  -> halfThenLotByLot(3, 6, lots);
            case 10 -> halfThenLotByLot(5, 10, lots);
            default -> throw new IllegalArgumentException("Unknown play 1:" + play);
        };
    }

    /** Half at {@code halfAt}, then one lot at a time at equal steps (an arithmetic progression) ending at the target. */
    private static List<Step> halfThenLotByLot(int halfAt, int target, int lots) {
        int half = Math.max(1, lots / 2), rest = lots - half;
        List<Step> steps = new ArrayList<>(List.of(new Step(1, 0, 0), new Step(halfAt, half, 1)));
        for (int i = 1; i < rest; i++) steps.add(new Step(halfAt + (double) (target - halfAt) * i / rest, 1, 1));
        return steps;
    }
}
