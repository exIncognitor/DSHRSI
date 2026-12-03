import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { commandPanel, familySignDecision } from '../src/memory/family-trial.ts'
import { pairedDecision } from '../src/memory/trial.ts'

const input = { parent: {}, candidate: {}, parentHash: 'p', candidateHash: 'c' }
const retained = { caseId: 'stable', family: 'stable', group: 'retention', parent: true, candidate: true }
const boundary = { ...retained, caseId: 'edge', group: 'boundary' }
const improved = (n: number) => Array.from({ length: n }, (_, i) => ({
  caseId: 'target-' + i, family: 'family-' + i, group: 'target', parent: false, candidate: true,
}))
const decide = (rows: unknown[]) => familySignDecision(pairedDecision(input, [retained, boundary, ...rows]))

describe('family-level paired promotion', () => {
  it('counts one vote per informative family and uses the exact one-sided tail', () => {
    expect(decide(improved(4)).decision).toBe('inconclusive')
    const report = decide(improved(5))
    expect(report.decision).toBe('accept')
    expect(report.familyEvidence).toEqual({ improved: 5, regressed: 0, tied: 1, protectedLosses: 0, pUpperPpm: 31250 })
    expect(decide(improved(400).map(r => ({ ...r, family: 'one' }))).familyEvidence.pUpperPpm).toBe(500000)
    expect(decide(improved(400).map(r => ({ ...r, parent: true, candidate: false }))).decision).toBe('retain')
  })

  it('allows a target trade-off, vetoes protected regressions and checks the aggregate sign', () => {
    const loss = { ...retained, caseId: 'lost', group: 'target', parent: true, candidate: false }
    const result = decide([...improved(7),loss])
    expect(result.familyEvidence.pUpperPpm).toBe(35157)
    expect(result.decision).toBe('accept')
    for (const group of ['retention','boundary']) expect(decide([...improved(7),{ ...loss, group }]).decision).toBe('retain')
    const losses = Array.from({ length: 8 }, (_, i) => ({ ...loss, caseId: 'many-' + i }))
    expect(decide([...improved(7), ...losses]).decision).toBe('retain')
  })

  it('rejects missing family labels and refuses to reinterpret a merged confirmation', () => {
    expect(() => decide([{ ...improved(1)[0], family: undefined }])).toThrow(/explicit family/)
    const panel = pairedDecision(input,[retained,boundary,...improved(5)])
    expect(() => familySignDecision({ ...panel, confirmation: panel })).toThrow(/separately/)
  })

  it('uses the configured rule through the normal host grading command', async () => {
    expect(Config().evaluation.promotionRule).toBe('no_regression')
    const cases = [retained,boundary,...improved(7),{ ...retained, caseId: 'loss', group: 'target', candidate: false }]
    const response = JSON.stringify({ protocol: 1, parentHash: 'p', candidateHash: 'c', cases })
    const argv = [process.execPath, '-e', 'process.stdin.resume(); process.stdin.on("end",()=>console.log('+JSON.stringify(response)+'))']
    expect((await commandPanel(argv,5000)(input)).decision).toBe('retain')
    expect((await commandPanel(argv,5000,'family_sign')(input)).decision).toBe('accept')
  })
})
