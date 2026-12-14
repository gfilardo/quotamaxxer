import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../src/core.ts'
import { rank, parseQuota, type Reading, type Event } from '../src/quota.ts'

function reading(left: number, hours: number): Reading {
  return { source: 'test', at: Date.now(), windows: [{ label: 'quota', left, reset: Date.now() + hours * 3600000 }] }
}
test('adaptive routing prioritizes expiring capacity over largest raw allowance', () => {
  const score = (left: number, hours: number) => rank(defaults, 'a', 'discovery', reading(left, hours), [])!.score
  assert(score(45, 2) > score(80, 144))
  assert(score(45, 2) > score(65, 8))
  assert(score(80, 5) > score(45, 5))
})
test('both usage windows, spending controls and reserve apply even to preferred providers', () => {
  const quota = parseQuota('codex', { rateLimits: { primary: { usedPercent: 1 }, secondary: { usedPercent: 80 } } })
  assert.equal(rank(defaults, 'codex', 'complex', quota, []), undefined)
  const blocked = parseQuota('codex', { ordinaryUsageAllowed: false, rateLimits: { primary: { usedPercent: 1 } } })
  assert.equal(rank(defaults, 'codex', 'complex', blocked, []), undefined)
  assert.throws(() => parseQuota('claude', { rate_limits: { five_hour: { used_percentage: -3 } } }))
})
test('past success is specific to the provider, role and model', () => {
  const event: Event = { at: 1, provider: 'a', role: 'complex', model: 'default', outcome: 'failed', ms: 200, why: '' }
  const score = (p: string) => rank(defaults, p, 'complex', undefined, [event])!.score
  assert(score('b') > score('a'))
})
