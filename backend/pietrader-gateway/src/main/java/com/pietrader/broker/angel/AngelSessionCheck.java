package com.pietrader.broker.angel;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;

/** Asks Angel One every few minutes whether the login still counts. The REST client marks it as ended when the answer says so. */
@Component
@RequiredArgsConstructor
public class AngelSessionCheck {

    private final AngelSessionManager session;
    private final AngelRestClient broker;

    @Scheduled(initialDelay = 60_000, fixedDelay = 180_000)
    public void ask() {
        // No answer at all is a broken line, not an ended login.
        if (session.getJwtToken() != null) broker.get("/rest/secure/angelbroking/user/v1/getProfile");
    }
}
