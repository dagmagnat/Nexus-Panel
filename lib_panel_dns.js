'use strict';

const { spawn } = require('node:child_process');
const { timingSafeEqual } = require('node:crypto');
const { existsSync } = require('node:fs');
const net = require('node:net');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const ADDRESS = '127.0.0.1';
const PORT = 15353;
const MAX_QUERY_BYTES = 4096;
const MAX_ACTIVE = 32;
const DNS_TYPE = 'application/dns-message';
const TEST_QUERY = Buffer.from('000001000001000000000000076578616d706c65036f72670000010001', 'hex');
const BINARY = '/usr/sbin/unbound';
const CONFIG = join(__dirname, 'nexus-dns.conf');

let resolver = null;
let starting = null;
let active = 0;

function panelDnsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || net.isIP(url.hostname)
      || url.username || url.password) throw new Error('Для DNS укажите публичный HTTPS-домен панели.');
  return url.origin;
}

function endpoint(config) {
  if (!/^[a-f0-9]{48}$/.test(config.key || '')) return '';
  try { return `${panelDnsOrigin(config.origin)}/dns-query/${config.key}`; } catch { return ''; }
}

function isInstalled() {
  return existsSync(BINARY) && existsSync(CONFIG);
}

function dnsRequest(query) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(PORT, ADDRESS);
    const deadline = setTimeout(() => socket.destroy(new Error('Тайм-аут DNS')), 5500);
    const header = Buffer.alloc(2);
    header.writeUInt16BE(query.length);
    let response = Buffer.alloc(0);
    socket.once('connect', () => socket.write(Buffer.concat([header, query])));
    socket.once('error', reject);
    socket.once('close', () => {
      clearTimeout(deadline);
      reject(new Error('Соединение с DNS закрыто'));
    });
    socket.on('data', chunk => {
      response = Buffer.concat([response, chunk]);
      if (response.length < 2) return;
      const length = response.readUInt16BE();
      if (response.length < length + 2) return;
      const answer = response.subarray(2, length + 2);
      if (answer.length < 12 || !answer.subarray(0, 2).equals(query.subarray(0, 2)) || !(answer[2] & 0x80)) {
        socket.destroy(new Error('Неверный ответ DNS'));
        return;
      }
      resolve(answer);
      socket.destroy();
    });
  });
}

async function ensureResolver() {
  if (starting) return starting;
  if (resolver) return;
  if (!isInstalled()) throw new Error('Обновите образ Nexus, чтобы установить Unbound.');

  const child = spawn(BINARY, ['-d', '-c', CONFIG], { stdio: 'ignore' });
  resolver = child;
  child.once('error', () => { if (resolver === child) resolver = null; });
  child.once('exit', () => { if (resolver === child) resolver = null; });
  starting = (async () => {
    for (let attempt = 0; attempt < 16 && resolver === child; attempt++) {
      try {
        await dnsRequest(TEST_QUERY);
        if (resolver === child) return;
      } catch (error) {
        if (error.code !== 'ECONNREFUSED') throw error;
        await delay(65);
      }
    }
    throw new Error('Unbound не запустился.');
  })();
  try {
    await starting;
  } catch (error) {
    if (resolver === child) child.kill();
    throw error;
  } finally {
    starting = null;
  }
}

function stopResolver() {
  if (resolver) resolver.kill();
  resolver = null;
}

async function testResolver() {
  await ensureResolver();
  const answer = await dnsRequest(TEST_QUERY);
  if ((answer[3] & 0x0f) !== 0 || !answer.readUInt16BE(6)) {
    throw new Error('Резолвер не получил DNS-ответ для example.org.');
  }
}

function attachPanelDns(app, getConfig, resolve = async query => {
  await ensureResolver();
  return dnsRequest(query);
}) {
  const express = require('express');
  const path = '/dns-query/:key';
  const validKey = (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-transform');
    const { enabled, key } = getConfig();
    if (!req.secure || enabled !== true || typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key)
        || !/^[a-f0-9]{48}$/.test(req.params.key)
        || !timingSafeEqual(Buffer.from(key), Buffer.from(req.params.key))) return res.sendStatus(404);
    next();
  };
  const checkType = (req, res, next) => {
    if (!req.is(DNS_TYPE)) return res.sendStatus(415);
    next();
  };
  const rawBody = express.raw({ type: DNS_TYPE, limit: MAX_QUERY_BYTES, inflate: false });
  const readBody = (req, res, next) => rawBody(req, res, error => {
    if (error) return res.sendStatus([413, 415].includes(error.status) ? error.status : 400);
    next();
  });
  const answer = async (req, res) => {
    const encoded = req.query.dns;
    const query = req.method === 'POST' ? req.body
      : (typeof encoded === 'string' && encoded.length <= Math.ceil(MAX_QUERY_BYTES * 4 / 3)
          && /^[A-Za-z0-9_-]+$/.test(encoded) ? Buffer.from(encoded, 'base64url') : null);
    if (!Buffer.isBuffer(query) || query.length < 17 || query.length > MAX_QUERY_BYTES
        || (query[2] & 0xf8) || query.readUInt16BE(4) !== 1) return res.sendStatus(400);
    if (active >= MAX_ACTIVE) return res.sendStatus(429);
    active++;
    try {
      const reply = await resolve(query);
      res.type(DNS_TYPE).send(reply);
    } catch {
      res.sendStatus(502);
    } finally {
      active--;
    }
  };
  app.get(path, validKey, answer);
  app.post(path, validKey, checkType, readBody, answer);
  app.all(path, validKey, (req, res) => res.set('Allow', 'GET, POST').sendStatus(405));
}

module.exports = { attachPanelDns, endpoint, isInstalled, panelDnsOrigin, stopResolver, testResolver };
