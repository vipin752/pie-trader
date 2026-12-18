package com.pietrader.execution;

/**
 * What a broker and the state take from one option trade on NSE, in rupees. An estimate for paper results:
 * rates of Angel One and NSE as of December 2026. Contract notes are the truth once orders are real.
 */
public final class Charges {

    private static final double PER_ORDER = 20;          // Angel One, each executed order
    private static final double STT_ON_SALE = 0.0015;    // of the premium sold, since 1 April 2026
    private static final double EXCHANGE = 0.0003553;    // of the premium, both ways
    private static final double SEBI = 0.000001;         // 10 rupees a crore
    private static final double STAMP_ON_PURCHASE = 0.00003;
    private static final double GST = 0.18;              // on brokerage, exchange and SEBI charges

    private Charges() {}

    public static double estimate(double bought, double sold, int orders) {
        double both = bought + Math.max(0, sold), taxed = orders * PER_ORDER + both * (EXCHANGE + SEBI);
        return Math.round((taxed * (1 + GST) + Math.max(0, sold) * STT_ON_SALE + bought * STAMP_ON_PURCHASE) * 100) / 100.0;
    }
}
