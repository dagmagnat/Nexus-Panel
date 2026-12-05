(function (root) {
  'use strict';
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' });
  const fullFormat = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  function timestamp(value) {
    const raw = String(value || '').trim();
    if (!raw) return NaN;
    // Historical SQLite timestamps are UTC without a timezone suffix.
    return Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  }
  function plural(value, forms) {
    const n = value % 100;
    return forms[n >= 11 && n <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2];
  }
  function label(value, now = Date.now()) {
    const ms = timestamp(value);
    if (!Number.isFinite(ms)) return 'Нет данных';
    const minutes = Math.floor(Math.max(0, now - ms) / 60000);
    if (minutes < 1) return 'только что';
    if (minutes < 60) return minutes + ' ' + plural(minutes, ['минуту', 'минуты', 'минут']) + ' назад';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' ' + plural(hours, ['час', 'часа', 'часов']) + ' назад';
    const days = Math.floor(hours / 24);
    if (days <= 30) return days + ' ' + plural(days, ['день', 'дня', 'дней']) + ' назад';
    return dateFormat.format(new Date(ms));
  }
  function refresh(clients = []) {
    if (!root.document) return;
    const stamps = new Map(clients.map(c => [String(c.id || c.clientId || c.client_id || ''), c.last_online_at || c.lastOnlineAt || '']));
    const now = Date.now();
    root.document.querySelectorAll('[data-client-last-online]').forEach(cell => {
      const next = stamps.get(cell.dataset.clientLastOnline);
      if (Number.isFinite(timestamp(next)) && (!Number.isFinite(timestamp(cell.dataset.lastOnlineAt)) || timestamp(next) > timestamp(cell.dataset.lastOnlineAt))) cell.dataset.lastOnlineAt = next;
      const ms = timestamp(cell.dataset.lastOnlineAt);
      cell.textContent = label(cell.dataset.lastOnlineAt, now);
      cell.title = Number.isFinite(ms) ? 'Последняя зафиксированная активность: ' + fullFormat.format(new Date(ms)) + ' МСК' : 'Последняя активность ещё не зафиксирована';
      cell.classList.toggle('is-unknown', !Number.isFinite(ms));
    });
  }
  const api = { label, timestamp, refresh };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NexusClientLastOnline = api;
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', () => refresh());
    else refresh();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
