'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { patch, strip, rejectCycles, createPriorityExit, PREFIX } = require('../lib_priority_exit');
const { parseRoutingGroups, assignmentsFromGroups } = require('../lib_routing_groups');
const base = { inbounds: [{ tag: 'main' }], outbounds: [{ tag: 'direct', protocol: 'freedom' }], routing: { rules: [{ ip: ['geoip:private'], outboundTag: 'block' }, { network: 'tcp,udp', outboundTag: 'direct' }] } };
const rule = { mode: 'priority-exit', nodeIds: [1], targetNodeId: 2, domains: ['geosite:youtube'], ips: ['geoip:google'], tags: ['main'], outbound: { protocol: 'freedom' } };
test('domain/IP are alternatives; original default and private guard survive; disabling round-trips', () => {
  const result = patch(base, [rule]);
  assert.equal(result.config.routing.rules[1].domain[0], 'geosite:youtube');
  assert.equal(result.config.routing.rules[2].ip[0], 'geoip:google');
  assert(!result.config.routing.rules[1].ip);
  assert.equal(result.config.outbounds[0].tag, 'direct');
  assert.deepEqual(strip(result.config, result), base);
  result.config.inbounds[0].sniffing.metadataOnly = true;
  assert.equal(strip(result.config, result).inbounds[0].sniffing.metadataOnly, true);
});
test('cycles including self routes are rejected', () => {
  assert.throws(() => rejectCycles([{ nodeIds: [1], targetNodeId: 1 }]));
  assert.throws(() => rejectCycles([{ nodeIds: [1], targetNodeId: 2 }, { nodeIds: [2], targetNodeId: 1 }]));
  assert.doesNotThrow(() => rejectCycles([{ nodeIds: [1], targetNodeId: 2 }, { nodeIds: [3], targetNodeId: 2 }]));
});
test('priority rules can overlap base assignments without replacing their policy', () => {
  const parseLines = text => ({ values: text ? text.split('\n') : [], errors: [] });
  const groups = parseRoutingGroups(JSON.stringify([{ mode: 'node-selective', nodeIds: [1], domains: 'base.example' }, { ...rule, domains: 'geosite:youtube', ips: '', enabled: false }]), new Set([1, 2]), parseLines);
  assert.deepEqual(assignmentsFromGroups(groups), { 'node-selective': [1], 'proxy-except': [] });
  assert.equal(groups[1].targetNodeId, 2);assert.equal(groups[1].enabled, false);
  assert.throws(() => parseRoutingGroups(JSON.stringify([{ ...rule, targetNodeId: 1, domains: 'x' }]), new Set([1, 2]), parseLines));
});
function fixture({ timeout = false, shared = false } = {}) {
  const values = {}, nodes = [1, 2, 3].map(id => ({ id, name: 'node' + id, node_type: 'remnawave', panel_url: 'https://panel', remnawave_node_uuid: 'n' + id }));
  let current = structuredClone(base), count = 0, targetCount = 0;
  const db = { prepare(sql) { return { get: id => nodes.find(n => n.id === id), all: () => [{ emergency_node_ids: '[3]' }] }; } };
  const deps = { db, getSetting: (k, fallback) => values[k] || fallback, setSetting: (k, v) => values[k] = v, unwrap: x => x, resolveTarget: async () => { targetCount++;return { protocol: 'freedom' }; }, apiGet: async (_, path) => path === '/api/nodes' ? nodes.map(n => ({ uuid: n.remnawave_node_uuid, configProfile: { activeConfigProfileUuid: shared ? 'p' : 'p' + n.id, activeInbounds: [{ tag: 'main' }] } })) : { config: current }, apiPatch: async (_, path, body) => { assert.equal(path, '/api/config-profiles'); current = body.config; if (timeout && ++count === 1) throw Error('timeout after commit'); } };
  return { values, deps, service: createPriorityExit(deps), current: () => current, targetCount: () => targetCount };
}
test('activation, unchanged save, disable and admin edits', async () => {
  const f = fixture();await f.service.synchronize([rule]);assert(f.current().outbounds.some(o => o.tag.startsWith(PREFIX)));
  await f.service.synchronize([rule]);assert.equal(f.targetCount(), 1);
  f.current().routing.rules.push({ domain: ['new.example'], outboundTag: 'direct' });
  await f.service.synchronize([{ ...rule, enabled: false }]);
  assert(!f.current().outbounds.some(o => o.tag.startsWith(PREFIX)));
  assert.equal(f.current().routing.rules.at(-1).domain[0], 'new.example');
});
test('reserves and shared profiles are protected; disabled rules do not provision accounts', async () => {
  const f = fixture();await f.service.synchronize([{ ...rule, enabled: false }]);assert.equal(f.targetCount(), 0);
  await assert.rejects(f.service.synchronize([{ ...rule, nodeIds: [3] }]));assert.deepEqual(f.current(), base);
  const shared = fixture({ shared: true });await assert.rejects(shared.service.synchronize([rule]));assert.deepEqual(shared.current(), base);
});
test('timeout after remote commit restores the pre-change profile', async () => {
  const f = fixture({ timeout: true });await assert.rejects(f.service.synchronize([rule]));assert.deepEqual(f.current(), base);
});
test('recovery persisted before a crash can be completed by a new controller', async () => {
  const f = fixture();f.values.priority_exit_state = JSON.stringify({ pending: true, recovery: [{ nodeId: 1, profileId: 'p1', original: base }] });
  await createPriorityExit(f.deps).synchronize([]);assert.equal(JSON.parse(f.values.priority_exit_state).pending, false);assert.deepEqual(f.current(), base);
});
