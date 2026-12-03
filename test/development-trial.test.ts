import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MemoryStore } from '../src/memory/store.ts'
import { commandTrial, confirmTrial, pairedDecision, TrialRefused } from '../src/memory/trial.ts'
import { rankPractice } from '../src/engine/practice.ts'

const input = { parent: {}, candidate: {}, parentHash: 'p', candidateHash: 'c' }
const rows = [
  { caseId: 'failure', group: 'target', parent: false, candidate: true },
  { caseId: 'old-success', group: 'retention', parent: true, candidate: true },
  { caseId: 'opposite-condition', group: 'boundary', parent: true, candidate: true },
]
const limits = { maxFiles: 5, maxFileBytes: 4096, maxTotalBytes: 16384 }

describe('paired development evidence', () => {
  it('requires a gain and prevents any measured regression', () => {
    expect(pairedDecision(input, rows).decision).toBe('accept')
    expect(pairedDecision(input, rows.map(row => ({ ...row, candidate: row.parent }))).decision).toBe('inconclusive')
    expect(pairedDecision(input, [rows[0], { ...rows[1], candidate: false }, rows[2]]).decision).toBe('retain')
  })
  it('fails closed on missing groups, duplicate identities and unscored cases', () => {
    for (const invalid of [[], [rows[0], rows[0], rows[2]], rows.map(r => ({ ...r, group: 'target' })),
      rows.map(r => ({ ...r, parent: null }))]) expect(() => pairedDecision(input, invalid)).toThrow()
  })
  it('calls confirmation only for a screened gain and checks family disjointness', async () => {
    const first = async () => pairedDecision(input, rows.map(r => ({ ...r, family: r.caseId })))
    const second = async () => pairedDecision(input, rows.map(r => ({ ...r, caseId: r.caseId + '2', family: r.caseId })))
    await expect(confirmTrial(first, second)(input)).rejects.toThrow(/overlap/)
    const tie = async () => pairedDecision(input, rows.map(r => ({ ...r, candidate: r.parent })))
    expect((await confirmTrial(tie, async () => { throw new Error('unnecessary confirmation') })(input)).decision).toBe('inconclusive')
    const regressed = async () => pairedDecision(input, rows.map(r => ({ ...r, caseId: 'new/'+r.caseId, candidate: false })))
    expect((await confirmTrial(first, regressed)(input)).confirmation?.decision).toBe('retain')
  })
  it('requires a previously correct retention case', () => {
    expect(pairedDecision(input, rows.map(r => ({ ...r, parent: false }))).decision).toBe('inconclusive')
  })
  it('uses development milestones to diagnose stalled practice without granting credit or disclosing case identifiers', () => {
    const panel = rows.map(r => ({ ...r, candidate: r.parent, milestones: [
      { stage: 'input', parent: false, candidate: true }, { stage: 'action', parent: false, candidate: false },
    ] }))
    const report = pairedDecision(input, panel)
    expect(report.decision).toBe('inconclusive')
    const diagnostic = new TrialRefused(report).message
    expect(diagnostic).toContain('input: 3 improved')
    expect(diagnostic).toContain('action: 0 improved, 0 regressed, 3 failed under both')
    expect(diagnostic).not.toContain('opposite-condition')
    expect(new TrialRefused({ ...report, confirmation: report }).message).not.toContain('action:')
    expect(() => pairedDecision(input, panel.map(r => ({ ...r, milestones: [r.milestones[0],r.milestones[0]] })))).toThrow()
  })
  it('installs the measured bytes and serializes a concurrent freeze with promotion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dshrsi-fence-'))
    let started!: () => void
    let finished!: () => void
    const start = new Promise<void>(resolve => { started = resolve })
    const finish = new Promise<void>(resolve => { finished = resolve })
    const store = new MemoryStore(root, limits, { keepHistory: false, developmentTrial: async snapshot => {
      started()
      await finish
      return pairedDecision(snapshot, rows)
    } })
    await store.init()
    const draft = await store.openDraft('fence')
    await store.writeDraft(draft, 'lesson.md', 'measured')
    const commit = store.commit(draft, { kind: 'task', outcome: 'PASS' })
    await start
    const frozen = store.freeze()
    await writeFile(join(draft.dir, 'lesson.md'), 'unmeasured bytes')
    finished()
    expect(await frozen).toBe((await commit).treeAfter)
    expect((await store.read('lesson.md')).text).toBe('measured')
    await store.assertFrozenIntact()
  })
  it('ranks more informative affordable probes ahead of predictable or costly ones', () => {
    const ranked = rankPractice([{ id: 'costly', cost: 100, predictions: [1,2,3,4] },
      { id: 'balanced', cost: 1, predictions: [1,1,2,2] }, { id: 'easy', cost: 1, predictions:[3,3,3,3] }])
    expect(ranked.map(x => x.id)).toEqual(['balanced','costly','easy'])
    expect(ranked[0]!.eliminated).toBe(2)
    expect(() => rankPractice([{ id:'a', cost:1, predictions:[1] }, {id:'b', cost:1, predictions:[2,3]}])).toThrow()
  })
  it('binds command output to the exact versions and treats a broken grader as infrastructure', async () => {
    for (const body of ['console.log("{}")', 'process.exit(7)', 'console.log("not json")']) {
      await expect(commandTrial([process.execPath, '-e', body], 5000)(input)).rejects.toThrow()
    }
  })
  it('retains the parent across restart, narrows the same draft, and freezes the approved revision', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dshrsi-gate-'))
    const developmentTrial = commandTrial([process.execPath, fileURLToPath(new URL('../bench/ledger-grader.mjs', import.meta.url))], 5000)
    const first = new MemoryStore(root, limits, { keepHistory: false, developmentTrial })
    await first.init()
    const parent = await first.treeHash()
    const draft = await first.openDraft('learning')
    await first.writeDraft(draft, 'procedures/ledger.json', '["per-id","per-id","per-id"]')
    await expect(first.commit(draft, { kind: 'practice', outcome: 'PASS' })).rejects.toBeInstanceOf(TrialRefused)
    expect(await first.treeHash()).toBe(parent)
    expect(await first.journal()).toHaveLength(0)
    const second = new MemoryStore(root, limits, { keepHistory: false, developmentTrial })
    await second.init()
    const reopened = await second.reopenDraft('learning')
    await second.writeDraft(reopened!, 'procedures/ledger.json', '["per-id","latest","sum"]')
    const record = await second.commit(reopened!, { kind: 'practice', outcome: 'PASS' })
    expect(record.trial).toEqual({ gained: 10, lost: 0, cases: 15 })
    const paths = await readdir(join(root, 'development-trials'))
    const reports = await Promise.all(paths.map(async path => JSON.parse(await readFile(join(root, 'development-trials', path), 'utf8'))))
    expect(reports.map(r => r.decision).sort()).toEqual(['accept', 'retain'])
    expect(await second.freeze()).toBe(record.treeAfter)
    await expect(second.openDraft('new')).rejects.toThrow(/frozen/)
  })
})
