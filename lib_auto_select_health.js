// Some client engines do not exclude observed-dead members from roundRobin.
// Avoid startup roundRobin entirely. All tiers must pass
// observatory before receiving traffic, including the reserve tier.
function healthPolicy(config, options) {
 const {id,unavailableTag}=options;
 // Reserve membership wins over an accidental primary/preferred assignment.
 const emergencyTags=[...new Set(options.emergencyTags || [])];
 const reserveSet=new Set(emergencyTags);
 const preferredTags=[...new Set(options.preferredTags || [])].filter(tag=>!reserveSet.has(tag));
 const preferredSet=new Set(preferredTags);
 const normalTags=[...new Set(options.normalTags || [])].filter(tag=>!reserveSet.has(tag)&&!preferredSet.has(tag));
 const balancers=[],reentryRules=[];let fallback=unavailableTag,root=null;
 for(const [name,tags] of [['emergency',emergencyTags],['main',normalTags],['preferred',preferredTags]]) {
  if(!tags.length)continue;
  const tag=`auto-${id}-${name}-balancer`;
  balancers.push({tag,selector:[...new Set(tags)],strategy:{type:'leastPing'},fallbackTag:fallback});
  root=tag;
  const inboundTag=`auto-${id}-${name}-reentry`,loop=`auto-${id}-${name}-loopback`;
  config.outbounds.push({tag:loop,protocol:'loopback',settings:{inboundTag}});
  reentryRules.push({type:'field',inboundTag:[inboundTag],balancerTag:tag});
  fallback=loop;
 }
 return {balancers,reentryRules,routeBalancerTag:root};
}
module.exports={healthPolicy};
