function healthPolicy(config, options) {
 const {id,unavailableTag}=options;
 // Reserve membership wins over an accidental primary/preferred assignment.
 const emergencyTags=[...new Set(options.emergencyTags || [])];
 const reserveSet=new Set(emergencyTags);
 const preferredTags=[...new Set(options.preferredTags || [])].filter(tag=>!reserveSet.has(tag));
 const preferredSet=new Set(preferredTags);
 const normalTags=[...new Set(options.normalTags || [])].filter(tag=>!reserveSet.has(tag)&&!preferredSet.has(tag));
 const balancers=[],reentryRules=[];let fallback=unavailableTag,root=null;
 const limit = options.reserveLatencyMs;
 const useLatencyLimit = Number.isInteger(limit) && limit >= 100 && limit <= 5000 && emergencyTags.length > 0;
 // When the reserve is unavailable, keep a working primary usable even above the limit.
 const primaryTags = [...preferredTags, ...normalTags];
 // A one-member selector only tests health. No RTT ranking between peers.
 // While results are unknown, try a primary through the tunnel, never direct.
 const availability = options.reserveLatencyMs === 0 && primaryTags.length > 0;
 if (availability) fallback=primaryTags[0];
 const ordered=(name,tags)=>tags.map((tag,i)=>[i ? name+'-'+i : name,[tag],{type:'leastPing'}]).reverse();
 // Opt-in trial. Thresholds gate individual candidates, not the UI ping.
 const capped=(name,tags,ms)=>ordered(name,tags).map(([label,one])=>
   [label,one,{type:'leastLoad',settings:{expected:1,maxRTT:ms+'ms'}}]);
 const pilot=availability && options.qualityTrial && emergencyTags.length;
 const tiers = pilot ? [
   ...ordered('last',emergencyTags),
   ['slow-main',primaryTags,{type:'leastPing'}],
   ...capped('quality-lte',emergencyTags.filter(t=>!options.meteredTags.includes(t)),350),
   ...capped('main',primaryTags,550)
 ] : availability ? [
   ...ordered('emergency',emergencyTags),
   ...ordered('main',normalTags),
   ...ordered('preferred',preferredTags)
 ] : [
  ...(useLatencyLimit ? [['slow-primary', primaryTags, { type: 'leastPing' }]] : []),
  ['emergency', emergencyTags, { type: 'leastPing' }],
  ['main', normalTags, useLatencyLimit ? { type: 'leastLoad', settings: { expected: 1, maxRTT: `${limit}ms` } } : { type: 'leastPing' }],
  ['preferred', preferredTags, useLatencyLimit ? { type: 'leastLoad', settings: { expected: 1, maxRTT: `${limit}ms` } } : { type: 'leastPing' }]
 ];
 for(const [name,tags,strategy] of tiers) {
  if(!tags.length)continue;
  const tag=`auto-${id}-${name}-balancer`;
  balancers.push({tag,selector:tags,strategy,fallbackTag:fallback});
  root=tag;
  const inboundTag=`auto-${id}-${name}-reentry`,loop=`auto-${id}-${name}-loopback`;
  config.outbounds.push({tag:loop,protocol:'loopback',settings:{inboundTag}});
  reentryRules.push({type:'field',inboundTag:[inboundTag],balancerTag:tag});
  fallback=loop;
 }
 return {balancers,reentryRules,routeBalancerTag:root};
}

// Explicit client:profile:metered-node tuple. Never infer IDs on other installations.
function trialNodeFor(value, clientId, profile) {
  if (!/^[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(value || '')) return null;
  const [client, id, node] = value.split(':').map(Number);
  if (client !== Number(clientId) || id !== Number(profile.id) || profile.reserveLatencyMs !== 0) return null;
  return profile.emergencyNodeIds?.includes(node) ? node : null;
}
module.exports = { healthPolicy, trialNodeFor };
