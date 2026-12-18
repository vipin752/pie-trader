package com.pietrader.access;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/** The people who registered. Keycloak keeps them; this reads them and switches their sign-in on or off. */
@Component
public class KeycloakUsers {

    private static final ParameterizedTypeReference<Map<String, Object>> OBJECT = new ParameterizedTypeReference<>() {};
    private static final ParameterizedTypeReference<List<Map<String, Object>>> LIST = new ParameterizedTypeReference<>() {};

    private final RestClient http;
    private final String realm;
    private final String clientId;
    private final String clientSecret;
    private String token = "";
    private Instant tokenUntil = Instant.EPOCH;

    public KeycloakUsers(@Value("${pie.keycloak.url}") String url, @Value("${pie.keycloak.realm}") String realm,
                         @Value("${pie.keycloak.client-id}") String clientId, @Value("${pie.keycloak.client-secret}") String clientSecret) {
        var timeouts = new SimpleClientHttpRequestFactory();
        timeouts.setConnectTimeout(2_000);
        timeouts.setReadTimeout(8_000);
        this.http = RestClient.builder().baseUrl(url).requestFactory(timeouts).build();
        this.realm = realm;
        this.clientId = clientId;
        this.clientSecret = clientSecret;
    }

    public record User(String id, String email, String name, boolean emailVerified, boolean enabled) {}

    /** The newest 500 are enough for one screen. */
    public List<User> all() {
        return call(() -> http.get().uri("/admin/realms/{realm}/users?max=500&briefRepresentation=true", realm)
            .headers(h -> h.setBearerAuth(token())).retrieve().body(LIST)).stream().filter(u -> u.get("email") != null).map(KeycloakUsers::toUser).toList();
    }

    public Optional<User> find(String email) {
        return call(() -> http.get().uri("/admin/realms/{realm}/users?exact=true&email={email}", realm, email)
            .headers(h -> h.setBearerAuth(token())).retrieve().body(LIST)).stream().map(KeycloakUsers::toUser).findFirst();
    }

    public void setEnabled(String userId, boolean enabled) {
        call(() -> {
            // Keycloak replaces the whole record, so send back everything it has.
            Map<String, Object> user = http.get().uri("/admin/realms/{realm}/users/{id}", realm, userId)
                .headers(h -> h.setBearerAuth(token())).retrieve().body(OBJECT);
            user.put("enabled", enabled);
            http.put().uri("/admin/realms/{realm}/users/{id}", realm, userId).headers(h -> h.setBearerAuth(token()))
                .contentType(MediaType.APPLICATION_JSON).body(user).retrieve().toBodilessEntity();
            return user;
        });
    }

    private static User toUser(Map<String, Object> u) {
        String name = (text(u, "firstName") + " " + text(u, "lastName")).trim();
        // The website repeats a single name as the last name, because Keycloak wants both.
        if (text(u, "firstName").equals(text(u, "lastName"))) name = text(u, "firstName");
        return new User(text(u, "id"), text(u, "email").toLowerCase(), name, Boolean.TRUE.equals(u.get("emailVerified")), !Boolean.FALSE.equals(u.get("enabled")));
    }

    private static String text(Map<String, Object> map, String key) {
        return map.get(key) instanceof String s ? s : "";
    }

    private synchronized String token() {
        if (Instant.now().isBefore(tokenUntil)) return token;
        var form = new LinkedMultiValueMap<String, String>();
        form.add("grant_type", "client_credentials");
        form.add("client_id", clientId);
        form.add("client_secret", clientSecret);
        Map<String, Object> answer = http.post().uri("/realms/{realm}/protocol/openid-connect/token", realm)
            .contentType(MediaType.APPLICATION_FORM_URLENCODED).body(form).retrieve().body(OBJECT);
        token = text(answer, "access_token");
        tokenUntil = Instant.now().plusSeconds(answer.get("expires_in") instanceof Number n ? Math.max(0, n.longValue() - 30) : 0);
        return token;
    }

    private static <T> T call(java.util.function.Supplier<T> request) {
        try {
            return request.get();
        } catch (RestClientException e) {
            throw new AccessException(HttpStatus.SERVICE_UNAVAILABLE, "The account service (Keycloak) did not answer, so nothing was changed. Try again shortly.");
        }
    }
}
