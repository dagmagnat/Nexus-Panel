'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),D=require('better-sqlite3');
const {createQuotaCycles,monthStart,nextMonth}=require('../lib_quota_cycles');
const {createNodeTraffic}=require('../lib_node_traffic');
test('calendar boundaries handle February, leap years and December',()=>{
 assert.equal(new Date(nextMonth(Date.parse('2024-02-29T22:00:00Z'))).toISOString(),'2024-03-01T00:00:00.000Z');
 assert.equal(new Date(nextMonth(Date.parse('2026-12-01T00:00:00Z'))).toISOString(),'2027-01-01T00:00:00.000Z');
 assert.equal(new Date(monthStart(Date.parse('2026-12-31T23:59:59Z'))).toISOString(),'2026-12-01T00:00:00.000Z');
});
test('calendar quota initializes current month, then resets on day one, catches up without repeating after restart',async t=>{
 const db=new D(':memory:');t.after(()=>db.close());let clock=Date.parse('2026-04-29T12:00:00Z'),calls=[];
 const options={db,days:()=> 'month',clock:()=>clock,entries:()=>[{scope:'mapping:1'}],reset:async(g,commit,context)=>{calls.push(context.periodStart);commit();}};
 let q=createQuotaCycles(options);await q.tick();assert.deepEqual(calls,['2026-04-01']);
 assert.equal(db.prepare('SELECT next_at FROM quota_reset_cycles').get().next_at,Date.parse('2026-05-01T00:00:00Z'));
 clock=Date.parse('2026-04-30T23:59:59Z');await q.tick();assert.equal(calls.length,1);
 clock=Date.parse('2026-05-01T00:00:00Z');await q.tick();assert.deepEqual(calls,['2026-04-01','2026-05-01']);
 q=createQuotaCycles(options);await q.tick();assert.equal(calls.length,2);
 clock=Date.parse('2026-08-03T10:00:00Z');await q.tick();assert.equal(calls.at(-1),'2026-08-01');assert.equal(calls.length,3);
});
test('calendar Remnawave reset keeps current-month usage and history; late old data and manual reset stay correct',async t=>{
 const db=new D(':memory:');t.after(()=>db.close());const GB=1024**3,uuid='10000000-0000-4000-8000-000000000001';let clock=Date.parse('2026-05-01T12:00:00Z'),counts=[95*GB,2*GB];
 db.exec(`CREATE TABLE nodes(id INTEGER PRIMARY KEY,name TEXT,node_type TEXT,panel_url TEXT,remnawave_node_uuid TEXT,remnawave_internal_squad_uuid TEXT,enabled INTEGER,sort_order INTEGER);
 CREATE TABLE clients(id INTEGER PRIMARY KEY,login TEXT,display_name TEXT,enabled INTEGER,traffic_gb REAL,expiry_time INTEGER,start_on_activation INTEGER,activation_started_at INTEGER,duration_days INTEGER);
 CREATE TABLE client_nodes(id INTEGER PRIMARY KEY,client_id INTEGER,node_id INTEGER,upload_bytes INTEGER,download_bytes INTEGER,used_bytes INTEGER,traffic_gb REAL,enabled INTEGER);
 INSERT INTO clients VALUES(1,'test','test',1,0,0,0,0,30);
 INSERT INTO client_nodes VALUES(1,1,1,0,0,0,10,1);`);
 const node={id:1,name:'Node',node_type:'remnawave',panel_url:'https://panel',remnawave_node_uuid:uuid,remnawave_internal_squad_uuid:'squad',enabled:1};
 db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)').run(1,node.name,node.node_type,node.panel_url,uuid,'squad',1,1);
 const user={id:5,status:'ACTIVE',trafficLimitBytes:0,activeInternalSquads:['squad']};
 const api=createNodeTraffic({db,now:()=>clock,renewalMode:()=> 'month',baseUrl:x=>x,getIdentity:u=>String(u.id),getUser:async()=>structuredClone(user),patch:async(n,p,v)=>Object.assign(user,v),get:async(n,p)=>p==='/api/nodes'?{response:{nodes:[{uuid}]}}:p==='/api/system/metadata'?{response:{version:'3.4.4'}}:p.includes('accessible-nodes')?{response:{accessibleNodes:[{uuid}]}}:{response:{categories:['2026-04-30','2026-05-01'],series:[{uuid,data:counts}]}}});
 const map=()=>db.prepare('SELECT * FROM client_nodes').get();
 await api.syncMapping(node,user,map(),{force:true});assert.equal(map().used_bytes,97*GB);assert.equal(api.state(1,1).blocked,1);
 await api.resetMapping(node,user,map(),{periodStart:'2026-05-01'});assert.equal(map().used_bytes,2*GB);assert.equal(api.state(1,1).blocked,0);assert(user.activeInternalSquads.includes('squad'));
 counts=[100*GB,3*GB];clock+=31000;await api.syncMapping(node,user,map(),{force:true});assert.equal(map().used_bytes,3*GB);assert.equal(api.total(1,1),103*GB);
 await api.resetMapping(node,user,map());assert.equal(map().used_bytes,0);
 counts=[102*GB,4*GB];clock+=31000;await api.syncMapping(node,user,map(),{force:true});assert.equal(map().used_bytes,GB);assert.equal(api.total(1,1),106*GB);
 db.exec('UPDATE clients SET traffic_gb=50');user.trafficLimitBytes=50*GB;user.trafficLimitStrategy='NO_RESET';
 await api.syncMapping(node,user,map(),{force:true});assert.equal(user.trafficLimitStrategy,'MONTH');assert.equal(map().used_bytes,GB);
});
