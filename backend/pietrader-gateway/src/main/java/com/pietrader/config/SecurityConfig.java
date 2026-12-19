package com.pietrader.config;

import jakarta.servlet.DispatcherType;
import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.authorization.AuthorityAuthorizationManager;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

/**
 * Keycloak-backed JWT authorization for every PIE Trader gateway route.
 *
 * Replaces the previous {@code anyRequest().permitAll()} placeholder (left
 * here with a "tighten with JWT" TODO since the gateway's Phase 1 security
 * pass) with a real, route-by-route matrix built directly from this
 * module's actual controllers (see each controller's own mappings — this
 * list is not assumed from the Keycloak client's permission names alone).
 *
 * Authority names are "PERM_" + the Keycloak client-role name carried in
 * the access token's {@code permissions} claim (mapped by
 * {@link PermissionsAuthoritiesConverter}), e.g. {@code PERM_trader.read}.
 *
 * SECURITY NOTE (flagged, not fixed here — out of scope for an auth-only
 * change): {@code POST /api/mode} can set trading mode to {@code LIVE},
 * which directly concerns the master prompt's non-negotiable "never enable
 * live trading" rule. Gating it behind {@code PERM_trader.admin} is a real
 * mitigation, but it does not make LIVE mode itself safe to allow — that
 * needs its own explicit Risk Authority Review (Phase 2), not an
 * authentication change.
 *
 * DEF-019 (fixed): {@code /api/options/test-kafka/{symbol}} triggers a real
 * Python-analytics-run + Kafka-publish + AnalyticsConsumer execution cycle
 * (see its own class javadoc) — the same category of issue CR-002 fixed
 * for {@code /api/options/summary}. It is now a POST (was a GET) and
 * gated behind {@code PERM_trader.ops}, matching {@code /api/options/trigger}'s
 * own command/not-a-query pattern.
 */
@Configuration
public class SecurityConfig {

    @Value("${pie.trader.security.allowed-origin}")
    private String allowedOrigin;

    /** Opens Swagger in a browser without a login. For a local machine only. */
    @Value("${pie.docs.public:false}")
    private boolean publicDocs;

