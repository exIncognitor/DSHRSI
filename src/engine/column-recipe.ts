import { z } from 'zod'
import { compileLayout, panel, runColumn, type ColumnInput, type ColumnProgram, type SkillExperience } from './column-skill.ts'

export const recipeFile = 'skills/column-recipe.json'
const transforms = ['unicode-nfkc', 'fold-case', 'collapse-space'] as const
export const recipeSchema = z.object({
  version: z.literal(1),
  headers: z.enum(['literal', 'expand-merges']),
  normalize: z.array(z.enum(transforms)).max(transforms.length).refine(x => new Set(x).size === x.length),
  match: z.enum(['suffix', 'contiguous', 'prefix']),
}).strict()
export type ColumnRecipe = z.infer<typeof recipeSchema>
export type ColumnStrategy = ColumnProgram | ColumnRecipe

export function locate(strategy: ColumnStrategy, input: ColumnInput): number | null {
  const table = compileLayout(input)
  if (typeof strategy === 'string') return table.resolve(strategy)
  const normalize = (label: string) => {
    let text = label.trim()
    for (const step of strategy.normalize) {
      if (step === 'unicode-nfkc') text = text.normalize('NFKC')
      if (step === 'fold-case') text = text.toLowerCase()
      if (step === 'collapse-space') text = text.replace(/\s+/gu, ' ')
    }
    return text
  }
  const path = input.path.map(normalize)
  const cols = table.paths(strategy.headers === 'expand-merges')
  let found: number | null = null
  for (const [column, labels] of cols.entries()) {
    const values = labels.map(normalize)
    const end = values.length - path.length
    if (end < 0) continue
    const first = strategy.match === 'suffix' ? end : 0
    const last = strategy.match === 'prefix' ? 0 : end
    for (let i = first; i <= last; i++) {
      if (!path.every((v, j) => values[i + j] === v)) continue
      if (found !== null) return null
      found = column
      break
    }
  }
  return found
}

export function admitRecipe(parent: ColumnStrategy, candidate: ColumnRecipe, history: SkillExperience[]) {
  const verified = history.filter(e => /^[a-f0-9]{64}$/.test(e.verifiedReportSHA256 ?? ''))
  const observed = new Map<string, number>()
  const gains: Array<{task: string, input: string}> = []
  const failures: Array<{path: string[], expected: number, candidate: number | null}> = []
  let regressions = 0
  for (const {taskHash, checkedLayouts} of verified) {
    for (const {input, expected} of checkedLayouts ?? []) {
      const key = compileLayout(input).inputHash
      if (observed.has(key) && observed.get(key) !== expected) throw new Error('Conflicting verified columns')
      observed.set(key, expected)
      const old = locate(parent, input), next = locate(candidate, input)
      if (old === expected && next !== expected) regressions++
      if (old !== expected && next === expected) gains.push({task: taskHash, input: key})
      if (next !== expected && failures.length < 3) failures.push({path:input.path, expected, candidate:next})
    }
  }
  // Older receipts identify protected inputs but lack the layout needed to replay a new recipe.
  for (const exp of verified) for (const item of exp.retained ?? [])
    if (!observed.has(item.inputHash)) throw new Error('Re-observe the certified legacy layout before publishing a recipe')
  const guards = panel()
  for (const {input, expected} of guards)
    if (locate(parent, input) === expected && locate(candidate, input) !== expected) regressions++
  const first = gains[0]
  const otherTask = first && gains.find(b => b.task !== first.task)
  const otherInput = first && gains.find(b => b.input !== first.input)
  const both = first && gains.find(b => b.task !== first.task && b.input !== first.input)
  const pair = both ? [first!, both] : otherTask && otherInput ? [otherTask, otherInput] : undefined
  if (regressions || !pair) throw new Error('Recipe requires two independently verified repairs and zero replay regressions. ' +
    JSON.stringify({repairedInputs:new Set(gains.map(g=>g.input)).size,regressions,failedTrainingChecks:failures}))
  return {witnesses: pair, repairedInputs: new Set(gains.map(g => g.input)).size, verifiedInputs: observed.size, guardCases: guards.length, regressions}
}

export function observeColumn(strategy: ColumnStrategy, input: {headers: string[][], path: string[], merges?: number[][]}, row?: string[]) {
  const old = runColumn(typeof strategy === 'string' ? strategy : 'leaf', input, row)
  const column = typeof strategy === 'string' ? old.column : locate(strategy, input as ColumnInput)
  const observation = {column, program: strategy, ...(column !== null && row ? {value: row[column]} : {})}
  const state = {...old.trace, column, ...(typeof strategy === 'string' ? old.miss ?? old.retained : {}),
    ...(JSON.stringify(input).length <= 4096 ? {layout: input} : {})}
  return {observation, state}
}

export const recipeInstructions = 'You may propose an executable column skill by writing skills/column-recipe.json during learning. ' +
  'Return or write only this JSON shape: {"version":1,"headers":"literal|expand-merges","normalize":[...],"match":"suffix|contiguous|prefix"}. ' +
  'Choose one value for each field. normalize is an ordered list of zero or more distinct unicode-nfkc, fold-case, collapse-space. ' +
  'All path labels must match consecutively. prefix starts at the first nonempty header, suffix ends at the last, contiguous may start anywhere. ' +
  'Exactly one matching column is required. Infer a composition from the independently checked examples, preserve verified successes, and avoid unnecessary transformations.'

export const batchInstructions = recipeInstructions + ' For competing hypotheses, submit {"candidates":[recipe,...]} with up to four distinct compositions. ' +
  'Use the original task requirements and both the wrong and correct examples. The host runs each sibling against the identical parent and chooses a verified winner. ' +
  'If only one task is verified so far, commit its observation first. A rejected draft can be revised or removed.'

export function chooseRecipe(parent: ColumnStrategy, proposal: unknown, history: SkillExperience[]) {
  const envelope = z.object({candidates:z.array(recipeSchema).min(1).max(4)}).strict()
  const candidates = typeof proposal === 'object' && proposal !== null && 'candidates' in proposal
    ? envelope.parse(proposal).candidates : [recipeSchema.parse(proposal)]
  const seen = new Set<string>()
  const evaluated: Array<{candidate: ColumnRecipe, trial: ReturnType<typeof admitRecipe> | null, reason: string | null}> = []
  for (const candidate of candidates) {
    const key = JSON.stringify(candidate)
    if (seen.has(key)) continue
    seen.add(key)
    try {
      evaluated.push({candidate, trial:admitRecipe(parent,candidate,history), reason:null})
    } catch (error) {
      if (!(error instanceof Error)) throw error
      evaluated.push({candidate,trial:null,reason:error.message})
    }
  }
  const cost = (r: ColumnRecipe) => r.normalize.length + Number(r.headers==='expand-merges')
  const winner = evaluated.filter(r=>r.trial!==null).sort((a,b)=>
    b.trial!.repairedInputs-a.trial!.repairedInputs || cost(a.candidate)-cost(b.candidate))[0]
  if (!winner?.trial) throw new Error('No admissible column recipe: '+evaluated.map(r=>r.reason).join(' | '))
  return {candidate:winner.candidate,trial:winner.trial,evaluated}
}
