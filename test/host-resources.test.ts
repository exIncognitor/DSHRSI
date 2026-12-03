import {describe,expect,it} from 'vitest'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {findResources,gradeResources,parseResources,resourceFile,runResourceTool} from '../src/engine/host-resources.ts'
import {MemoryStore} from '../src/memory/store.ts'
import {pairedDecision,type TrialInput} from '../src/memory/trial.ts'
import {findForRequest,requestJson} from '../src/host/project-resources.ts'

const tool=(suffix:string,source:string,requires:string[]=[])=>({name:'rsi_ext_'+suffix,description:suffix,source,requires})
const pack=(tools:ReturnType<typeof tool>[])=>JSON.stringify({version:1,actorPrompt:'Prefer decimal output.',tools})
const cell=tool('cell','s=>s.trim()')
const range=tool('range','(s,skills)=>skills.rsi_ext_cell(s)+"!"',[cell.name])
const text=pack([cell,range])
const bundle=parseResources(text)
const rows=[{caseId:'a',group:'target',parent:false,candidate:true},{caseId:'b',group:'retention',parent:true,candidate:true},
  {caseId:'c',group:'boundary',parent:true,candidate:true}]

describe('project tool library',()=>{
  it('selects a batch operation by input type only for a release that opts in',async()=>{
    const releases=JSON.parse(await readFile(new URL('../evidence/host-resources-releases-v1.json',import.meta.url),'utf8'))
    const released=parseResources(JSON.stringify(releases.batch))
    const query='Issue the project receipt for the total inclusive cell count across these independent worksheet reports. Preserve the supplied records exactly for audit.\n```json\n["B2:D6","C7"]\n```'
    expect(findForRequest(released,query).map(t=>t.name)).not.toContain('rsi_ext_batch')
    expect(findForRequest({...released,lookup:'typed-input'},query)[0]?.name).toBe('rsi_ext_batch')
  })
  it('binds one explicit user payload and rejects missing, malformed, ambiguous or oversized inputs',()=>{
    const block=(s:string)=>'```json\n'+s+'\n```'
    expect(requestJson('Calculate.\n'+block('["A1", "B2"]'))).toBe('["A1", "B2"]')
    expect(requestJson(block('  [\r\n  "C9"\r\n] '))).toBe('  [\r\n  "C9"\r\n] ')
    for(const value of ['A1',block('['),block('[]')+'\n'+block('[]'),block(JSON.stringify('a'.repeat(16385)))])
      expect(requestJson(value)).toBeUndefined()
  })
  it('links only declared functions and detects invalid graphs before release',async()=>{
    expect(await runResourceTool(bundle,range.name,' A1 ')).toBe('A1!')
    for(const tools of [[cell,cell],[range],[{...cell,requires:[range.name]},range]])
      expect(()=>parseResources(pack(tools))).toThrow()
    expect(findResources(bundle,'find a worksheet cell').map(t=>t.name)).toEqual([cell.name])
    expect(findResources(bundle,'unrelated')).toEqual([])
  })
  it('provides a fresh bounded guest and a string-only interface',async()=>{
    const exec=async(source:string,arg='')=>runResourceTool(parseResources(pack([tool('probe',source)])),'rsi_ext_probe',arg)
    expect(await exec('()=>[typeof process,typeof require,typeof fetch,typeof Buffer].join(",")')).toBe('undefined,undefined,undefined,undefined')
    const counter='()=>String(globalThis.n=(globalThis.n||0)+1)'
    expect(await exec(counter)).toBe('1')
    expect(await exec(counter)).toBe('1')
    for(const invalid of ['()=>4','()=>{while(true){}}',"()=>'x'.repeat(17000)",
      '()=>String(new ArrayBuffer(8*1024*1024).byteLength)','42','('])
      await expect(exec(invalid)).rejects.toThrow()
    await expect(exec('s=>s','x'.repeat(16385))).rejects.toThrow(/input/)
  })
  it('binds isolated resource snapshots to their grader and ignores unreceipted files',async()=>{
    const root=await mkdtemp(join(tmpdir(),'dshrsi-resource-test-'))
    try{
      const snapshots:TrialInput[]=[]
      const store=new MemoryStore(root,{maxFiles:10,maxFileBytes:8192,maxTotalBytes:16384},{keepHistory:false,
        hostResourceTrial:async input=>{snapshots.push(input);return pairedDecision(input,rows)}})
      await store.init()
      await mkdir(join(store.canonicalDir,'host'),{recursive:true})
      await writeFile(join(store.canonicalDir,resourceFile),'legacy plain note')
      expect(await store.hostResources()).toBeUndefined()
      const draft=await store.openDraft('experiment')
      await store.writeDraft(draft,'unrelated.md','example')
      await store.writeDraft(draft,resourceFile,text)
      await store.commit(draft,{kind:'practice',outcome:'PASS'})
      expect(snapshots[0]).toMatchObject({parent:{},candidate:{[resourceFile]:text}})
      expect(Object.keys(snapshots[0]!.candidate)).toEqual([resourceFile])
      const wave=join(root,'wave')
      await store.snapshotForPractice(wave)
      const next=await store.openDraft('revision')
      const updated=JSON.stringify({...bundle,actorPrompt:'Use the updated protocol.'})
      await store.writeDraft(next,resourceFile,updated)
      await store.commit(next,{kind:'practice',outcome:'PASS'})
      expect((await store.hostResources(wave))?.actorPrompt).toBe(bundle.actorPrompt)
      expect((await store.hostResources())?.actorPrompt).toBe('Use the updated protocol.')
      await store.freeze()
      await store.assertFrozenIntact()
      await writeFile(join(store.canonicalDir,resourceFile),text+' ')
      await expect(store.hostResources()).rejects.toThrow(/receipt/)
      await expect(store.assertFrozenIntact()).rejects.toThrow()
      await expect(gradeResources(undefined,text,async input=>({...pairedDecision(input,rows),candidateHash:'wrong'}))).rejects.toThrow(/Mismatched/)
    }finally{await rm(root,{recursive:true})}
  })
})
