import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { treeFingerprint } from '../src/engine/workspace.ts'
import { runSealedEvaluation } from '../src/host/sealed.ts'
import { MemoryStore } from '../src/memory/store.ts'

describe('runSealedEvaluation', () => {
  it('scores a copy of the final candidate on frozen memory and records only host artifacts', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-rsi-sealed-'))
    const store = new MemoryStore(join(base, 'mem'), { maxFileBytes: 1024, maxTotalBytes: 4096, maxFiles: 8 }, { keepHistory: false })
    await store.init()
    const candidate = join(base, 'ws', 'target-001', 'project')
    await mkdir(candidate, { recursive: true })
    await writeFile(join(candidate, 'answer.txt'), '42')
    const lineageDir = join(store.root, 'lineages', 'd1')
    await mkdir(lineageDir, { recursive: true })
    await writeFile(join(lineageDir, 'lineage.json'), JSON.stringify({ target: 'In <PROJECT_ROOT> write the answer.' }))
    await writeFile(join(lineageDir, 'result.json'), JSON.stringify({ termination: 'verifier_pass', candidateRoot: candidate }))
    const evaluator = join(base, 'eval.mjs')
    await writeFile(evaluator, `import { readFileSync, writeFileSync } from 'node:fs'
const answer = readFileSync(process.env.RSI_CANDIDATE_ROOT + '/answer.txt', 'utf8')
writeFileSync(process.env.RSI_CANDIDATE_ROOT + '/answer.txt', 'evaluator scribble')
console.log(JSON.stringify({ score: answer === '42' ? 1 : 0 }))`)
    const record = await runSealedEvaluation({ lineage: 'd1', lineageDir, resultsDir: join(store.root, 'sealed'), runId: 'r1', store, config: { command: [process.execPath, evaluator], timeoutSec: 30, retries: 0 } })
    expect(record).toMatchObject({ status: 'scored', score: 1, frozenIntact: true, officialEvaluatorFeedbackEnteredAgent: false })
    expect(await store.isFrozen()).toBe(true)
    // The evaluator ran on a copy: the lineage's candidate is untouched.
    expect(await readFile(join(candidate, 'answer.txt'), 'utf8')).toBe('42')
    expect(JSON.parse(await readFile(join(store.root, 'sealed', 'd1', 'r1', 'evaluation.json'), 'utf8'))).toMatchObject({ status: 'scored', score: 1 })
  })

  it('reports an evaluator infrastructure failure as blocked and unscored after its retries', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-rsi-sealed-'))
    const store = new MemoryStore(join(base, 'mem'), { maxFileBytes: 1024, maxTotalBytes: 4096, maxFiles: 8 }, { keepHistory: false })
    await store.init()
    const candidate = join(base, 'c')
    await mkdir(candidate, { recursive: true })
    const lineageDir = join(store.root, 'lineages', 'd2')
    await mkdir(lineageDir, { recursive: true })
    await writeFile(join(lineageDir, 'lineage.json'), '{}')
    await writeFile(join(lineageDir, 'result.json'), JSON.stringify({ candidateRoot: candidate }))
    const record = await runSealedEvaluation({ lineage: 'd2', lineageDir, resultsDir: join(store.root, 'sealed'), runId: 'r1', store, config: { command: [process.execPath, '-e', 'process.exit(3)'], timeoutSec: 30, retries: 1 } })
    expect(record).toMatchObject({ status: 'blocked' })
    expect(record.score).toBeUndefined()
    expect(record.attempts).toHaveLength(2)
  })

  it('measures the candidate exactly as the lineage ended and refuses one edited afterwards', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-rsi-sealed-'))
    const store = new MemoryStore(join(base, 'mem'), { maxFileBytes: 1024, maxTotalBytes: 4096, maxFiles: 8 }, { keepHistory: false })
    await store.init()
    const lineageDir = join(store.root, 'lineages', 'd3')
    const copy = join(lineageDir, 'final-candidate')
    await mkdir(copy, { recursive: true })
    await writeFile(join(copy, 'answer.txt'), '42')
    await writeFile(join(lineageDir, 'lineage.json'), '{}')
    // The work root was polished after the lineage ended; the private copy is what counts.
    const workRoot = join(base, 'work', 'project')
    await mkdir(workRoot, { recursive: true })
    await writeFile(join(workRoot, 'answer.txt'), 'edited later')
    await writeFile(join(lineageDir, 'result.json'), JSON.stringify({ candidateRoot: workRoot, candidateCopy: copy, candidateDigest: await treeFingerprint(copy) }))
    const evaluator = [process.execPath, '-e', 'const a=require("fs").readFileSync(process.env.RSI_CANDIDATE_ROOT+"/answer.txt","utf8");console.log(JSON.stringify({score:a==="42"?1:0}))']
    const record = await runSealedEvaluation({ lineage: 'd3', lineageDir, resultsDir: join(store.root, 'sealed'), runId: 'r1', store, config: { command: evaluator, timeoutSec: 30, retries: 0 } })
    expect(record).toMatchObject({ status: 'scored', score: 1 })
    await writeFile(join(copy, 'answer.txt'), 'tampered')
    await expect(runSealedEvaluation({ lineage: 'd3', lineageDir, resultsDir: join(store.root, 'sealed'), runId: 'r2', store, config: { command: evaluator, timeoutSec: 30, retries: 0 } }))
      .rejects.toThrow(/changed after the lineage ended/)
  })

  it('reports a successful process with malformed scoring output as unscorable', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dshrsi-score-format-'))
    const store = new MemoryStore(join(base, 'mem'), { maxFileBytes: 1024, maxTotalBytes: 4096, maxFiles: 8 }, { keepHistory: false })
    await store.init()
    const candidate = join(base, 'candidate')
    const lineageDir = join(store.root, 'lineages', 'format')
    await mkdir(candidate)
    await mkdir(lineageDir, { recursive: true })
    await writeFile(join(lineageDir, 'lineage.json'), '{}')
    await writeFile(join(lineageDir, 'result.json'), JSON.stringify({ candidateRoot: candidate }))
    const record = await runSealedEvaluation({ lineage: 'format', lineageDir, resultsDir: join(store.root, 'sealed'),
      runId: 'bad', store, config: { command: [process.execPath, '-e', 'console.log("finished")'], timeoutSec: 10, retries: 1 } })
    expect(record.status).toBe('blocked')
    expect(record.score).toBeUndefined()
    expect(record.attempts).toHaveLength(2)
  })

  it('refuses a later memory revision before freezing, and retries on fresh task and candidate bytes', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dshrsi-sealed-retry-'))
    const store = new MemoryStore(join(base, 'mem'), { maxFileBytes: 1024, maxTotalBytes: 4096, maxFiles: 8 }, { keepHistory: false })
    await store.init()
    const candidate = join(base, 'source')
    const lineageDir = join(base, 'lineage')
    await mkdir(candidate)
    await mkdir(lineageDir)
    await writeFile(join(candidate,'answer'), '42')
    await writeFile(join(lineageDir,'lineage.json'), JSON.stringify({ target: 'original' }))
    const resultPath = join(lineageDir,'result.json')
    const record = { candidateRoot: candidate, candidateDigest: await treeFingerprint(candidate), memoryHash: await store.treeHash() }
    await writeFile(resultPath, JSON.stringify(record))
    const draft = await store.openDraft('later')
    await store.writeDraft(draft, 'x', 'new memory')
    await store.commit(draft, { kind: 'practice', outcome: 'PASS' })
    const evaluator = join(base,'grader.mjs')
    await writeFile(evaluator, `import {writeFileSync, readFileSync} from 'node:fs'
const task = process.env.RSI_TASK_FILE
if (process.cwd().includes('attempt-1')) {writeFileSync('answer','changed');writeFileSync(task,'changed');process.exit(1)}
console.log(Number(readFileSync('answer','utf8')==='42' && readFileSync(task,'utf8')==='original'))`)
    const input = { lineage: 'l', lineageDir, store, resultsDir: join(base,'results'), runId: 'r',
      config: { command: [process.execPath,evaluator], timeoutSec: 10, retries: 1 } }
    await expect(runSealedEvaluation(input)).rejects.toThrow(/no longer matches/)
    expect(await store.isFrozen()).toBe(false)
    await writeFile(resultPath, JSON.stringify({ ...record, memoryHash: await store.treeHash() }))
    const result = await runSealedEvaluation(input)
    expect(result).toMatchObject({ score: 1, status: 'scored', memoryProvenance: 'lineage' })
    expect(result.attempts.map(x => x.exitCode)).toEqual([1,0])
  })

})
