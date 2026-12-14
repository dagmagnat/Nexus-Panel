'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { directDnsSettings, parseDirectDnsServers, applyJsonRoutingDns, prepareJsonDns, DIRECT_DNS_TAG, PROXY_DNS_TAG } = require('../lib_json_routing_dns');

const options = { active: true, mode: 'proxy-except', directDomains: ['geosite:category-ru', 'domain:qip.ru'], proxyDomains: ['domain:mail.ru'] };
const settings = { enabled: true, directDnsEnabled: true, directDnsPreset: 'doh_yandex', sniffingRouteOnly: true };
function config() {
  return { dns: { queryStrategy: 'UseIPv4', tag: 'dns_out', servers: [{ address: '8.8.8.8', port: 53, skipFallback: false }] },
    inbounds: [{ tag: 'socks', sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'] } }],
    outbounds: [{ tag: 'proxy', protocol: 'vless', settings: { flow: 'xtls-rprx-vision' }, streamSettings: { network: 'tcp', security: 'reality' } }, { tag: 'direct', protocol: 'freedom' }],
    routing: { domainStrategy: 'IPOnDemand', rules: [{ domain: ['domain:mail.ru'], outboundTag: 'proxy' }, { domain: options.directDomains, outboundTag: 'direct' }, { network: 'tcp,udp', outboundTag: 'proxy' }] } };
}
test('new routing opt-ins default off, including legacy settings', () => {
  assert.deepEqual(directDnsSettings({}), { directDnsEnabled: false, directDnsMode: 'custom', directDnsPreset: 'doh_yandex', directDnsCustom: '', sniffingRouteOnly: false });
  const cfg = config(); const before = structuredClone(cfg);
  applyJsonRoutingDns(cfg, {}, options);
  assert.deepEqual(cfg.dns, before.dns); assert.deepEqual(cfg.routing, before.routing);
  assert.equal(cfg.inbounds[0].sniffing.routeOnly, false);
});
test('direct DoH follows domain exceptions; priority proxy DNS and actual UDP routing stay explicit', () => {
  const cfg = config(), before = structuredClone(cfg.outbounds);
  applyJsonRoutingDns(cfg, settings, options);
  assert.equal(cfg.dns.servers[0].tag, PROXY_DNS_TAG);
  assert.deepEqual(cfg.dns.servers[0].domains, ['domain:mail.ru']);
  const direct = cfg.dns.servers.find(x => x.tag === DIRECT_DNS_TAG);
  assert.equal(direct.address, 'https+local://common.dot.dns.yandex.net/dns-query');
  assert.equal(direct.skipFallback, true); assert.deepEqual(direct.domains, options.directDomains);
  assert.deepEqual(cfg.routing.rules.slice(0, 2), [
    { type: 'field', inboundTag: [DIRECT_DNS_TAG], outboundTag: 'direct' },
    { type: 'field', inboundTag: [PROXY_DNS_TAG], outboundTag: 'proxy' }
  ]);
  assert.equal(cfg.inbounds[0].sniffing.routeOnly, true);
  assert.deepEqual(cfg.outbounds, before, 'transport, credentials, mux and UDP/443 policy must not change');
  assert.equal(cfg.routing.domainStrategy, 'IPOnDemand');
  const once = structuredClone(cfg); applyJsonRoutingDns(cfg, settings, options); assert.deepEqual(cfg, once);
});
test('UDP direct DNS is tagged direct, with only address syntax accepted', () => {
  const cfg = applyJsonRoutingDns(config(), { ...settings, directDnsPreset: 'yandex' }, options);
  const direct = cfg.dns.servers.filter(x => x.tag === DIRECT_DNS_TAG);
  assert.deepEqual(direct.map(x => [x.address, x.port]), [['77.88.8.8', 53], ['77.88.8.1', 53]]);
  assert.equal(parseDirectDnsServers('manual', '2001:4860:4860::8888\nhttps://1.1.1.1/dns-query').length, 2);
  for (const value of ['', '999.1.1.1', 'tls://dns.google', 'http://dns.example/query', 'https://user:pass@dns.example/query', 'file:///etc/passwd', 'https://dns.example/query#fragment', 'geoip:ru']) {
    assert.throws(() => parseDirectDnsServers('manual', value), undefined, value);
  }
  assert.throws(() => parseDirectDnsServers('no-such-preset', '1.1.1.1'));
});
test('routing off and unassigned nodes keep original DNS/sniffing; node-selective does not gain direct DNS', () => {
  for (const flags of [{ active: false }, { mode: 'node-selective' }, { directDomains: [] }]) {
    const cfg = config(); const dns = structuredClone(cfg.dns);
    applyJsonRoutingDns(cfg, settings, { ...options, ...flags }); assert.deepEqual(cfg.dns, dns);
    if (flags.active === false) assert.equal(cfg.inbounds[0].sniffing.routeOnly, undefined);
  }
  const cfg = config(), before = structuredClone(cfg);
  applyJsonRoutingDns(cfg, { ...settings, enabled: false }, options); assert.deepEqual(cfg, before);
});
test('routeOnly can be tested independently of DNS and does not enable disabled sniffing', () => {
  const cfg = config(); cfg.inbounds.push({ sniffing: { enabled: false } });
  applyJsonRoutingDns(cfg, { ...settings, directDnsEnabled: false }, options);
  assert.equal(cfg.inbounds[0].sniffing.routeOnly, true); assert.equal(cfg.inbounds[1].sniffing.routeOnly, undefined);
  applyJsonRoutingDns(cfg, { sniffingRouteOnly: false }, options); assert.equal(cfg.inbounds[0].sniffing.routeOnly, false);
});
test('damaged imported direct DNS never prevents JSON issuance', () => {
  const cfg = config(), dns = structuredClone(cfg.dns);
  assert.doesNotThrow(() => applyJsonRoutingDns(cfg, { ...settings, directDnsPreset: 'manual', directDnsCustom: 'broken' }, options));
  assert.deepEqual(cfg.dns, dns);
});


test('JSON contains bootstrap IPs only for configured known DoH hosts', () => {
  const cfg = config();
  applyJsonRoutingDns(cfg, settings, options);
  cfg.dns.hosts = { 'full:dns.google': '8.8.4.4' };
  cfg.dns.servers.push('https://dns.google/dns-query', 'https://cloudflare-dns.com/dns-query', 'https://unknown.example/dns-query');
  prepareJsonDns(cfg.dns);
  assert.deepEqual(cfg.dns.hosts, {
    'full:dns.google': '8.8.4.4',
    'common.dot.dns.yandex.net': '77.88.8.8',
    'cloudflare-dns.com': '1.1.1.1'
  });
  assert.equal(cfg.dns.servers.at(-1), 'https://unknown.example/dns-query');
});

test('fast DNS fallback keeps matching rules, explicit timeouts and the last resolver of each scope', () => {
  const dns = { servers: [
    { address: '8.8.8.8', tag: PROXY_DNS_TAG, domains: ['domain:a.test'] },
    { address: '8.8.4.4', tag: PROXY_DNS_TAG, domains: ['domain:a.test'] },
    { address: 'https+local://common.dot.dns.yandex.net/dns-query', tag: DIRECT_DNS_TAG, domains: ['domain:b.test'] },
    { address: '77.88.8.8', tag: DIRECT_DNS_TAG, domains: ['domain:b.test'], timeoutMs: 3000 },
    { address: '77.88.8.1', tag: DIRECT_DNS_TAG, domains: ['domain:b.test'] },
    '1.1.1.1',
    '1.0.0.1'
  ] };
  prepareJsonDns(dns, { fastFallback: true });
  assert.deepEqual(dns.servers.map(server => server.timeoutMs), [2000, undefined, 2000, 3000, undefined, 2000, undefined]);
  assert.deepEqual(dns.servers[2].domains, ['domain:b.test']);
  assert.equal(dns.servers[2].tag, DIRECT_DNS_TAG);
  assert.equal(dns.servers[2].address, 'https+local://common.dot.dns.yandex.net/dns-query');
});

test('list DNS uses the selected VPN while the main DNS stays direct', () => {
  const cfg = config();
  cfg.dns.tag = 'dns_out';
  cfg.routing.rules.unshift({ type: 'field', ip: ['geoip:google'], outboundTag: 'proxy' });
  applyJsonRoutingDns(cfg, { ...settings, directDnsPreset: 'google' }, {
    active: true, mode: 'node-selective', listProxyDomains: ['geosite:youtube']
  });
  assert.equal(cfg.dns.servers[0].address, '8.8.8.8');
  assert.equal(cfg.dns.servers[0].tag, 'nexus-dns-list');
  assert.deepEqual(cfg.routing.rules.slice(0, 2).map(r => [r.inboundTag[0], r.outboundTag]), [
    ['nexus-dns-list', 'proxy'],
    ['dns_out', 'direct']
  ]);
});

test('personal resolver is validated, scoped and bootstrapped without a public DNS substitute', () => {
  const personalDns = {address:'192.0.2.53',dohUrl:'https://dns.example.test/dns-query'};
  assert.deepEqual(parseDirectDnsServers('personal','',personalDns),[{address:'192.0.2.53',port:53}]);
  assert.throws(()=>parseDirectDnsServers('doh_personal','',{}),/Сначала/);
  const cfg=config();
  applyJsonRoutingDns(cfg,{...settings,personalDns,directDnsPreset:'doh_personal'},{
    active:true,mode:'node-selective',listProxyDomains:['geosite:youtube']
  });
  prepareJsonDns(cfg.dns,{personalDns});
  const list=cfg.dns.servers.find(s=>s.tag==='nexus-dns-list');
  assert.equal(list.address,personalDns.dohUrl);
  assert.equal(cfg.dns.hosts['dns.example.test'],personalDns.address);
  assert.equal(cfg.routing.rules[0].outboundTag,'proxy');
  assert.throws(()=>parseDirectDnsServers('personal','',{address:'not-an-ip'}),/IPv4/);
});

test('personal DNS labels identify the host and invalid manual DNS identifies its line', () => {
  const {personalDnsGroups}=require('../lib_json_routing_dns');
  const groups=personalDnsGroups({address:'192.0.2.53',dohUrl:'https://dns.example.test/dns-query'});
  assert.equal(groups[0].label,'dns.example.test');
  assert.deepEqual(groups[0].options.map(option=>option.label),['dns.example.test · UDP/53','dns.example.test · DoH']);
  assert.throws(()=>parseDirectDnsServers('manual','192.0.2.53\ndns.example.test'),/строка 2/);
  assert.equal(parseDirectDnsServers('manual','5.230.173.140\n8.8.8.8\n8.8.4.4\n1.1.1.1\n1.0.0.1').length,5);
});

test('legacy personal presets appear as manual DNS in the original order', () => {
  const { dnsEditorSelection } = require('../lib_json_routing_dns');
  const personal = {
    address: '192.0.2.53', dohUrl: 'https://dns.example.test/dns-query',
    secondary: { address: '198.51.100.53' }
  };
  const saved = ['doh_personal', 'google', 'personal_secondary'];
  const editor = dnsEditorSelection(saved, '8.8.8.8\n1.1.1.1', personal);
  assert.deepEqual(editor, {
    presets: ['manual'],
    custom: 'https://dns.example.test/dns-query\n8.8.8.8\n8.8.4.4\n198.51.100.53\n1.1.1.1'
  });
  assert.deepEqual(saved, ['doh_personal', 'google', 'personal_secondary']);
  assert.deepEqual(dnsEditorSelection(['doh_cloudflare'], '192.0.2.53', personal), {
    presets: ['doh_cloudflare'], custom: '192.0.2.53'
  });
});

test('INCY conversion removes duplicate Google DoH within a scope and retains fallback timeout', () => {
  const {prepareIncyAutoSelectDns}=require('../lib_json_routing_dns');
  const scope={tag:'nexus-dns-list',domains:['geosite:youtube'],skipFallback:true};
  const other={tag:'other-scope',domains:['geosite:youtube'],address:'https://dns.google/dns-query'};
  const dns={servers:[
    {...scope,address:'https://dns.example.test/dns-query',timeoutMs:2000},
    {...scope,address:'8.8.8.8',port:53,timeoutMs:2000},
    {...scope,address:'https://dns.google/dns-query'},
    other
  ]};
  prepareIncyAutoSelectDns(dns);
  assert.equal(dns.servers.length,3);
  assert.equal(dns.servers[1].address,'https://dns.google/dns-query');
  assert.equal(dns.servers[1].timeoutMs,undefined);
  assert.deepEqual(dns.servers[1].domains,['geosite:youtube']);
  assert.equal(dns.servers[2],other);
  assert.equal(dns.hosts['dns.google'],'8.8.8.8');
  const serialized=JSON.stringify(dns);
  prepareIncyAutoSelectDns(dns);
  assert.equal(JSON.stringify(dns),serialized);
});

test('multiple DNS presets preserve selection order, deduplicate endpoints and reject unknown choices', () => {
  const own={address:'192.0.2.53',dohUrl:'https://dns.example.test/dns-query',secondary:{address:'198.51.100.53',dohUrl:'https://dns1.example.test/dns-query'}};
  const presets=['doh_personal_secondary','doh_google','personal'];
  assert.deepEqual(directDnsSettings({directDnsPreset:presets}).directDnsPreset,presets);
  assert.deepEqual(parseDirectDnsServers(presets,'https://dns.google/dns-query',own).map(x=>x.address),[
    'https+local://dns1.example.test/dns-query','https+local://dns.google/dns-query','192.0.2.53'
  ]);
  assert.throws(()=>parseDirectDnsServers(['google','unknown'],'',own),/Неизвестный/);
  assert.throws(()=>parseDirectDnsServers(['doh_personal_secondary'],'',{}),/Сначала/);
  assert.throws(()=>parseDirectDnsServers([],''),/хотя бы один/);
  assert.equal(parseDirectDnsServers([],'1.1.1.1')[0].address,'1.1.1.1');
});

test('second personal DNS is independently named, scoped and bootstrapped', () => {
  const {personalDnsGroups,personalDnsSettings}=require('../lib_json_routing_dns');
  const own=personalDnsSettings({address:'192.0.2.53',dohUrl:'https://dns.example.test/dns-query',secondary:{address:'198.51.100.53',dohUrl:'https://dns1.example.test/dns-query'}});
  assert.equal(personalDnsGroups(own)[1].label,'dns1.example.test');
  const cfg=applyJsonRoutingDns(config(),{...settings,personalDns:own,directDnsPreset:['doh_personal_secondary','doh_google']},{
    active:true,mode:'node-selective',listProxyDomains:['geosite:youtube']
  });
  prepareJsonDns(cfg.dns,{personalDns:own});
  assert.deepEqual(cfg.dns.servers.filter(x=>x.tag==='nexus-dns-list').map(x=>x.address),['https://dns1.example.test/dns-query','https://dns.google/dns-query']);
  assert.equal(cfg.dns.hosts['dns1.example.test'],'198.51.100.53');
  assert.equal(cfg.dns.hosts['dns.google'],'8.8.8.8');
  assert.equal(cfg.routing.rules[0].outboundTag,'proxy');
  assert.throws(()=>personalDnsSettings({secondary:{address:'broken'}}),/IPv4/);
});

test('common JSON DNS combines selected presets without losing legacy settings or manual addresses', () => {
  const {RULE_DNS_GROUPS,personalDnsGroups}=require('../lib_json_routing_dns');
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
  const start=source.indexOf('function buildDnsServerEntry(');
  const end=source.indexOf('\nfunction relabelNativeJsonConfig(',start);
  let cfg={dnsPreset:'google',dnsCustom:''};
  const build=new Function('getRoutingConfig','personalDnsGroups','RULE_DNS_GROUPS','uniqueList','parsePlainLines',source.slice(start,end)+';return getJsonDnsServers;')(
    ()=>cfg,personalDnsGroups,RULE_DNS_GROUPS,values=>[...new Set(values)],value=>value.split('\n').filter(Boolean)
  );
  assert.deepEqual(build().map(server=>server.address),['8.8.8.8','8.8.4.4']);
  cfg={dnsPreset:'doh_personal_secondary',dnsPresets:['doh_personal_secondary','doh_google'],dnsCustom:'https://dns.google/dns-query\n1.1.1.1',personalDns:{secondary:{address:'198.51.100.53',dohUrl:'https://dns1.example.test/dns-query'}}};
  assert.deepEqual(build().map(server=>typeof server==='string'?server:server.address),[
    'https://dns1.example.test/dns-query','https://dns.google/dns-query','1.1.1.1'
  ]);
});
