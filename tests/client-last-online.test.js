'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const api=require('../public/js/client-last-online');
const now=Date.parse('2026-12-05T09:00:00Z');
test('last activity switches from minutes to hours, days and Moscow calendar date',()=>{
 for(const [seconds,expected] of [[0,'только что'],[59,'только что'],[60,'1 минуту назад'],[120,'2 минуты назад'],[300,'5 минут назад'],[3600,'1 час назад'],[7200,'2 часа назад'],[18000,'5 часов назад'],[11*3600,'11 часов назад'],[21*3600,'21 час назад'],[24*3600,'1 день назад'],[2*86400,'2 дня назад'],[5*86400,'5 дней назад'],[11*86400,'11 дней назад'],[21*86400,'21 день назад'],[30*86400,'30 дней назад']])assert.equal(api.label(new Date(now-seconds*1000).toISOString(),now),expected);
 assert.equal(api.label('2026-10-01T22:30:00Z',now),'02.10.2026');
 for(const value of ['',null,'not-a-date'])assert.equal(api.label(value,now),'Нет данных');
 assert.equal(api.timestamp('2026-12-05 08:00:00'),Date.parse('2026-12-05T08:00:00Z'));
});
test('refresh updates an observed time, preserves a newer one and keeps offline history',()=>{
 const cells=[{dataset:{clientLastOnline:'1',lastOnlineAt:'2026-12-01T09:00:00Z'},classList:{toggle(){}}},{dataset:{clientLastOnline:'2',lastOnlineAt:'2026-12-02T09:00:00Z'},classList:{toggle(){}}}];
 const saved=global.document;global.document={querySelectorAll:()=>cells};
 try{
  api.refresh([{id:1,last_online_at:'2026-12-05T09:00:00Z'}]);
  assert.equal(cells[0].dataset.lastOnlineAt,'2026-12-05T09:00:00Z');
  assert.equal(cells[1].dataset.lastOnlineAt,'2026-12-02T09:00:00Z');
  assert.match(cells[0].title,/05.12.2026, 12:00 МСК/);
  api.refresh([{id:1,last_online_at:'2026-12-03T09:00:00Z'}]);
  assert.equal(cells[0].dataset.lastOnlineAt,'2026-12-05T09:00:00Z');
 }finally{if(saved===undefined)delete global.document;else global.document=saved;}
});
