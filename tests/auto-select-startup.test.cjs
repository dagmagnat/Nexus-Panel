'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { healthPolicy } = require('../lib_auto_select_health');

test('healthy primaries precede reserves; unobserved and failed tiers cannot bypass probes', () => {
  const config = { outbounds: [] };
  const policy = healthPolicy(config, { id: 7, preferredTags: ['p'], normalTags: ['n', 'n'], emergencyTags: ['e'], unavailableTag: 'blocked' });
  const balancers = new Map(policy.balancers.map(b => [b.tag, b]));
  const loops = new Map(config.outbounds.map(o => [o.tag, policy.reentryRules.find(r => r.inboundTag.includes(o.settings.inboundTag)).balancerTag]));
  function choose(tag, statuses, seen = new Set()) {
    assert(!seen.has(tag), 'fallback cycle'); seen.add(tag);
    const b = balancers.get(tag);
    const candidates = b.selector.filter(t => b.strategy.type === 'leastPing' ? statuses[t] === 'alive' : statuses[t] !== 'dead');
    if (candidates.length) return candidates[0];
    return loops.has(b.fallbackTag) ? choose(loops.get(b.fallbackTag), statuses, seen) : b.fallbackTag;
  }
  assert.equal(choose(policy.routeBalancerTag, {}), 'blocked');
  assert.equal(choose(policy.routeBalancerTag, { p: 'alive', n: 'alive', e: 'alive' }), 'p', 'faster reserve cannot outrank a healthy preferred node');
  assert.equal(choose(policy.routeBalancerTag, { p: 'dead', e: 'alive' }), 'e');
  assert.equal(choose(policy.routeBalancerTag, { p: 'dead', n: 'dead', e: 'alive' }), 'e');
  assert.equal(choose(policy.routeBalancerTag, { p: 'dead', n: 'dead', e: 'dead' }), 'blocked');
  assert.equal(choose(policy.routeBalancerTag, { p: 'dead', n: 'alive', e: 'alive' }), 'n', 'recovered primary wins');
  assert.deepEqual(balancers.get('auto-7-main-balancer').selector, ['n']);
  assert(policy.balancers.every(b => b.strategy.type === 'leastPing'));
});

test('reserve membership cannot leak into primary or preferred selectors', () => {
 const policy=healthPolicy({outbounds:[]},{id:1,preferredTags:['p','e'],normalTags:['n','e','p'],emergencyTags:['e'],unavailableTag:'blocked'});
 assert.deepEqual(policy.balancers.find(b=>b.tag==='auto-1-preferred-balancer').selector,['p']);
 assert.deepEqual(policy.balancers.find(b=>b.tag==='auto-1-main-balancer').selector,['n']);
 assert.deepEqual(policy.balancers.find(b=>b.tag==='auto-1-emergency-balancer').selector,['e']);
});

