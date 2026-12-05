'use strict';
const DAY = 86400000, MOSCOW = 10800000;
function midnight(value) {
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor((ms + MOSCOW) / DAY) * DAY - MOSCOW : 0;
}
function afterDays(days, base = Date.now()) {
  const n = Number(days);
  return Number.isFinite(n) && n > 0 ? midnight(base) + Math.ceil(n) * DAY : 0;
}
function minutesFromForm(body) {
  const raw = String(body.duration_minutes ?? '').trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > 525600) throw Error('Тестовый срок: от 1 до 525600 целых минут.');
  return value;
}
function afterMinutes(minutes, now = Date.now()) { return now + minutes * 60000; }
module.exports = { midnight, afterDays, minutesFromForm, afterMinutes };
