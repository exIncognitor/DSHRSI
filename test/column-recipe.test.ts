import { expect, it } from 'vitest'
import { admitRecipe, locate, observeColumn, recipeSchema } from '../src/engine/column-recipe.ts'
import { sha256 } from '../src/memory/hash.ts'
import { columnExperience } from '../src/host/skill-experience.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

const recipe = recipeSchema.parse({version:1,headers:'expand-merges',normalize:['unicode-nfkc','fold-case','collapse-space'],match:'prefix'})
function evidence(group: string) {
  const input = {headers:[[group.toUpperCase(),'Archive'],['Amount',group],['USD','Amount']], path:[group,'Amount']}
  const {state} = observeColumn('merged-band',input)
  const events: unknown[] = [{type:'user/message',seq:1,data:{source:{kind:'user'},content:[{type:'text',text:'Copy '+group}]}},
    {type:'tool/ptc-dispatch',seq:2,data:{name:'rsi_resolve_column',meta:{...state,source:'book.xlsx#Current!A1:B3'}}}]
  const check = {source:'book.xlsx#Current!A1:B3',...input,column:0}
  for (const wrong of [{path:input.path,column:0},{...check,source:'book.xlsx#Prior!A1:B3'},
    {...check,headers:[['Other',group],['Amount','Amount'],['USD','']]}])
    expect(columnExperience(events as SessionEvent[],3,'COLUMN_CHECK '+JSON.stringify(wrong),false)?.checkedLayouts).toBeUndefined()
  return columnExperience(events as SessionEvent[],3,'COLUMN_CHECK '+JSON.stringify(check),false)!
}

it('requires two certified repairs on distinct inputs and requests including confident wrong answers', () => {
  const a=evidence('Monthly plan'), b=evidence('Supplier budget')
  expect(a.checkedLayouts?.[0]).toMatchObject({observed:1,expected:0})
  expect(admitRecipe('merged-band',recipe,[a,b])).toMatchObject({verifiedInputs:2,repairedInputs:2,regressions:0})
  for (const invalid of [{...b,taskHash:a.taskHash},{...a,taskHash:b.taskHash},{...b,verifiedReportSHA256:undefined}])
    expect(()=>admitRecipe('merged-band',recipe,[a,invalid])).toThrow()
  const saved={input:{headers:[['Archive'],['Plan'],['Cost']],path:['Plan','Cost']},expected:0,observed:0}
  expect(()=>admitRecipe('merged-band',recipe,[a,b,{...a,checkedLayouts:[saved]}])).toThrow(/zero replay regressions/)
  expect(()=>admitRecipe('merged-band',recipe,[a,b,{...a,retained:[{inputHash:sha256('old'),changes:[]}]}])).toThrow(/legacy layout/)
  expect(()=>admitRecipe('merged-band',recipe,[a,b,{...a,checkedLayouts:[{...a.checkedLayouts![0]!,expected:1}]}])).toThrow(/Conflicting/)
})

it('executes only grammar operations and abstains if normalization makes multiple columns match', () => {
  expect(()=>recipeSchema.parse({...recipe,normalize:['replace-with-column-3']})).toThrow()
  expect(()=>recipeSchema.parse({...recipe,script:'anything'})).toThrow()
  expect(locate(recipe,{headers:[['Ａ  B','a b']],path:['A B']})).toBeNull()
  expect(locate(recipe,{headers:[['Ａ  B',''],['Count','Cost']],path:['a b','cost'],merges:[[0,0,0,1]]})).toBe(1)
})
