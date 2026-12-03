// A small executable environment: event deliveries, state revisions and independent entries.
// The observable task includes a data contract, identifiers and amounts; only the grader sees the total.
import { createHash } from 'node:crypto'
import { rankPractice } from '../lib/engine/practice.js'

const modes = ['event', 'revision', 'entry']
const actions = ['sum', 'per-id', 'latest']
export const policyFile = 'procedures/ledger.json'
export const initial = ['sum', 'sum', 'sum']
export const hypotheses = actions.flatMap(a => actions.flatMap(b => actions.map(c => [a, b, c])))

function random(seed, label) {
  return createHash('sha256').update(seed + '/' + label).digest().readUInt32LE(0)
}

export function buildCase(split, index, mode) {
  const seed = split + '/' + index + '/' + mode
  const prefix = createHash('sha256').update(seed).digest('hex').slice(0, 7)
  const value = n => 1 + random(seed, n) % 91
  const rows = []
  let expected = 0
  const count = 2 + random(seed, 'count') % 5
  for (let n = 0; n < count; n++) {
    const key = prefix + n
    const first = value('a' + n), revision = first + value('b' + n)
    const amount = mode === 'event' ? first : revision
    rows.push({ key, version: 1, amount: first }, { key, version: 2, amount })
    expected += mode === 'entry' ? first + amount : mode === 'revision' ? revision : first
  }
  rows.sort((a, b) => random(seed, a.key + a.version) - random(seed, b.key + b.version))
  return { caseId: seed, mode, rows, expected, group: { event: 'target', revision: 'boundary', entry: 'retention' }[mode] }
}

export function runPolicy(policy, task) {
  const action = policy[modes.indexOf(task.mode)]
  if (action === 'sum') return task.rows.reduce((sum, row) => sum + row.amount, 0)
  const selected = new Map()
  for (const row of task.rows) {
    const previous = selected.get(row.key)
    if (!previous || (action === 'latest' && row.version > previous.version)) selected.set(row.key, row)
  }
  return [...selected.values()].reduce((sum, row) => sum + row.amount, 0)
}

export function readPolicy(memory) {
  if (!(policyFile in memory)) return initial
  const policy = JSON.parse(memory[policyFile])
  if (!Array.isArray(policy) || policy.length !== modes.length || !policy.every(x => actions.includes(x))) {
    throw new Error('Invalid ledger policy')
  }
  return policy
}

export function fixtures(split, perMode) {
  return Array.from({ length: perMode }, (_, i) => modes.map(mode => buildCase(split, i, mode))).flat()
}

export function score(policy, tasks) {
  return tasks.map(t => runPolicy(policy, t) === t.expected)
}

// Pick the observation with the greatest expected elimination of competing procedures.
// Selection has no access to the answer; distinct hypotheses can predict identical totals.
export function selectPractice(candidates, pool) {
  const [best] = rankPractice(pool.map(task => ({
    id: task.caseId, cost: 1, predictions: candidates.map(p => runPolicy(p, task)),
  })))
  return { task: pool.find(task => task.caseId === best.id), utility: best.utility / candidates.length }
}

export function observations(input) {
  const tasks = fixtures('development', 5)
  const parent = score(readPolicy(input.parent), tasks), candidate = score(readPolicy(input.candidate), tasks)
  return tasks.map((task, i) => ({ caseId: task.caseId, group: task.group, parent: parent[i], candidate: candidate[i] }))
}
