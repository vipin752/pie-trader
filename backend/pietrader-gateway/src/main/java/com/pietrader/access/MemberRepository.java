package com.pietrader.access;

import java.util.List;
import java.util.Optional;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** The tables of db/migration, in the schema "access". */
@Repository
public class MemberRepository {

    private final JdbcClient db;

    public MemberRepository(JdbcClient db) {
        this.db = db;
    }

    public record Member(String email, MemberRole role, boolean brokerAllowed, boolean removed) {}

    public record Settings(boolean openRegistration, boolean brokerForEveryone) {}

    private static final String MEMBER = "SELECT email, role, broker_allowed, removed_at IS NOT NULL AS removed FROM access.member";

    public List<Member> all() {
        return db.sql(MEMBER + " ORDER BY added_at DESC LIMIT 500").query(Member.class).list();
    }

    public Optional<Member> find(String email) {
        return db.sql(MEMBER + " WHERE email = :email").param("email", email).query(Member.class).optional();
    }

    /** Adds a person, or lets a removed one back in. */
    public void add(String email, MemberRole role, String actor) {
        db.sql("""
                INSERT INTO access.member (email, role, added_by) VALUES (:email, :role, :actor)
                ON CONFLICT (email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = now(), removed_at = NULL""")
            .param("email", email).param("role", role.name()).param("actor", actor).update();
    }

    /** Null leaves that part as it is. Somebody who registered by themselves gets a row here. */
    public void change(String email, MemberRole role, Boolean brokerAllowed, String actor) {
        db.sql("""
                INSERT INTO access.member (email, role, broker_allowed, added_by)
                VALUES (:email, COALESCE(CAST(:role AS TEXT), 'USER'), COALESCE(CAST(:allowed AS BOOLEAN), false), :actor)
                ON CONFLICT (email) DO UPDATE SET role = COALESCE(CAST(:role AS TEXT), member.role),
                    broker_allowed = COALESCE(CAST(:allowed AS BOOLEAN), member.broker_allowed)""")
            .param("email", email).param("role", role == null ? null : role.name()).param("allowed", brokerAllowed).param("actor", actor)
            .update();
    }

    public void remove(String email, String actor) {
        db.sql("""
                INSERT INTO access.member (email, added_by, removed_at) VALUES (:email, :actor, now())
                ON CONFLICT (email) DO UPDATE SET removed_at = now(), broker_allowed = false""")
            .param("email", email).param("actor", actor).update();
    }

    public Settings settings() {
        return db.sql("SELECT open_registration, broker_for_everyone FROM access.site_setting").query(Settings.class).single();
    }

    public void changeSettings(Boolean openRegistration, Boolean brokerForEveryone, String actor) {
        db.sql("""
                UPDATE access.site_setting SET open_registration = COALESCE(CAST(:open AS BOOLEAN), open_registration),
                    broker_for_everyone = COALESCE(CAST(:everyone AS BOOLEAN), broker_for_everyone), changed_by = :actor, changed_at = now()""")
            .param("open", openRegistration).param("everyone", brokerForEveryone).param("actor", actor).update();
    }

    public void log(String actor, String subject, String action) {
        db.sql("INSERT INTO access.access_log (actor, subject, action) VALUES (:actor, :subject, :action)")
            .param("actor", actor).param("subject", subject).param("action", action).update();
    }
}
