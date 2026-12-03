import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MemoryStore } from '../lib/memory/store.js'
import { commandTrial, TrialRefused } from '../lib/memory/trial.js'
import { buildCase, fixtures, hypotheses, initial, policyFile, runPolicy, score, selectPractice } from './ledger.mjs'

const grader = fileURLToPath(new URL('./ledger-grader.mjs', import.meta.url))
const heldout = fixtures('frozen-transfer', 20)
const arms = {}
const runs = fileURLToPath(new URL('../.dsh-rsi/transfer/', import.meta.url))
await mkdir(runs, { recursive: true })
const base = await mkdtemp(join(runs, 'run-'))
for (const arm of ['none', 'passive', 'fixed', 'fixed-balanced', 'active-ungated', 'active-gated']) {
  const store = new MemoryStore(join(base, arm), { maxFiles: 8, maxFileBytes: 2048, maxTotalBytes: 8192 }, {
    keepHistory: false,
    developmentTrial: arm === 'active-gated' || arm.startsWith('fixed') ? commandTrial([process.execPath, grader], 5000) : undefined,
  })
  await store.init()
  const steps = []
  let possible = [...hypotheses]
  const pool = fixtures('practice', 4)
  for (let i = 0; arm !== 'none' && i < 3; i++) {
    const choice = arm.startsWith('active') ? selectPractice(possible, pool) :
      { task: buildCase('practice', i, (arm === 'fixed-balanced' ? ['event','revision','entry'] : ['event', 'event', 'entry'])[i]), utility: null }
    const { task, utility } = choice
    const seen = pool.findIndex(t => t.caseId === task.caseId)
    if (seen >= 0) pool.splice(seen, 1)
    possible = possible.filter(policy => runPolicy(policy, task) === task.expected)
    const previous = await store.inventory()
    const old = previous.length ? JSON.parse((await store.read(policyFile)).text) : initial
    // The passive arm applies the latest successful procedure to all contracts.
    const proposed = arm === 'passive' ? Array(3).fill(possible[0][['event', 'revision', 'entry'].indexOf(task.mode)]) :
      [...possible].sort((a, b) => difference(a, old) - difference(b, old))[0]
    const draft = await store.openDraft('practice-' + i)
    await store.writeDraft(draft, policyFile, JSON.stringify(proposed))
    let outcome
    try {
      const record = await store.commit(draft, { kind: 'practice', outcome: 'PASS' })
      outcome = record.trial ?? 'committed'
    } catch (error) {
      if (!(error instanceof TrialRefused)) throw error
      outcome = error.report.decision
      await store.discardDraft(draft.episode)
    }
    const installed = (await store.inventory()).length ? JSON.parse((await store.read(policyFile)).text) : initial
    steps.push({ task: task.caseId, utility, hypothesesLeft: possible.length, proposed, installed, outcome })
  }
  const hash = await store.freeze()
  const policy = (await store.inventory()).length ? JSON.parse((await store.read(policyFile)).text) : initial
  const correct = score(policy, heldout)
  await store.assertFrozenIntact()
  arms[arm] = { steps, hash, offlineLearningCurve: steps.map(s => score(s.installed, heldout).filter(Boolean).length),
    correct: correct.filter(Boolean).length, total: correct.length,
    gains: correct.filter((v, i) => v && runPolicy(initial, heldout[i]) !== heldout[i].expected).length,
    regressions: correct.filter((v, i) => !v && runPolicy(initial, heldout[i]) === heldout[i].expected).length }
}
function difference(a, b) { return a.filter((value, i) => value !== b[i]).length }
const result = { protocol: 1, environment: 'synthetic ledger; finite hypothesis learner; no LLM',
  scope: 'new identifiers, values and row order within three known contracts', arms }
const output = JSON.stringify(result, null, 2) + '\n'
if (process.argv[2]) await writeFile(process.argv[2], output, { flag: 'wx' })
else process.stdout.write(output)
