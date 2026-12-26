// Recompute the published scores without a network, model credentials, or a DSH profile.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { matrix, hash } from './cases.mjs'
import { breadth } from './breadth-cases.mjs'
import { fileURLToPath } from 'node:url'

const receipts = JSON.parse(await readFile(new URL('../../evidence/structured-transfer-v1.json', import.meta.url), 'utf8'))
const main = matrix()
const extra = breadth()
const arms = ['A', 'B', 'C', 'D', 'E', 'empty']
const sum = (rows, fn) => rows.filter(fn).length
const digest = /^[0-9a-f]{64}$/
function match(observed, gold) {
  assert(observed === 'interrupted' || digest.test(observed), 'Invalid response digest')
  return observed === hash(gold)
}

function pair(rows, before, after) {
  return {
    n: rows.length, before: sum(rows, r => r[before]), after: sum(rows, r => r[after]),
    rescued: sum(rows, r => !r[before] && r[after]), regressed: sum(rows, r => r[before] && !r[after]),
  }
}

assert.equal(receipts.primary.length, main.length)
assert.equal(receipts.breadth.length, extra.length)
assert.equal(new Set(main.map(t => t.family)).size, 12)
assert.equal(new Set(extra.map(t => t.learn.family)).size, 60)
const scores = main.map(({id, family, train, transfer}, i) => {
  const row = receipts.primary[i]
  assert.equal(row.id, id)
  assert.equal(row.family, family)
  assert.equal(row.request, hash(transfer.request))
  assert.notEqual(train.request, transfer.request)
  const published = row.outcome === 'published'
  const triggered = published || row.outcome === 'refused'
  const first = match(row.first, train.gold)
  assert.equal(published, row.reference !== undefined)
  const results = Object.fromEntries(arms.map(arm => [arm, match(row.transfer[arm], transfer.gold)]))
  if (row.outcome === 'refused') {
    // A better result on the original input does not establish a new target gain.
    assert(row.replay.some(([group]) => group === 'target'))
    assert(!row.replay.some(([group, a, b]) => group === 'target' && !a && b))
  }
  return {...results, first, triggered, published, invoked: row.invoked,
    text: published && match(row.reference, transfer.gold)}
})
const extended = extra.map(({learn, test}, i) => {
  const row = receipts.breadth[i]
  assert.equal(row.id, test.id)
  assert.equal(row.family, test.family)
  assert.equal(row.request, hash(test.request))
  assert.notEqual(learn.request, test.request)
  return {empty: match(row.empty, test.gold), E: match(row.E, test.gold)}
})
const released = scores.filter(r => r.published)
assert(released.every(r => r.invoked))
const discovery = {
  errors: sum(scores, r => !r.first), hits: sum(scores, r => !r.first && r.triggered),
  falseTriggers: sum(scores, r => r.first && r.triggered), published: released.length,
}
const groups = Object.fromEntries(arms.map(a => [a, sum(scores, r => r[a])]))
const primary = pair(scores, 'empty', 'E')
const differentRules = pair(extended, 'empty', 'E')
const execution = pair(released, 'text', 'E')
console.log(receipts.model, receipts.studySource)
console.log({discovery, groups, primary, toolOnlyVsFull: pair(scores, 'D', 'E'), execution, differentRules})
assert.deepEqual(discovery, {errors:57, hits:52, falseTriggers:0, published:50})
assert.deepEqual(groups, {A:4, B:10, C:2, D:49, E:50, empty:3})
assert.deepEqual(primary, {n:60, before:3, after:50, rescued:47, regressed:0})
assert.deepEqual(execution, {n:50, before:2, after:50, rescued:48, regressed:0})
assert.deepEqual(differentRules, {n:60, before:11, after:32, rescued:24, regressed:3})

if (process.argv.includes('--crosscheck')) {
  const verify = (file, tasks) => execFileSync(process.env.PYTHON || 'python', [
    '-B', '-X', 'utf8', fileURLToPath(new URL(file, import.meta.url)),
  ], {input: JSON.stringify(tasks), encoding: 'utf8', env: {...process.env, PYTHONOPTIMIZE: ''}}).trim()
  console.log('Python cross-check, primary:', verify('./crosscheck.py', main.flatMap(t => [t.train, t.transfer])))
  console.log('Python cross-check, breadth:', verify('./breadth_oracle.py', extra.flatMap(t => [t.learn, t.test])))
}

if (process.argv.includes('--tool')) {
  const {parseResources, runResourceTool} = await import('../../lib/engine/host-resources.js')
  const {id,tool} = receipts.example
  const {train, transfer} = main.find(t => t.id === id)
  const bundle = parseResources(JSON.stringify({version:1, actorPrompt:'', tools:[tool]}))
  for (const task of [train, transfer]) {
    const input = task.request.split('\n')[2]
    const value = await runResourceTool(bundle, tool.name, input)
    assert.equal(value, task.gold)
    console.log(id, task.split, tool.name, value)
  }
}