test('Xray core: healthy primary, LTE fallback and all-dead blocker', { skip: !process.env.XRAY_TEST_BIN, timeout: 30000 }, async () => {
  const http = require('node:http'), net = require('node:net'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { spawn } = require('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-auto-start-'));
  const endpoint = (delay, label) => http.createServer((req, res) => {
    if (req.url === '/probe') setTimeout(() => { res.writeHead(204); res.end(); }, delay);
    else { res.setHeader('Connection', 'close'); res.end('resource-ok:' + label); }
  });
  const server = endpoint(1800, 'main');
  const reserve = endpoint(20, 'reserve');
  await Promise.all([server, reserve].map(s => new Promise(resolve => s.listen(0, '127.0.0.1', resolve))));
  const target = server.address().port;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function resource(port) {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(port, '127.0.0.1'); let stage = 0, buf = Buffer.alloc(0), result = '';
      s.setTimeout(4000, () => s.destroy(new Error('SOCKS resource timed out')));
      s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
      s.on('data', data => {
        buf = Buffer.concat([buf, data]);
        if (stage === 0 && buf.length >= 2) { assert.equal(buf[1], 0); buf = buf.subarray(2); stage = 1; s.write(Buffer.from([5,1,0,1,127,0,0,1,target>>8,target&255])); }
        if (stage === 1 && buf.length >= 10) { assert.equal(buf[1], 0); buf = buf.subarray(10); stage = 2; s.write('GET /resource HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'); }
        if (stage === 2) { result += buf.toString(); buf = Buffer.alloc(0); }
      });
      s.on('end', () => resolve(result)); s.on('error', reject);
    });
  }
  try {
    const scenarios = [
      { mode: 'cold-primary', primary: true, reserve: true, selected: 'main' },
      { mode: 'dead-primary', primary: false, reserve: true, selected: 'reserve' },
      { mode: 'all-dead', primary: false, reserve: false, selected: 'blocked' },
      { mode: 'high-latency-primary', primary: true, reserve: true, limit: 500, selected: 'reserve' },
      { mode: 'below-threshold-primary', primary: true, reserve: true, limit: 3500, selected: 'main' },
      { mode: 'slow-primary-with-dead-reserve', primary: true, reserve: false, limit: 500, selected: 'main' }
    ];
    for (const scenario of scenarios) {
      const { mode, selected } = scenario;
      const probeSocket = net.createServer(); await new Promise(r => probeSocket.listen(0, '127.0.0.1', r));
      const port = probeSocket.address().port; await new Promise(r => probeSocket.close(r));
      const access = path.join(tmp, mode + '-access.log'), log = path.join(tmp, mode + '-error.log');
      const config = { log: { loglevel: 'warning', access, error: log }, inbounds: [{ tag: 'socks', listen: '127.0.0.1', port, protocol: 'socks', settings: {} }], outbounds: [
        { tag: 'node-main', protocol: scenario.primary ? 'freedom' : 'blackhole', settings: {} },
        { tag: 'node-reserve', protocol: scenario.reserve ? 'freedom' : 'blackhole',
          settings: scenario.reserve ? { redirect: `127.0.0.1:${reserve.address().port}` } : {} },
        { tag: 'blocked', protocol: 'blackhole', settings: {} }
      ], observatory: { subjectSelector: ['node-'], probeURL: `http://127.0.0.1:${target}/probe`, probeInterval: '1s', enableConcurrency: true } };
      const policy = healthPolicy(config, { id: 1, normalTags: ['node-main'], emergencyTags: ['node-reserve'],
        unavailableTag: 'blocked', reserveLatencyMs: scenario.limit });
      config.routing = { balancers: policy.balancers, rules: [...policy.reentryRules, { type: 'field', inboundTag: ['socks'], balancerTag: policy.routeBalancerTag }] };
      const file = path.join(tmp, mode + '.json'); fs.writeFileSync(file, JSON.stringify(config));
      const proc = spawn(process.env.XRAY_TEST_BIN, ['run', '-c', file], { stdio: 'ignore', windowsHide: true });
      try {
        let ready = false;
        for (let i = 0; i < 150; i++) {
          ready = await new Promise(r => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
          if (ready) break; await sleep(20);
        }
        assert(ready, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'core not ready');
        await sleep(2600);
        const started = Date.now(), body = await resource(port).catch(error => {
          if (mode === 'all-dead' && error.code === 'ECONNRESET') return '';
          throw error;
        });
        if (mode === 'all-dead') assert(!body.includes('resource-ok'));
        else assert(body.includes('resource-ok:' + selected), mode + ': ' + body);
        if (mode === 'cold-primary') assert(Date.now() - started < 1500, 'first request waited for the probe');
        await sleep(100);
        const accepted = fs.readFileSync(access, 'utf8');
        assert(accepted.includes(selected === 'blocked' ? '-> blocked]' : `-> node-${selected}]`), mode + ': ' + accepted);
      } finally { proc.kill(); if (proc.exitCode === null) await new Promise(r => proc.once('exit', r)); }
    }
  } finally {
    for (const listener of [server, reserve]) listener.closeAllConnections();
    await Promise.all([server, reserve].map(listener => new Promise(r => listener.close(r))));
    assert(path.dirname(path.resolve(tmp)) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('nexus-auto-start-'));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
