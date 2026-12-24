'use strict';
const {Worker, isMainThread, workerData, parentPort} = require('node:worker_threads');
const {isIP} = require('node:net');
const {domainToASCII} = require('node:url');
const ipaddr = require('ipaddr.js');

// Only the fixed, public GeoData sources are fetched. Never send the query to a resolver.
const cache = new Map();
async function database(url) {
  if (!url) return null;
  let item = cache.get(url);
  if (!item || Date.now() > item.until) {
    const data = (async () => {
      const r = await fetch(url,{signal:AbortSignal.timeout(12000)});
      if (!r.ok) throw Error();
      const chunks = [];
      let size = 0;
      for await (const chunk of r.body) {
        size += chunk.length;
        if (size > 64*1024*1024) throw Error();
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    })().catch(()=>{ cache.delete(url); return null; });
    item = {until: Date.now()+6*3600000, data};
    cache.set(url,item);
  }
  return item.data;
}

// GeoSiteList and GeoIPList use length-delimited protobuf messages.
function fields(buf, visit) {
  let i = 0;
  function num() {
    let n=0;
    for(let shift=0;shift<35 && i<buf.length;shift+=7) {
      const b=buf[i++]; n+=(b&127)*2**shift;
      if(b<128) return n;
    }
    throw Error('Invalid GeoData');
  }
  while(i<buf.length) {
    const key=num(), wire=key&7;
    let value;
    if(wire===0) value=num();
    else if(wire===2) {
      const length=num();
      if(i+length>buf.length) throw Error('Invalid GeoData length');
      value=buf.subarray(i,i+length); i+=length;
    } else throw Error('Unsupported GeoData');
    if(visit(key>>3,value)) return;
  }
}
function domainHit(type,pattern,name) {
  if(type===1) return new RegExp(pattern,'i').test(name);
  pattern=pattern.toLowerCase();
  if(type===2) return name===pattern || name.endsWith('.'+pattern);
  return type===3 ? name===pattern : name.includes(pattern);
}
function geoHits(bytes,wanted,name,ip) {
  const result=new Map();
  if (!bytes) return result;
  fields(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength),(k,group)=>{
    if(k!==1) return;
    let tag,hit=false,reverse=false;
    fields(group,(id,entry)=>{
      if(id===1) {tag=entry.toString().toLowerCase();return !wanted.has(tag);}
      if(id===3 && ip) reverse=Boolean(entry);
      if(id!==2 || hit) return;
      let a,b;
      fields(entry,(field,val)=>{if(field===1)a=val;if(field===2)b=val;});
      if(ip) {
        if(a && a.length===ip.toByteArray().length) hit=ip.match(ipaddr.fromByteArray([...a]),b||0);
      } else if(b) hit=domainHit(a||0,b.toString(),name);
      return hit && !ip;
    });
    if(wanted.has(tag)) result.set(tag,reverse?!hit:hit);
  });
  return result;
}
function evaluate({rows,name,address,siteBytes,ipBytes}) {
  const ip=address?ipaddr.parse(address):null;
  const tags=rows.flatMap(row=>row.rules.flatMap(r=>[...r.domain||[],...r.ip||[]]));
  const wanted=p=>new Set(tags.filter(t=>t.startsWith(p)).map(t=>t.slice(p.length)));
  const sites=name?geoHits(siteBytes,wanted('geosite:'),name,null):new Map();
  const ips=ip?geoHits(ipBytes,wanted('geoip:'),'',ip):new Map();
  return rows.map(({label,rules,note})=>{
    const uncertain=new Set();
    for(const rule of rules) {
      if(rule.inboundTag) continue;
      const matches=[];
      for(const token of (name?rule.domain||[]:[])) {
        const pos=token.indexOf(':'), type=pos<0?'keyword':token.slice(0,pos), value=token.slice(pos+1);
        if(type==='geosite') {
          if(!sites.has(value)) uncertain.add(token);
          else if(sites.get(value)) matches.push(token);
        } else if(['domain','full','regexp','keyword'].includes(type)) {
          if(domainHit({domain:2,full:3,regexp:1,keyword:0}[type],value,name)) matches.push(token);
        } else uncertain.add(token);
      }
      if(rule.ip && !ip) uncertain.add('IP не указан');
      for(const token of (ip?rule.ip||[]:[])) {
        if(token.startsWith('geoip:')) {
          if(!ips.has(token.slice(6))) uncertain.add(token);
          else if(ips.get(token.slice(6))) matches.push(token);
        } else {
          try {
            const [net,n]=token.includes('/')?ipaddr.parseCIDR(token):[ipaddr.parse(token),ip.toByteArray().length*8];
            if(net.kind()===ip.kind() && ip.match(net,n)) matches.push(token);
          } catch { uncertain.add(token); }
        }
      }
      if(matches.length || rule.network==='tcp,udp') return {label,note,
        path:({proxy:'VPN',direct:'Напрямую',block:'Блокировка'})[rule.outboundTag]||'Не определено',
        reason:matches.join(', ')||'По умолчанию',unknown:[...uncertain].slice(0,4)};
    }
    return {label,note,path:'Нет совпадения',unknown:[...uncertain].slice(0,4)};
  });
}
let busy=false;
async function preview(rows,query,extra,siteUrl,ipUrl) {
  if(busy) throw Error('busy');
  const raw=String(query||'').trim().toLowerCase().replace(/\.$/,'');
  const address=isIP(raw)?raw:String(extra||'').trim();
  const name=isIP(raw)?'':domainToASCII(raw);
  if(!raw || raw.length>253 || /[\/\\?#:@\s%]/.test(raw) && !isIP(raw) ||
    (!isIP(raw) && !/^[a-z0-9.-]+$/.test(name)) || (address && !isIP(address))) throw Error('invalid');
  busy=true;
  try {
    const [siteBytes,ipBytes]=await Promise.all([name?database(siteUrl):null,address?database(ipUrl):null]);
    return await new Promise((resolve,reject)=>{
      const w=new Worker(__filename,{workerData:{rows,name,address,siteBytes,ipBytes}});
      const timer=setTimeout(()=>{w.terminate();reject(Error('timeout'));},5000);
      w.once('message',resolve);w.once('error',reject);
      w.once('exit',()=>{clearTimeout(timer);reject(Error('exit'));});
    });
  } finally {busy=false;}
}
if(!isMainThread && workerData?.rows) parentPort.postMessage(evaluate(workerData));
module.exports={preview,evaluate};
