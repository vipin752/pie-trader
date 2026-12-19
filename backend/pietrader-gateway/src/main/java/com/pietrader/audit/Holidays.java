package com.pietrader.audit;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.Set;

import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;

/** Is NSE open on this day? A holiday missing in the list is no danger: such a day has no prices, so nothing is traded and it does not count. */
@Component
@RequiredArgsConstructor
public class Holidays {

    private final AuditLog stored;
    private volatile Set<LocalDate> days;
    private volatile LocalDate readOn;

    public boolean isTradingDay(LocalDate day) {
        return day.getDayOfWeek() != DayOfWeek.SATURDAY && day.getDayOfWeek() != DayOfWeek.SUNDAY && !isHoliday(day);
    }

    public boolean isHoliday(LocalDate day) {
        LocalDate today = LocalDate.now(AuditLog.INDIA);
        if (days == null || !today.equals(readOn)) {
            days = stored.holidays();
            readOn = today;
        }
        return days.contains(day);
    }
}
