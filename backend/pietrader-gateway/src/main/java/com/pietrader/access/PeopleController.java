package com.pietrader.access;

import java.util.Map;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The owner's people screen. /api/admin/** needs trader.admin, which only the
 * owner has. /api/access/** is for the website itself (SecurityConfig).
 */
@RestController
@RequestMapping("/api")
public class PeopleController {

    private final PeopleService people;

    public PeopleController(PeopleService people) {
        this.people = people;
    }

    public record NewPerson(String email, MemberRole role) {}

    public record PersonChange(MemberRole role, Boolean brokerAllowed) {}

    public record SettingsChange(Boolean openRegistration, Boolean brokerForEveryone) {}

    @GetMapping("/admin/people")
    public PeopleService.People list() {
        return people.list();
    }

    /** Adds somebody, or lets a removed person back in. */
    @PostMapping("/admin/people")
    public PeopleService.Added add(@RequestBody NewPerson person, @AuthenticationPrincipal Jwt owner) {
        if (person.role() == null) throw new AccessException(HttpStatus.BAD_REQUEST, "Choose a role.");
        return people.add(person.email(), person.role(), emailOf(owner));
    }

    @PatchMapping("/admin/people/{email}")
    public PeopleService.People change(@PathVariable String email, @RequestBody PersonChange change, @AuthenticationPrincipal Jwt owner) {
        people.change(email, change.role(), change.brokerAllowed(), emailOf(owner));
        return people.list();
    }

    @DeleteMapping("/admin/people/{email}")
    public PeopleService.People remove(@PathVariable String email, @AuthenticationPrincipal Jwt owner) {
        people.remove(email, emailOf(owner));
        return people.list();
    }

    @PatchMapping("/admin/settings")
    public PeopleService.People settings(@RequestBody SettingsChange change, @AuthenticationPrincipal Jwt owner) {
        people.changeSettings(change.openRegistration(), change.brokerForEveryone(), emailOf(owner));
        return people.list();
    }

    @GetMapping("/access/{email}")
    public PeopleService.Access accessOf(@PathVariable String email) {
        return people.accessOf(email);
    }

    private static String emailOf(Jwt jwt) {
        String email = jwt.getClaimAsString("email");
        if (email == null || email.isBlank()) throw new AccessException(HttpStatus.FORBIDDEN, "This login has no email address.");
        return email.trim().toLowerCase();
    }

    @ExceptionHandler(AccessException.class)
    ResponseEntity<Map<String, String>> refused(AccessException e) {
        return ResponseEntity.status(e.status()).body(Map.of("error", e.getMessage()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    ResponseEntity<Map<String, String>> unreadable() {
        return ResponseEntity.badRequest().body(Map.of("error", "That request could not be read. Choose a role from the list."));
    }
}
