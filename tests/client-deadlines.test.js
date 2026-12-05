'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { midnight, afterDays, minutesFromForm, afterMinutes } = require('../lib_client_deadlines');
test('ordinary dates use Moscow midnight across UTC day, month and year boundaries', () => {
  for (const [base, days, expected] of [
    ['2026-12-05T20:59:59Z', 1, '2026-12-05T21:00:00.000Z'],
    ['2026-12-05T21:00:00Z', 1, '2026-12-06T21:00:00.000Z'],
    ['2026-12-31T23:30:00Z', 30, '2027-01-30T21:00:00.000Z'],
    ['2028-02-28T15:00:00Z', 1, '2028-02-28T21:00:00.000Z']
  ]) assert.equal(new Date(afterDays(days, Date.parse(base))).toISOString(), expected);
  assert.equal(new Date(midnight(Date.parse('2026-12-07T00:00:00Z'))).toISOString(), '2026-12-06T21:00:00.000Z');
  assert.equal(afterDays(0), 0);
});
test('minute tests have an exact deadline, including across midnight, and validate whole positive minutes', () => {
  const now = Date.parse('2026-12-05T20:58:37.123Z');
  assert.equal(new Date(afterMinutes(5, now)).toISOString(), '2026-12-05T21:03:37.123Z');
  assert.equal(minutesFromForm({duration_minutes:'5'}), 5);
  assert.equal(minutesFromForm({}), null);
  for (const value of ['0','-1','1.5','NaN','Infinity','525601']) assert.throws(() => minutesFromForm({duration_minutes:value}));
});
