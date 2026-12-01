'use strict';
const { randomUUID } = require('node:crypto');
function createPriorityTarget({ getSetting, setSetting, apiGet, apiPost, getUser, unwrap, normalizeUrl, fetchLines, parseCandidate, hostDescriptor, filterByHost, parseOutbound, fetchImpl = fetch }) {
  return async node => {
    if (Number(node.enabled) !== 1) throw Error('Узел выхода выключен: ' + node.name);
    const raw = unwrap(await apiGet(node, '/api/nodes'));
    const remote = (Array.isArray(raw) ? raw : raw.nodes)?.find(n => n.uuid === node.remnawave_node_uuid);
    if (!remote?.isConnected || remote.isDisabled) throw Error('Узел выхода недоступен: ' + node.name);
    const binding = JSON.parse(getSetting('youtube_exit_config', '{}'));
    let identities = JSON.parse(getSetting('priority_exit_targets', '{}'));
    if (Number(binding.targetNodeId) === Number(node.id)) {
      let r;
      try { r = await fetchImpl('https://' + binding.address + ':' + (binding.port || 443) + '/nexus-youtube-health', { headers: { Authorization: 'Bearer ' + binding.uuid }, signal: AbortSignal.timeout(9000), redirect: 'error' }); }
      catch { throw Error('YouTube с ' + binding.address + ' не отвечает. Оставьте приоритетное правило выключенным; обычные маршруты не изменены.'); }
      if (r.status !== 204) throw Error('YouTube с ' + binding.address + ' не работает (HTTP ' + r.status + '). Приоритетный маршрут не включён.');
      identities[node.id] ||= { uuid: binding.uuid, username: binding.serviceUsername || 'nexus_youtube_exit' };
    }
    if (!identities[node.id]) identities[node.id] = { uuid: randomUUID(), username: 'nexus_priority_' + node.id + '_' + randomUUID().slice(0, 8) };
    // Save before POST so retrying after a timeout cannot create duplicate users.
    setSetting('priority_exit_targets', JSON.stringify(identities));
    const identity = identities[node.id];
    let user = await getUser(node, identity.username);
    if (user && user.vlessUuid !== identity.uuid) throw Error('Конфликт служебной учётной записи выхода. Чужая запись не изменена.');
    if (!user) {
      if (!node.remnawave_internal_squad_uuid) throw Error('У узла выхода не выбран внутренний сквад.');
      user = unwrap(await apiPost(node, '/api/users', { username: identity.username, vlessUuid: identity.uuid, status: 'ACTIVE', expireAt: '2099-01-01T00:00:00.000Z', trafficLimitBytes: 0, trafficLimitStrategy: 'NO_RESET', hwidDeviceLimit: 0, activeInternalSquads: [node.remnawave_internal_squad_uuid], description: 'Nexus server-to-server priority route' }));
      if (!user?.subscriptionUrl) user = await getUser(node, identity.username);
    }
    if (!user?.subscriptionUrl || user.status !== 'ACTIVE') throw Error('Служебное подключение выхода недоступно.');
    const lines = await fetchLines(normalizeUrl(node, user.subscriptionUrl), { timeoutMs: 12000 });
    let candidates = lines.map(parseCandidate).filter(Boolean);
    if (node.remnawave_host_uuid) {
      const descriptor = await hostDescriptor(node, () => 10000);
      if (!descriptor) throw Error('Не удалось определить хост выхода.');
      candidates = filterByHost(candidates, descriptor);
    }
    const selected = candidates.find(c => /^vless:\/\//i.test(c.line));
    if (!selected) throw Error('Выход поддерживает VLESS-узлы Remnawave. У выбранного узла нет подходящей ссылки.');
    return parseOutbound(selected.line, 0, { nodeId: node.id, preserveXhttpExtra: true });
  };
}
module.exports = { createPriorityTarget };
