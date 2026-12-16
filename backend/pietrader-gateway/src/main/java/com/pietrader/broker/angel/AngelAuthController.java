package com.pietrader.broker.angel;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Where Angel One's login page sends the browser. Anyone can open this address,
 * so it connects nothing by itself: otherwise a stranger's link could put a
 * stranger's account behind the gateway. The owner finishes it with a login.
 */
@RestController
public class AngelAuthController {

    @GetMapping("/api/broker/angel/redirect")
    public ResponseEntity<String> angelRedirect() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("Referrer-Policy", "no-referrer")
            .body("One step left: copy this page's whole address and send it as loginPageAddress in POST /api/broker/login. Do not share it.");
    }
}
