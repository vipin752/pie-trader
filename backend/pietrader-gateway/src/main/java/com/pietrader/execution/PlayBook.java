package com.pietrader.execution;

import java.util.List;
import java.util.Map;

/**
 * What each play does on the way to its target. R is entry minus the first stop.
 * Must stay the same as PLAYS in pie_trader/live/plays.py, which measures how
 * often each one worked.
 */
public final class PlayBook {

    /** At {@code atR}: sell {@code share} of the original lots, then move the stop to {@code stopR}. */
    public record Step(int atR, double share, int stopR) {}

    private static final Map<Integer, List<Step>> STEPS = Map.of(
        3,  List.of(new Step(1, 0, 0), new Step(2, 1 / 3.0, 1)),
        6,  List.of(new Step(1, 0, 0), new Step(3, 1 / 2.0, 1)),
        10, List.of(new Step(1, 0, 0), new Step(5, 1 / 2.0, 1)));

    private PlayBook() {}

    public static boolean has(int play) { return STEPS.containsKey(play); }

    /** The steps before the final target, where everything left is sold. */
    public static List<Step> steps(int play) { return STEPS.get(play); }
}
