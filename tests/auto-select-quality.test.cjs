const test = require('node:test');
const assert = require('node:assert/strict');
const { healthPolicy, trialNodeFor } = require('../lib_auto_select_health');

test('trial requires explicit client, profile, metered reserve and disabled standard threshold', () => {
  const profile = { id: 8, reserveLatencyMs: 0, emergencyNodeIds: [9, 10] };
  assert.equal(trialNodeFor('7:8:10', 7, profile), 10);
  for (const value of [undefined, '', '7:8', '7:9:10', '7:8:11', '7:8:0']) {
    assert.equal(trialNodeFor(value, 7, profile), null);
  }
  assert.equal(trialNodeFor('7:8:10', 6, profile), null);
  assert.equal(trialNodeFor('7:8:10', 7, {...profile, reserveLatencyMs: 500}), null);
});

function choose(delays, qualityTrial = true) {
  const config = { outbounds: [] };
  const policy = healthPolicy(config, {
    id: 8, reserveLatencyMs: 0, normalTags: ['a','b'], emergencyTags: ['r','metered'],
    unavailableTag: 'blocked', qualityTrial, meteredTags: ['metered']
  });
  let tag = policy.routeBalancerTag;
  for (let i = 0; i < policy.balancers.length; i++) {
    const b = policy.balancers.find(row => row.tag === tag);
    const limit = parseInt(b.strategy.settings?.maxRTT, 10) || Infinity;
    const healthy = b.selector.filter(t => delays[t] < limit);
    if (healthy.length) return healthy.sort((x,y) => delays[x] - delays[y])[0];
    const loop = config.outbounds.find(o => o.tag === b.fallbackTag);
    if (!loop) return b.fallbackTag;
    tag = policy.reentryRules.find(r => r.inboundTag.includes(loop.settings.inboundTag)).balancerTag;
  }
  assert.fail('fallback cycle');
}

test('ordered startup and trial thresholds preserve primary priority and guard metered reserve', () => {
  assert.equal(choose({}), 'a');
  assert.equal(choose({a:700,b:100,r:50}, false), 'a');
  assert.equal(choose({a:549,b:100,r:50}), 'a');
  assert.equal(choose({a:550,b:100,r:50}), 'b');
  assert.equal(choose({a:550,r:349}), 'r');
  assert.equal(choose({a:700,r:350,metered:100}), 'a');
  assert.equal(choose({a:700,metered:50}), 'a');
  assert.equal(choose({r:500,metered:50}), 'r');
  assert.equal(choose({metered:50}), 'metered');
});
