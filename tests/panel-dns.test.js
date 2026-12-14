'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { attachPanelDns, endpoint, panelDnsOrigin } = require('../lib_panel_dns');

const key = 'b'.repeat(48);
const query = Buffer.from('000001000001000000000000076578616d706c65036f72670000010001', 'hex');

test('panel DoH URL depends on the saved domain and key, independent of server IP', () => {
  const state = { origin: 'https://panel.example.org', key, enabled: true };
  assert.equal(endpoint(state), `https://panel.example.org/dns-query/${key}`);
  assert.equal(endpoint(JSON.parse(JSON.stringify(state))), endpoint(state));
  assert.throws(() => panelDnsOrigin('https://192.0.2.53'));
  assert.throws(() => panelDnsOrigin('http://panel.example.org'));
});

test('private DoH endpoint relays GET and POST DNS messages and rejects invalid access', async t => {
  const app = express();
  app.set('trust proxy', 1);
  let enabled = false;
  let fail = false;
  const received = [];
  const reply = Buffer.from(query);
  reply[2] |= 0x80;
  attachPanelDns(app, () => ({ key, enabled }), async message => {
    if (fail) throw new Error('test resolver failure');
    received.push(message);
    return reply;
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}/dns-query/`;
  const tls = { 'x-forwarded-proto': 'https' };
  const url = root + key + '?dns=' + query.toString('base64url');
  assert.equal((await fetch(url, { headers: tls })).status, 404);
  enabled = true;
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(root + 'a'.repeat(48), { headers: tls })).status, 404);
  assert.equal((await fetch(root + key, { headers: tls })).status, 400);
  const get = await fetch(url, { headers: tls });
  assert.equal(get.status, 200);
  assert.match(get.headers.get('content-type'), /^application\/dns-message/);
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), reply);
  const postOptions = { method: 'POST', headers: { ...tls, 'content-type': 'application/dns-message' }, body: query };
  const post = await fetch(root + key, postOptions);
  assert.equal(post.status, 200);
  assert.deepEqual(Buffer.from(await post.arrayBuffer()), reply);
  assert.deepEqual(received, [query, query]);
  assert.equal((await fetch(root + key, { ...postOptions, body: Buffer.alloc(4097) })).status, 413);
  fail = true;
  assert.equal((await fetch(url, { headers: tls })).status, 502);
});
