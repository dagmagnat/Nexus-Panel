'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
const code=source.slice(source.indexOf('function autoSelectRuleForBalancer('),source.indexOf('function buildAutoSelectJsonConfigs('));
test('auto profile uses reserve DNS/routes for every client while keeping primary and LTE tiers separate',()=>{
 for(const clientId of [1,42]){
  const calls=[];
  const ctx={require:()=>require('../lib_auto_select_health'), getRoutingConfig:()=>({enabled:true,mode:'only',ruleGroups:[]}),AUTO_SELECT_DEFAULT_PROBE_URL:'https://example.com/',buildHappJsonConfig:(client,lines,title,enabled,options)=>{
   calls.push(options);const reserve=options.nodeId===64&&lines.length===1;
   return {dns:{tag:'dns_out',servers:[{address:'5.230.173.140',tag:reserve?'nexus-dns-proxy':'dns_out'}]},outbounds:lines.map((_,i)=>({tag:i?'proxy-'+i:'proxy',protocol:'vless'})).concat([{tag:'direct',protocol:'freedom'},{tag:'block',protocol:'blackhole'}]),routing:{rules:[{type:'field',inboundTag:[reserve?'nexus-dns-proxy':'dns_out'],outboundTag:reserve?'proxy':'direct'},{type:'field',network:'tcp,udp',outboundTag:'proxy'}]}};
  }};
  vm.createContext(ctx);vm.runInContext(code,ctx);
  const result=ctx.buildAutoSelectJsonConfig({id:1,nodeIds:[88,64],normalNodeIds:[88],emergencyNodeIds:[64],probeIntervalSeconds:3,title:'Auto'},{id:clientId},[{nodeId:88,line:'vless://primary'},{nodeId:64,line:'vless://reserve'}],'VPN');
  assert.equal(result.dns.servers[0].tag,'nexus-dns-proxy');
  assert(result.routing.rules.some(r=>r.inboundTag?.includes('nexus-dns-proxy')&&r.balancerTag==='auto-1-main-balancer'));
  assert.equal(result.routing.balancers.find(b=>b.tag==='auto-1-main-balancer').selector.join(','),'auto-1-node-1');
  assert.equal(result.routing.balancers.find(b=>b.tag==='auto-1-emergency-balancer').selector.join(','),'auto-1-node-2');
  assert.equal(result.autoSelect.fastStart,false);
 }
});

