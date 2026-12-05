'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {fork}=require('node:child_process');
const Database=require('better-sqlite3');
const http=require('node:http'),{encrypt}=require('../lib_crypto');
test('extensions record the last issued period and repeated subscription fetches do not renew access',{timeout:45000},async t=>{
 const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-deadlines-'));let db,child,logs='';
 const users=new Map(),writes=[];
 const remote=http.createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;
  const body=raw?((req.headers['content-type']||'').includes('json')?JSON.parse(raw):Object.fromEntries(new URLSearchParams(raw))):{};
  const inbound={id:1,port:443,enable:true,protocol:'vless',settings:JSON.stringify({decryption:'none',clients:[...users.values()]}),streamSettings:JSON.stringify({network:'grpc',security:'tls',tlsSettings:{serverName:'test.example'},grpcSettings:{serviceName:'grpc'}}),clientStats:[]};
  const ok=obj=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({success:true,obj}));
  if(req.url==='/login'){res.setHeader('set-cookie','session=test; Path=/');return ok({});}
  if(req.url==='/panel/api/server/status')return ok({version:'2.5.8'});
  if(req.url==='/panel/api/inbounds/list')return ok([inbound]);
  if(req.url.startsWith('/panel/api/inbounds/get/'))return ok(inbound);
  if(req.url==='/panel/api/inbounds/addClient'||req.url.startsWith('/panel/api/inbounds/updateClient/')){const c=JSON.parse(body.settings).clients[0];users.set(c.email,c);writes.push(c);return ok({});}
  res.writeHead(404).end(JSON.stringify({success:false,msg:'record not found'}));
 });
 await new Promise(r=>remote.listen(0,'127.0.0.1',r));
 t.after(async()=>{if(child&&!child.killed){child.kill();await new Promise(r=>child.once('exit',r));}db?.close();await new Promise(r=>remote.close(r));fs.rmSync(dir,{recursive:true,force:true});});
 child=fork(path.join(root,'app.js'),[],{cwd:root,stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,DOTENV_CONFIG_PATH:path.join(dir,'absent.env'),DATA_DIR:dir,NEXUS_CONTROL_DIR:dir,NEXUS_WORKSPACE_ID:'main',NODE_ENV:'production',PORT:'0',ADMIN_USERNAME:'owner',ADMIN_PASSWORD:'test-owner-password',APP_SECRET:'node-tags-test-secret'.repeat(4),SESSION_SECRET:'test-session-secret'.repeat(3),SESSION_SECURE:'0',TRUST_PROXY:'0',NEXUS_NODE_ENABLED:'0',PANEL_ACCESS_KEY:''}});
 child.stderr.on('data',b=>logs+=b);child.stdout.on('data',()=>{});
 const port=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error(logs||'startup timeout')),18000);child.on('message',m=>{if(m?.type==='ready'){clearTimeout(timeout);resolve(m.port);}});child.once('exit',()=>{clearTimeout(timeout);reject(Error(logs));});});
 db=new Database(path.join(dir,'app.db'));db.prepare("INSERT INTO nodes(id,name,panel_url,username,password_enc,inbound_id,enabled,sort_order) VALUES(1,'One','http://127.0.0.1:9','','',1,0,8),(2,'Two','http://127.0.0.1:9','','',1,0,4),(3,'Three','http://127.0.0.1:9','','',1,0,6)").run();
 let csrf='';const cookies=new Map();
 async function request(url,body){const headers={};if(cookies.size)headers.Cookie=[...cookies].map(([k,v])=>k+'='+v).join('; ');if(body)headers['Content-Type']='application/x-www-form-urlencoded';const form=new URLSearchParams({_csrf:csrf,_workspace:'main'});if(body)for(const[k,v]of Object.entries(body))for(const value of [].concat(v))form.append(k,value);const r=await fetch('http://127.0.0.1:'+port+url,{method:body?'POST':'GET',headers,body:body?form:undefined,redirect:'manual'});for(const v of r.headers.getSetCookie()){const pair=v.split(';')[0],i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}const text=await r.text();csrf=text.match(/name="csrf-token" content="([^"]+)"/)?.[1]||csrf;return{status:r.status,text,location:r.headers.get('location')};}
 await request('/login');assert.equal((await request('/login',{username:'owner',password:'test-owner-password'})).status,302);
 db.prepare("INSERT INTO clients(id,login,display_name,uuid,sub_slug,duration_days,expiry_time,enabled) VALUES(900,'term-test','Term','4cfe3995-53b5-435b-a9a8-d3751ba7ff21','term-test-sub',3,?,1)").run(Date.now()+2*86400000);
 await request('/clients');
 for(const days of [30,90,180,365]){
  const r=await request('/clients/900/extend',{days:String(days),back:'/clients'});
  assert.equal(r.status,302,r.text);
  assert.match(r.location,/message=/);
  const c=db.prepare('SELECT * FROM clients WHERE id=900').get();
  assert.equal(c.issued_duration_days,days);
  const expiry=c.expiry_time;
  assert.equal((expiry+10800000)%86400000,0,'ordinary extension ends at 00:00 Moscow');
  for(let n=0;n<3;n++)await request('/json/term-test-sub');
  assert.equal(db.prepare('SELECT expiry_time FROM clients WHERE id=900').get().expiry_time,expiry);
 }
 assert.equal(db.prepare('SELECT COUNT(*) n FROM client_term_grants WHERE client_id=900').get().n,4);
 const page=await request('/clients');assert.equal(page.status,200);
 assert.match(page.text,/\/365/);

 // Real create/edit handlers: the minute field overrides days and delayed start.
 const started=Date.now();
 db.prepare("UPDATE nodes SET panel_url=?, password_enc=?, api_auth_mode='password' WHERE id=1").run('http://127.0.0.1:'+remote.address().port,encrypt('password','node-tags-test-secret'.repeat(4)));
 const created=await request('/clients',{login:'minute-test',duration_days:'30',duration_minutes:'5',start_on_activation:'1',device_limit:'2',node_ids:['1']});
 assert.equal(created.status,302,created.text);
 const minute=db.prepare("SELECT * FROM clients WHERE login='minute-test'").get();
 assert.ok(minute,created.location);
 assert.equal(minute.deadline_mode,'minute');assert.equal(minute.issued_duration_minutes,5);
 assert.equal(minute.duration_days,0);assert.equal(minute.start_on_activation,0);
 assert.ok(minute.expiry_time>=started+300000&&minute.expiry_time<=Date.now()+300000);
 assert.equal(users.get('minute-test').expiryTime,minute.expiry_time,'provider receives exact minute deadline');
 for(let n=0;n<3;n++)await request('/json/'+minute.sub_slug);
 assert.equal(db.prepare('SELECT expiry_time FROM clients WHERE id=?').get(minute.id).expiry_time,minute.expiry_time);
 const minutePage=await request('/clients');assert.equal(minutePage.status,200);assert.match(minutePage.text,/5\/5 мин\./);
 assert.match(minutePage.text,/name="duration_minutes"/);
 const editStart=Date.now();
 await request('/clients/'+minute.id+'/edit',{duration_minutes:'10',duration_days:'',comment:'test'});
 const edited=db.prepare('SELECT * FROM clients WHERE id=?').get(minute.id);
 assert.equal(edited.issued_duration_minutes,10);assert.ok(edited.expiry_time>=editStart+600000&&edited.expiry_time<=Date.now()+600000);
 await request('/clients/'+minute.id+'/edit',{duration_days:'',comment:'metadata only'});
 assert.equal(db.prepare('SELECT expiry_time FROM clients WHERE id=?').get(minute.id).expiry_time,edited.expiry_time,'unrelated edit preserves minute deadline');
 const invalid=await request('/clients/'+minute.id+'/edit',{duration_minutes:'1.5'});
 assert.equal(db.prepare('SELECT expiry_time FROM clients WHERE id=?').get(minute.id).expiry_time,edited.expiry_time,invalid.location);
 await request('/clients/'+minute.id+'/edit',{duration_days:'30'});
 const normal=db.prepare('SELECT * FROM clients WHERE id=?').get(minute.id);
 assert.equal(normal.deadline_mode,'day');assert.equal(normal.issued_duration_minutes,0);assert.equal((normal.expiry_time+10800000)%86400000,0);

});
