'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { postedVisibility, applyVisibility, createClientNodeVisibility } = require('../lib_client_node_visibility');

test('visibility overrides global hiding without changing access, other clients or unassigned nodes', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE nodes(id INTEGER, hide_standalone_json INTEGER);
      CREATE TABLE client_nodes(client_id INTEGER,node_id INTEGER,enabled INTEGER,subscription_visibility TEXT DEFAULT 'inherit',subscription_policy_only INTEGER DEFAULT 0);
      INSERT INTO nodes VALUES(1,0),(2,1),(3,0);
      INSERT INTO client_nodes(client_id,node_id,enabled) VALUES(10,1,1),(10,2,1),(11,1,1),(11,2,1);`);
    const visibility = createClientNodeVisibility({ db, profiles: () => [{memberVisibility:'hide-reserve', emergencyNodeIds:[3]}] });
    assert.deepEqual(visibility.defaults(), [2,3]);
    assert.equal(visibility.save(10, postedVisibility({node_visibility_1:'hide',node_visibility_2:'show',node_visibility_3:'show'})), true);
    assert.deepEqual([...visibility.apply(10,new Set([2,3]))].sort(), [1,3]);
    assert.deepEqual([...visibility.apply(11,new Set([2,3]))], [2,3]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE enabled=1').get().n,4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE node_id=3').get().n,0);
    assert.equal(visibility.save(10,postedVisibility({login:'old form'})),false);
    assert.equal(visibility.save(10,postedVisibility({node_visibility_1:'hide'})),false);
    assert.equal(visibility.save(10,postedVisibility({node_visibility_1:'inherit'})),true);
    assert.equal(visibility.apply(10,new Set([2])).has(1),false);
    assert.deepEqual([...applyVisibility(new Set(),[{node_id:2,subscription_visibility:'show',subscription_policy_only:1}])],[2]);
  } finally { db.close(); }
});

test('invalid and duplicated visibility fields are rejected before writes', () => {
  for (const value of ['invalid', ['show','hide'], null]) assert.throws(() => postedVisibility({node_visibility_1:value}));
  assert.throws(() => postedVisibility({node_visibility_999999999999999999999:'show'}));
});
