'use strict';
const PREFIX = 'NEXUS_PRIORITY_EXIT_';
const clone = x => JSON.parse(JSON.stringify(x));
const parse = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

function rejectCycles(rules) {
  const graph = new Map();
  for (const r of rules) for (const id of r.nodeIds) {
    if (!graph.has(id)) graph.set(id, []);
    graph.get(id).push(r.targetNodeId);
  }
  function visit(id, stack) {
    if (stack.has(id)) throw Error('Приоритетные маршруты образуют петлю между узлами. Измените узел выхода или основные узлы.');
    for (const next of graph.get(id) || []) visit(next, new Set([...stack, id]));
  }
  for (const id of graph.keys()) visit(id, new Set());
}
function strip(config, snapshot = {}) {
  const result = clone(config);
  result.outbounds = (result.outbounds || []).filter(o => !o.tag?.startsWith(PREFIX));
  if (result.routing) result.routing.rules = (result.routing.rules || []).filter(r => !r.outboundTag?.startsWith(PREFIX));
  for (const inbound of result.inbounds || []) {
    const saved = snapshot.sniffing?.[inbound.tag];
    if (!saved || JSON.stringify(inbound.sniffing) !== JSON.stringify(saved.applied)) continue;
    if (saved.present) inbound.sniffing = saved.value; else delete inbound.sniffing;
  }
  return result;
}
function patch(config, rules) {
  const result = clone(config), sniffing = {}, additions = [];
  const tags = new Set(rules.flatMap(r => r.tags));
  for (const i of result.inbounds || []) if (tags.has(i.tag)) {
    const saved = { present: Object.hasOwn(i, 'sniffing'), value: i.sniffing ?? null };
    i.sniffing = { ...i.sniffing, enabled: true, routeOnly: true, destOverride: [...new Set([...(i.sniffing?.destOverride || []), 'http', 'tls', 'quic'])] };
    saved.applied = clone(i.sniffing);sniffing[i.tag] = saved;
  }
  result.outbounds ||= [];
  for (const [index, rule] of rules.entries()) {
    const tag = PREFIX + index;
    result.outbounds.push({ ...clone(rule.outbound), tag });
    // Domain and IP alternatives are separate rules: Xray combines fields with AND.
    if (rule.domains.length) additions.push({ type: 'field', inboundTag: rule.tags, domain: rule.domains, outboundTag: tag });
    if (rule.ips.length) additions.push({ type: 'field', inboundTag: rule.tags, ip: rule.ips, outboundTag: tag });
  }
  result.routing ||= {};result.routing.rules ||= [];
  let at = 0;
  while (result.routing.rules[at]?.ip?.includes('geoip:private') && !result.routing.rules[at].domain) at++;
  result.routing.rules.splice(at, 0, ...additions);
  return { config: result, sniffing };
}
function recover(config, snapshot) {
  const result = strip(config, snapshot), original = snapshot.original;
  result.outbounds.push(...clone((original.outbounds || []).filter(o => o.tag?.startsWith(PREFIX))));
  result.routing ||= {};result.routing.rules ||= [];
  let at = 0;
  while (result.routing.rules[at]?.ip?.includes('geoip:private') && !result.routing.rules[at].domain) at++;
  result.routing.rules.splice(at, 0, ...clone((original.routing?.rules || []).filter(r => r.outboundTag?.startsWith(PREFIX))));
  for (const inbound of result.inbounds || []) {
    const now = config.inbounds?.find(i => i.tag === inbound.tag), saved = snapshot.sniffing?.[inbound.tag];
    if (!saved || JSON.stringify(now?.sniffing) !== JSON.stringify(saved.applied)) continue;
    const old = original.inbounds?.find(i => i.tag === inbound.tag);
    if (old && Object.hasOwn(old, 'sniffing')) inbound.sniffing = clone(old.sniffing); else delete inbound.sniffing;
  }
  return result;
}

