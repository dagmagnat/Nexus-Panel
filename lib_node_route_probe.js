'use strict';

const dns = require('node:dns/promises');
const https = require('node:https');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { SocksProxyAgent } = require('socks-proxy-agent');

const TIMEOUT_MS = 7000;
const WORKERS = 3;

function openSocket(options) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(options);
    socket.setTimeout(TIMEOUT_MS);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => socket.destroy(new Error('Тайм-аут')));
    socket.once('error', reject);
  });
}

function allocatePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function requestThroughTunnel(agent, url, readBody = false) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { agent, signal: AbortSignal.timeout(TIMEOUT_MS) }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', chunk => {
        if (!readBody) return;
        body += chunk;
        if (body.length > 128) response.destroy(new Error('Неверный ответ проверки IP'));
      });
      response.on('end', () => resolve({ status: response.statusCode, body: body.trim() }));
    });
    request.on('error', reject);
  });
}

async function probeNodeRoute(outbound, executable = process.env.XRAY_PROBE_BIN || 'xray') {
  const server = outbound.settings?.vnext?.[0] || outbound.settings;
  const address = String(server?.address || '').replace(/^\[|\]$/g, '');
  const port = Number(server?.port);
  if (!address || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('В подписке нет адреса или порта');
  const network = outbound.streamSettings?.network || 'tcp';
  const result = { address, port, network, security: outbound.streamSettings?.security || '', entryIps: [] };
  try {
    result.entryIps = [...new Set((await dns.lookup(address, { all: true })).map(record => record.address))];
  } catch {
    return { ...result, failure: 'Входной адрес не разрешился' };
  }
  if (network !== 'hysteria') {
    try { await openSocket({ host: address, port, autoSelectFamily: true }); }
    catch { return { ...result, failure: 'TCP-вход не отвечает' }; }
  }

  const localPort = await allocatePort();
  const config = {
    log: { loglevel: 'none' },
    inbounds: [{ listen: '127.0.0.1', port: localPort, protocol: 'socks', settings: { auth: 'noauth' } }],
    outbounds: [outbound]
  };
  const child = spawn(executable, ['run', '-c', 'stdin:'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  let processError;
  child.on('error', error => { processError = error; });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(config));
  const agent = new SocksProxyAgent(`socks5h://127.0.0.1:${localPort}`, { timeout: TIMEOUT_MS });
  try {
    let listening = false;
    for (let attempt = 0; attempt < 30 && !processError && child.exitCode === null; attempt++) {
      try {
        await openSocket({ host: '127.0.0.1', port: localPort });
        listening = true;
        break;
      } catch {
        await delay(50);
      }
    }
    if (!listening) {
      return { ...result, failure: processError?.code === 'ENOENT' ? 'На панели отсутствует Xray' : 'Xray отверг конфигурацию' };
    }
    const exit = await requestThroughTunnel(agent, 'https://api.ipify.org/', true).catch(() => null);
    if (exit?.status === 200 && net.isIP(exit.body)) result.exitIp = exit.body;
    const youtube = await requestThroughTunnel(agent, 'https://www.youtube.com/generate_204').catch(() => null);
    if (youtube) result.youtubeStatus = youtube.status;
    if (!result.exitIp && !result.youtubeStatus) result.failure = network === 'hysteria' ? 'Нет ответа через HY2' : 'Вход отвечает, через VPN ответа нет';
    return result;
  } finally {
    agent.destroy();
    child.kill();
  }
}

async function checkNodeRoutes(tasks) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const index = next++;
      const { name, outbound, failure } = tasks[index];
      let result = { failure };
      if (outbound) {
        try { result = await probeNodeRoute(outbound); }
        catch { result = { failure: 'Не удалось запустить проверку' }; }
      }
      results[index] = { name, ...result };
    }
  }
  await Promise.all(Array.from({ length: Math.min(WORKERS, tasks.length) }, worker));
  return results;
}

function formatNodeRoute(result) {
  const protocol = ({ grpc: 'gRPC', xhttp: 'XHTTP', raw: 'TCP', tcp: 'TCP', hysteria: 'Hysteria 2' })[result.network] || result.network;
  const transport = [protocol, result.security && result.security !== 'none' ? result.security.toUpperCase() : ''].filter(Boolean).join(' + ');
  const lines = [transport ? `${result.name} · ${transport}` : result.name];
  if (result.address) {
    const host = net.isIP(result.address) === 6 ? `[${result.address}]` : result.address;
    lines.push(`Вход ${host}:${result.port}${net.isIP(result.address) || !result.entryIps.length ? '' : ` (${result.entryIps.join(', ')})`}`);
  }
  if (result.exitIp) lines.push(`Выход ${result.exitIp} · ${result.entryIps.includes(result.exitIp) ? 'вход и выход совпадают' : 'адреса входа и выхода различаются'}`);
  if (result.failure) lines.push(`⚠️ ${result.failure}`);
  else lines.push(`YouTube ${result.youtubeStatus ? 'HTTP ' + result.youtubeStatus : 'без ответа'}${!result.exitIp ? ' · выходной IP не подтверждён' : ''}`);
  return lines.join('\n');
}

module.exports = { checkNodeRoutes, formatNodeRoute };
