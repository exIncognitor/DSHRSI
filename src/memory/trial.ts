import { execFile } from 'node:child_process'
import { z } from 'zod'

const executionStatus = z.enum(['complete', 'interrupted', 'ungraded'])
/** Only a human-configured development grader may supply these observations. */
const observation = z.object({
  caseId: z.string().trim().min(1).max(160),
  family: z.string().trim().min(1).max(160).optional(),
  group: z.enum(['target', 'retention', 'boundary']),
  parent: z.boolean(),
  candidate: z.boolean(),
  execution: z.object({ parent: executionStatus, candidate: executionStatus }).strict().optional(),
  // Optional, host-observed development milestones. Only final outcomes decide promotion.
  milestones: z.array(z.object({
    stage: z.enum(['input', 'action', 'observation', 'validation']),
    parent: z.boolean(), candidate: z.boolean(),
  }).strict()).max(4).refine(items => new Set(items.map(x => x.stage)).size === items.length,
    'Duplicate milestone stage').optional(),
}).strict().refine(row => !(row.execution?.parent === 'ungraded' && row.parent) &&
  !(row.execution?.candidate === 'ungraded' && row.candidate), 'An ungraded execution cannot report a pass')
const observations = z.array(observation).min(3).max(10000)
type Observation = z.infer<typeof observation>
type OutcomeObservation = Pick<Observation, 'parent' | 'candidate' | 'execution'> & Partial<Pick<Observation, 'group'>>

export interface ExecutionBounds {
  completePairs: number
  netLower: number
  netUpper: number
  certainGains: number
  possibleLosses: number
  verifiedRetention: boolean
}

/** Lower endpoint for candidate minus parent when incomplete executions have unknown uninterrupted outcomes. */
export function pessimisticOutcome(row: OutcomeObservation): Pick<Observation, 'parent' | 'candidate'> {
  return { parent: !row.execution || row.execution.parent === 'complete' ? row.parent : true,
    candidate: !row.execution || row.execution.candidate === 'complete' ? row.candidate : false }
}

export function executionBounds(cases: readonly OutcomeObservation[]): ExecutionBounds | undefined {
  if (!cases.some(row => row.execution)) return undefined
  const bounds = { completePairs: 0, netLower: 0, netUpper: 0, certainGains: 0, possibleLosses: 0, verifiedRetention: false }
  for (const row of cases) {
    if (!row.execution) throw new Error('Provide execution status for every case in an annotated development panel')
    const knownParent = row.execution.parent === 'complete'
    const knownCandidate = row.execution.candidate === 'complete'
    const lower = pessimisticOutcome(row)
    bounds.netLower += Number(lower.candidate) - Number(lower.parent)
    bounds.netUpper += Number(!knownCandidate || row.candidate) - Number(knownParent && row.parent)
    if (!lower.parent && lower.candidate) bounds.certainGains++
    if (lower.parent && !lower.candidate) bounds.possibleLosses++
    if (knownParent && knownCandidate) {
      bounds.completePairs++
      if (row.group === 'retention' && row.parent && row.candidate) bounds.verifiedRetention = true
    }
  }
  return bounds
}

export interface TrialInput {
  parent: Record<string, string>
  candidate: Record<string, string>
  parentHash: string
  candidateHash: string
}

export interface TrialReport {
  version: 1
  parentHash: string
  candidateHash: string
  gained: number
  lost: number
  decision: 'accept' | 'retain' | 'inconclusive'
  cases: Observation[]
  executionBounds?: ExecutionBounds
  confirmation?: Omit<TrialReport, 'confirmation'>
}

export type DevelopmentTrial = (input: TrialInput) => Promise<TrialReport>

