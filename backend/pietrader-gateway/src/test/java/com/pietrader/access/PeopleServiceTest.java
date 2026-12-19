package com.pietrader.access;

import java.sql.DriverManager;
import java.util.List;
import java.util.Optional;

import javax.sql.DataSource;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

import com.pietrader.access.PeopleService.State;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The rules against a real PostgreSQL, such as PIE_TEST_ACCESS_DB=jdbc:postgresql://localhost:5432/pie_access_test?user=…&password=… */
@EnabledIfEnvironmentVariable(named = "PIE_TEST_ACCESS_DB", matches = "jdbc:postgresql:.*_test.*")
@DisplayName("PeopleService — rules on a real PostgreSQL")
class PeopleServiceTest {

    private static final String OWNER = "owner@example.com";
    private final KeycloakUsers users = mock(KeycloakUsers.class);
    private final DataSource database = new DriverManagerDataSource(System.getenv().getOrDefault("PIE_TEST_ACCESS_DB", ""));
    private final JdbcClient db = JdbcClient.create(database);
    private final PeopleService people = new PeopleService(new MemberRepository(db), users);

    private Flyway flyway() {
        return Flyway.configure().dataSource(database).schemas("access", "history", "audit").cleanDisabled(false).load();
    }

    @BeforeEach
    void emptyTables() {
        flyway().clean();
        db.sql("DROP SCHEMA IF EXISTS app CASCADE").update();
        flyway().migrate();
        when(users.find(any())).thenReturn(Optional.empty());
    }

    private void registered(String email, boolean verified, boolean enabled) {
        var user = new KeycloakUsers.User("id-" + email, email, "Asha Rao", verified, enabled);
        when(users.find(email)).thenReturn(Optional.of(user));
        when(users.all()).thenReturn(List.of(user));
    }

    private PeopleService.Person person(String email) {
        return people.list().people().stream().filter(p -> p.email().equals(email)).findFirst().orElseThrow();
    }

    @Test
    void anyoneMayRegisterUntilTheOwnerClosesIt() {
        assertThat(people.accessOf("new@b.in")).isEqualTo(new PeopleService.Access(true, false, false));
        people.changeSettings(false, null, OWNER);
        assertThat(people.accessOf("new@b.in").mayRegister()).isFalse();
        people.add(" New@B.in ", MemberRole.QA, OWNER);
        assertThat(people.accessOf("new@b.in").mayRegister()).isTrue();
        assertThat(person("new@b.in").state()).isEqualTo(State.INVITED);
    }

    @Test
    void whileTestingOnlyAllowedPeopleConnectABrokerThenOneSwitchOpensIt() {
        registered("dev@b.in", true, true);
        assertThat(people.accessOf("dev@b.in").mayConnectBroker()).isFalse();
        people.change("dev@b.in", null, true, OWNER);
        people.change("dev@b.in", MemberRole.DEVELOPER, null, OWNER);
        assertThat(person("dev@b.in")).isEqualTo(new PeopleService.Person("dev@b.in", "Asha Rao", MemberRole.DEVELOPER, true, State.ACTIVE));
        assertThat(people.accessOf("dev@b.in").mayConnectBroker()).isTrue();
        assertThat(people.accessOf("other@b.in").mayConnectBroker()).isFalse();
        people.changeSettings(null, true, OWNER);
        assertThat(people.accessOf("other@b.in").mayConnectBroker()).isTrue();
        assertThat(people.list().openRegistration()).as("the other switch is left alone").isTrue();
    }

    @Test
    void removingEndsSignInAndRegistrationEvenWhenAnyoneMayRegister() {
        registered("dev@b.in", true, true);
        people.change("dev@b.in", null, true, OWNER);
        people.changeSettings(true, true, OWNER);
        people.remove("dev@b.in", OWNER);
        verify(users).setEnabled("id-dev@b.in", false);
        assertThat(people.accessOf("dev@b.in")).isEqualTo(new PeopleService.Access(false, false, false));
        assertThat(person("dev@b.in").state()).isEqualTo(State.REMOVED);

        registered("dev@b.in", true, false);
        assertThat(people.add("dev@b.in", MemberRole.USER, OWNER).registered()).isTrue();
        verify(users).setEnabled("id-dev@b.in", true);
        assertThat(person("dev@b.in").brokerAllowed()).as("has to be allowed again").isFalse();
    }

    @Test
    void nothingIsSavedWhenKeycloakRefuses() {
        registered("dev@b.in", true, true);
        doThrow(new AccessException(HttpStatus.SERVICE_UNAVAILABLE, "down")).when(users).setEnabled(any(), anyBoolean());
        var transaction = new TransactionTemplate(new DataSourceTransactionManager(database));
        assertThatThrownBy(() -> transaction.executeWithoutResult(t -> people.remove("dev@b.in", OWNER))).hasMessage("down");
        assertThat(people.accessOf("dev@b.in").mayRegister()).isTrue();
        assertThat(db.sql("SELECT count(*) FROM access.access_log").query(Long.class).single()).isZero();
    }

    @Test
    void wrongRequestsAreRefused() {
        assertThatThrownBy(() -> people.remove(OWNER, OWNER)).hasMessage("You cannot remove yourself.");
        assertThatThrownBy(() -> people.add("not an email", MemberRole.USER, OWNER)).hasMessage("Enter a valid email address.");
        assertThatThrownBy(() -> people.change("nobody@b.in", MemberRole.QA, null, OWNER)).hasMessageContaining("Nobody");
        verify(users, never()).setEnabled(any(), anyBoolean());
    }

    @Test
    void whatTheWebsiteKeptBeforeIsTakenOver() throws Exception {
        flyway().clean();
        try (var connection = DriverManager.getConnection(System.getenv("PIE_TEST_ACCESS_DB")); var sql = connection.createStatement()) {
            sql.execute("""
                CREATE SCHEMA app;
                CREATE TABLE app.member (email TEXT, role TEXT, broker_allowed BOOLEAN, added_by TEXT, added_at TIMESTAMPTZ DEFAULT now(), removed_at TIMESTAMPTZ);
                CREATE TABLE app.site_setting (open_registration BOOLEAN, broker_for_everyone BOOLEAN);
                INSERT INTO app.member VALUES ('old@b.in', 'qa', true, 'owner@example.com');
                INSERT INTO app.site_setting VALUES (false, false)""");
        }
        flyway().migrate();
        assertThat(person("old@b.in").role()).isEqualTo(MemberRole.QA);
        assertThat(people.accessOf("old@b.in")).isEqualTo(new PeopleService.Access(true, true, true));
        assertThat(people.list().openRegistration()).isFalse();
    }
}
