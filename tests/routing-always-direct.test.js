'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { applyAlwaysDirect } = require('../lib_json_routing_dns');

const domains = ['full:ifconfig.me', 'geosite:category-ru'];
const ips = ['203.0.113.10/32', 'geoip:ru'];
const policy = { domains, ips, dnsPresets: ['doh_yandex', 'google'], dnsCustom: '' };

test('legacy IP-check hostnames are restored exactly and a saved empty list stays empty', () => {
  const app = fs.readFileSync(require.resolve('../app'), 'utf8');
  const readPolicy = new Function('getSetting', 'parsePlainLines',
    app.slice(app.indexOf('function readAlwaysDirectPolicy('), app.indexOf('function getRoutingConfig('))
      + ';return readAlwaysDirectPolicy;')(() => 'ifconfig.me\napi.ipify.org', value => value.split('\n'));
  assert.deepEqual(readPolicy().domains, ['full:ifconfig.me', 'full:api.ipify.org']);
  assert.deepEqual(readPolicy({ domains: [] }).domains, []);
});

test('direct policy precedes VPN and balancers, and its DNS follows the chosen order', () => {
  const block = { type: 'field', domain: ['full:ads.ifconfig.me'], outboundTag: 'block' };
  const proxy = { type: 'field', domain: ['domain:ifconfig.me'], balancerTag: 'auto' };
  const dnsProxy = { type: 'field', inboundTag: ['priority-dns'], balancerTag: 'auto' };
  const ordinaryDns = { address: '8.8.8.8', domains: ['domain:ifconfig.me'], tag: 'priority-dns' };
  const config = { dns: { servers: [ordinaryDns] }, routing: { rules: [dnsProxy, block, proxy] } };
  applyAlwaysDirect(config, { enabled: true, alwaysDirect: policy });
  const tag = 'nexus-dns-always-direct';
  assert.deepEqual(config.routing.rules, [
    dnsProxy, block,
    { type: 'field', inboundTag: [tag], outboundTag: 'direct' },
    { type: 'field', domain: domains, outboundTag: 'direct' },
    { type: 'field', ip: ips, outboundTag: 'direct' },
    proxy
  ]);
  assert.equal(config.routing.domainStrategy, 'IPOnDemand');
  const { servers } = config.dns;
  assert.equal(servers[0].address, 'https+local://common.dot.dns.yandex.net/dns-query');
  const scoped = servers.slice(0, -1);
  assert(scoped.every(server => server.tag === tag && server.skipFallback));
  assert.equal(scoped.at(-1).finalQuery, true);
  assert.equal(servers.at(-1), ordinaryDns);
});

test('standalone profiles without a node rule retain their default and disabled routing stays untouched', () => {
  const config = { dns: { servers: ['localhost'] }, inbounds: [{ protocol: 'socks' }] };
  const original = structuredClone(config);
  applyAlwaysDirect(config, { enabled: false, alwaysDirect: policy });
  assert.deepEqual(config, original);
  applyAlwaysDirect(config, { enabled: true, alwaysDirect: policy });
  assert(config.inbounds[0].sniffing.enabled);
  assert(!config.routing.rules.some(rule => rule.network));
});
