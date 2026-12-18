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
    public static boolean followsChart(int play, int stepsDone) { return play == 6 && stepsDone >= 2 || play == 10 && stepsDone >= 3; }

    /** 1:10 is booked from ten lots, 1:6 from six. With fewer, the next smaller play. */
    public static int playFor(int play, int lots) { return Math.min(play, lots >= 10 ? 10 : lots >= 6 ? 6 : 3); }

    /** The steps before the final target, where everything left is sold. */
    public static List<Step> steps(int play, int lots) {
        return switch (play) {
            case 3  -> List.of(new Step(1, 0, 0), new Step(2, Math.max(1, lots / 3), 0)); // three lots: 1 at 1:2, 2 at the target
            case 6  -> sixOrMore(lots);
            case 10 -> tenOrMore(lots);
            default -> throw new IllegalArgumentException("Unknown play 1:" + play);
        };
    }

    /** Six lots: 3 at 1:3, 2 at 1:5, 1 at the target. The stop stays at the buying price. */
    private static List<Step> sixOrMore(int lots) {
        int half = Math.max(1, lots / 2), rest = lots - half, last = Math.max(1, rest / 3);
        return List.of(new Step(1, 0, 0), new Step(3, half, 0), new Step(5, rest - last, 0));
    }

    /** Ten lots: 3 at 1:3, 5 at 1:5, 1 at 1:8, 1 at the target. The stop stays at the buying price. */
    private static List<Step> tenOrMore(int lots) {
        int first = lots * 3 / 10, second = lots / 2, third = Math.max(1, lots / 10);
        return List.of(new Step(1, 0, 0), new Step(3, first, 0), new Step(5, second, 0), new Step(8, third, 0));
    }
}
