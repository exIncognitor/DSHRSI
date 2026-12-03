import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { artifact, compileLayout, runColumn, selectRelease, skillFile, type ColumnProgram, type SkillExperience } from '../src/engine/column-skill.ts'
import { MemoryStore } from '../src/memory/store.ts'
import { sha256 } from '../src/memory/hash.ts'
import { columnExperience } from '../src/host/skill-experience.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

const temps: string[] = []
afterEach(async () => {
  for (const root of temps.splice(0)) await rm(root, {recursive: true, force: true})
})

function evidence(task: string, name: string, parent: ColumnProgram = 'leaf', units = false): SkillExperience {
  const headers = [[name, '', 'Other',''], ['Qty','Cost','Qty','Cost']]
  if (units) headers.push(['ea','USD','ea','USD'])
  const miss = runColumn(parent, {headers, path: [name,'Cost'], merges: [[0,0,0,1],[0,2,0,3]]}).miss!
  return {taskHash: sha256(task), misses: [miss]}
}

it('requires distinct task text and distinct tool input on the current parent', () => {
  const one = evidence('request A','North')
  expect(selectRelease('leaf', [one, evidence('request B','North')])).toBeUndefined()
  expect(selectRelease('leaf', [one, evidence('request A','South')])).toBeUndefined()
  expect(selectRelease('merged-path', [one, evidence('request B','South')])).toBeUndefined()
  expect(selectRelease('leaf', [one, evidence('request B','South')])?.program).toBe('merged-path')
})

it('keeps alternative programs which agree on the incident until the host grades them', () => {
  const cases = ['P','Q'].map(group => {
    const miss = runColumn('merged-path', {headers:[[group,'Other'],['Count','Count'],['kg','kg']],path:[group,'Count']}).miss!
    expect(miss.alternatives).toEqual(['path-band','merged-band'])
    return {taskHash:sha256(group), misses:[miss]}
  })
  // path-band loses previously working merged-header cases. merged-band passes the same contract.
  expect(selectRelease('merged-path',cases)?.program).toBe('merged-band')
})

it('can decline the same new program in a project with an independently accepted competing layout', () => {
  const witnesses = ['X','Y'].map(group => evidence(group,group,'merged-path',true))
  const old = runColumn('merged-path', {headers:[['Age','Group'],['Group','Age'],['Age','Value']], path:['Group','Age']})
  expect(old.column).toBe(0)
  expect(old.retained?.changes).toContain('merged-band')
  expect(selectRelease('merged-path', witnesses)?.program).toBe('merged-band')
  const oldRecord = {taskHash:sha256('verified'), misses:[], retained:[old.retained!]}
  expect(selectRelease('merged-path', [...witnesses, oldRecord])?.program).toBe('merged-band')
  expect(selectRelease('merged-path', [...witnesses, {...oldRecord, verifiedReportSHA256:sha256('report')}])).toBeUndefined()
})

it('rejects overlapping or contradictory merges and preserves genuine ambiguity', () => {
  expect(() => compileLayout({headers:[['A','B']],path:['A'],merges:[[0,0,0,1]]})).toThrow(/covered/)
  expect(() => compileLayout({headers:[['A','','']],path:['A'],merges:[[0,0,0,1],[0,1,0,2]]})).toThrow(/Overlapping/)
  expect(runColumn('merged-band',{headers:[['Group',''],['Cost','Cost']],merges:[[0,0,0,1]],path:['Group','Cost']}).column).toBeNull()
})

it('returns exact cell text, including an empty string, and requests review on ambiguity', () => {
  const input = {headers:[['A','B'],['Fee','Fee']],path:['B','Fee']}
  expect(runColumn('path',input,['010',''])).toMatchObject({column:1,value:''})
  expect(runColumn('leaf',input,['010',''])).not.toHaveProperty('value')
  expect(() => runColumn('path',input,['010'])).toThrow(/width/)
})

