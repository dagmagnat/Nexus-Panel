'use strict';
const VALUES = new Set(['inherit', 'show', 'hide']);
function postedVisibility(body = {}) {
  const result = new Map();
  for (const [key, value] of Object.entries(body)) {
    const match = key.match(/^node_visibility_([1-9]\d*)$/);
    if (!match) continue;
    const id = Number(match[1]);
    if (!Number.isSafeInteger(id) || typeof value !== 'string' || !VALUES.has(value)) throw Error('Неверная видимость узла. Обновите страницу клиента.');
    result.set(id, value);
  }
  return result;
}
function applyVisibility(hidden, mappings) {
  for (const row of mappings) {
    const id = Number(row.node_id);
    if (Number(row.subscription_policy_only) === 1 || row.subscription_visibility === 'hide') hidden.add(id);
    else if (row.subscription_visibility === 'show') hidden.delete(id);
  }
  return hidden;
}
function createClientNodeVisibility({ db, profiles }) {
  function defaults() {
    const hidden = new Set(db.prepare('SELECT id FROM nodes WHERE hide_standalone_json=1').all().map(r => Number(r.id)));
    for (const p of profiles()) {
      const ids = p.memberVisibility === 'hide-all' ? p.nodeIds : p.memberVisibility === 'hide-reserve' ? p.emergencyNodeIds : [];
      ids.forEach(id => hidden.add(Number(id)));
    }
    return [...hidden];
  }
  function apply(clientId, hidden) {
    return applyVisibility(hidden, db.prepare('SELECT node_id,subscription_visibility,subscription_policy_only FROM client_nodes WHERE client_id=?').all(clientId));
  }
  function save(clientId, values) {
    if (!values.size) return false;
    const update = db.prepare('UPDATE client_nodes SET subscription_visibility=? WHERE client_id=? AND node_id=? AND subscription_visibility<>?');
    return db.transaction(() => {
      let changed = 0;
      for (const [id, value] of values) changed += update.run(value, clientId, id, value).changes;
      return changed > 0;
    }).immediate();
  }
  return { defaults, apply, save, posted: postedVisibility };
}
module.exports = { createClientNodeVisibility, postedVisibility, applyVisibility };
