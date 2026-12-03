import { describe, expect, it } from 'vitest'
import { commandPanel, familySignDecision } from '../src/memory/family-trial.ts'
import { confirmTrial, executionBounds, pairedDecision } from '../src/memory/trial.ts'

const input = { parent: {}, candidate: {}, parentHash: 'p', candidateHash: 'c' }
const known = { parent: 'complete', candidate: 'complete' } as const
const retained = { caseId: 'hold', family: 'hold', group: 'retention', parent: true, candidate: true, execution: known }
const boundary = { ...retained, caseId: 'edge', family: 'edge', group: 'boundary' }
const gain = { ...retained, caseId: 'gain', family: 'gain', group: 'target', parent: false }

describe('outcome bounds for interrupted development runs', () => {
  it('matches exhaustive completion of each partially observed binary pair', () => {
    const states = ['complete', 'interrupted', 'ungraded'] as const
    for (const p of states) for (const c of states) for (const parent of [false,true]) for (const candidate of [false,true]) {
      const possible = (status: string, value: boolean) => status === 'complete' ? [value] : [true,false]
      const effects = possible(p,parent).flatMap(a => possible(c,candidate).map(b => Number(b) - Number(a)))
      const bounds = executionBounds([{ parent, candidate, execution: { parent:p, candidate:c } }])!
      expect([bounds.netLower, bounds.netUpper]).toEqual([Math.min(...effects), Math.max(...effects)])
      expect(bounds.possibleLosses).toBe(Number(effects.includes(-1)))
      expect(bounds.certainGains).toBe(Number(effects.every(effect => effect === 1)))
    }
  })

  it('keeps observed gains but refuses to promote on an interrupted control or an uncertain protected case', () => {
    const uncertain = { ...gain, execution: { parent: 'interrupted', candidate: 'complete' } }
    const report = pairedDecision(input,[uncertain,retained,boundary])
    expect([report.gained,report.lost,report.decision]).toEqual([1,0,'inconclusive'])
    expect(report.executionBounds).toMatchObject({ netLower:0, netUpper:1, completePairs:2 })
    expect(pairedDecision(input,[gain,retained,{ ...boundary, execution:{ parent:'complete',candidate:'interrupted' } }]).decision).toBe('inconclusive')
    expect(pairedDecision(input,[gain,retained,boundary,{...uncertain,caseId:'unknown'}]).decision).toBe('accept')
    expect(() => pairedDecision(input,[uncertain,retained,{...boundary,execution:undefined}])).toThrow(/every case/)
    expect(() => pairedDecision(input,[{...gain,execution:{parent:'complete',candidate:'ungraded'}},retained,boundary])).toThrow(/ungraded/)
  })

  it('rechecks family evidence at the lower endpoint and keeps independently supported improvements', () => {
    const gains = Array.from({length:5},(_,i)=>({...gain,caseId:'g'+i,family:'f'+i}))
    const decide = (rows: unknown[]) => familySignDecision(pairedDecision(input,[retained,boundary,...rows]))
    const uncertain = { ...gains[4], execution:{parent:'interrupted',candidate:'complete'} }
    const revised = decide([...gains.slice(0,4),uncertain])
    expect(revised.decision).toBe('inconclusive')
    expect(revised.familyEvidence.pUpperPpm).toBe(31250)
    expect(revised.pessimisticFamilyEvidence?.pUpperPpm).toBe(62500)
    const { executionBounds: _omitted, ...partial } = revised
    expect(familySignDecision(partial).decision).toBe('inconclusive')
    expect(familySignDecision({ ...partial, executionBounds:{...revised.executionBounds!, verifiedRetention:true, possibleLosses:0} }).pessimisticFamilyEvidence).toEqual(revised.pessimisticFamilyEvidence)
    expect(decide([...gains,{...uncertain,caseId:'g6',family:'f6'}]).decision).toBe('accept')
  })

  it('applies through the external grader and at independent confirmation', async () => {
    const rows=[gain,retained,boundary]
    const first = async () => pairedDecision(input,rows)
    const cases = rows.map(row => ({ ...row,caseId:'new/'+row.caseId,family:'new/'+row.family,
      execution:row.group==='target'?{parent:'interrupted',candidate:'complete'}:known }))
    const response=JSON.stringify({protocol:1,parentHash:'p',candidateHash:'c',cases})
    const grader=commandPanel([process.execPath,'-e',`process.stdin.resume();process.stdin.on('end',()=>console.log(${JSON.stringify(response)}))`],5000)
    const report=await confirmTrial(first,grader)(input)
    expect(report.decision).toBe('inconclusive')
    expect(report.confirmation?.executionBounds?.certainGains).toBe(0)
  })
})