it('retains only the particular path and column independently checked by the Verifier', () => {
  const rows = [['Actual','Plan'],['Cost','Volume']]
  const wrong = runColumn('leaf',{headers:rows,path:['Plan','Cost']})
  const actual = runColumn('merged-path',{headers:[['Age','Group'],['Group','Age'],['Age','Value']],path:['Group','Age']})
  const events: unknown[] = [{type:'user/message',seq:1,data:{source:{kind:'user'},content:[{type:'text',text:'Find the final column'}]}}]
  for (const r of [wrong, actual]) events.push({type:'tool/ptc-dispatch',seq:events.length+1,
    data:{name:'rsi_resolve_column',isError:false,meta:{...r.trace,...r.retained,source:'input.xlsx#Sheet!A1:B3'}}})
  const log = events as SessionEvent[]
  const receipt = 'Verified in the deliverable.\nCOLUMN_CHECK '+JSON.stringify({source:'input.xlsx#Sheet!A1:B3',headers:[['Age','Group'],['Group','Age'],['Age','Value']],path:['Group','Age'],column:0})+'\nVERDICT: PASS'
  expect(columnExperience(log,10,'VERDICT: PASS')).toBeUndefined()
  expect(columnExperience(log,10,receipt)?.retained).toEqual([actual.retained])
  expect(columnExperience(log,10,receipt.replace('"column":0','"column":1'))).toBeUndefined()
  events.push({type:'tool/ptc-dispatch',seq:4,data:{name:'rsi_resolve_column',meta:{
    ...actual.trace,...actual.retained,inputHash:sha256('another workbook')}}})
  expect(columnExperience(log,10,receipt)?.retained).toEqual([actual.retained])
})

async function fresh() {
  const root = await mkdtemp(join(tmpdir(),'dsh-column-test-'))
  temps.push(root)
  const store = new MemoryStore(root,{maxFileBytes:2048,maxFiles:12,maxTotalBytes:8192},{keepHistory:false})
  await store.init()
  return store
}

it('recovers an interrupted replacement for an already-open reader, and globally frozen memory refuses writes', async () => {
  const store = await fresh()
  for (const task of ['One','Two']) {
    await store.commit(await store.openDraft(task), {kind:'task',outcome:'FAIL',columnExperience:evidence(task,task)})
  }
  const before = await store.treeHash()
  const ledger = await store.journal()
  await writeFile(join(store.root,'commit.pending.json'), JSON.stringify({v:1,record:{...ledger[1],episode:'interrupted',treeBefore:before,treeAfter:sha256('different')}}))
  await rename(store.canonicalDir,join(store.root,'.backup-abcdef'))
  expect(await store.columnProgram()).toBe('merged-path')
  expect(await store.journal()).toEqual(ledger)
  const frozen = await store.freeze(before)
  expect(frozen).toBe(before)
  await expect(store.openDraft('new')).rejects.toThrow(/frozen/i)
  await store.assertFrozenIntact()
})

it('never executes a model-authored artifact, including one that predates the skill', async () => {
  const store = await fresh()
  const draft = await store.openDraft('spoof')
  await store.writeDraft(draft,skillFile,artifact('merged-band'))
  await expect(store.commit(draft,{kind:'task',outcome:'PASS'})).rejects.toThrow(/managed/)
  expect(await store.columnProgram()).toBe('leaf')
  await mkdir(join(store.canonicalDir,'skills'),{recursive:true})
  await writeFile(join(store.canonicalDir,skillFile),'legacy notes')
  expect(await store.columnProgram()).toBe('leaf')
  for (const task of ['a','b']) {
    await store.commit(await store.openDraft(task),{kind:'task',outcome:'FAIL',columnExperience:evidence(task,task)})
  }
  expect(await readFile(join(store.canonicalDir,skillFile),'utf8')).toBe('legacy notes')
})

it('recovers the matching committed tree before cleaning a stale backup from a different install', async () => {
  const store = await fresh()
  const draft = await store.openDraft('work')
  await store.writeDraft(draft,'note','current')
  const record = await store.commit(draft,{kind:'task',outcome:'PASS'})
  await mkdir(join(store.root,'.backup-ffff'))
  await writeFile(join(store.root,'.backup-ffff','note'),'stale')
  await writeFile(join(store.root,'commit.pending.json'),JSON.stringify({v:1,record:{
    ...record,episode:'next',treeBefore:record.treeAfter,treeAfter:sha256('new version')}}))
  await rename(store.canonicalDir,join(store.root,'.backup-1111'))
  await store.init()
  expect(await store.treeHash()).toBe(record.treeAfter)
  expect(await store.journal()).toEqual([record])
})
