'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),Database=require('better-sqlite3');
const source=fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
test('bulk visibility applies the chosen scope and preserves node access, quotas and unassigned users',async()=>{
 const db=new Database(':memory:');db.exec(`CREATE TABLE clients(id INTEGER,group_id INTEGER);CREATE TABLE nodes(id INTEGER);CREATE TABLE client_nodes(client_id INTEGER,node_id INTEGER,subscription_visibility TEXT,enabled INTEGER,traffic_limit INTEGER);INSERT INTO clients VALUES(1,7),(2,8),(3,7);INSERT INTO nodes VALUES(60);INSERT INTO client_nodes VALUES(1,60,'show',1,30),(2,60,'inherit',1,40);`);
 let handler,revisions=0;const context={require:()=>require('../lib_bulk_scope'),app:{post:(path,auth,callback)=>handler=callback},requireAuth:()=>{},db,bumpSubscriptionRevision:()=>revisions++,console,URLSearchParams};
 const start=source.indexOf("app.post('/clients/bulk-change'");const end=source.indexOf('\n});',start)+5;vm.runInNewContext(source.slice(start,end),context);
 async function invoke(body){let url;await handler({body:{bulk_action:'visibility',visibility_node_id:'60',...body}},{redirect:x=>url=x});return url;}
 assert.match(await invoke({bulk_scope:'selected',client_ids:['1'],node_visibility:'hide'}),/message=/);
 assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=1').get().subscription_visibility,'hide');assert.equal(db.prepare('SELECT subscription_visibility FROM client_nodes WHERE client_id=2').get().subscription_visibility,'inherit');
 await invoke({bulk_scope:'all',node_visibility:'show'});assert.equal(db.prepare("SELECT COUNT(*) n FROM client_nodes WHERE subscription_visibility='show'").get().n,2);
 assert.match(await invoke({bulk_scope:'all',node_visibility:'bad'}),/error=/);assert.equal(revisions,2);
 assert.deepEqual(db.prepare('SELECT enabled,traffic_limit FROM client_nodes ORDER BY client_id').all(),[{enabled:1,traffic_limit:30},{enabled:1,traffic_limit:40}]);assert.equal(db.prepare('SELECT COUNT(*) n FROM client_nodes').get().n,2);db.close();
});
