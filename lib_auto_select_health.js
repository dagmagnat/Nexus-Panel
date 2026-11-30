"use strict";
// Least-ping chooses among observed healthy nodes. During the initial probe,
// a health-aware round-robin stage can try an unobserved node in the SAME tier.
// Once probes mark every node dead, that stage falls through to the next tier.
function healthPolicy(config, { id, preferredTags = [], normalTags = [], emergencyTags = [], unavailableTag }) {
  const balancers = [], reentryRules = [];
  function reentry(name, balancerTag) {
    const inboundTag = `auto-${id}-${name}-reentry`, tag = `auto-${id}-${name}-loopback`;
    config.outbounds.push({ tag, protocol: 'loopback', settings: { inboundTag } });
    reentryRules.push({ type: 'field', inboundTag: [inboundTag], balancerTag });
    return tag;
  }
  function tier(name, tags, fallback) {
    if (!tags.length) return null;
    const selector = [...new Set(tags)];
    const startupTag = `auto-${id}-${name}-startup-balancer`;
    balancers.push({ tag: startupTag, selector, strategy: { type: 'roundRobin' }, fallbackTag: fallback });
    const startupLoop = reentry(`${name}-startup`, startupTag);
    const tag = `auto-${id}-${name}-balancer`;
    balancers.push({ tag, selector, strategy: { type: 'leastPing' }, fallbackTag: startupLoop });
    return tag;
  }
  let fallback = unavailableTag, root = null;
  for (const [name, tags] of [['emergency', emergencyTags], ['main', normalTags], ['preferred', preferredTags]]) {
    const current = tier(name, tags, fallback);
    if (current) { root = current; fallback = reentry(name, current); }
  }
  return { balancers, reentryRules, routeBalancerTag: root };
}
module.exports = { healthPolicy };
