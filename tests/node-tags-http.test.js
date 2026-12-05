'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {fork}=require('node:child_process');
const Database=require('better-sqlite3');
test('authenticated tag forms persist assignments without changing access or order',{timeout:45000},async t=>{
 const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-node-tags-'));let db,child,logs='';
 t.after(async()=>{if(child&&!child.killed){child.kill();await new Promise(r=>child.once('exit',r));}db?.close();fs.rmSync(dir,{recursive:true,force:true});});
 child=fork(path.join(root,'app.js'),[],{cwd:root,stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,DOTENV_CONFIG_PATH:path.join(dir,'absent.env'),DATA_DIR:dir,NEXUS_CONTROL_DIR:dir,NEXUS_WORKSPACE_ID:'main',NODE_ENV:'production',PORT:'0',ADMIN_USERNAME:'owner',ADMIN_PASSWORD:'test-owner-password',APP_SECRET:'node-tags-test-secret'.repeat(4),SESSION_SECRET:'test-session-secret'.repeat(3),SESSION_SECURE:'0',TRUST_PROXY:'0',NEXUS_NODE_ENABLED:'0',PANEL_ACCESS_KEY:''}});
 child.stderr.on('data',b=>logs+=b);child.stdout.on('data',()=>{});
 const port=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error(logs||'startup timeout')),18000);child.on('message',m=>{if(m?.type==='ready'){clearTimeout(timeout);resolve(m.port);}});child.once('exit',()=>{clearTimeout(timeout);reject(Error(logs));});});
 db=new Database(path.join(dir,'app.db'));db.prepare("INSERT INTO nodes(id,name,panel_url,username,password_enc,inbound_id,enabled,sort_order) VALUES(1,'One','http://127.0.0.1:9','','',1,0,8),(2,'Two','http://127.0.0.1:9','','',1,0,4),(3,'Three','http://127.0.0.1:9','','',1,0,6)").run();
 let csrf='';const cookies=new Map();
 async function request(url,body){const headers={};if(cookies.size)headers.Cookie=[...cookies].map(([k,v])=>k+'='+v).join('; ');if(body)headers['Content-Type']='application/x-www-form-urlencoded';const form=new URLSearchParams({_csrf:csrf,_workspace:'main'});if(body)for(const[k,v]of Object.entries(body))for(const value of [].concat(v))form.append(k,value);const r=await fetch('http://127.0.0.1:'+port+url,{method:body?'POST':'GET',headers,body:body?form:undefined,redirect:'manual'});for(const v of r.headers.getSetCookie()){const pair=v.split(';')[0],i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}const text=await r.text();csrf=text.match(/name="csrf-token" content="([^"]+)"/)?.[1]||csrf;return{status:r.status,text,location:r.headers.get('location')};}
 await request('/login');assert.equal((await request('/login',{username:'owner',password:'test-owner-password'})).status,302);
 let page=await request('/nodes');assert.equal(page.status,200,logs);assert.match(page.text,/Управление тегами/);
 assert.match(page.text,/nodes-page-toolbar/);assert.match(page.text,/nodes-compact\.css/);
 assert.ok(page.text.indexOf('id="nodeSearchInput"')<page.text.indexOf('data-tab-panel="list"'),'search belongs beside navigation above the list');
 assert.doesNotMatch(page.text,/Активность проверяет API панели/);
 assert.match((await request('/node-tags',{name:'WCLOUD',color:'#22aacc'})).location,/message=/);const tag=db.prepare('SELECT * FROM node_tags').get();assert.equal(tag.name,'WCLOUD');
 assert.match((await request('/nodes/tags',{node_tag_id:String(tag.id),node_ids:['1','2']})).location,/message=/);assert.equal(db.prepare('SELECT COUNT(*) n FROM nodes WHERE node_tag_id=?').get(tag.id).n,2);
 page=await request('/nodes');assert.equal(page.status,200);assert.match(page.text,/data-node-tag="1"/);assert.match(page.text,/WCLOUD/);if(process.env.NEXUS_TAG_UI_OUT)fs.writeFileSync(process.env.NEXUS_TAG_UI_OUT,page.text);
 assert.match((await request('/node-tags/'+tag.id+'/edit',{name:'Турция',color:'#112233'})).location,/message=/);assert.equal(db.prepare('SELECT name FROM node_tags').get().name,'Турция');
 assert.match((await request('/nodes/tags',{node_tag_id:String(tag.id),node_ids:['1','999']})).location,/error=/);
 assert.match((await request('/node-tags/'+tag.id+'/delete',{})).location,/message=/);assert.equal(db.prepare('SELECT COUNT(*) n FROM node_tags').get().n,0);assert.deepEqual(db.prepare('SELECT id,enabled,sort_order,node_tag_id FROM nodes ORDER BY id').all(),[{id:1,enabled:0,sort_order:8,node_tag_id:null},{id:2,enabled:0,sort_order:4,node_tag_id:null},{id:3,enabled:0,sort_order:6,node_tag_id:null}]);
});
