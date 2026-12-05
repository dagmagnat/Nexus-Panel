'use strict';
const PERIOD = 30 * 86400000;
function epoch(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const raw = String(value || '').trim();
  return raw ? Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw) : NaN;
}
function createClientInactivity({ db, inspect, sync, now = Date.now }) {
  const columns = new Set(db.prepare('PRAGMA table_info(clients)').all().map(c => c.name));
  for (const name of ['inactivity_disabled_at','inactivity_reenabled_at','inactivity_sync_pending']) {
    if (!columns.has(name)) db.exec(`ALTER TABLE clients ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS client_inactivity_events (
    id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, action TEXT NOT NULL,
    last_online_at TEXT NOT NULL DEFAULT '', created_at_ms INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT ''
  )`);
  const get = db.prepare('SELECT * FROM clients WHERE id=?');
  const event = (c, action, detail='') => db.prepare('INSERT INTO client_inactivity_events(client_id,action,last_online_at,created_at_ms,detail) VALUES(?,?,?,?,?)').run(c.id,action,c.last_online_at || '',now(),detail);
  function noteActivity(id, value) {
    const ms = epoch(value), c = get.get(id);
    if (!c || !Number.isFinite(ms) || ms <= 0 || ms > now() + 30000) return false;
    const old = epoch(c.last_online_at);
    if (Number.isFinite(old) && old >= ms) return false;
    db.prepare('UPDATE clients SET last_online_at=? WHERE id=?').run(new Date(ms).toISOString(),id);
    return true;
  }
  function manuallyEnabled(id) {
    db.transaction(() => {
      const c = get.get(id); if (!c) return;
      db.prepare('UPDATE clients SET inactivity_disabled_at=0,inactivity_reenabled_at=?,inactivity_sync_pending=0 WHERE id=?').run(now(),id);
      event(c,'manual-enable');
    })();
  }
  function due(c) {
    const last = epoch(c.last_online_at), cutoff = now() - PERIOD;
    return c.enabled === 1 && Number.isFinite(last) && last > 0 && last < cutoff
      && Number(c.inactivity_reenabled_at || 0) < cutoff
      && !(Number(c.start_on_activation) === 1 && !Number(c.activation_started_at));
  }
  let running = false;
  async function synchronize(c) {
    const fresh = get.get(c.id);
    if (!fresh || fresh.enabled !== 0 || !fresh.inactivity_sync_pending) return;
    try {
      const result = await sync(fresh);
      if (result?.failed) throw Error('Не синхронизировано узлов: ' + result.failed);
      db.prepare('UPDATE clients SET inactivity_sync_pending=0 WHERE id=? AND enabled=0').run(c.id);
      event(fresh,'synced');
    } catch (e) { event(fresh,'sync-failed',String(e.message).slice(0,500)); }
  }
  async function sweep() {
    if (running) return { skipped: 'running' };
    running = true;
    const result = { disabled:0, deferred:0, refreshed:0 };
    try {
      for (const c of db.prepare('SELECT * FROM clients WHERE enabled=0 AND inactivity_sync_pending=1').all()) await synchronize(c);
      const cache = new Map();
      for (const c of db.prepare('SELECT * FROM clients WHERE enabled=1').all().filter(due)) {
        let observed;
        try { observed = await inspect(c,cache); } catch { result.deferred++; continue; }
        if (!observed?.checked) { result.deferred++; continue; }
        if (noteActivity(c.id,observed.lastOnlineAt)) result.refreshed++;
        if (observed.active) { noteActivity(c.id,now()); continue; }
        const changed = db.transaction(() => {
          const current = get.get(c.id);
          if (!current || !due(current)) return false;
          db.prepare('UPDATE clients SET enabled=0,inactivity_disabled_at=?,inactivity_sync_pending=1 WHERE id=?').run(now(),c.id);
          event(current,'auto-disable','Нет активности более 30 дней'); return true;
        })();
        if (changed) { result.disabled++; await synchronize(c); }
      }
      return result;
    } finally { running = false; }
  }
  return { sweep, noteActivity, manuallyEnabled };
}
module.exports = { createClientInactivity, epoch, PERIOD };