/** Return only counts and public stage names. Never return input text, case IDs or confirmation diagnostics. */
export function practiceFeedback(report: TrialReport): string {
  if (report.confirmation) return 'The independent confirmation panel did not approve this revision.'
  const notes = [`Development trial: ${report.decision}; ${report.gained} gains and ${report.lost} regressions.`]
  if (report.executionBounds && report.executionBounds.completePairs < report.cases.length) {
    const { completePairs, netLower, netUpper } = report.executionBounds
    notes.push(`${completePairs} pairs completed on both sides. Allowing for unknown outcomes gives a net change from ${netLower} to ${netUpper}.`)
  }
  const stages = ['input', 'action', 'observation', 'validation'] as const
  for (const stage of stages) {
    const checks = report.cases.flatMap(row => row.milestones?.filter(item => item.stage === stage) ?? [])
    if (!checks.length) continue
    const regressions = checks.filter(c => c.parent && !c.candidate).length
    const unresolved = checks.filter(c => !c.parent && !c.candidate).length
    const gains = checks.filter(c => !c.parent && c.candidate).length
    notes.push(`${stage}: ${gains} improved, ${regressions} regressed, ${unresolved} failed under both versions.`)
  }
  if (!report.cases.some(row => row.group === 'retention' && row.parent))
    notes.push('The development panel has no previously passing retention case.')
  notes.push('Use an observed failure to design a distinguishing practice check. Recheck the scope of the candidate experience.')
  return notes.join(' ')
}

export class TrialRefused extends Error {
  constructor(readonly report: TrialReport) {
    super(practiceFeedback(report))
  }
}

export function pairedDecision(input: TrialInput, values: unknown): TrialReport {
  const cases = observations.parse(values)
  if (new Set(cases.map(row => row.caseId)).size !== cases.length) throw new Error('Duplicate development case')
  if (new Set(cases.map(row => row.group)).size !== 3) throw new Error('Missing development case group')
  const gained = cases.filter(row => !row.parent && row.candidate).length
  const lost = cases.filter(row => row.parent && !row.candidate).length
  const testsRetention = cases.some(row => row.group === 'retention' && row.parent)
  const bounds = executionBounds(cases)
  const supported = !bounds || (bounds.certainGains > 0 && bounds.possibleLosses === 0 && bounds.verifiedRetention)
  const decision = lost ? 'retain' : gained && testsRetention && supported ? 'accept' : 'inconclusive'
  return { version: 1, parentHash: input.parentHash, candidateHash: input.candidateHash, gained, lost, decision, cases,
    ...(bounds ? { executionBounds: bounds } : {}) }
}

/** A candidate selected on one development panel must independently clear a second panel. */
export function confirmTrial(screen: DevelopmentTrial, confirm: DevelopmentTrial): DevelopmentTrial {
  return async input => {
    const first = await screen(input)
    if (first.decision !== 'accept') return first
    const second = await confirm(input)
    const ids = new Set(first.cases.map(c => c.caseId))
    const families = new Set(first.cases.map(c => c.family ?? c.caseId))
    if (second.cases.some(c => ids.has(c.caseId) || families.has(c.family ?? c.caseId)))
      throw new Error('Development and confirmation panels overlap')
    return { ...first, decision: second.decision, confirmation: second }
  }
}

/** The grader receives immutable UTF-8 snapshots through stdin. No shell or writable memory paths. */
export function commandTrial(command: string[], timeoutMs: number): DevelopmentTrial {
  return async input => {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(command[0]!, command.slice(1), {
        timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      }, (error, out) => error ? reject(new Error('Development grader unavailable or timed out')) : resolve(out))
      child.stdin?.on('error', () => reject(new Error('Development grader did not read its input')))
      child.stdin?.end(JSON.stringify({ protocol: 1, ...input }))
    })
    const result = z.object({
      protocol: z.literal(1), parentHash: z.literal(input.parentHash),
      candidateHash: z.literal(input.candidateHash), cases: observations,
    }).strict().parse(JSON.parse(stdout))
    return pairedDecision(input, result.cases)
  }
}