    @Bean
    public JwtAuthenticationConverter jwtAuthenticationConverter() {
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(new PermissionsAuthoritiesConverter());
        return converter;
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http, JwtAuthenticationConverter jwtConverter) throws Exception {
        http
            .cors(Customizer.withDefaults())
            // Stateless bearer-token API — revisit if auth ever moves to cookies/sessions.
            .csrf(AbstractHttpConfigurer::disable)
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .requestMatchers(HttpMethod.OPTIONS, "/**").permitAll()
                // Otherwise every failure inside an allowed request shows up as an empty 403.
                .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()

                // ── Public ────────────────────────────────────────────────
                .requestMatchers(HttpMethod.GET, "/", "/health", "/actuator/health").permitAll()
                // Angel One's own browser redirect after their OAuth login page —
                // reached directly by the user's browser, never carries our Bearer token.
                .requestMatchers(HttpMethod.GET, "/api/broker/angel/redirect").permitAll()

                // ── Never expose ──────────────────────────────────────────
                .requestMatchers("/test/redis/**").denyAll()

                // ── API pages: they only describe the API; every call in them still needs a token
                .requestMatchers(HttpMethod.GET, "/swagger-ui/**", "/swagger-ui.html", "/api-docs/**", "/v3/api-docs/**")
                    .access((user, context) -> new AuthorizationDecision(publicDocs || AuthorityAuthorizationManager
                        .hasAuthority("PERM_trader.ops").authorize(user, context).isGranted()))

                // ── Operations / diagnostics ──────────────────────────────
                .requestMatchers(
                    "/api/system/**", "/actuator/**"
                ).hasAuthority("PERM_trader.ops")
                .requestMatchers(HttpMethod.POST, "/api/options/test-kafka/{symbol}").hasAuthority("PERM_trader.ops")
                .requestMatchers(HttpMethod.GET, "/api/desk", "/api/desk/modes", "/api/desk/cards", "/api/desk/journal", "/api/desk/card", "/api/market/wide", "/api/options/chain", "/api/broker/funds", "/api/broker/mirae/status", "/api/broker/mirae/quotes", "/api/broker/status", "/api/broker/test/ltp", "/api/broker/option", "/api/broker/strikes").hasAuthority("PERM_trader.ops")
                .requestMatchers(HttpMethod.POST, "/api/broker/test/order").hasAuthority("PERM_trader.ops")

                // ── Option analytics execution trigger (CR-002 command) ──
                .requestMatchers(HttpMethod.POST, "/api/options/trigger").hasAuthority("PERM_trader.execute")

                // ── Manual trade execution ────────────────────────────────
                .requestMatchers(HttpMethod.POST,
                    "/api/execution/force", "/api/manual-trade", "/api/manual-trade/quote"
                ).hasAuthority("PERM_trader.manual")

                // ── Square-off ─────────────────────────────────────────────
                .requestMatchers(HttpMethod.POST,
                    "/api/execution/squareoff", "/api/squareoff"
                ).hasAuthority("PERM_trader.squareoff")

                // ── Administrative (broker login, emergency unlock/reset, mode) ─
                .requestMatchers(HttpMethod.POST,
                    "/api/execution/unlock/{symbol}", "/api/execution/reset/{symbol}",
                    "/api/mode", "/api/desk/cards/{id}/skip", "/api/broker/login", "/api/broker/mirae/login"
                ).hasAuthority("PERM_trader.admin")

                // ── People: who may register, sign in and connect a broker ─
                .requestMatchers("/api/admin/**").hasAuthority("PERM_trader.admin")
                .requestMatchers(HttpMethod.GET, "/api/access/*", "/api/team-health").hasAuthority("PERM_access.check")

                // ── Broker history: each person's own, and the results of PIE Trader ─
                .requestMatchers(HttpMethod.GET, "/api/history/mine").hasAuthority("PERM_trader.read")
                .requestMatchers(HttpMethod.POST, "/api/history/mine/consent").hasAuthority("PERM_trader.read")
                .requestMatchers(HttpMethod.DELETE, "/api/history/mine/{account}").hasAuthority("PERM_trader.read")
                .requestMatchers(HttpMethod.POST, "/api/history/intake/today", "/api/history/intake/statement").hasAuthority("PERM_access.check")
                .requestMatchers(HttpMethod.GET, "/api/history/public").hasAuthority("PERM_access.check")
                .requestMatchers(HttpMethod.GET, "/api/history/preview", "/api/history/study").hasAuthority("PERM_trader.admin")
                .requestMatchers(HttpMethod.POST, "/api/history/open", "/api/history/read").hasAuthority("PERM_trader.admin")

                // ── The record of the trading days ────────────────────────
                .requestMatchers(HttpMethod.GET, "/api/audit/paper-test", "/api/audit/events", "/api/audit/plans").hasAuthority("PERM_trader.ops")
                .requestMatchers(HttpMethod.POST, "/api/audit/paper-test/start").hasAuthority("PERM_trader.admin")
                .requestMatchers(HttpMethod.GET, "/api/audit/alerts").hasAuthority("PERM_access.check")
                .requestMatchers(HttpMethod.POST, "/api/audit/alerts/sent").hasAuthority("PERM_access.check")

                // ── The owner's prices, positions and results. Every user has trader.read, so it is not enough ─
                .requestMatchers(HttpMethod.GET,
                    "/api/dashboard", "/api/trade-card", "/api/positions", "/api/risk",
                    "/api/journal", "/api/stats", "/api/stats/today",
                    "/api/options/summary", "/api/options/dashboard/{symbol}", "/api/options/python/health",
                    "/api/execution/position/{symbol}", "/api/execution/risk/{symbol}",
                    "/api/signals/**"
                ).hasAuthority("PERM_trader.ops")

                // No accidental public/authenticated-but-unlisted routes.
                .anyRequest().denyAll()
            )
            .oauth2ResourceServer(oauth2 -> oauth2
                .jwt(jwt -> jwt.jwtAuthenticationConverter(jwtConverter))
            );

        return http.build();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOrigins(List.of(allowedOrigin));
        configuration.setAllowedMethods(List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(List.of("Authorization", "Content-Type", "Accept"));
        configuration.setExposedHeaders(List.of("Authorization"));
        configuration.setAllowCredentials(false);
        configuration.setMaxAge(3600L);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", configuration);
        return source;
    }
}
