'use strict';
const https=require('node:https');
const {Resolver}=require('node:dns').promises;
const ipaddr=require('ipaddr.js');
const google='https://dns.google/dns-query';
const tag='nexus-dns-list';
const names=['youtube.com','whatsapp.com','example.org'];
function protect(config,mode) {
  if(!['strict','google'].includes(mode))return;
  const dns=config.dns, list=dns?.servers?.filter(s=>s?.tag===tag);
  if(!list?.length)return;
  const addresses=[...new Set(list.map(s=>s.address).filter(a=>/^https:\/\//i.test(a)))];
  if(!addresses.length)addresses.push(google);
  if(mode==='google')addresses.splice(0,addresses.length,google,...addresses.filter(a=>a!==google));
  const servers=addresses.map((address,i)=>({address,tag,domains:list[0].domains,skipFallback:true,
    ...(i===addresses.length-1?{finalQuery:true}:{timeoutMs:2000})}));
  let inserted=false;
  dns.servers=dns.servers.flatMap(s=>{
    if(s?.tag!==tag)return [s];
    if(inserted)return [];
    inserted=true;return servers;
  });
  dns.disableFallbackIfMatch=true;
  dns.enableParallelQuery=false;
}
function query(name) {
  return Buffer.concat([Buffer.from('000001000001000000000000','hex'),...name.split('.').map(s=>Buffer.from(String.fromCharCode(s.length)+s)),Buffer.from('0000010001','hex')]);
}
function result(buf,name){
  if(buf.length<12 || !(buf[2]&128) || buf.readUInt16BE(4)!==1 ||
    !buf.subarray(12,query(name).length).equals(query(name).subarray(12)))return 'INVALID';
  const code=buf[3]&15;
  if(code)return ({2:'SERVFAIL',3:'NXDOMAIN',5:'REFUSED'})[code]||'DNS '+code;
  return buf.readUInt16BE(6)>0?'OK':'NODATA';
}
function doh(url,ip,name) {
  return new Promise((resolve,reject)=>{
    const dest=new URL(url);
    if(dest.protocol!=='https:'||dest.port||dest.username||dest.password||
       require('node:net').isIP(ip)!==4 || ipaddr.parse(ip).range()!=='unicast')return reject(Error('invalid'));
    const req=https.request({hostname:ip,servername:dest.hostname,port:443,path:dest.pathname+dest.search,
      rejectUnauthorized:true,agent:false,method:'POST',signal:AbortSignal.timeout(4500),
      headers:{host:dest.hostname,'Content-Type':'application/dns-message',Accept:'application/dns-message'}},res=>{
      const cert=res.socket.getPeerCertificate();
      const until=Date.parse(cert.valid_to);
      let bytes=0;const chunks=[];
      res.on('error',reject);
      res.on('data',b=>{bytes+=b.length;if(bytes>65536)res.destroy(Error('size'));else chunks.push(b);});
      res.on('end',()=>resolve({until,status:res.statusCode===200?result(Buffer.concat(chunks),name):'HTTP '+res.statusCode}));
    });
    req.on('error',reject);req.end(query(name));
  });
}
async function check(personal,udp=false){
  const targets=[['Google DoH',google,'8.8.8.8']];
  if(personal?.dohUrl)targets.unshift(['Свой DoH',personal.dohUrl,personal.address]);
  if(udp)targets.push(['Google DNS · порт 53']);
  const rows=await Promise.all(targets.flatMap(([label,url,ip])=>names.map(async name=>{
    const start=Date.now(); let data;
    try{
      if(url)data=await doh(url,ip,name);
      else {
        const r=new Resolver({timeout:2500,tries:1});r.setServers(['8.8.8.8']);
        await r.resolve4(name);data={status:'OK'};
      }
    }catch(e){
      data={status:({ENOTFOUND:'NXDOMAIN',ESERVFAIL:'SERVFAIL',ABORT_ERR:'TIMEOUT',ETIMEOUT:'TIMEOUT'})[e.code]||e.code||'ERROR'};
    }
    return {label,name,...data,ms:Date.now()-start};
  })));
  const mismatch=names.filter(name=>{
    const s=rows.filter(r=>r.name===name).map(r=>r.status);
    return s.includes('NXDOMAIN') && s.includes('OK');
  });
  return {at:Date.now(),rows,mismatch};
}
function install({app,requireAuth,getSetting,setSetting,config,notify}){
  let pending;
  const read=()=>{try{return JSON.parse(getSetting('dns_guard_history','[]'));}catch{return [];}};
  const settings=()=>({mode:getSetting('dns_guard_mode','off'),monitor:getSetting('dns_guard_monitor','0')==='1',
    alerts:getSetting('dns_guard_alerts','0')==='1',telegram:getSetting('telegram_notifications_enabled','0')==='1'});
  async function run(manual=false){
    if(pending)return pending;
    pending=(async()=>{
      const record=await check(config().personalDns,manual);
      const history=read();
      setSetting('dns_guard_history',JSON.stringify([record,...history].slice(0,144)));
      if(!manual){
        const issue=record.rows.filter(r=>r.status!=='OK'||r.until<Date.now()+7*86400000);
        const bad=issue.length>0;
        const count=bad?Number(getSetting('dns_guard_failures','0'))+1:0;
        setSetting('dns_guard_failures',String(count));
        const sent=getSetting('dns_guard_sent','0')==='1';
        if(settings().alerts && settings().telegram && (bad?count>=2&&!sent:sent)){
          const msg=bad?'DNS: '+issue.map(r=>r.label+' '+r.name+' '+(r.status==='OK'?'Сертификат истекает':r.status)).join('\n'):'DNS: проверки снова проходят';
          if((await notify(msg)).ok)setSetting('dns_guard_sent',bad?'1':'0');
        }
      }
      return record;
    })().finally(()=>{pending=null;});
    return pending;
  }
  app.post('/routing/dns-guard',requireAuth,async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    try{
      const {action,mode}=req.body;
      if(action==='save'){
        if(!['off','strict','google'].includes(mode))return res.sendStatus(400);

        setSetting('dns_guard_mode',mode);
        setSetting('dns_guard_monitor',req.body.monitor==='1'?'1':'0');
        setSetting('dns_guard_alerts',req.body.alerts==='1'?'1':'0');
      }
      if(action==='test')await run(true);
      res.json({...settings(),history:read()});
    }catch{res.status(500).json({error:'Не удалось выполнить проверку DNS.'});}
  });
  const tick=()=>{if(settings().monitor)run().catch(()=>console.warn('DNS monitor failed'));};
  setTimeout(tick,30000).unref();
  setInterval(tick,600000).unref();
}
module.exports={protect,check,install,query,result};
