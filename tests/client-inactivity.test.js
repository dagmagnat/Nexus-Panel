'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
let Database;try{Database=require('node:sqlite').DatabaseSync;}catch{Database=require('better-sqlite3');}
const {createClientInactivity,PERIOD}=require('../lib_client_inactivity');
function fixture(t,options={}){
 const db=new Database(':memory:');t.after(()=>db.close());
 if(!db.transaction)db.transaction=fn=>(...args)=>{db.exec('BEGIN');try{const result=fn(...args);db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 db.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1,last_online_at TEXT DEFAULT '',start_on_activation INTEGER DEFAULT 0,activation_started_at INTEGER DEFAULT 0,expiry_time INTEGER DEFAULT 0)");
 const clock={ms:Date.parse('2026-12-05T12:00:00Z')},synced=[];
 const policy=createClientInactivity({db,now:()=>clock.ms,inspect:options.inspect|| (async()=>({checked:true})),sync:options.sync|| (async c=>{synced.push(c.id);return{failed:0};})});
 function add(id,age,enabled=1){db.prepare('INSERT INTO clients(id,last_online_at,enabled,expiry_time) VALUES(?,?,?,?)').run(id,age===null?'':new Date(clock.ms-age).toISOString(),enabled,clock.ms+180*86400000);}
 const row=id=>db.prepare('SELECT * FROM clients WHERE id=?').get(id);
 return{db,clock,policy,add,row,synced};
}
test('only more than 30 known days offline disables access, preserves expiry and records the reason',async t=>{
 const h=fixture(t);h.add(1,PERIOD+1);h.add(2,PERIOD);h.add(3,null);h.add(4,PERIOD+86400000,0);h.add(5,PERIOD+86400000);
 h.db.prepare('UPDATE clients SET start_on_activation=1 WHERE id=5').run();
 const expiry=h.row(1).expiry_time;
 assert.deepEqual(await h.policy.sweep(),{disabled:1,deferred:0,refreshed:0});
 assert.equal(h.row(1).enabled,0);assert.equal(h.row(1).expiry_time,expiry);
 for(const id of [2,3,5])assert.equal(h.row(id).enabled,1);
 assert.deepEqual(h.synced,[1]);assert.equal(h.db.prepare("SELECT COUNT(*) n FROM client_inactivity_events WHERE action='auto-disable'").get().n,1);
 await h.policy.sweep();assert.deepEqual(h.synced,[1]);
});
test('fresh provider history and activity observed during the check prevent suspension',async t=>{
 let h;h=fixture(t,{inspect:async c=>{if(c.id===1)return{checked:true,lastOnlineAt:h.clock.ms-2*86400000};h.policy.noteActivity(c.id,h.clock.ms);return{checked:true};}});
 h.add(1,PERIOD+86400000);h.add(2,PERIOD+86400000);
 await h.policy.sweep();assert.equal(h.row(1).enabled,1);assert.equal(h.row(2).enabled,1);assert.deepEqual(h.synced,[]);
 assert.equal(h.policy.noteActivity(1,h.clock.ms-40*86400000),false);
});
test('unavailable or unsupported providers defer disabling',async t=>{
 const h=fixture(t,{inspect:async c=>{if(c.id===1)throw Error('timeout');return{checked:false};}});h.add(1,PERIOD+86400000);h.add(2,PERIOD+86400000);
 const result=await h.policy.sweep();assert.equal(result.deferred,2);assert.equal(result.disabled,0);assert.deepEqual(h.synced,[]);
});
test('failed remote disable is durable and retried; manual enabling grants 30 days without falsifying last activity',async t=>{
 let calls=0;const h=fixture(t,{sync:async()=>({failed:++calls===1?1:0})});h.add(1,PERIOD+86400000);
 await h.policy.sweep();assert.equal(h.row(1).enabled,0);assert.equal(h.row(1).inactivity_sync_pending,1);
 await h.policy.sweep();assert.equal(calls,2);assert.equal(h.row(1).inactivity_sync_pending,0);
 const last=h.row(1).last_online_at;
 h.db.prepare('UPDATE clients SET enabled=1 WHERE id=1').run();h.policy.manuallyEnabled(1);
 await h.policy.sweep();assert.equal(h.row(1).enabled,1);assert.equal(h.row(1).last_online_at,last);
 h.clock.ms+=PERIOD+1;await h.policy.sweep();assert.equal(h.row(1).enabled,0);
});
test('overlapping sweeps do not issue duplicate disables',async t=>{
 let release;const wait=new Promise(r=>release=r);const h=fixture(t,{inspect:async()=>{await wait;return{checked:true};}});h.add(1,PERIOD+86400000);
 const first=h.policy.sweep();assert.deepEqual(await h.policy.sweep(),{skipped:'running'});release();await first;assert.deepEqual(h.synced,[1]);
});
