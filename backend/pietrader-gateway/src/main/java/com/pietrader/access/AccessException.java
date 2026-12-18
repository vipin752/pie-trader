package com.pietrader.access;

import org.springframework.http.HttpStatus;

/** A refusal whose message may be shown to the user. */
public class AccessException extends RuntimeException {

    private final HttpStatus status;

    public AccessException(HttpStatus status, String message) {
        super(message);
        this.status = status;
    }

    public HttpStatus status() {
        return status;
    }
}
