'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8');
const code=source.slice(source.indexOf('function autoSelectRuleForBalancer('),source.indexOf('function buildAutoSelectJsonConfigs('));
const groups=[{mode:'node-selective',nodeIds:[88]},{mode:'proxy-except',nodeIds:[64,92]}];
const cfg={enabled:true,mode:'proxy-except',ruleGroups:groups};
const profile={id:1,nodeIds:[88,92,64],normalNodeIds:[88,92],emergencyNodeIds:[64],probeIntervalSeconds:3,reserveLatencyMs:0,title:'Auto'};
const ctx={require:()=>require('../lib_auto_select_health'),getRoutingConfig:()=>cfg,AUTO_SELECT_DEFAULT_PROBE_URL:'https://example.com/',
  buildHappJsonConfig:(client,lines,title,enabled,options)=>({
    dns:{servers:[options.routingGroup===groups[0]?'localhost':'other']},
    outbounds:lines.map((_,i)=>({tag:i?'proxy-'+i:'proxy',protocol:'vless'})).concat([{tag:'direct',protocol:'freedom'},{tag:'block',protocol:'blackhole'}]),
    routing:{rules:[{type:'field',domain:['geosite:youtube'],outboundTag:'proxy'},{type:'field',network:'tcp,udp',outboundTag:options.routingMode==='node-selective'?'direct':'proxy'}]}
  })};
vm.createContext(ctx);vm.runInContext(code,ctx);
test('first primary governs mixed groups, DNS and fallback chain',()=>{
 const result=ctx.buildAutoSelectJsonConfig(profile,{id:42},profile.nodeIds.map(nodeId=>({nodeId,line:'vless://'+nodeId})),'VPN');
 assert.equal(result.dns.servers[0],'localhost');
 assert.equal(result.routing.rules.at(-1).outboundTag,'direct');
 assert.equal(result.routing.rules.at(-2).balancerTag,'auto-1-main-balancer');
 assert.equal(result.routing.balancers.find(b=>b.tag==='auto-1-emergency-balancer').selector.join(','),'auto-1-node-3');
 assert.equal(result.autoSelect.fastStart,true);
});
test('prefer primary regardless of entry order and fall back only when absent',()=>{
 assert.equal(ctx.autoRoutingPolicy(profile,[64,88],cfg).group,groups[0]);
 assert.equal(ctx.autoRoutingPolicy(profile,[64],cfg).group,groups[1]);
 assert.equal(ctx.autoRoutingPolicy(profile,[64,88],{ruleGroups:[groups[1]]}).group,null);
 assert.equal(ctx.autoRoutingPolicy({...profile,preferredNodeId:92},[88,92,64],cfg).group,groups[1]);
});
const {preview}=require('../lib_route_preview');
test('preview respects suffix boundaries, CIDR, and missing GeoData',async()=>{
 const rows=[{rules:[{domain:['domain:example.org'],outboundTag:'proxy'},{ip:['192.0.2.0/24'],outboundTag:'block'},{network:'tcp,udp',outboundTag:'direct'}]}];
 assert.equal((await preview(rows,'a.example.org'))[0].path,'VPN');
 assert.equal((await preview(rows,'notexample.org','192.0.2.7'))[0].path,'Блокировка');
 assert.equal((await preview(rows,'notexample.org','192.0.3.7'))[0].path,'Напрямую');
 rows[0].rules[0].domain=['geosite:test'];
 assert.ok((await preview(rows,'example.org'))[0].unknown.includes('geosite:test'));
 await assert.rejects(preview(rows,'https://example.org'));
});
