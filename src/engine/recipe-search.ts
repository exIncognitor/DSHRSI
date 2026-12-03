import { z } from 'zod'
import { admitRecipe, chooseRecipe, recipeSchema, type ColumnRecipe, type ColumnStrategy } from './column-recipe.ts'
import type { SkillExperience } from './column-skill.ts'

const normalizers = ['unicode-nfkc','fold-case','collapse-space'] as const
const modes = ['prefix','contiguous','suffix'] as const
const envelope = z.object({repairBudget:z.literal(1), candidates:z.array(recipeSchema).min(1).max(4)}).strict()
type Direct = ReturnType<typeof chooseRecipe>
export interface SearchTrace {
  proposed: ColumnRecipe[]
  tried: number
  admissible: number
  sourceIndex: number
  changedField: 'match' | 'headers' | 'normalize'
}

/** No literals or new instructions. Each neighbor changes one choice or one normalization operation. */
function* neighbors(source: ColumnRecipe): Generator<{candidate: ColumnRecipe, field: SearchTrace['changedField']}> {
  for (const match of modes) if (match!==source.match) yield {candidate:{...source,match},field:'match'}
  yield {candidate:{...source,headers:source.headers==='literal'?'expand-merges':'literal'},field:'headers'}
  for (let at=0; at<=source.normalize.length; at++) {
    for (const step of normalizers) if (!source.normalize.includes(step)) {
      const normalize=[...source.normalize]
      normalize.splice(at,0,step)
      yield {candidate:{...source,normalize},field:'normalize'}
    }
    if (at<source.normalize.length) {
      const normalize=[...source.normalize]
      normalize.splice(at,1)
      yield {candidate:{...source,normalize},field:'normalize'}
    }
  }
}

export function searchRecipes(parent: ColumnStrategy, proposal: unknown, history: SkillExperience[]): Direct & {search?: SearchTrace} {
  if (!proposal || typeof proposal!=='object' || !('repairBudget' in proposal)) return chooseRecipe(parent,proposal,history)
  const {candidates} = envelope.parse(proposal)
  try { return chooseRecipe(parent,{candidates},history) }
  catch (error) { if (!(error instanceof Error) || !error.message.startsWith('No admissible column recipe:')) throw error }
  const seen = new Set(candidates.map(c=>JSON.stringify(c)))
  const valid: Array<{candidate:ColumnRecipe, trial:ReturnType<typeof admitRecipe>, sourceIndex:number, field:SearchTrace['changedField']}> = []
  let tried=0
  for (const [sourceIndex,source] of candidates.entries()) for (const {candidate,field} of neighbors(source)) {
    const key=JSON.stringify(candidate)
    if (seen.has(key)) continue
    seen.add(key)
    tried++
    try { valid.push({candidate,field,sourceIndex,trial:admitRecipe(parent,candidate,history)}) }
    catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Recipe requires two independently verified repairs')) throw error
    }
  }
  const cost = (c:ColumnRecipe) => c.normalize.length+Number(c.headers==='expand-merges')
  valid.sort((a,b)=>b.trial.repairedInputs-a.trial.repairedInputs || cost(a.candidate)-cost(b.candidate))
  const winner=valid[0]
  if (!winner) throw new Error('No admissible one-edit repair after '+tried+' training replays')
  return {candidate:winner.candidate,trial:winner.trial,evaluated:valid.map(v=>({candidate:v.candidate,trial:v.trial,reason:null})),
    search:{proposed:candidates,tried,admissible:valid.length,sourceIndex:winner.sourceIndex,changedField:winner.field}}
}
