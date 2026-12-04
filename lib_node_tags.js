'use strict';

function createNodeTags(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS node_tags (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    color TEXT NOT NULL DEFAULT '#2189ea');`);
  if (!db.prepare('PRAGMA table_info(nodes)').all().some(c => c.name === 'node_tag_id')) {
    db.exec('ALTER TABLE nodes ADD COLUMN node_tag_id INTEGER REFERENCES node_tags(id) ON DELETE SET NULL');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_nodes_tag ON nodes(node_tag_id)');
  const normalize = body => {
    const name = String(body.name || '').trim().normalize('NFC');
    const color = String(body.color || '#2189ea').toLowerCase();
    if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) throw Error('Название тега: от 1 до 40 символов.');
    if (!/^#[a-f0-9]{6}$/.test(color)) throw Error('Выберите цвет тега.');
    return { name, color };
  };
  function parseTag(value) {
    if (value === '' || value === '0' || value == null) return null;
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw Error('Некорректный тег.');
    const id = Number(value);
    if (!db.prepare('SELECT id FROM node_tags WHERE id=?').get(id)) throw Error('Тег не найден. Обновите страницу.');
    return id;
  }
  function assign(ids, value) {
    const tag = parseTag(value);
    const values = Array.isArray(ids) ? ids : [ids];
    if (!values.length || values.length > 10000 || values.some(x => !/^\d+$/.test(String(x)) || !Number.isSafeInteger(Number(x)) || Number(x) <= 0)) throw Error('Выберите узлы для назначения тега.');
    const unique = [...new Set(values.map(Number))];
    return db.transaction(() => {
      for (const id of unique) if (!db.prepare('SELECT id FROM nodes WHERE id=?').get(id)) throw Error('Один из узлов удалён. Обновите страницу.');
      const update = db.prepare('UPDATE nodes SET node_tag_id=? WHERE id=?');
      unique.forEach(id => update.run(tag, id));
      return unique.length;
    }).immediate();
  }
  return {
    list: () => db.prepare('SELECT t.*, COUNT(n.id) AS node_count FROM node_tags t LEFT JOIN nodes n ON n.node_tag_id=t.id GROUP BY t.id ORDER BY t.name COLLATE NOCASE,t.id').all(),
    parseTag, assign,
    create(body) { const {name,color} = normalize(body); return db.prepare('INSERT INTO node_tags(name,color) VALUES(?,?)').run(name,color).lastInsertRowid; },
    edit(id, body) { const tag=parseTag(id), {name,color}=normalize(body); if (!tag) throw Error('Тег не найден.'); db.prepare('UPDATE node_tags SET name=?,color=? WHERE id=?').run(name,color,tag); },
    remove(id) { const tag=parseTag(id); if (!tag) throw Error('Тег не найден.'); db.transaction(() => { db.prepare('UPDATE nodes SET node_tag_id=NULL WHERE node_tag_id=?').run(tag); db.prepare('DELETE FROM node_tags WHERE id=?').run(tag); }).immediate(); }
  };
}

function attachNodeTagRoutes({ app, requireAuth, tags }) {
  const handle = action => (req, res) => {
    try { const message=action(req); res.redirect('/nodes?tab=list&message='+encodeURIComponent(message)); }
    catch(e) { const text=/UNIQUE constraint/.test(e.message) ? 'Тег с таким названием уже существует.' : e.message; res.redirect('/nodes?tab=list&error='+encodeURIComponent(text)); }
  };
  app.post('/node-tags', requireAuth, handle(req => { tags.create(req.body); return 'Тег создан.'; }));
  app.post('/node-tags/:id/edit', requireAuth, handle(req => { tags.edit(req.params.id,req.body); return 'Тег обновлён.'; }));
  app.post('/node-tags/:id/delete', requireAuth, handle(req => { tags.remove(req.params.id); return 'Тег удалён. Узлы сохранены.'; }));
  app.post('/nodes/tags', requireAuth, handle(req => 'Тег назначен узлам: '+tags.assign(req.body.node_ids,req.body.node_tag_id)+'.'));
}
module.exports = { createNodeTags, attachNodeTagRoutes };
