const {test}=require('node:test');
const assert=require('node:assert/strict');
const {protect,query,result,install}=require('../lib_dns_guard');
const fixture=()=>({dns:{servers:[{tag:'nexus-dns-always-direct',address:'https+local://example.com'},...['https://example.org/dns-query','https://dns.google/dns-query','8.8.8.8','8.8.4.4'].map(address=>({tag:'nexus-dns-list',domains:['geosite:youtube'],address})),'localhost']}});
test('encrypted list only, no fallback outside list, no change to direct DNS',()=>{
 const x=fixture();protect(x,'strict');
 assert.equal(x.dns.servers.length,4);assert.equal(x.dns.servers[2].finalQuery,true);
 assert.equal(x.dns.servers[1].address,'https://example.org/dns-query');
 assert.equal(x.dns.servers[3],'localhost');assert.equal(x.dns.disableFallbackIfMatch,true);
 assert.deepEqual(x.dns.servers[0],fixture().dns.servers[0]);
 protect(x,'google');assert.equal(x.dns.servers[1].address,'https://dns.google/dns-query');
 assert.equal(x.dns.servers.length,4);
});
test('off mode and unrelated scopes unaffected',()=>{
 const x=fixture();protect(x,'off');assert.deepEqual(x,fixture());
 const y={dns:{servers:['localhost',{tag:'nexus-dns-direct',address:'8.8.4.4'}]}};
 const before=structuredClone(y);protect(y,'google');assert.deepEqual(y,before);
});
test('DNS errors remain distinct',()=>{
 const name='example.org',b=query(name);
 b[2]=129;b[3]=131;assert.equal(result(b,name),'NXDOMAIN');
 b[3]=130;assert.equal(result(b,name),'SERVFAIL');
 b[3]=128;assert.equal(result(b,name),'NODATA');
 assert.equal(result(b,'other.org'),'INVALID');
});
test('saves mode and monitor separately from Telegram consent',async()=>{
 const state=new Map();let handle;
 install({app:{post:(_,auth,h)=>{handle=h;}},getSetting:(k,d)=>state.get(k)??d,setSetting:(k,v)=>state.set(k,v)});
 const data=await handle({body:{action:'save',monitor:'1',mode:'strict'}},{setHeader(){},json:o=>o});
 assert.equal(state.get('dns_guard_monitor'),'1');assert.equal(state.get('dns_guard_alerts'),'0');
 assert.equal(state.get('dns_guard_mode'),'strict');
});test('two failed checks alert once, recovery notifies once without network messages',async t=>{
 const state=new Map([['dns_guard_monitor','1'],['dns_guard_alerts','1'],['telegram_notifications_enabled','1']]);
 const messages=[];let tick,fail=true;
 const https=require('node:https'),{EventEmitter}=require('node:events');
 t.mock.method(global,'setInterval',fn=>{tick=fn;return {unref(){}};});
 t.mock.method(https,'request',(opts,cb)=>{
   const req=new EventEmitter();
   req.end=b=>{
     if(fail)return req.emit('error',Object.assign(Error(),{code:'ETIMEOUT'}));
     const res=new EventEmitter();
     res.socket={getPeerCertificate:()=>({valid_to:'2035-01-01'})};res.statusCode=200;
     cb(res);b[2]=129;b.writeUInt16BE(1,6);res.emit('data',b);res.emit('end');
   };
   return req;
 });
 install({app:{post(){}},getSetting:(k,d)=>state.get(k)??d,setSetting:(k,v)=>state.set(k,v),config:()=>({}),notify:async msg=>{messages.push(msg);return {ok:true};}});
 const run=async()=>{tick();await new Promise(r=>setImmediate(r));};
 await run();assert.equal(messages.length,0);
 await run();await run();assert.equal(messages.length,1);
 fail=false;await run();assert.equal(messages.length,2);
});
