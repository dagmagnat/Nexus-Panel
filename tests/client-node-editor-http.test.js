'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const { encrypt } = require('../lib_crypto');
const root = path.resolve(__dirname, '..'), secret = 'client-node-editor-test-secret-'.repeat(3), GB = 1024 ** 3;

for (const kind of ['3xui-modern', '3xui-legacy', 'remna-3.3', 'remna-3.4']) {
  test(`client editor exposes unassigned enabled nodes and provisions only selected clients (${kind})`, { timeout: 90000 }, async t => {
    const remna = kind.startsWith('remna'), modern = kind === '3xui-modern';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-client-editor-'));
    const uuids = [1, 2, 3].map(n => `10000000-0000-4000-8000-00000000000${n}`);
    const squad = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const physical = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const remote = new Map(), writes = [], reads = [];
    const alpha = remna
      ? { id: 17, uuid: '40000000-0000-4000-8000-000000000017', username: 'alpha', vlessUuid: uuids[0], activeInternalSquads: [squad(1)], status: 'ACTIVE', trafficLimitBytes: 0, userTraffic: { usedTrafficBytes: 4 * GB }, expireAt: '2099-01-01T00:00:00Z' }
      : { id: uuids[0], email: 'alpha', subId: 'editor-alpha-12345678', enable: true, totalGB: 13 * GB, expiryTime: 0, inboundIds: [1] };
    remote.set('alpha', alpha);
    let transportGeneration = 0, unavailable = false;
    const inbound = id => ({ id, port: transportGeneration && id === 2 ? (transportGeneration === 1 ? 8443 : 10443) : 20000 + id, protocol: 'vless', enable: true, remark: 'test-' + id,
      settings: JSON.stringify({ decryption: 'none', clients: [...remote.values()].filter(c => c.inboundIds?.includes(id)).map(c => ({ ...c })) }),
      streamSettings: JSON.stringify(transportGeneration && id === 2 ? {
        network: transportGeneration === 1 ? 'tcp' : 'xhttp', security: 'reality',
        realitySettings: { serverNames: ['edge.example.test'], shortIds: ['abcd' + transportGeneration], settings: {
          publicKey: 'synthetic-public-key-' + transportGeneration, fingerprint: 'firefox', spiderX: '/test-spider', mldsa65Verify: 'synthetic-pqv'
        }},
        ...(transportGeneration === 2 ? { xhttpSettings: { path: '/xhttp/new/', mode: 'auto', xPaddingBytes: '100-1000' } } : {})
      } : { network: 'xhttp', security: 'none', xhttpSettings: { path: '/xhttp/', mode: 'auto' } }), sniffing: '{}',
      clientStats: [...remote.values()].filter(c => c.inboundIds?.includes(id)).map(c => ({ email: c.email, up: c.email === 'alpha' ? GB : 0, down: c.email === 'alpha' ? 3 * GB : 0, total: c.totalGB, enable: c.enable })) });
    let originBase;
    const origin = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://local'), p = decodeURIComponent(url.pathname);
      const ok = obj => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(remna ? { response: obj } : { success: true, obj })); };
      const missing = () => { res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, message: 'not found' })); };
      if (req.method === 'GET') {
        reads.push(p);
        if (unavailable && p.includes('/inbounds/')) return res.writeHead(503).end('temporary outage');
        if (remna) {
          if (p === '/api/system/metadata') return ok({ version: kind === 'remna-3.3' ? '3.3.0' : '3.4.5' });
          if (p === '/api/system/stats') return ok({ users: { totalUsers: remote.size } });
          if (p === '/api/nodes') return ok({ nodes: [1, 2, 3, 4, 5].map(n => ({ uuid: physical(n), isConnected: true })) });
          if (p === '/api/users') return ok({ users: [...remote.values()], total: remote.size });
          if (p.startsWith('/api/users/by-username/')) { const u = remote.get(p.split('/').at(-1)); return u ? ok(u) : missing(); }
          if (p.startsWith('/api/users/')) { const u = [...remote.values()].find(u => p.endsWith('/' + u.id) || p.endsWith('/' + u.uuid)); return u ? ok(u) : missing(); }
          return missing();
        }
        if (p === '/panel/api/server/status') return ok({ version: modern ? '3.10.2' : '2.5.8' });
        if (p === '/panel/api/setting/all') return ok({});
        if (p === '/panel/api/inbounds/list') return ok([1, 2, 3, 4, 5].map(inbound));
        if (p.startsWith('/panel/api/inbounds/get/')) return ok(inbound(Number(p.split('/').at(-1))));
        if (modern && p === '/panel/api/clients/list') return ok([...remote.values()].map(c => ({ client: { ...c, uuid: c.id }, inboundIds: c.inboundIds })));
        if (modern && p.startsWith('/panel/api/clients/get/')) { const c = remote.get(p.split('/').at(-1)); return c ? ok({ client: { ...c, uuid: c.id }, inboundIds: c.inboundIds }) : missing(); }
        return missing();
      }
      const chunks = []; for await (const b of req) chunks.push(b);
      const raw = Buffer.concat(chunks).toString();
      const body = (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
      if (p === '/login') { res.setHeader('Set-Cookie', 'session=test; Path=/'); return ok({}); }
      if (remna && p === '/api/users' && req.method === 'POST') {
        assert.ok(!remote.has(body.username));
        const c = { ...body, id: 17 + remote.size, uuid: `40000000-0000-4000-8000-${String(17 + remote.size).padStart(12, '0')}`, userTraffic: { usedTrafficBytes: 0 }, subscriptionUrl: originBase + '/unused-sub' };
        remote.set(c.username, c); writes.push({ p, body }); return ok(c);
      }
      if (remna && p === '/api/users' && req.method === 'PATCH') {
        assert.ok(Number.isSafeInteger(body.id) && !body.username && !body.uuid, '3.3+ uses one numeric lookup ID');
        const c = [...remote.values()].find(c => c.id === body.id); assert.ok(c); Object.assign(c, body); writes.push({ p, body }); return ok(c);
      }
      if (modern && p === '/panel/api/clients/add') {
        assert.ok(!remote.has(body.client.email));
        const c = { ...body.client, id: body.client.uuid || body.client.id, inboundIds: body.inboundIds };
        remote.set(c.email, c); writes.push({ p, body }); return ok({});
      }
      if (modern && /^\/panel\/api\/clients\/[^/]+\/attach$/.test(p)) {
        const c = remote.get(p.split('/').at(-2)); assert.ok(c); c.inboundIds = [...new Set([...c.inboundIds, ...body.inboundIds])]; writes.push({ p, body }); return ok({});
      }
      if (modern && p.startsWith('/panel/api/clients/update/')) {
        const c = remote.get(p.split('/').at(-1)); assert.ok(c); Object.assign(c, body, { id: body.uuid || body.id || c.id }); writes.push({ p, body }); return ok({});
      }
      if (!remna && !modern && (p === '/panel/api/inbounds/addClient' || p.startsWith('/panel/api/inbounds/updateClient/'))) {
        const patch = JSON.parse(body.settings).clients[0], old = remote.get(patch.email);
        remote.set(patch.email, { ...old, ...patch, inboundIds: [...new Set([...(old?.inboundIds || []), Number(body.id)])] }); writes.push({ p, body }); return ok({});
      }
      return missing();
    });
    origin.listen(0, '127.0.0.1'); await once(origin, 'listening'); originBase = 'http://127.0.0.1:' + origin.address().port;
    alpha.subscriptionUrl = originBase + '/unused-sub';
    let child, db, base, log = '';
    async function stop() { if (child && child.exitCode === null) { child.kill(); await once(child, 'exit'); } }
    t.after(async () => { await stop(); db?.close(); await new Promise(r => origin.close(r)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
    async function start() {
      child = fork(path.join(root, 'app.js'), [], { cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env,
        DOTENV_CONFIG_PATH: path.join(dir, 'absent.env'), DATA_DIR: dir, NEXUS_CONTROL_DIR: dir, NEXUS_WORKSPACE_ID: 'main', NODE_ENV: 'production', PORT: '0',
        ADMIN_USERNAME: 'owner', ADMIN_PASSWORD: 'test-owner-password', APP_SECRET: secret, SESSION_SECRET: secret, SESSION_SECURE: '0', TRUST_PROXY: '0', NEXUS_NODE_ENABLED: '0', PANEL_ACCESS_KEY: '',
        BASE_URL: 'http://localhost:3000', PANEL_PUBLIC_URL: 'http://localhost:3000', SUB_PUBLIC_URL: 'http://localhost:3000' } });
      child.stderr.on('data', b => log += b); child.stdout.on('data', () => {});
      const port = await new Promise((resolve, reject) => { const timer = setTimeout(() => { child.kill(); reject(Error(log || 'startup timeout')); }, 20000);
        child.on('message', m => { if (m?.type === 'ready') { clearTimeout(timer); resolve(m.port); } }); child.once('exit', () => { clearTimeout(timer); reject(Error(log)); }); });
      base = 'http://127.0.0.1:' + port;
    }
    await start(); db = new Database(path.join(dir, 'app.db')); db.pragma('busy_timeout=5000');
    const clientInsert = db.prepare('INSERT INTO clients(id,login,display_name,uuid,sub_slug,traffic_gb,enabled) VALUES(?,?,?,?,?,?,1)');
    for (let id = 1; id <= 25; id++) clientInsert.run(id, id <= 3 ? ['alpha', 'beta', 'gamma'][id - 1] : 'test-user-' + id, 'Client ' + id, uuids[id - 1] || `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`, 'editor-client-key-' + id, id === 3 ? 7 : 0);
    db.prepare(`INSERT INTO nodes(id,name,node_type,panel_url,username,password_enc,api_auth_mode,api_token_enc,inbound_id,enabled,last_status,country_code,country_name_ru,remnawave_internal_squad_uuid,remnawave_node_uuid) VALUES(1,'Old',?,?,'admin',?,?,?,1,1,'online','FI','Финляндия',?,?)`)
      .run(remna ? 'remnawave' : '3xui', originBase, encrypt('password', secret), modern || remna ? 'token' : 'password', encrypt('token', secret), remna ? squad(1) : '', remna ? physical(1) : '');
    db.prepare('INSERT INTO client_nodes(client_id,node_id,remote_email,remote_uuid,traffic_gb,used_bytes,enabled) VALUES(1,1,?,?,13,?,1)').run('alpha', remna ? '17' : uuids[0], 4 * GB);
    if (!remna) db.prepare('INSERT INTO node_inbound_cache(node_id,inbound_id,inbound_json) VALUES(1,1,?)').run(JSON.stringify(inbound(1)));
    const cookies = new Map(); let csrf = '';
    async function request(route, body) {
      const headers = { 'X-Nexus-Workspace': 'main' }; if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const r = await fetch(base + route, { method: body ? 'POST' : 'GET', headers, body: body ? new URLSearchParams({ _csrf: csrf, _workspace: 'main', ...body }) : undefined, redirect: 'manual' });
      for (const value of r.headers.getSetCookie()) { const pair = value.split(';')[0], i = pair.indexOf('='); cookies.set(pair.slice(0, i), pair.slice(i + 1)); }
      const text = await r.text(); csrf = text.match(/name="csrf-token" content="([^"]+)"/)?.[1] || csrf; return { status: r.status, text, location: r.headers.get('location') };
    }
    async function login() { await request('/login'); assert.equal((await request('/login', { username: 'owner', password: 'test-owner-password' })).status, 302); }
    await login(); await request('/nodes?tab=add');
    const added = await request('/nodes', { node_type: remna ? 'remnawave' : '3xui', panel_url: originBase, inbound_id: '2', api_auth_mode: modern || remna ? 'token' : 'password', api_token: 'token', username: 'admin', password: 'password', country_code: 'FI', label_suffix: 'XHTTP test', sni_mode: 'inbound', remnawave_internal_squad_uuid: remna ? squad(2) : '', remnawave_node_uuid: remna ? physical(2) : '' });
    assert.equal(added.status, 302); assert.match(new URL(added.location, base).searchParams.get('message') || '', /Узел добавлен/, log);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE node_id=2').get().n, 0, 'adding without import/create must not provision everyone');
    assert.equal(writes.length, 0);
    for (const [id, enabled, status] of [[3, 0, 'online'], [4, 1, 'offline'], [5, 1, 'online']]) {
      db.prepare(`INSERT INTO nodes(id,name,node_type,panel_url,username,password_enc,api_auth_mode,api_token_enc,inbound_id,enabled,last_status,country_code,country_name_ru,label_suffix,remnawave_internal_squad_uuid,remnawave_node_uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, 'Node ' + id, remna ? 'remnawave' : '3xui', originBase, 'admin', encrypt('password', secret), modern || remna ? 'token' : 'password', encrypt('token', secret), id, enabled, status, 'FI', 'Финляндия', 'test-' + id, remna ? squad(id) : '', remna ? physical(id) : '');
    }
    db.prepare('INSERT INTO client_nodes(client_id,node_id,remote_email,remote_uuid,traffic_gb,used_bytes,enabled) VALUES(1,3,?,?,19,?,1)').run('alpha', remna ? '17' : uuids[0], 9 * GB);
    const hiddenBefore = db.prepare('SELECT * FROM client_nodes WHERE node_id=3').get();
    const beforeReads = reads.length;
    function editor(html, id) { const result = html.match(new RegExp(`<div id="clientEditor-${id}"[\\s\\S]*?<form[^>]+action="/clients/${id}/edit"[\\s\\S]*?</form>`)); assert.ok(result, 'editor ' + id); return result[0]; }
    function checkbox(html, id) { return html.match(new RegExp(`<input[^>]+name="node_enabled_${id}"[^>]*>`))?.[0]; }
    const page = await request('/clients?page_size=20'); assert.equal(page.status, 200, log);
    const secondPage = await request('/clients?page=2&page_size=20'); assert.equal(secondPage.status, 200);
    const firstEditor = editor(secondPage.text, 1), emptyEditor = editor(secondPage.text, 2);
    assert.ok(checkbox(firstEditor, 1)?.includes('checked'));
    for (const html of [firstEditor, emptyEditor, editor(page.text, 25)]) {
      for (const id of [2, 4, 5]) assert.ok(checkbox(html, id) && !checkbox(html, id).includes('checked'), `unassigned enabled node ${id} must be visible unchecked`);
      assert.equal(checkbox(html, 3), undefined, 'globally disabled node stays hidden');
    }
    assert.equal(reads.length, beforeReads, 'directory rendering must not call remote APIs'); assert.equal(writes.length, 0);
    const edit = (id, extra = {}) => request(`/clients/${id}/edit`, { login: ['alpha', 'beta', 'gamma'][id - 1], back: '/clients?edit=' + id, ...extra });
    const untouched = await edit(2); assert.ok(!untouched.location.includes('error='), untouched.location); assert.equal(writes.length, 0);
    assert.equal((await edit(2, { _csrf: 'wrong', node_enabled_2: '1' })).status, 403); assert.equal(writes.length, 0);
    const invalid = await edit(2, { node_enabled_2: '1', node_traffic_gb_2: '-1' }); assert.ok(invalid.location.includes('error=')); assert.equal(writes.length, 0);
    const selected = await edit(2, { node_enabled_2: '1', node_traffic_gb_2: '2.5', node_visibility_2: 'hide', node_enabled_3: '1', node_traffic_gb_3: '99' });
    assert.ok(!selected.location.includes('error='), selected.location + log);
    assert.equal(db.prepare('SELECT traffic_gb FROM client_nodes WHERE client_id=2 AND node_id=2').get()?.traffic_gb, 2.5);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE client_id=2 AND node_id!=2').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE node_id=2').get().n, 1, 'only the edited client is assigned');
    assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=2 AND node_id=2').get().subscription_visibility, 'hide');
    assert.equal(remote.size, 2); assert.ok(remote.has('beta')); assert.ok(!remote.has('gamma'));
    const repeated = await edit(2, { node_enabled_2: '1', node_traffic_gb_2: '0' }); assert.ok(!repeated.location.includes('error='), repeated.location);
    assert.equal(remote.size, 2); assert.equal(db.prepare('SELECT traffic_gb FROM client_nodes WHERE client_id=2 AND node_id=2').get().traffic_gb, 0);
    const attached = await edit(1, { node_enabled_1: '1', node_traffic_gb_1: '13', node_enabled_2: '1', node_traffic_gb_2: '8' });
    assert.ok(!attached.location.includes('error='), attached.location + log); assert.equal(remote.size, 2, 'reuse the existing remote identity');
    assert.equal(db.prepare('SELECT traffic_gb FROM client_nodes WHERE client_id=1 AND node_id=2').get()?.traffic_gb, 8);
    assert.deepEqual(db.prepare('SELECT * FROM client_nodes WHERE node_id=3').get(), hiddenBefore, 'hidden global-disabled mapping remains unchanged');
    const unchecked = await edit(1, { node_enabled_1: '1', node_traffic_gb_1: '13', node_traffic_gb_2: '8' }); assert.ok(!unchecked.location.includes('error='), unchecked.location);
    assert.equal(db.prepare('SELECT enabled FROM client_nodes WHERE client_id=1 AND node_id=2').get().enabled, 0);
    const disabledEditor = editor((await request('/clients?q=alpha')).text, 1);
    assert.ok(checkbox(disabledEditor, 2) && !checkbox(disabledEditor, 2).includes('checked'), 'existing disabled-for-client mapping stays visible unchecked');
    if (remna) { assert.ok(remote.get('alpha').activeInternalSquads.includes(squad(1))); assert.ok(!remote.get('alpha').activeInternalSquads.includes(squad(2))); }
    const inherited = await edit(3, { traffic_gb: '7', node_enabled_2: '1', node_traffic_gb_2: '' }); assert.ok(!inherited.location.includes('error='), inherited.location);
    assert.equal(db.prepare('SELECT traffic_gb FROM client_nodes WHERE client_id=3 AND node_id=2').get()?.traffic_gb, 7);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE node_id IN (4,5)').get().n, 0);
    const stable = db.prepare('SELECT uuid,sub_slug FROM clients WHERE id=2').get(); assert.deepEqual(stable, { uuid: uuids[1], sub_slug: 'editor-client-key-2' });
    assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=2 AND node_id=2').get().subscription_visibility, 'hide', 'old forms preserve the override');
    const after = editor((await request('/clients?q=beta')).text, 2); assert.ok(checkbox(after, 2).includes('checked'));
    assert.ok(!checkbox(after, 4).includes('checked'));
    assert.match(after, /name="node_visibility_2" value="hide"/);
    const shown = await edit(2, { node_enabled_2: '1', node_visibility_2: 'show' });
    assert.ok(!shown.location.includes('error='), shown.location);
    assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=2 AND node_id=2').get().subscription_visibility, 'show');
    assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=1 AND node_id=2').get().subscription_visibility, 'inherit');
    await stop(); await start(); cookies.clear(); csrf = ''; await login();
    assert.ok(checkbox(editor((await request('/clients?q=beta')).text, 2), 2).includes('checked'), 'assignment persists after restart');
    if (!remna) {
      // Both token and password login must reach the selected server even if
      // the API domain itself cannot resolve (or has multiple unrelated IPs).
      const pinForm={node_type:'3xui',panel_url:'http://api-panel.example.invalid:'+origin.address().port,
        api_connect_ip:'127.0.0.1',inbound_id:'2',api_auth_mode:modern?'token':'password',username:'admin',country_code:'FI',sni_mode:'inbound'};
      await request('/nodes/2/edit');
      const pinned=await request('/nodes/2/edit',pinForm);
      assert.ok(!pinned.location.includes('error='),pinned.location+log);
      const refreshed=await request('/nodes/2/refresh-parameters',{});
      assert.ok(!refreshed.location.includes('error='),refreshed.location+log);
      assert.match((await request('/nodes/2/edit')).text,/data-inbound-sync-state="fresh"/);
      await stop();await start();cookies.clear();csrf='';await login();await request('/nodes/2/edit');
      assert.equal(db.prepare('SELECT api_connect_ip FROM nodes WHERE id=2').get().api_connect_ip,'127.0.0.1');
      const restored=await request('/nodes/2/edit',{...pinForm,panel_url:originBase,api_connect_ip:''});
      assert.ok(!restored.location.includes('error='),restored.location+log);
    }
    if (modern) {
      // A real subscription request must revalidate an old snapshot after a 3x-ui
      // reinstall, rather than reusing its old port/keys/transport indefinitely.
      transportGeneration = 1;
      remote.get('beta').flow = 'xtls-rprx-vision';
      const expire = () => db.prepare("UPDATE node_inbound_cache SET updated_at='2000-01-01 00:00:00' WHERE node_id=2").run();
      const sub = async () => {
        const r = await request('/sub/editor-client-key-2?raw=1');
        assert.equal(r.status, 200, r.text);
        return new URL(r.text.split(/\r?\n/).find(s => s.startsWith('vless://')));
      };
      const outbound = async () => {
        const r = await request('/json/editor-client-key-2?raw=1');
        assert.equal(r.status, 200, r.text);
        return JSON.parse(r.text).flatMap(c => c.outbounds || []).find(o => o.protocol === 'vless');
      };
      expire();
      let link = await sub(), out = await outbound();
      assert.equal(link.port, '8443');
      assert.equal(link.searchParams.get('flow'), 'xtls-rprx-vision');
      assert.equal(link.searchParams.get('pbk'), 'synthetic-public-key-1');
      assert.equal(link.searchParams.get('support-x25519mlkem768'), 'true');
      assert.equal(link.searchParams.get('pqv'), 'synthetic-pqv');
      assert.equal(out.settings.vnext[0].users[0].flow, 'xtls-rprx-vision');
      assert.equal(out.streamSettings.realitySettings.mldsa65Verify, 'synthetic-pqv');
      assert.equal('supportX25519Mlkem768' in out.streamSettings.realitySettings, false, 'URI hint is not an Xray JSON field');
      await request('/nodes/2/edit');
      const endpointForm = { node_type: '3xui', panel_url: originBase, inbound_id: '2', api_auth_mode: 'token', country_code: 'FI', sni_mode: 'inbound' };
      const endpointBefore = db.prepare('SELECT panel_url, subscription_endpoint FROM nodes WHERE id=2').get();
      const badEndpoint = await request('/nodes/2/edit', { ...endpointForm, subscription_endpoint:'https://bad.example:443/path' });
      assert.ok(badEndpoint.location.includes('error='));
      assert.deepEqual(db.prepare('SELECT panel_url, subscription_endpoint FROM nodes WHERE id=2').get(), endpointBefore);
      const manual = await request('/nodes/2/edit', { ...endpointForm, subscription_endpoint:'manual.example:28443' });
      assert.ok(!manual.location.includes('error='), manual.location);
      link = await sub(); out = await outbound();
      assert.equal(link.hostname, 'manual.example'); assert.equal(link.port,'28443');
      assert.equal(link.searchParams.get('sni'), 'edge.example.test');
      assert.equal(link.searchParams.get('pbk'), 'synthetic-public-key-1');
      assert.equal(out.settings.vnext[0].address, 'manual.example'); assert.equal(out.settings.vnext[0].port,28443);
      assert.equal(out.streamSettings.realitySettings.serverName, 'edge.example.test');
      assert.equal(db.prepare('SELECT panel_url FROM nodes WHERE id=2').get().panel_url, originBase);
      assert.ok(!((await request('/nodes/2/edit', { ...endpointForm, subscription_endpoint:'' })).location.includes('error=')));
      const freshReads = reads.filter(p => p === '/panel/api/inbounds/get/2').length;
      await sub(); await outbound();
      assert.equal(reads.filter(p => p === '/panel/api/inbounds/get/2').length, freshReads, 'fresh snapshot avoids another API read');
      transportGeneration = 2; expire();
      const links = await Promise.all([sub(), sub(), sub()]);
      assert.equal(reads.filter(p => p === '/panel/api/inbounds/get/2').length, freshReads + 1, 'concurrent stale subscriptions share one inbound read');
      for (link of links) {
        assert.equal(link.port, '10443'); assert.equal(link.searchParams.get('type'), 'xhttp');
        assert.equal(link.searchParams.get('pbk'), 'synthetic-public-key-2');
        assert.equal(link.searchParams.get('sid'), 'abcd2');
        assert.equal(link.searchParams.get('path'), '/xhttp/new/');
        assert.equal(link.searchParams.get('mode'), 'auto');
        assert.equal(link.searchParams.has('flow'), false);
      }
      out = await outbound();
      assert.equal(out.settings.vnext[0].port, 10443);
      assert.equal(out.streamSettings.network, 'xhttp');
      assert.equal(out.streamSettings.xhttpSettings.path, '/xhttp/new/');
      assert.equal(out.streamSettings.xhttpSettings.extra.xPaddingBytes, '100-1000');
      assert.equal(out.settings.vnext[0].users[0].flow, undefined);
      const nodeForm = { node_type: '3xui', panel_url: originBase, inbound_id: '2', api_auth_mode: 'token', country_code: 'FI', sni_mode: 'inbound' };
      const saveNode = async extra => {
        const r = await request('/nodes/2/edit', { ...nodeForm, ...extra });
        assert.equal(r.status, 302); assert.ok(!r.location.includes('error='), r.location + log);
      };
      await request('/nodes/2/edit');
      assert.equal(db.prepare('SELECT reality_mlkem_hint FROM nodes WHERE id=2').get().reality_mlkem_hint, 1);
      await saveNode({ reality_compat_controls: '1' });
      assert.equal((await sub()).searchParams.has('support-x25519mlkem768'), false);
      await saveNode({}); // old forms preserve opt-out
      assert.equal(db.prepare('SELECT reality_mlkem_hint FROM nodes WHERE id=2').get().reality_mlkem_hint, 0);
      await stop(); await start(); cookies.clear(); csrf = ''; await login(); await request('/nodes/2/edit');
      assert.equal((await sub()).searchParams.has('support-x25519mlkem768'), false, 'preference survives restart');
      await saveNode({ reality_compat_controls: '1', reality_mlkem_hint: '1' });
      assert.equal((await sub()).searchParams.get('support-x25519mlkem768'), 'true');
      unavailable = true; expire();
      assert.equal((await sub()).port, '10443', 'temporary API failure retains last validated parameters');
      unavailable = false;
      assert.deepEqual(db.prepare('SELECT uuid,sub_slug FROM clients WHERE id=2').get(), stable, 'refresh does not replace client identity');
    }
    if (modern && process.env.NEXUS_PLAYWRIGHT_MODULE) {
      const { chromium } = require(process.env.NEXUS_PLAYWRIGHT_MODULE); const browser = await chromium.launch({ headless: true, channel: 'msedge' });
      try {
        const page = await browser.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
        await page.goto(base + '/login'); await page.locator('[name=username]').fill('owner'); await page.locator('[name=password]').fill('test-owner-password');
        await Promise.all([page.waitForURL('**/dashboard'), page.locator('button[type=submit]').click()]);
        for(const width of [1440,390]){
          await page.setViewportSize({width,height:920});await page.goto(base+'/clients');
          const bulk=page.locator('form.bulk-scope-panel');await bulk.scrollIntoViewIfNeeded();
          assert.equal(await bulk.locator('[name=bulk_scope]').inputValue(),'all');
          assert.equal(await bulk.locator('form').count(),0,'bulk scope is not nested in the selection form');
          if(width===1440){
            await bulk.locator('[name=bulk_scope]').selectOption('group');
            page.on('dialog',dialog=>dialog.accept());
            await Promise.all([page.waitForURL(url=>url.searchParams.has('error')),bulk.getByRole('button',{name:'Применить к выбранной области',exact:true}).click()]);
            assert.match(new URL(page.url()).searchParams.get('error'),/Выберите группу/,'new form passes CSRF and reaches scope validation');
            page.removeAllListeners('dialog');await page.goto(base+'/clients');
          }
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
          if(process.env.NEXUS_UI_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.NEXUS_UI_SCREENSHOT_DIR,'bulk-scope-'+width+'.png')});
        }
        for (const [width, targetId] of [[1440, 4], [390, 5]]) {
          await page.setViewportSize({ width, height: 920 }); await page.goto(base + '/clients?q=beta&edit=2');
          const form = page.locator('#clientEditor-2 form[action="/clients/2/edit"]'); await form.waitFor({ state: 'visible' });
          assert.equal(await form.locator('[name=node_enabled_2]').isChecked(), true); assert.equal(await form.locator(`[name=node_enabled_${targetId}]`).isChecked(), false);
          assert.equal(await form.locator('[name=node_enabled_3]').count(), 0);
          if (width === 1440) {
            await form.locator('[data-node-check-set=all]').click(); assert.equal(await form.locator('input[type=checkbox][name^=node_enabled_]:checked').count(), 4);
            await form.locator('[data-node-check-set=none]').click(); assert.equal(await form.locator('input[type=checkbox][name^=node_enabled_]:checked').count(), 0);
            await form.locator('[name=node_enabled_2]').check();
          }
          await form.locator(`[name=node_enabled_${targetId}]`).check(); await form.locator(`[name=node_traffic_gb_${targetId}]`).fill('3');
          await form.locator(`[name=node_enabled_${targetId}]`).scrollIntoViewIfNeeded();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          if (process.env.NEXUS_UI_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.NEXUS_UI_SCREENSHOT_DIR, `client-node-editor-${width}.png`) });
          const save = form.getByRole('button', { name: 'Сохранить изменения', exact: true });
          try {
            await Promise.all([page.waitForURL(url => url.searchParams.has('message'), { timeout: 10000 }), save.click({ timeout: 5000 })]);
          } catch (err) {
            throw new Error(`${err.message}\nURL: ${page.url()}\nForm: ${JSON.stringify(await form.evaluate(el => ({ invalid: [...el.querySelectorAll(':invalid')].map(i => ({ name: i.name, message: i.validationMessage })), action: el.action })))}\n${log}`);
          }
          assert.ok(!new URL(page.url()).searchParams.has('error'), page.url());
          const saved = db.prepare('SELECT enabled,traffic_gb FROM client_nodes WHERE client_id=2 AND node_id=?').get(targetId);
          assert.deepEqual(saved, { enabled: 1, traffic_gb: 3 });
          assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_nodes WHERE client_id!=2 AND node_id=?').get(targetId).n, 0);
        }
        assert.deepEqual(errors, []);
        // Node catalog: all four sort keys are view-only and reversible.
        const writesBeforeSort = writes.length;
        const orderBeforeSort = db.prepare('SELECT id,sort_order FROM nodes ORDER BY id').all();
        db.prepare("INSERT INTO auto_select_profiles(name,icon,enabled,normal_node_ids) VALUES('Wi-Fi test','⚡',1,'[1,2]')").run();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 920 });
          await page.goto(base + '/nodes/2/edit');
          const endpoint = page.locator('#nodeEditForm [name=subscription_endpoint]');
          await endpoint.waitFor({state:'visible'});
          assert.equal(await endpoint.inputValue(), '');
          await endpoint.fill('manual.example:26589');
          await endpoint.fill('2.27.40.95:50669');
          await page.locator('#nodeEditForm [data-api-ip-from-endpoint]').click();
          assert.equal(await page.locator('#nodeEditForm [name=api_connect_ip]').inputValue(),'2.27.40.95');
          assert.equal(await page.locator('#nodeEditForm [name=reality_mlkem_hint]').isChecked(), true);
          await endpoint.scrollIntoViewIfNeeded();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          if (process.env.NEXUS_UI_SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.NEXUS_UI_SCREENSHOT_DIR,'endpoint-' + width + '.png')});
          await page.goto(base + '/nodes');
          const order = () => page.locator('#nodesOrderBody .node-list-row').evaluateAll(rows => rows.map(r => r.dataset.nodeId));
          const original = await order();
          for (const key of ['type','transport','enabled','activity']) {
            if (width === 1440) await page.locator('[data-node-sort="' + key + '"]').click();
            else await page.locator('#nodeSortSelect').selectOption(key + ':asc');
            assert.equal(await page.locator('#nodeSortSelect').inputValue(), key + ':asc');
            assert.equal(await page.locator('[data-physical-node][draggable=true]').count(), 0);
            const sorted = await page.locator('#nodesOrderBody .node-list-row').evaluateAll((rows, key) => rows.map(r => key === 'type' ? r.querySelector('.node-row-type').textContent : key === 'transport' ? r.querySelector('.transport-chip-full').textContent : key === 'enabled' ? (r.dataset.nodeEnabled === 'enabled' ? 0 : 1) : ({online:0,checking:1,unknown:2,offline:3,disabled:4})[r.dataset.nodeActivity] ?? 2), key);
            const compare = (a,b) => typeof a === 'number' ? a-b : new Intl.Collator('ru',{numeric:true,sensitivity:'base'}).compare(a,b);
            assert.deepEqual(sorted, [...sorted].sort(compare));
            if (width === 1440) await page.locator('[data-node-sort="' + key + '"]').click();
            else await page.locator('#nodeSortSelect').selectOption(key + ':desc');
            assert.equal(await page.locator('#nodeSortSelect').inputValue(), key + ':desc');
            if (width === 1440) {
              await page.locator('[data-node-sort="' + key + '"]').click();
              assert.equal(await page.locator('#nodeSortSelect').inputValue(), '');
              assert.deepEqual(await order(), original);
            }
            await page.locator('#nodeResetFilters').click(); assert.deepEqual(await order(), original);
          }
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          if (process.env.NEXUS_UI_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.NEXUS_UI_SCREENSHOT_DIR, 'nodes-sort-' + width + '.png') });
          await Promise.all([page.waitForURL(url => url.searchParams.get('create') === 'auto_select'), page.locator('[data-create-auto-select]:visible').click()]);
          await page.locator('#node-create-form [name=auto_select_name]').waitFor({ state: 'visible' });
          assert.match(await page.locator('#node-create-form .auto-member-transport').first().textContent(), /XHTTP|TCP/i);
          await page.goto(base + '/nodes?tab=add&auto_select_edit=1#auto-select-profile-1');
          await page.locator('#auto-select-profile-1 .auto-member-transport').first().waitFor({ state: 'visible' });
          await page.locator('#auto-select-profile-1').getByRole('group', { name: 'Основные узлы', exact: true }).scrollIntoViewIfNeeded();
          assert.match(await page.locator('#auto-select-profile-1 .auto-member-transport').first().textContent(), /XHTTP|TCP/i);
          if (process.env.NEXUS_UI_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.NEXUS_UI_SCREENSHOT_DIR, 'auto-members-' + width + '.png') });
        }
        assert.deepEqual(db.prepare('SELECT id,sort_order FROM nodes ORDER BY id').all(), orderBeforeSort);
        assert.equal(writes.length, writesBeforeSort, 'view sorting makes no remote writes');
        assert.deepEqual(errors, []);
        await page.goto(base + '/routing');
        for (const width of [1440,390]) {
          await page.setViewportSize({width,height:920});
          await page.goto(base + '/routing');
          if(width===390)await page.waitForFunction(()=>document.querySelector('.spectrum-sidebar').getBoundingClientRect().right<=0);
          const field=page.locator('#force-proxy-domains');
          await field.scrollIntoViewIfNeeded(); assert.equal(await field.isVisible(),true);
          assert.equal(await page.locator('#force-proxy-ips').isVisible(),true);
          assert.equal(await page.locator('[name=custom_domains]').count(),1);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
          if(process.env.NEXUS_UI_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.NEXUS_UI_SCREENSHOT_DIR,'force-proxy-'+width+'.png')});
        }
        await page.goto(base+'/nodes'); await page.setViewportSize({width:1440,height:920});
        await page.locator('[data-select-node="4"]').click();
        const deleteButton=page.locator('[data-detail-node-id="4"] form[action="/nodes/4/delete"] button');
        assert.equal(await deleteButton.isVisible(),true);
        const detail=page.locator('[data-detail-node-id="4"] .node-detail-actions-top');
        const deleteRect=await deleteButton.boundingBox(),checkRect=await detail.getByRole('button',{name:'Проверить',exact:true}).boundingBox();
        assert.ok(Math.abs(deleteRect.x-checkRect.x)<=1,'Delete aligns with the first action column');
        assert.equal(await detail.getByRole('button',{name:'Удалить всех клиентов из узла',exact:true}).isVisible(),true);
        if(process.env.NEXUS_UI_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.NEXUS_UI_SCREENSHOT_DIR,'node-delete-desktop.png')});
        page.once('dialog',dialog=>dialog.dismiss());await deleteButton.click();
        assert.ok(db.prepare('SELECT id FROM nodes WHERE id=4').get(),'cancel keeps the node');
        await page.setViewportSize({width:390,height:920});
        await page.locator('[data-select-node="4"]').click();
        const mobileDelete=page.locator('[data-node-id="4"] .node-mobile-quick-actions form[action="/nodes/4/delete"] button');
        assert.equal(await mobileDelete.isVisible(),true);
        assert.equal(await page.locator('[data-node-id="4"] .node-mobile-quick-actions .node-remove-clients-form button').isVisible(),true);
        await mobileDelete.scrollIntoViewIfNeeded();
        if(process.env.NEXUS_UI_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.NEXUS_UI_SCREENSHOT_DIR,'node-delete-mobile.png')});
        page.once('dialog',dialog=>dialog.accept());
        await Promise.all([page.waitForURL(url=>url.searchParams.has('message')),mobileDelete.click()]);
        assert.equal(db.prepare('SELECT id FROM nodes WHERE id=4').get(),undefined);
      } finally { await browser.close(); }
    }
    if (kind === 'remna-3.4') {
      db.prepare("INSERT INTO app_settings(key,value) VALUES ('subscription_lte_info',?)").run(
        JSON.stringify({ label: 'LTE', nodeIds: [1, 2, 5] })
      );
      const quotaPage = await request('/clients?q=beta');
      assert.match(quotaPage.text, /name="lte_total_traffic_gb"/);

      const split = await edit(2, { lte_total_traffic_gb: '50', node_enabled_1: '1',
        node_enabled_2: '1', node_enabled_5: '1', node_enabled_4: '1', node_traffic_gb_4: '7' });
      assert.ok(!split.location.includes('error='), split.location + log);
      const readQuotas = clientId => db.prepare(
        'SELECT traffic_gb FROM client_nodes WHERE client_id=? ORDER BY node_id'
      ).pluck().all(clientId);
      assert.deepEqual(readQuotas(2), [16.67, 16.67, 7, 16.66]);
      assert.equal(db.prepare('SELECT traffic_gb FROM clients WHERE id=2').get().traffic_gb, 0);
      assert.equal(remote.get('beta').trafficLimitBytes, 0);

      const invalid = await edit(2, { lte_total_traffic_gb: '0.01', node_enabled_1: '1',
        node_enabled_2: '1', node_enabled_5: '1' });
      assert.ok(invalid.location.includes('error='));
      assert.deepEqual(readQuotas(2), [16.67, 16.67, 7, 16.66]);

      const create = await request('/clients', {
        login: 'delta-test', node_ids: '5', lte_total_traffic_gb: '50', traffic_gb: '0', duration_days: '0'
      });
      assert.ok(!create.location.includes('error='), create.location + log);
      const created = db.prepare("SELECT id,traffic_gb FROM clients WHERE login='delta-test'").get();
      assert.equal(created.traffic_gb, 0);
      assert.deepEqual(readQuotas(created.id), [50]);

      assert.match(quotaPage.text, /value="lte-quota">Распределить лимит LTE/);
      const tiny = await request('/clients/bulk-change', {
        bulk_action: 'lte-quota', bulk_scope: 'all', lte_total_traffic_gb: '0.01'
      });
      assert.match(tiny.location, /error=/);
      assert.deepEqual(readQuotas(2), [16.67, 16.67, 7, 16.66]);

      const picked = await request('/clients/bulk-change', {
        bulk_action: 'lte-quota', bulk_scope: 'selected', client_ids: '2', lte_total_traffic_gb: '60'
      });
      assert.equal(picked.status, 200);
      assert.deepEqual(readQuotas(2), [20, 20, 7, 20]);
      assert.deepEqual(readQuotas(created.id), [50]);

      const all = await request('/clients/bulk-change', {
        bulk_action: 'lte-quota', bulk_scope: 'all', lte_total_traffic_gb: '75'
      });
      assert.equal(all.status, 200);
      assert.deepEqual(readQuotas(2), [25, 25, 7, 25]);
      assert.deepEqual(readQuotas(created.id), [75]);
      assert.deepEqual(readQuotas(3), [75]);
      assert.deepEqual(readQuotas(25), []);
      assert.equal(db.prepare('SELECT traffic_gb FROM clients WHERE id=2').get().traffic_gb, 0);
      assert.equal(db.prepare('SELECT enabled FROM client_nodes WHERE client_id=1 AND node_id=2').get().enabled, 0);
    }
    const beforeDeleteReads=reads.length, beforeDeleteWrites=writes.length;
    const clientsBeforeDelete=db.prepare('SELECT id,uuid,sub_slug FROM clients ORDER BY id').all();
    const nodesBeforeDelete=db.prepare('SELECT id FROM nodes WHERE id!=5 ORDER BY id').all();
    assert.match((await request('/nodes')).text,/action="\/nodes\/5\/delete"/);
    assert.equal((await request('/nodes/5/delete',{_csrf:'wrong'})).status,403);
    const deleted=await request('/nodes/5/delete',{});
    assert.equal(deleted.status,302);assert.equal(db.prepare('SELECT id FROM nodes WHERE id=5').get(),undefined);
    assert.deepEqual(db.prepare('SELECT id FROM nodes ORDER BY id').all(),nodesBeforeDelete);
    assert.deepEqual(db.prepare('SELECT id,uuid,sub_slug FROM clients ORDER BY id').all(),clientsBeforeDelete);
    assert.equal(reads.length,beforeDeleteReads);assert.equal(writes.length,beforeDeleteWrites,'deletion is local, even for an unreachable server');
  });
}
