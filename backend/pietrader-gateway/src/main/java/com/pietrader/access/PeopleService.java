package com.pietrader.access;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** The rules on who may register, sign in and connect a broker account. */
@Service
public class PeopleService {

    private static final Pattern EMAIL = Pattern.compile("[^\\s@<>\"]+@[^\\s@<>\"]+\\.[^\\s@<>\"]{2,}");

    private final MemberRepository members;
    private final KeycloakUsers users;

    public PeopleService(MemberRepository members, KeycloakUsers users) {
        this.members = members;
        this.users = users;
    }

    /** INVITED: added, not registered yet. JOINING: registered, email not confirmed yet. */
    public enum State { INVITED, JOINING, ACTIVE, REMOVED }

    public record Person(String email, String name, MemberRole role, boolean brokerAllowed, State state) {}

    public record People(boolean openRegistration, boolean brokerForEveryone, List<Person> people) {}

    /** {@code seesHealth}: Developer and QA see how the system is, never the owner's money, positions or prices. */
    public record Access(boolean mayRegister, boolean mayConnectBroker, boolean seesHealth) {}

    /** registered: this email already has an account, so the invitation can say "sign in". */
    public record Added(boolean registered) {}

    public People list() {
        var settings = members.settings();
        Map<String, Person> people = new LinkedHashMap<>();
        for (var m : members.all()) people.put(m.email(), new Person(m.email(), "", m.role(), m.brokerAllowed(), m.removed() ? State.REMOVED : State.INVITED));
        for (var u : users.all()) {
            Person known = people.get(u.email());
            State state = known != null && known.state() == State.REMOVED ? State.REMOVED : u.emailVerified() ? State.ACTIVE : State.JOINING;
            people.put(u.email(), new Person(u.email(), u.name(), known == null ? MemberRole.USER : known.role(), known != null && known.brokerAllowed(), state));
        }
        var sorted = new ArrayList<>(people.values());
        sorted.sort(Comparator.comparing((Person p) -> p.state() == State.REMOVED).thenComparing(Person::email));
        return new People(settings.openRegistration(), settings.brokerForEveryone(), sorted);
    }

    /** What an email address may do. Somebody removed may do nothing. */
    public Access accessOf(String typed) {
        String email = checked(typed);
        var settings = members.settings();
        return members.find(email)
            .map(m -> new Access(!m.removed(), !m.removed() && (settings.brokerForEveryone() || m.brokerAllowed()), !m.removed() && m.role() != MemberRole.USER))
            .orElseGet(() -> new Access(settings.openRegistration(), settings.brokerForEveryone(), false));
    }

    // If Keycloak refuses, the transaction takes the change in the tables back.
    @Transactional
    public Added add(String typed, MemberRole role, String actor) {
        String email = checked(typed);
        members.add(email, role, actor);
        members.log(actor, email, "added as " + role);
        var user = users.find(email);
        user.filter(u -> !u.enabled()).ifPresent(u -> users.setEnabled(u.id(), true));
        return new Added(user.isPresent());
    }

    @Transactional
    public void change(String typed, MemberRole role, Boolean brokerAllowed, String actor) {
        String email = checked(typed);
        if (members.find(email).isEmpty() && users.find(email).isEmpty()) {
            throw new AccessException(HttpStatus.NOT_FOUND, "Nobody with that email is on the list.");
        }
        members.change(email, role, brokerAllowed, actor);
        if (role != null) members.log(actor, email, "role " + role);
        if (brokerAllowed != null) members.log(actor, email, brokerAllowed ? "broker allowed" : "broker not allowed");
    }

    @Transactional
    public void remove(String typed, String actor) {
        String email = checked(typed);
        if (email.equals(actor)) throw new AccessException(HttpStatus.BAD_REQUEST, "You cannot remove yourself.");
        members.remove(email, actor);
        members.log(actor, email, "removed");
        users.find(email).ifPresent(u -> users.setEnabled(u.id(), false));
    }

    @Transactional
    public void changeSettings(Boolean openRegistration, Boolean brokerForEveryone, String actor) {
        members.changeSettings(openRegistration, brokerForEveryone, actor);
        if (openRegistration != null) members.log(actor, "site", openRegistration ? "anyone can register" : "only added people can register");
        if (brokerForEveryone != null) members.log(actor, "site", brokerForEveryone ? "everyone can connect a broker" : "only allowed people can connect a broker");
    }

    private static String checked(String email) {
        String value = email == null ? "" : email.trim().toLowerCase();
        if (value.length() > 254 || !EMAIL.matcher(value).matches()) throw new AccessException(HttpStatus.BAD_REQUEST, "Enter a valid email address.");
        return value;
    }
}
