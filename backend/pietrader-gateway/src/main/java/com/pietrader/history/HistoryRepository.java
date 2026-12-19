package com.pietrader.history;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** The schema "history". Every read of a person's data asks for their email as well, so a foreign id finds nothing. */
@Repository
public class HistoryRepository {

    private final JdbcClient db;

    public HistoryRepository(JdbcClient db) {
        this.db = db;
    }

    public record Account(String id, String provider, String mask) {}
    record Import(UUID id, String accountId, String source, LocalDate fromDay, LocalDate toDay, boolean whole, int added, int known, int changed, int skipped, Instant finishedAt) {}
    record Stored(long id, String source, LocalDate day, String exchange, String tradeId, String side, String contract, int qty, BigDecimal price, boolean hasCharges) {
        Fill.Key key() { return new Fill.Key(day, exchange, tradeId, side, contract); }
    }
    record Open(String contract, String product, int qty, BigDecimal average, BigDecimal lastPrice, BigDecimal unrealised, Instant readAt) {}

    List<Account> accounts(String email) {
        return db.sql("SELECT id, provider, mask FROM history.account WHERE email = :email ORDER BY created_at").param("email", email).query(Account.class).list();
    }

    /** Creates it when needed, and holds it until the transaction ends: two readings of one account go one after the other. */
    void lockAccount(String id, String email, String provider, String mask) {
        db.sql("INSERT INTO history.account (id, email, provider, mask) VALUES (:id, :email, :provider, :mask) ON CONFLICT (id) DO NOTHING")
            .param("id", id).param("email", email).param("provider", provider).param("mask", mask).update();
        db.sql("SELECT id FROM history.account WHERE id = :id FOR UPDATE").param("id", id).query(String.class).single();
    }

    void startImport(UUID id, String account, String source, LocalDate from, LocalDate to, boolean whole) {
        db.sql("INSERT INTO history.import (id, account_id, source, from_day, to_day, whole) VALUES (:id, :account, :source, :from, :to, :whole) ON CONFLICT (id) DO NOTHING")
            .param("id", id).param("account", account).param("source", source).param("from", from).param("to", to).param("whole", whole).update();
    }

    Optional<Import> anImport(UUID id) {
        return db.sql("SELECT id, account_id, source, from_day, to_day, whole, added, known, changed, skipped, finished_at FROM history.import WHERE id = :id").param("id", id).query(Import.class).optional();
    }

    void count(UUID id, int added, int known, int changed, int skipped, boolean finished) {
        db.sql("""
                UPDATE history.import SET added = added + :added, known = known + :known, changed = changed + :changed, skipped = skipped + :skipped,
                    finished_at = CASE WHEN :finished THEN now() END WHERE id = :id""")
            .param("id", id).param("added", added).param("known", known).param("changed", changed).param("skipped", skipped).param("finished", finished).update();
    }

    List<Import> finished(String account) {
        return db.sql("""
                SELECT id, account_id, source, from_day, to_day, whole, added, known, changed, skipped, finished_at
                FROM history.import WHERE account_id = :account AND finished_at IS NOT NULL ORDER BY finished_at DESC""").param("account", account).query(Import.class).list();
    }

    List<Stored> between(String account, LocalDate from, LocalDate to) {
        return db.sql("""
                SELECT id, source, day, exchange, trade_id, side, contract, qty, price, charges IS NOT NULL AS has_charges
                FROM history.fill WHERE account_id = :account AND day BETWEEN :from AND :to""").param("account", account).param("from", from).param("to", to).query(Stored.class).list();
    }

    void add(String account, String source, Fill f) {
        db.sql("""
                INSERT INTO history.fill (account_id, source, day, at, exchange, side, contract, qty, price, trade_id, order_id, charges)
                VALUES (:account, :source, :day, :at, :exchange, :side, :contract, :qty, :price, :trade, :order, :charges)""")
            .param("account", account).param("source", source).param("day", f.day()).param("at", f.time(), java.sql.Types.TIME).param("exchange", f.exchange()).param("side", f.side())
            .param("contract", f.contract()).param("qty", f.qty()).param("price", f.price()).param("trade", f.tradeId()).param("order", f.orderId(), java.sql.Types.VARCHAR)
            .param("charges", f.charges(), java.sql.Types.NUMERIC).update();
    }