function createPriorityExit({ db, getSetting, setSetting, apiGet, apiPatch, unwrap, resolveTarget }) {
  let busy = false;
  const stateKey = 'priority_exit_state';
  const read = () => parse(getSetting(stateKey, '{}'), {});
  const write = s => setSetting(stateKey, JSON.stringify(s));
  const node = id => db.prepare('SELECT * FROM nodes WHERE id=?').get(id);
  async function synchronize(groups, enabled = true) {
    if (busy) throw Error('Приоритетные маршруты уже обновляются. Дождитесь завершения.');
    busy = true;
    try {
      const desired = enabled ? groups.filter(r => r.mode === 'priority-exit' && r.enabled !== false) : [];
      const signature = JSON.stringify(desired);
      let old = read();
      if (old.pending) {
        for (const p of old.recovery || []) {
          const n = node(p.nodeId);
          if (!n) throw Error('Для восстановления нужен исходный узел ' + p.nodeId + '.');
          const current = unwrap(await apiGet(n, '/api/config-profiles/' + p.profileId)).config;
          await apiPatch(n, '/api/config-profiles', { uuid: p.profileId, config: recover(current, p) });
        }
        delete old.recovery;old.pending = false;write(old);
      }
      if (!old.pending && old.signature === signature) return;
      rejectCycles(desired);
      const reserves = new Set();
      for (const p of db.prepare('SELECT emergency_node_ids,emergency_node_id FROM auto_select_profiles').all()) for (const id of [...parse(p.emergency_node_ids, []), p.emergency_node_id]) if (id) reserves.add(Number(id));
      const targets = new Map(), planned = new Map();
      const getPlan = async (n, profileId) => {
        const key = n.panel_url + '/' + profileId;
        if (!planned.has(key)) {
          const current = unwrap(await apiGet(n, '/api/config-profiles/' + profileId)).config;
          if (!current || typeof current !== 'object') throw Error('Не удалось прочитать профиль маршрутизации.');
          const previous = old.profiles?.find(p => p.panelUrl === n.panel_url && p.profileId === profileId);
          planned.set(key, { node: n, profileId, original: current, clean: strip(current, previous), rules: [] });
        }
        return planned.get(key);
      };
      for (const previous of old.profiles || []) {
        const n = node(previous.nodeId);if (!n) throw Error('Исходный узел удалён: ' + previous.nodeId + '. Восстановите его для снятия маршрута.');
        await getPlan(n, previous.profileId);
      }
      const lists = new Map();
      for (const rule of desired) {
        const target = node(rule.targetNodeId);
        if (!target || target.node_type !== 'remnawave' || reserves.has(target.id)) throw Error('Выберите обычный Remnawave-узел выхода.');
        if (!targets.has(target.id)) targets.set(target.id, await resolveTarget(target));
        for (const id of rule.nodeIds) {
          const n = node(id);
          if (!n || n.node_type !== 'remnawave' || reserves.has(id) || /анти[-\s]?(?:глуш|заглуш)/i.test(n.name)) throw Error('Приоритетный выход не применяется к антиглушилкам; выберите обычные региональные узлы.');
          if (!lists.has(n.panel_url)) {
            const raw = unwrap(await apiGet(n, '/api/nodes'));lists.set(n.panel_url, Array.isArray(raw) ? raw : raw.nodes);
          }
          const all = lists.get(n.panel_url), remote = all?.find(r => r.uuid === n.remnawave_node_uuid);
          const profileId = remote?.configProfile?.activeConfigProfileUuid;
          if (!profileId) throw Error('Не найден профиль «' + n.name + '».');
          if (all.some(r => r.uuid !== remote.uuid && r.configProfile?.activeConfigProfileUuid === profileId)) throw Error('Профиль «' + n.name + '» общий для нескольких нод. Для отдельного маршрута нужен собственный профиль.');
          const p = await getPlan(n, profileId);
          p.rules.push({ ...rule, tags: remote.configProfile.activeInbounds.map(i => i.tag), outbound: targets.get(target.id) });
        }
      }
      for (const p of planned.values()) Object.assign(p, patch(p.clean, p.rules));
      // Persist pre-change configs before PATCH: recover even after process termination.
      const recovery = [...planned.values()].map(p => ({ nodeId: p.node.id, panelUrl: p.node.panel_url, profileId: p.profileId, original: p.original, sniffing: p.sniffing }));
      write({ ...old, pending: true, recovery });
      const attempted = [];
      try {
        for (const p of planned.values()) {
          attempted.push(p);
          await apiPatch(p.node, '/api/config-profiles', { uuid: p.profileId, config: p.config });
        }
        const activeProfiles = [...planned.values()].filter(p => p.rules.length).map(p => ({ nodeId: p.node.id, panelUrl: p.node.panel_url, profileId: p.profileId, sniffing: p.sniffing }));
        write({ signature, pending: false, profiles: activeProfiles });
      } catch (error) {
        let failed = false;
        for (const p of attempted.reverse()) try {
          const current = unwrap(await apiGet(p.node, '/api/config-profiles/' + p.profileId)).config;
          await apiPatch(p.node, '/api/config-profiles', { uuid: p.profileId, config: recover(current, p) });
        } catch { failed = true; }
        write(failed ? { ...old, pending: true, recovery } : old);
        throw Error(failed ? 'Не удалось полностью вернуть маршруты. Повторите сохранение для восстановления.' : 'Маршруты не изменены: ' + error.message);
      }
    } finally { busy = false; }
  }
  return { synchronize, state: read };
}
module.exports = { createPriorityExit, patch, strip, recover, rejectCycles, PREFIX };
