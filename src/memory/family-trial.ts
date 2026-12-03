import { commandTrial, executionBounds, pessimisticOutcome, type DevelopmentTrial, type TrialReport } from './trial.ts'

export type PromotionRule = 'no_regression' | 'family_sign'

export interface FamilyEvidence {
  improved: number
  regressed: number
  tied: number
  protectedLosses: number
  /** Exact one-sided sign-test probability rounded upward to parts per million. */
  pUpperPpm: number
}

/** For independent exchangeable signs under the null, sum the fair-binomial tail exactly. */
function signTailPpm(wins: number, losses: number): number {
  const n = wins + losses
  const denominator = 1n << BigInt(n)
  // P(X >= wins) = P(X <= losses). Use the shorter tail and symmetry for large panels.
  const complement = losses > wins && wins > 0
  if (!wins) return 1_000_000
  const stop = complement ? wins - 1 : losses
  let term = 1n
  let sum = term
  for (let i = 1; i <= stop; i++) {
    term = term * BigInt(n - i + 1) / BigInt(i)
    sum += term
  }
  const numerator = complement ? denominator - sum : sum
  return Number((numerator * 1_000_000n + denominator - 1n) / denominator)
}

function evaluateFamilies(cases: TrialReport['cases']): { decision: TrialReport['decision'], familyEvidence: FamilyEvidence } {
  const margins = new Map<string, number>()
  let protectedLosses = 0
  let testedRetention = false
  let net = 0
  let hasLoss = false
  for (const row of cases) {
    if (!row.family) throw new Error('The family sign rule requires an explicit family for every case')
    const difference = Number(row.candidate) - Number(row.parent)
    net += difference
    if (difference < 0) hasLoss = true
    margins.set(row.family, (margins.get(row.family) ?? 0) + difference)
    if (row.group !== 'target' && difference < 0) protectedLosses++
    if (row.group === 'retention' && row.parent) testedRetention = true
  }
  const totals = [...margins.values()]
  const improved = totals.filter(x => x > 0).length
  const regressed = totals.filter(x => x < 0).length
  const pUpperPpm = signTailPpm(improved, regressed)
  let decision: TrialReport['decision'] = 'inconclusive'
  if (protectedLosses || (hasLoss && net <= 0)) decision = 'retain'
  else if (testedRetention && net > 0 && pUpperPpm <= 50_000) decision = 'accept'
  return { decision, familyEvidence: {
    improved, regressed, tied: margins.size - improved - regressed, protectedLosses, pUpperPpm,
  } }
}

/** Apply to each validated panel, keeping observed family votes separate from interrupted-run sensitivity. */
export function familySignDecision(report: TrialReport): TrialReport & { familyEvidence: FamilyEvidence, pessimisticFamilyEvidence?: FamilyEvidence } {
  if (report.confirmation) throw new Error('Apply the family sign rule separately to each development panel')
  const observed = evaluateFamilies(report.cases)
  const { executionBounds: _saved, ...base } = report
  const bounds = executionBounds(report.cases)
  if (!bounds) return { ...base, ...observed }
  const worst = evaluateFamilies(report.cases.map(row => ({ ...row, ...pessimisticOutcome(row) })))
  const unsupported = observed.decision === 'accept' && (worst.decision !== 'accept' || !bounds.verifiedRetention)
  return { ...base, ...observed, decision: unsupported ? 'inconclusive' : observed.decision,
    executionBounds: bounds, pessimisticFamilyEvidence: worst.familyEvidence }
}

export function commandPanel(command: string[], timeoutMs: number, rule: PromotionRule = 'no_regression'): DevelopmentTrial {
  const trial = commandTrial(command, timeoutMs)
  if (rule === 'no_regression') return trial
  if (rule !== 'family_sign') throw new Error('Unknown development promotion rule')
  return async input => familySignDecision(await trial(input))
}
