'use strict';

// Display metadata only: expiry, activation and provider quota periods stay intact.
function createIssuedTerms(db, now = Date.now()) {
  for (const [name, type] of [['deadline_mode', "TEXT NOT NULL DEFAULT 'day'"], ['issued_duration_minutes', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!db.prepare('PRAGMA table_info(clients)').all().some(c => c.name === name)) db.exec(`ALTER TABLE clients ADD COLUMN ${name} ${type}`);
  }
  if (!db.prepare('PRAGMA table_info(clients)').all().some(c => c.name === 'issued_duration_days')) {
    db.transaction(() => {
      db.exec('ALTER TABLE clients ADD COLUMN issued_duration_days INTEGER');
      const orders = db.prepare("SELECT days FROM subscription_orders WHERE client_id=? AND status='confirmed' ORDER BY confirmed_at DESC,id DESC LIMIT 1");
      const update = db.prepare('UPDATE clients SET issued_duration_days=? WHERE id=?');
      for (const c of db.prepare('SELECT * FROM clients').all()) {
        const pending = Number(c.start_on_activation) === 1 && !Number(c.activation_started_at) && c.duration_days > 0;
        const left = Math.max(0, Math.ceil((Number(c.expiry_time) - now) / 86400000));
        const paid = orders.get(c.id);
        let days = null;
        if (pending) days = c.duration_days;
        else if (paid?.days > 0) days = paid.days;
        else if (c.expiry_time > 0 && c.duration_days > 0) {
          const legacy = Math.max(30, Number(c.duration_days));
          // A remaining balance cannot establish the original paid period.
          if (left <= legacy + 1) days = legacy;
        }
        update.run(days, c.id);
      }
    })();
  }
  db.exec(`CREATE TABLE IF NOT EXISTS client_term_grants (
    id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL,
    days INTEGER, source TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  return {
    record(id, days, source) {
      if (days !== null && (!Number.isSafeInteger(days) || days < 0 || days > 36500)) throw Error('Некорректный выданный срок.');
      db.transaction(() => {
        db.prepare("UPDATE clients SET issued_duration_days=?, issued_duration_minutes=0, deadline_mode='day' WHERE id=?").run(days, id);
        db.prepare('INSERT INTO client_term_grants(client_id,days,source) VALUES(?,?,?)').run(id, days, source);
      })();
    },
    recordMinutes(id, minutes) {
      if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) throw Error('Некорректный тестовый срок.');
      db.transaction(() => {
        db.prepare("UPDATE clients SET issued_duration_days=NULL, issued_duration_minutes=?, deadline_mode='minute' WHERE id=?").run(minutes, id);
        db.prepare("INSERT INTO client_term_grants(client_id,days,source) VALUES(?,NULL,?)").run(id, 'test-minutes:' + minutes);
      })();
    }
  };
}
module.exports = { createIssuedTerms };
