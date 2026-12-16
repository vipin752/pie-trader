package com.pietrader.risk;

import java.util.List;

public record RiskDecision(boolean allowed, List<String> reasons) {}