    /** Adds what was not known before. {@code replace}: the broker's file corrects size and price. */
    void complete(long id, Fill f, boolean replace) {
        db.sql("""
                UPDATE history.fill SET at = COALESCE(at, :at), order_id = COALESCE(order_id, :order), charges = COALESCE(:charges, charges),
                    qty = CASE WHEN :replace THEN :qty ELSE qty END, price = CASE WHEN :replace THEN :price ELSE price END,
                    source = CASE WHEN :replace THEN 'STATEMENT' ELSE source END WHERE id = :id""")
            .param("id", id).param("at", f.time(), java.sql.Types.TIME).param("order", f.orderId(), java.sql.Types.VARCHAR).param("charges", f.charges(), java.sql.Types.NUMERIC)
            .param("replace", replace).param("qty", f.qty()).param("price", f.price()).update();
    }

    void saveOrder(String account, AngelBooks.Order o) {
        db.sql("""
                INSERT INTO history.broker_order (account_id, order_id, placed_at, side, contract, qty, filled, status)
                VALUES (:account, :order, :placed, :side, :contract, :qty, :filled, :status)
                ON CONFLICT (account_id, order_id) DO UPDATE SET qty = excluded.qty, filled = excluded.filled, status = excluded.status, placed_at = excluded.placed_at""")
            .param("account", account).param("order", o.orderId()).param("placed", o.placedAt()).param("side", o.side()).param("contract", o.contract())
            .param("qty", o.qty()).param("filled", o.filled()).param("status", o.status()).update();
    }

    void replacePositions(String account, List<AngelBooks.Position> open) {
        db.sql("DELETE FROM history.position WHERE account_id = :account").param("account", account).update();
        for (var p : open)
            db.sql("""
                    INSERT INTO history.position (account_id, contract, product, qty, average, last_price, unrealised, read_at)
                    VALUES (:account, :contract, :product, :qty, :average, :last, :unrealised, now()) ON CONFLICT DO NOTHING""")
                .param("account", account).param("contract", p.contract()).param("product", p.product()).param("qty", p.qty()).param("average", p.average())
                .param("last", p.lastPrice(), java.sql.Types.NUMERIC).param("unrealised", p.unrealised(), java.sql.Types.NUMERIC).update();
    }

    List<Open> positions(String account) {
        return db.sql("SELECT contract, product, qty, average, last_price, unrealised, read_at FROM history.position WHERE account_id = :account ORDER BY contract").param("account", account).query(Open.class).list();
    }

    List<Fill> fills(String account) {
        return db.sql("SELECT day, at AS time, exchange, side, contract, qty, price, trade_id, order_id, charges FROM history.fill WHERE account_id = :account ORDER BY day, id")
            .param("account", account).query(Fill.class).list();
    }

    int partlyFilled(String account) {
        return db.sql("SELECT count(*) FROM history.broker_order WHERE account_id = :account AND filled > 0 AND filled < qty").param("account", account).query(Integer.class).single();
    }

    boolean delete(String id, String email) {
        return db.sql("DELETE FROM history.account WHERE id = :id AND email = :email").param("id", id).param("email", email).update() == 1;
    }

    // ---------- What a person allowed ----------

    boolean hasConsented(String email) {
        return db.sql("SELECT count(*) FROM history.consent WHERE email = :email AND revoked_at IS NULL").param("email", email).query(Integer.class).single() == 1;
    }

    void consent(String email, String wording) {
        db.sql("""
                INSERT INTO history.consent (email, wording) VALUES (:email, :wording)
                ON CONFLICT (email) DO UPDATE SET wording = excluded.wording, given_at = now(), revoked_at = NULL""").param("email", email).param("wording", wording).update();
    }

    void revoke(String email) {
        db.sql("UPDATE history.consent SET revoked_at = now() WHERE email = :email AND revoked_at IS NULL").param("email", email).update();
    }

    /** People who agreed and have not been removed. */
    List<String> consenting() {
        return db.sql("""
                SELECT c.email FROM history.consent c LEFT JOIN access.member m ON m.email = c.email
                WHERE c.revoked_at IS NULL AND m.removed_at IS NULL""").query(String.class).list();
    }

    // ---------- The public page ----------

    boolean isPublic() {
        return db.sql("SELECT open FROM history.publication").query(Boolean.class).single();
    }

    void setPublic(boolean open, String actor) {
        db.sql("UPDATE history.publication SET open = :open, changed_by = :actor, changed_at = now()").param("open", open).param("actor", actor).update();
        db.sql("INSERT INTO access.access_log (actor, subject, action) VALUES (:actor, 'performance page', :action)").param("actor", actor).param("action", open ? "opened to everyone" : "closed").update();
    }
}
