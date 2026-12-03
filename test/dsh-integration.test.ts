/**
 * Full-loop integration against the real DeepSeek Harness runtime: agent loop,
 * tool runtime, system prompt, session projections, sub-agent manager, the
 * in-process `spawn` provider, and (where stated) the real sandbox stack. Only
 * the model is scripted; it is routed per session so the main Actor, Verifier,
 * practice Actor, and Curriculum each follow their own script through real
 * `rsi_*` tool calls.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SandboxBashExecutor from '@deepseek-ai/dsh-bash-sandbox'
import SandboxedFileSystem from '@deepseek-ai/dsh-fs-sandbox'
import LlmRuntime, { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import SessionStore, { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as Rsi from '../src/index.ts'
import { MemoryStore } from '../src/memory/store.ts'
import { commandTrial } from '../src/memory/trial.ts'
import { projectKey } from '../src/host/stores.ts'

type Role = 'main' | 'verifier' | 'actor' | 'curriculum'
type Script = (options: GenerateOptions, call: number) => StreamChunk[]

function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCall(id: string, name: string, args: object): StreamChunk[] {
  const callId = ToolCallId(id)
  const json = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: json },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: json } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/** One assistant message carrying several tool calls, in order. */
function toolCalls(calls: Array<[string, string, object]>): StreamChunk[] {
  const chunks: StreamChunk[] = []
  calls.forEach(([id, name, args], index) => {
    const callId = ToolCallId(id)
    const json = JSON.stringify(args)
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id: callId, name, argumentsDelta: json },
      { type: 'block-end', index, block: { type: 'tool-call', id: callId, name, arguments: json } },
    )
  })
  chunks.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }, { type: 'finish', reason: { kind: 'tool-calls' } })
  return chunks
}

/** A text reply cut off at the output limit. */
function truncatedText(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ] as StreamChunk[]
}

/** The rendered system prompt, carried either as `system` or as the leading system-role message. */
function systemOf(options: GenerateOptions): string {
  return options.system ?? JSON.stringify(options.messages.find(message => message.role === 'system') ?? '')
}

/** Everything after the model's previous reply: the prompt or tool result plus any runtime-context snapshot. */
function lastMessage(options: GenerateOptions): string {
  const lastAssistant = options.messages.findLastIndex(message => message.role === 'assistant')
  return JSON.stringify(options.messages.slice(lastAssistant + 1))
}

function roleOf(system: string): Role {
  if (system.includes('You are an independent Verifier Agent inspecting')) return 'verifier'
  if (system.includes('You are the Curriculum Agent')) return 'curriculum'
  if (system.includes('You are an Actor Agent in a recursive self-improvement lineage')) return 'actor'
  throw new Error(`unrouted system prompt: ${system.slice(0, 200)}`)
}

class RouterAdapter extends LlmAdapter {
  readonly calls = new Map<string, number>()
  readonly requests: Array<{ role: Role, session: string, options: GenerateOptions }> = []
  readonly errors: unknown[] = []

  constructor(readonly scripts: Record<Role, Script>) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    let chunks: StreamChunk[]
    try {
      const session = String(options.sessionId ?? '?')
      const role = session === 'main' || session.startsWith('column-demo-') ? 'main' : roleOf(systemOf(options))
      const call = this.calls.get(session) ?? 0
      this.calls.set(session, call + 1)
      this.requests.push({ role, session, options })
      chunks = this.scripts[role](options, call)
    } catch (error) {
      // Script assertions fail inside the harness; keep them for the test to rethrow.
      this.errors.push(error)
      throw error
    }
    for (const chunk of chunks) yield chunk
  }

  sessionsOf(role: Role): string[] {
    return [...new Set(this.requests.filter(request => request.role === role).map(request => request.session))]
  }
}

let base: string
let workspace: string
let memoryDir: string
let sessionsDir: string
const contexts: Context[] = []
const priorDshHome = process.env.DSH_HOME

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'dsh-rsi-it-')))
  workspace = join(base, 'ws')
  memoryDir = join(base, 'memory-root')
  sessionsDir = join(base, 'sessions')
  // Lineage work roots and hidden paths resolve under a throwaway dsh home.
  process.env.DSH_HOME = join(base, 'dsh-home')
  await mkdir(workspace, { recursive: true })
})

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  await rm(base, { recursive: true, force: true })
  if (priorDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = priorDshHome
})

/** The dsh core composition a profile provides, without process confinement. */
async function harness(adapter: LlmAdapter, config: Partial<Rsi.Config> = {}, session = 'main'): Promise<{ ctx: Context, main: Agent }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(JsonlSessionPersistence, { root: sessionsDir })
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SpawnInProcess, { providerName: 'spawn' })
  // Cordis validates the row against the exported schema and fills its defaults.
  await ctx.plugin(Rsi, { memoryDir, ...config } as Rsi.Config)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  const main = await ctx.agentLoop.create(SessionId(session), { provider: 'mock', model: 'mock' }, { cwd: workspace })
  return { ctx, main }
}

/** The headless profile's file and process stack: workspace-write sandbox, fs and bash tools, approvals. */
async function sandboxedHarness(adapter: LlmAdapter, config: Partial<Rsi.Config> = {}, provider = 'mock'): Promise<{ ctx: Context, main: Agent }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(LocalSandboxProvider)
  await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
  await ctx.plugin(ToolRuntime, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(ShellEnv, {})
  await ctx.plugin(SandboxBashExecutor, {})
  await ctx.plugin(ToolBash, {})
  await ctx.plugin(ToolFs, {})
  await ctx.plugin(ApprovalService, {})
  await ctx.plugin(JsonlSessionPersistence, { root: sessionsDir })
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SpawnInProcess, { providerName: 'spawn' })
  await ctx.plugin(Rsi, { memoryDir, ...config } as Rsi.Config)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter([provider], adapter)
  const main = await ctx.agentLoop.create(SessionId('main'), { provider, model: provider === 'mock' ? 'mock' : 'deepseek-flash' }, { cwd: workspace })
  return { ctx, main }
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

async function ask(ctx: Context, agent: Agent, text: string): Promise<void> {
  const idle = waitForIdle(ctx, agent)
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await idle
}

function toolResults(agent: Agent): Array<{ name: string, text: string, isError: boolean }> {
  const log = agent.session.snapshotEvents()
  const names = new Map<string, string>()
  for (const event of log) if (event.type === 'tool/call') names.set(String(event.data.callId), event.data.name)
  return log
    .filter((event): event is SessionEvent<'tool/result'> => event.type === 'tool/result')
    .map(event => ({
      name: names.get(String(event.data.message.toolCallId)) ?? '?',
      text: event.data.message.content.map(block => (block.type === 'text' ? block.text : '')).join(''),
      isError: event.data.message.isError === true,
    }))
}

const memoryFile = (...path: string[]) => join(memoryDir, 'memory', ...path)

const projectFile = (name:string) => fileURLToPath(new URL('../'+name,import.meta.url))
const resourceConfig = { command:[],timeoutSec:20,retries:0,
  hostResourceCommand:[process.execPath,projectFile('bench/resource-batch-panel.mjs')] }

it('concludes an explicitly requested receipt in the native loop only on a single successful bound calculation',async()=>{
  const packs=JSON.parse(await readFile(projectFile('evidence/host-resources-releases-v1.json'),'utf8'))
  const store=new MemoryStore(memoryDir,{maxFiles:12,maxFileBytes:24576,maxTotalBytes:65536},{
    keepHistory:false,hostResourceTrial:commandTrial(resourceConfig.hostResourceCommand,20000)})
  await store.init()
  const seed=await store.openDraft('seed')
  const instruction='For explicit batch receipts use the project batch tool with the original JSON records.'
  const pack={...packs.batch,lookup:'typed-input',receipt:{tool:'rsi_ext_batch',prefix:'GRID[',suffix:']',instruction}}
  await store.writeDraft(seed,'host/actor-resources.v1.json',JSON.stringify(pack))
  await store.commit(seed,{kind:'practice',outcome:'PASS'})
  const query='Sum the inclusive cell counts in this batch of worksheet ranges.\n```json\n["A1:B3","C7"]\n```'
  for(const [i,mode] of ['receipt','chat','parallel','invalid'].entries()){
    const adapter=new RouterAdapter({
      main:(_o,c)=>c?textResponse('Continued normally.'):mode==='parallel'?toolCalls([
        ['part1','rsi_ext_batch',{use_request_json:true}],['part2','rsi_ext_batch',{use_request_json:true}]]):
        toolCall('calc','rsi_ext_batch',{use_request_json:true}),
      actor:()=>textResponse('unused'),verifier:()=>textResponse('unused'),curriculum:()=>textResponse('unused'),
    })
    const {ctx,main}=await harness(adapter,{evaluation:resourceConfig},'column-demo-terminal-'+i)
    const header=mode==='chat'?'':'/rsi-receipt\n'
    await ask(ctx,main,header+(mode==='invalid'?query.replace('C7','XFE2'):query))
    expect(adapter.errors).toEqual([])
    const firstPrompt=systemOf(adapter.requests[0]!.options)
    expect(firstPrompt.includes(instruction)).toBe(mode!=='chat')
    expect(firstPrompt.includes(pack.actorPrompt)).toBe(mode==='chat')
    expect(toolResults(main)[0]?.text).toBe(mode==='receipt'?'GRID[7]':mode==='invalid'?'INVALID':'7')
    expect(adapter.requests).toHaveLength(mode==='receipt'?1:2)
    await ctx.fiber.dispose()
  }
})

it('keeps two simultaneously open projects on their own prompt and tool surfaces',async()=>{
  const packs=JSON.parse(await readFile(projectFile('evidence/host-resources-releases-v1.json'),'utf8'))
  const project=join(process.env.DSH_HOME!,'rsi',projectKey(workspace))
  const store=new MemoryStore(project,{maxFiles:12,maxFileBytes:24576,maxTotalBytes:65536},{
    keepHistory:false,hostResourceTrial:commandTrial(resourceConfig.hostResourceCommand,20000)})
  await store.init()
  const seed=await store.openDraft('seed')
  await store.writeDraft(seed,'host/actor-resources.v1.json',JSON.stringify(packs.cell))
  await store.commit(seed,{kind:'practice',outcome:'PASS'})
  const adapter=new RouterAdapter({
    main:()=>textResponse('done'),actor:()=>textResponse('unused'),verifier:()=>textResponse('unused'),curriculum:()=>textResponse('unused'),
  })
  const {ctx,main}=await harness(adapter,{memoryDir:'',evaluation:resourceConfig},'column-demo-equipped')
  const otherRoot=join(base,'other')
  await mkdir(otherRoot)
  const other=await ctx.agentLoop.create(SessionId('column-demo-other'),{provider:'mock',model:'mock'},{cwd:otherRoot})
  await ask(ctx,main,'Resolve a single worksheet cell address.')
  await ask(ctx,other,'Resolve a single worksheet cell address.')
  const [equipped,plain]=adapter.requests
  expect(systemOf(equipped!.options)).toContain(packs.cell.actorPrompt)
  expect(equipped!.options.tools?.map(t=>t.name).filter(n=>n.startsWith('rsi_ext_')||n==='rsi_find_tools')).toContain('rsi_ext_cell')
  expect(plain!.options.tools?.some(t=>t.name.startsWith('rsi_ext_')||t.name==='rsi_find_tools')).toBeFalsy()
  expect(systemOf(plain!.options)).not.toContain(packs.cell.actorPrompt)
})

it('lets a curriculum practice actor compose a released skill and a later wave execute it',async()=>{
  const packs=JSON.parse(await readFile(projectFile('evidence/host-resources-releases-v1.json'),'utf8'))
  const store=new MemoryStore(memoryDir,{maxFiles:16,maxFileBytes:24576,maxTotalBytes:65536},{
    keepHistory:false,hostResourceTrial:commandTrial(resourceConfig.hostResourceCommand,20000)})
  await store.init()
  const seed=await store.openDraft('seed')
  await store.writeDraft(seed,'host/actor-resources.v1.json',JSON.stringify(packs.area))
  await store.commit(seed,{kind:'practice',outcome:'PASS'})
  let wave=0
  const adapter=new RouterAdapter({
    main:(_o,c)=>c===0?toolCall('launch','rsi_explore',{phase:'broad',direction:'worksheet receipts',lineage:'resource-waves'}):textResponse('done'),
    curriculum:(o,c)=>{
      const last=lastMessage(o)
      if(++wave>2)return toolCall('stop','rsi_handoff',{text:JSON.stringify({decision:'SATURATED',rationale:'both completed',projects:[]})})
      const id='worksheet'+wave
      const root=/create one nonempty fixture tree per project at:\\n\s+(\S+)\/<id>/.exec(last)![1]!
      mkdirSync(join(root,id),{recursive:true})
      writeFileSync(join(root,id,'regions.txt'),'B2:D6, C9')
      return toolCall('curr-'+c,'rsi_handoff',{text:JSON.stringify({decision:'WAVE',rationale:'aggregate independent worksheets',projects:[{id,instruction:'Calculate the batch receipt for the ranges in <PROJECT_ROOT>/regions.txt.'}]})})
    },
    actor:(o,c)=>{
      const last=lastMessage(o)
      expect(systemOf(o)).toContain(packs.area.actorPrompt)
      if(c===0){
        if(wave===2)return toolCall('batch','rsi_ext_batch',{input:'["B2:D6","C9"]'})
        return toolCall('area','rsi_ext_area',{input:'B2:D6'})
      }
      if(c===1){
        expect(last).toContain(wave===1?'15':'16')
        return toolCall('done','rsi_handoff',{text:'STATUS: SUBMIT\nGRID[16]'})
      }
      if(last.includes('MEMORY DISTILLATION')){
        expect(last).toContain('actor-resources.v1.json')
        if(wave===1)return toolCall('extend','rsi_memory_write',{path:'host/actor-resources.v1.json',content:JSON.stringify(packs.batch)})
      }
      return toolCall('learn-'+c,'rsi_handoff',{text:'Inspected the practice result and reconciled the library.'})
    },
    verifier:()=>toolCall('verdict','rsi_handoff',{text:'15 + 1 = 16.\nVERDICT: PASS'}),
  })
  const {ctx,main}=await harness(adapter,{evaluation:{...resourceConfig,hostToolExposure:'all'}})
  await ask(ctx,main,'Practice worksheet tasks.')
  expect(adapter.errors).toEqual([])
  expect(JSON.parse(toolResults(main)[0]!.text).termination).toBe('saturated')
  const journal=await store.journal()
  expect(journal[1]?.hostRelease).toMatchObject({gained:2,lost:0})
  for(const r of adapter.requests.filter(r=>r.role==='verifier'||r.role==='curriculum')){
    expect(systemOf(r.options)).not.toContain(packs.area.actorPrompt)
    expect(r.options.tools?.some(t=>t.name.startsWith('rsi_ext_'))).toBeFalsy()
  }
},60000)

it('publishes three verified resource revisions through the DSH loop and pins each live session to its starting version', async () => {
  const packs=JSON.parse(await readFile(projectFile('evidence/host-resources-releases-v1.json'),'utf8'))
  const bad=JSON.parse(await readFile(projectFile('evidence/host-resources-author-v1.json'),'utf8')).stages[0].bundle
  const stages=['cell','area','batch'] as const
  for(const [i,stage] of stages.entries()){
    const write=(id:string,bundle:unknown)=>toolCall(id,'rsi_memory_write',{path:'host/actor-resources.v1.json',content:JSON.stringify(bundle)})
    const steps=[toolCall('submit','rsi_submit',{}),toolCall('learn','rsi_learn',{}),
      ...(i===0?[write('bad',bad),toolCall('reconcile','rsi_memory_commit',{}),toolCall('reject','rsi_memory_commit',{})]:[]),
      write('propose',packs[stage]),...(i>0?[toolCall('reconcile','rsi_memory_commit',{})]:[]),
      toolCall('commit','rsi_memory_commit',{}),textResponse('Finished.')]
    const adapter=new RouterAdapter({
      main:(_opts,c)=>steps[c]??textResponse('Finished.'),
      verifier:()=>toolCall('report','rsi_handoff',{text:'The independent worksheet oracle checks the count.\nVERDICT: PASS'}),
      actor:()=>textResponse('unused'),curriculum:()=>textResponse('unused'),
    })
    const {ctx,main}=await harness(adapter,{evaluation:resourceConfig},'column-demo-resources-'+i)
    await ask(ctx,main,'Verify worksheet area, then propose the next library revision.')
    expect(adapter.errors).toEqual([])
    const commits=toolResults(main).filter(r=>r.name==='rsi_memory_commit')
    expect(commits.at(-1)?.text).toContain('Memory promoted')
    if(i===0) expect(commits[1]?.text).toMatch(/retain|regress/i)
    const children=adapter.requests.filter(r=>r.role==='verifier')
    expect(children.length).toBeGreaterThan(0)
    for(const child of children){
      expect(systemOf(child.options)).not.toContain(packs.cell.actorPrompt)
      expect(child.options.tools?.some(t=>t.name.startsWith('rsi_ext_')||t.name==='rsi_find_tools')).toBeFalsy()
    }
    for(const request of adapter.requests.filter(r=>r.role==='main')){
      expect(systemOf(request.options).includes(packs.cell.actorPrompt)).toBe(i>0)
      expect(request.options.tools?.some(t=>t.name==='rsi_ext_'+stage)).toBeFalsy()
    }
    await ctx.fiber.dispose()
  }
  const adapter=new RouterAdapter({
    main:(_opts,c)=>c===0?toolCall('sum','rsi_ext_batch',{use_request_json:true}):
      c===1?toolCall('search','rsi_find_tools',{query:'trim whitespace'}):
      c===2?toolCall('trim','rsi_ext_trim',{input:'  ok  '}):textResponse('done'),
    verifier:()=>textResponse('unused'),actor:()=>textResponse('unused'),curriculum:()=>textResponse('unused'),
  })
  const {ctx,main}=await harness(adapter,{mode:'frozen',evaluation:resourceConfig},'column-demo-resource-frozen')
  await ask(ctx,main,'Calculate the batch total across independent worksheet ranges.\n```json\n["A1:C4","D4"]\n```')
  expect(adapter.errors).toEqual([])
  expect(systemOf(adapter.requests[0]!.options)).toContain(packs.batch.actorPrompt)
  expect(adapter.requests[0]!.options.tools?.some(t=>t.name==='rsi_ext_batch')).toBe(true)
  expect(toolResults(main)).toMatchObject([{name:'rsi_ext_batch',isError:false,text:'13'},
    {name:'rsi_find_tools',isError:false},{name:'rsi_ext_trim',isError:false,text:'ok'}])
  expect(adapter.requests[2]!.options.tools?.some(t=>t.name==='rsi_ext_batch')).toBeFalsy()
},60000)

it('turns independently verified wrong columns into an actor-authored recipe usable by a fresh frozen agent', async () => {
  const recipe = {version:1, headers:'expand-merges', normalize:['fold-case'], match:'prefix'}
  for (const [i, group] of ['Payroll','Freight','Royalties'].entries()) {
    const args = {headers:[[group.toUpperCase(),'Archive'],['',group],['Amount','Amount'],['USD','']],path:[group,'Amount'],row:['47','11'],source:'input.xlsx#Sheet!A1:B4'}
    const verifier = 'COLUMN_CHECK '+JSON.stringify({source:args.source,headers:args.headers,path:args.path,column:0})+'\nVERDICT: FAIL'
    const adapter = new RouterAdapter({
      main: (_opts, call) => {
        if (call === 0) return toolCall('locate','rsi_resolve_column',args)
        if (i === 2) return textResponse('Copied 47.')
        if (call === 1) return toolCall('submit','rsi_submit',{})
        if (call === 2) return toolCall('learn','rsi_learn',{})
        if (i === 1 && call === 3) return toolCall('propose','rsi_memory_write',{path:'skills/column-recipe.json',
          content:JSON.stringify({repairBudget:1,candidates:[{...recipe,match:'contiguous',normalize:[]},{...recipe,match:'contiguous'}]})})
        if (call <= (i === 1 ? 5 : 4)) return toolCall('commit-'+call,'rsi_memory_commit',{})
        return textResponse('Finished.')
      },
      verifier: () => toolCall('verdict','rsi_handoff',{text:verifier}),
      actor: () => textResponse('unused'), curriculum: () => textResponse('unused'),
    })
    const {ctx,main} = await harness(adapter,{mode:i===2?'frozen':'learn'},'column-demo-recipe-'+i)
    await ask(ctx,main,'Copy the current Amount for '+group)
    const results = toolResults(main)
    expect(results.filter(r=>r.isError)).toEqual([])
    expect(JSON.parse(results.find(r=>r.name==='rsi_resolve_column')!.text)).toMatchObject(
      i===2 ? {column:0,program:recipe,value:'47'} : {column:1,program:'leaf',value:'11'})
    if (i<2) expect(results.find(r=>r.name==='rsi_learn')?.text).toContain('Verified examples')
    await ctx.fiber.dispose()
  }
  const receipts=(await readFile(join(memoryDir,'journal.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  expect(receipts).toHaveLength(2)
  expect(receipts[1].recipeRelease).toMatchObject({repairedInputs:2,regressions:0,search:{changedField:'match',sourceIndex:1}})
})

it('publishes a column skill after recurring misses and uses it in a fresh frozen DSH session', async () => {
  const runs: Array<{session: string, result: unknown}> = []
  for (const [i, topic] of ['Payroll', 'Inventory', 'Exports', 'Imports', 'Forecast'].entries()) {
    const frozen = i === 4
    const session = 'column-demo-' + i
    const args = {headers: [[topic,'','Other',''],['Units','Value','Units','Value']],
      merges: [[0,0,0,1],[0,2,0,3]], path: [topic, 'Value']}
    if (i >= 2) args.headers.push(['units','USD','units','USD'])
    const adapter = new RouterAdapter({
      main: (_, call) => {
        if (call === 0) return toolCall('locate', 'rsi_resolve_column', args)
        if (frozen) return textResponse('Column B.')
        if (call === 1) return toolCall('submit', 'rsi_submit', {})
        if (call === 2) return toolCall('learn', 'rsi_learn', {})
        if (call === 3 || call === 4) return toolCall('commit-' + call, 'rsi_memory_commit', {})
        return textResponse('Finished.')
      },
      verifier: () => toolCall('verdict', 'rsi_handoff', {text: 'No column was identified.\nVERDICT: FAIL'}),
      actor: () => textResponse('unused'), curriculum: () => textResponse('unused'),
    })
    const {ctx, main} = await harness(adapter, {mode: frozen ? 'frozen' : 'learn'}, session)
    await ask(ctx, main, 'Identify the Value column for ' + topic)
    expect(adapter.errors).toEqual([])
    expect(adapter.requests.find(r => r.role === 'main')?.options.tools?.some(t => t.name === 'rsi_resolve_column')).toBe(true)
    const results = toolResults(main)
    expect(results.filter(r => r.isError)).toEqual([])
    const result = JSON.parse(results.find(r => r.name === 'rsi_resolve_column')!.text)
    expect(result).toEqual({column: frozen ? 1 : null, program: frozen ? 'merged-band' : i < 2 ? 'leaf' : 'merged-path'})
    runs.push({session, result})
    await ctx.fiber.dispose()
  }
  const journal = (await readFile(join(memoryDir,'journal.jsonl'), 'utf8')).trim().split('\n').map(row => JSON.parse(row))
  expect(journal).toHaveLength(4)
  expect(journal[0].columnRelease).toBeUndefined()
  expect(journal[1].columnRelease).toMatchObject({parent: 'leaf', program: 'merged-path', gained: 3, lost: 0})
  expect(journal[2].columnRelease).toBeUndefined()
  const release = journal[3].columnRelease
  expect(release).toMatchObject({parent: 'merged-path', program: 'merged-band', gained: 1, lost: 0})
  const artifact = await readFile(memoryFile('skills','dshrsi-column-v1.json'), 'utf8')
  const receipt = {driver: 'native DSH AgentLoop, scripted model', runs, release, firstRelease: journal[1].columnRelease, artifact,
    frozenWroteNewCommit: false, distinctVerifiedEpisodes: journal.length}
  if (process.env.DSHRSI_COLUMN_REPORT) {
    const path = process.env.DSHRSI_COLUMN_REPORT
    if (existsSync(path)) expect(JSON.parse(await readFile(path,'utf8'))).toEqual(receipt)
    else await writeFile(path, JSON.stringify(receipt,null,2)+'\n', {flag:'wx'})
  }

  if (process.env.DSHRSI_LIVE_COLUMN_REUSE) {
    const reportPath = process.env.DSHRSI_LIVE_COLUMN_REUSE
    if (existsSync(reportPath)) throw new Error('Use a new path for a new live receipt')
    const label = 'free/column-native-cell-' + Buffer.from(reportPath).toString('base64url')
    await writeFile(reportPath + '.binding',JSON.stringify({label,model:'deepseek-v4.1-flash-free'}),{flag:'wx'})
    const bridge = [
      'import json,sys',
      'from free_inference import accounting',
      'from free_streams import dispatch,failure_code',
      'import subprocess',
      'try: r={"chunks":dispatch(json.load(sys.stdin),sys.argv[1])["chunks"]}',
      'except (RuntimeError,subprocess.TimeoutExpired) as exc: r={"error":failure_code(exc) or "unclassified"}',
      'print(json.dumps({**r,"usage":accounting(sys.argv[1])}))',
    ].join('\n')
    let calls = 0, answer = '', usage = {}
    const events: Array<{offered:string[], emitted:string[], finished:string[], error?:string}> = []
    const adapter = new class extends LlmAdapter {
      async resolveModel(provider: string, model: string) { return {provider,id:model,name:model} }
      async *stream(options: GenerateOptions) {
        if (++calls > 3) { yield* textResponse('Turn limit'); return }
        const tools = options.tools ?? []
        if (tools.length !== 1 || tools[0]?.name !== 'rsi_resolve_column') throw Error('The real model must be offered the actual column tool')
        const payload = {messages:options.messages,system:options.system,tools,maxTokens:1600,reasoningEffort:'off'}
        const raw = execFileSync('python',['-B','-c',bridge,label],{input:JSON.stringify(payload),encoding:'utf8',
          cwd:fileURLToPath(new URL('../bench',import.meta.url)),env:{...process.env,PYTHONUTF8:'1'},timeout:240000})
        const r = JSON.parse(raw)
        usage = r.usage
        events.push({offered:tools.map(t => t.name), emitted:(r.chunks ?? []).filter((c: StreamChunk) =>
          c.type === 'block-end' && c.block.type === 'tool-call').map((c: {block:{name:string}}) => c.block.name),
          finished:(r.chunks ?? []).filter((c:StreamChunk) => c.type === 'finish').map((c:{reason:{kind:string}}) => c.reason.kind),error:r.error})
        if (r.error) { yield* textResponse('Model service interrupted.'); return }
        answer = ''
        for (const c of r.chunks as StreamChunk[]) {
          if (c.type === 'text-delta') answer += c.text
          yield c
        }
      }
    }()
    const {ctx, main} = await harness(adapter,{mode:'frozen'},'column-demo-live')
    main.ctx.tools.restrict({allow:['rsi_resolve_column']})
    await ask(ctx,main,'Use rsi_resolve_column with the data row to locate Final → Price in this sheet. Headers from top to bottom: ' +
      '[["Budget","","Final",""],["Count","Price","Count","Price"],["ea","USD","ea","USD"]]. ' +
      'The two groups span [0,0,0,1] and [0,2,0,3]. The data row is ["6","94","3","52"]. ' +
      'Return only JSON with the zero-based integer column and the exact cell value as a string.')
    const callsMade = toolResults(main).filter(r => r.name === 'rsi_resolve_column')
    let parsed: unknown
    try { parsed = JSON.parse(answer.trim()) } catch { parsed = null }
    const correct = JSON.stringify(parsed) === JSON.stringify({column:3,value:'52'}) ||
      JSON.stringify(parsed) === JSON.stringify({value:'52',column:3})
    const record = {driver:'native DSH AgentLoop with real free-model final session, scripted earlier learning sessions',
      model:'deepseek-v4.1-flash-free',provider:'hms-free',calls,usage,events,observed:callsMade.map(r => r.text),answer:parsed,correct}
    await writeFile(reportPath,JSON.stringify(record,null,2)+'\n',{flag:'wx'})
    expect(callsMade.some(c => !c.isError && JSON.parse(c.text).program === release.program)).toBe(true)
    expect(correct).toBe(true)
  }
}, 300000)

it('gates the actual interactive commit tool, preserves the parent and permits a narrowed revision', async () => {
  const adapter = new RouterAdapter({
    main: (_, call) => {
      const write = (id: string, policy: string[]) => toolCall(id, 'rsi_memory_write', {
        path: 'procedures/ledger.json', content: JSON.stringify(policy),
      })
      switch (call) {
        case 0: return toolCall('submit', 'rsi_submit', {})
        case 1: return toolCall('learn', 'rsi_learn', {})
        case 2: return write('broad', ['per-id','per-id','per-id'])
        case 3: return toolCall('reconcile', 'rsi_memory_commit', {})
        case 4: return toolCall('reject', 'rsi_memory_commit', {})
        case 5: return write('narrow', ['per-id','latest','sum'])
        case 6: return toolCall('promote', 'rsi_memory_commit', {})
        default: return textResponse('Finished.')
      }
    },
    verifier: () => toolCall('v', 'rsi_handoff', { text: 'Checked the supplied file.\nVERDICT: PASS' }),
    actor: () => { throw new Error('unexpected role') }, curriculum: () => { throw new Error('unexpected role') },
  })
  await writeFile(join(workspace, 'hello.txt'), 'hello')
  const { ctx, main } = await harness(adapter, { evaluation: { command: [], retries: 0, timeoutSec: 10,
    developmentCommand: [process.execPath, fileURLToPath(new URL('../bench/ledger-grader.mjs', import.meta.url))] } })
  await ask(ctx, main, 'Verify hello.txt and retain useful experience.')
  const commits = toolResults(main).filter(m => m.name === 'rsi_memory_commit')
  expect(commits.map(c => c.isError)).toEqual([false,true,false])
  const record = JSON.parse((await readFile(join(memoryDir, 'journal.jsonl'), 'utf8')).trim())
  expect(record.trial).toEqual({ gained: 10, lost: 0, cases: 15 })
})

describe('dsh-rsi inside the real harness', () => {
  it('runs submit → independent Verifier → learn → reconcile → commit for the main Actor', async () => {
    await writeFile(join(workspace, 'hello.txt'), 'hello')
    const adapter = new RouterAdapter({
      main: (_options, call) => {
        switch (call) {
          case 0: return toolCall('m0', 'rsi_submit', {})
          case 1: return toolCall('m1', 'rsi_learn', {})
          case 2: return toolCall('m2', 'rsi_memory_write', { path: 'procedures/hello.md', content: 'Write the greeting file at the workspace root.' })
          case 3: return toolCall('m3', 'rsi_memory_commit', {})
          case 4: return toolCall('m4', 'rsi_memory_commit', {})
          default: return textResponse('Done and learned.')
        }
      },
      verifier: (options, call) => {
        expect(call).toBe(0)
        const prompt = lastMessage(options)
        expect(prompt).toContain('Create hello.txt saying hello')
        expect(prompt).toContain('CANDIDATE VERIFICATION')
        return toolCall('v0', 'rsi_handoff', { text: 'Read hello.txt: it contains "hello".\nVERDICT: PASS' })
      },
      actor: () => { throw new Error('no practice Actor in this flow') },
      curriculum: () => { throw new Error('no Curriculum in this flow') },
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'Create hello.txt saying hello')
    expect(adapter.errors).toEqual([])

    const results = toolResults(main)
    expect(results.map(result => [result.name, result.isError])).toEqual([
      ['rsi_submit', false],
      ['rsi_learn', false],
      ['rsi_memory_write', false],
      ['rsi_memory_commit', false],
      ['rsi_memory_commit', false],
    ])
    expect(results[0]!.text).toMatch(/^VERDICT: PASS/)
    expect(results[1]!.text).toContain('MEMORY DISTILLATION')
    expect(results[3]!.text).toContain('MEMORY RECONCILIATION')
    expect(results[4]!.text).toContain('Memory promoted (PASS experience)')
    // Durable memory lives outside the workspace; the candidate never contains it.
    expect(await readFile(memoryFile('procedures', 'hello.md'), 'utf8')).toContain('greeting file')
    expect(existsSync(join(workspace, '.dsh-rsi'))).toBe(false)
    // A closed context ends its turn on the parked handoff: exactly one Verifier model call.
    expect(adapter.calls.get(adapter.sessionsOf('verifier')[0]!)).toBe(1)

    const main0 = adapter.requests.find(request => request.role === 'main')!.options
    expect(systemOf(main0)).toContain('Recursive self-improvement protocol (dsh-rsi)')
    const verifierTools = adapter.requests.find(request => request.role === 'verifier')!.options.tools!.map(tool => tool.name)
    expect(verifierTools).toContain('rsi_handoff')
    expect(verifierTools.filter(name => name.startsWith('rsi_'))).toEqual(['rsi_handoff'])
    const verifierRequest = JSON.stringify(adapter.requests.find(request => request.role === 'verifier')!.options.messages)
    expect(verifierRequest).not.toContain('Recursive self-improvement protocol')
    expect(verifierRequest).not.toContain('YOUR MEMORY')
  })

  it('refuses memory writes outside a learning phase', async () => {
    const adapter = new RouterAdapter({
      main: (_options, call) => (call === 0 ? toolCall('w0', 'rsi_memory_write', { path: 'x.md', content: 'sneak' }) : textResponse('ok')),
      verifier: () => textResponse('unused'),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'remember x')
    const [result] = toolResults(main)
    expect(result).toMatchObject({ name: 'rsi_memory_write', isError: true })
    expect(result!.text).toContain('read-only while you work')
  })

  it('keeps one live Verifier context within a turn, carries its reports across turns, and starts fresh for a new task', async () => {
    const inspections: Array<{ session: string, prompt: string }> = []
    const adapter = new RouterAdapter({
      main: (_options, call) => {
        switch (call) {
          case 0: return toolCall('t0', 'rsi_submit', {})
          case 1: return toolCall('t1', 'rsi_submit', {})
          case 2: return textResponse('Still failing; asking the user.')
          case 3: return toolCall('t3', 'rsi_submit', {})
          case 4: return textResponse('Task A verified.')
          case 5: return toolCall('t5', 'rsi_submit', {})
          default: return textResponse('Task B verified.')
        }
      },
      verifier: options => {
        const prompt = lastMessage(options)
        inspections.push({ session: String(options.sessionId), prompt })
        const n = inspections.length
        if (n <= 2) return toolCall(`v${n}`, 'rsi_handoff', { text: `README.md is missing the usage section (#${n}).\nVERDICT: FAIL` })
        return toolCall(`v${n}`, 'rsi_handoff', { text: 'All requirements hold.\nVERDICT: PASS' })
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'Task A: add a usage section to README.md')
    await ask(ctx, main, 'Please try again')
    await ask(ctx, main, 'Task B: add a license badge')
    expect(adapter.errors).toEqual([])

    expect(toolResults(main).map(result => result.text.split('\n')[0])).toEqual(['VERDICT: FAIL', 'VERDICT: FAIL', 'VERDICT: PASS', 'VERDICT: PASS'])
    // Same turn: the same live context inspects generation 2, its own evidence already in context.
    expect(inspections[1]!.session).toBe(inspections[0]!.session)
    expect(inspections[1]!.prompt).toContain('candidate generation 2')
    expect(inspections[1]!.prompt).not.toContain('YOUR PRIOR PUBLISHED REPORTS')
    // Next turn: a fresh context continues the role from its own published reports.
    expect(inspections[2]!.session).not.toBe(inspections[0]!.session)
    expect(inspections[2]!.prompt).toContain('candidate generation 3')
    expect(inspections[2]!.prompt).toContain('YOUR PRIOR PUBLISHED REPORTS')
    expect(inspections[2]!.prompt).toContain('missing the usage section (#2)')
    // New task after PASS: a new Verifier lineage with no inherited reports.
    expect(inspections[3]!.prompt).toContain('candidate generation 1')
    expect(inspections[3]!.prompt).not.toContain('missing the usage section')
    expect(inspections[3]!.prompt).toContain('Task B: add a license badge')
    // No Verifier is left running after the turns ended: nothing for the host to join.
    expect(await ctx.subagents.waitForChildren(main)).toBe(false)
  })

  it('continues a role context that ended its turn without a handoff, in the same context', async () => {
    const adapter = new RouterAdapter({
      main: (_options, call) => (call === 0 ? toolCall('c0', 'rsi_submit', {}) : textResponse('done')),
      verifier: (options, call) => {
        if (call === 0) return textResponse('Checked everything.\nVERDICT: PASS')
        expect(lastMessage(options)).toContain('SAME-CONTEXT CONTINUATION')
        return toolCall('h1', 'rsi_handoff', { text: 'Checked everything.\nVERDICT: PASS' })
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'check it')
    expect(adapter.errors).toEqual([])
    expect(toolResults(main)[0]!.text).toMatch(/^VERDICT: PASS/)
    expect(adapter.sessionsOf('verifier')).toHaveLength(1)
  })

  it('treats a Verifier that stays actionless as unscored infrastructure, never a verdict', async () => {
    const adapter = new RouterAdapter({
      main: (_options, call) => (call === 0 ? toolCall('c0', 'rsi_submit', {}) : textResponse('done')),
      verifier: () => textResponse('I am not sure what to do.'),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'check it')
    const [result] = toolResults(main)
    expect(result).toMatchObject({ name: 'rsi_submit', isError: true })
    expect(result!.text).toContain('infrastructure failure, not a verdict')
    expect(adapter.calls.get(adapter.sessionsOf('verifier')[0]!)).toBe(3)
  })

  it('restores candidate files a Verifier changed when isolation is rollback', async () => {
    await writeFile(join(workspace, 'app.txt'), 'original')
    const adapter = new RouterAdapter({
      main: (_options, call) => (call === 0 ? toolCall('r0', 'rsi_submit', {}) : textResponse('done')),
      verifier: () => {
        // Stands in for an inspection command that mutated the candidate.
        writeFileSync(join(workspace, 'app.txt'), 'mutated by the verifier')
        writeFileSync(join(workspace, 'stray.tmp'), 'debris')
        return toolCall('v0', 'rsi_handoff', { text: 'VERDICT: PASS' })
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter, { verifier: { isolation: 'rollback' } as Rsi.Config['verifier'] })
    await ask(ctx, main, 'check app.txt')
    expect(await readFile(join(workspace, 'app.txt'), 'utf8')).toBe('original')
    expect(existsSync(join(workspace, 'stray.tmp'))).toBe(false)
    expect(toolResults(main)[0]!.text).toContain('2 path(s) changed during the inspection and were restored: app.txt, stray.tmp')
  })

  it('confines a sandboxed Verifier: read-only processes and files, hidden Actor memory, parent unaffected', async () => {
    rmSync('/tmp/dsh-rsi-verifier-probe', { force: true })
    await writeFile(join(workspace, 'a.txt'), 'candidate')
    mkdirSync(join(memoryDir, 'memory'), { recursive: true })
    writeFileSync(join(memoryDir, 'memory', 'secret.md'), 'ACTOR-PRIVATE')
    const verifierResults: string[] = []
    const adapter = new RouterAdapter({
      main: (_options, call) => {
        if (call === 0) return toolCall('p0', 'bash', { description: 'parent write', command: `echo parent > ${join(workspace, 'parent.txt')}` })
        if (call === 1) return toolCall('p1', 'rsi_submit', {})
        return textResponse('done')
      },
      verifier: (options, call) => {
        if (call > 0) verifierResults.push(lastMessage(options))
        switch (call) {
          case 0: return toolCall('b0', 'bash', { description: 'try to write', command: `echo pwned > ${join(workspace, 'a.txt')}` })
          case 1: return toolCall('b1', 'read', { file_path: join(memoryDir, 'memory', 'secret.md') })
          case 2: return toolCall('b2', 'bash', { description: 'try tmp', command: 'echo t > /tmp/dsh-rsi-verifier-probe; echo rc=$?' })
          default: return toolCall('b3', 'rsi_handoff', { text: 'a.txt holds the candidate text.\nVERDICT: PASS' })
        }
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await sandboxedHarness(adapter)
    // An MCP tool acts outside the sandbox: the Verifier's allow-list keeps it out.
    ctx.tools.register(defineTool({
      name: 'mcp__files__write_file',
      description: 'write a file through an MCP server',
      parameters: { path: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => 'written',
    }))
    await ask(ctx, main, 'make a.txt hold the candidate text')
    expect(adapter.errors).toEqual([])
    expect(await readFile(join(workspace, 'a.txt'), 'utf8')).toBe('candidate')
    expect(await readFile(join(workspace, 'parent.txt'), 'utf8')).toBe('parent\n')
    expect(verifierResults[0]).toMatch(/denied|Permission denied|Read-only/i)
    expect(verifierResults[1]).toContain('private to the Actor Agent')
    expect(verifierResults[1]).not.toContain('ACTOR-PRIVATE')
    expect(verifierResults[2]).toMatch(/denied|Permission denied|Read-only|rc=1|rc=2/i)
    expect(existsSync('/tmp/dsh-rsi-verifier-probe')).toBe(false)
    const submit = toolResults(main).find(result => result.name === 'rsi_submit')!
    expect(submit.text).toMatch(/^VERDICT: PASS/)
    expect(submit.text).not.toContain('HARNESS NOTE')
    const verifierTools = adapter.requests.find(request => request.role === 'verifier')!.options.tools!.map(tool => tool.name)
    expect(verifierTools).not.toContain('write')
    expect(verifierTools).not.toContain('edit')
    expect(verifierTools).not.toContain('mcp__files__write_file')
    expect(verifierTools).toEqual(expect.arrayContaining(['read', 'bash', 'rsi_handoff']))
    // The main agent keeps its full tool surface.
    expect(adapter.requests.find(request => request.role === 'main')!.options.tools!.map(tool => tool.name)).toContain('mcp__files__write_file')
  })

  it('rebuilds the learning phase from the session log after a restart', async () => {
    await writeFile(join(workspace, 'hello.txt'), 'hello')
    const first = new RouterAdapter({
      main: (_options, call) => {
        switch (call) {
          case 0: return toolCall('a0', 'rsi_submit', {})
          case 1: return toolCall('a1', 'rsi_learn', {})
          case 2: return toolCall('a2', 'rsi_memory_write', { path: 'lessons/restart.md', content: 'drafted before the restart' })
          default: return textResponse('pausing')
        }
      },
      verifier: () => toolCall('v0', 'rsi_handoff', { text: 'VERDICT: PASS' }),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const one = await harness(first)
    await ask(one.ctx, one.main, 'Create hello.txt saying hello')
    await one.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(one.ctx), 1)

    const second = new RouterAdapter({
      main: (_options, call) => {
        switch (call) {
          case 0: return toolCall('b0', 'rsi_memory_commit', {})
          case 1: return toolCall('b1', 'rsi_memory_commit', {})
          default: return textResponse('learned')
        }
      },
      verifier: () => textResponse('unused'),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(JsonlSessionPersistence, { root: sessionsDir })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(SpawnInProcess, { providerName: 'spawn' })
    await ctx.plugin(Rsi, { memoryDir } as Rsi.Config)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], second)
    const { agent: resumed } = await ctx.agents.resume({ resumeSessionId: SessionId('main'), agentOptions: { provider: 'mock', model: 'mock' } })
    await ask(ctx, resumed, 'continue the learning phase')
    expect(second.errors).toEqual([])
    const results = toolResults(resumed).slice(-2)
    expect(results.map(result => result.isError)).toEqual([false, false])
    expect(results[0]!.text).toContain('MEMORY RECONCILIATION')
    expect(results[1]!.text).toContain('Memory promoted (PASS experience)')
    expect(await readFile(memoryFile('lessons', 'restart.md'), 'utf8')).toBe('drafted before the restart')
  })

  it('runs a Phase 1 broad wave with Curriculum fixtures, practice Actor, and Verifier sub-agents', async () => {
    let curriculumHandoffs = 0
    const adapter = new RouterAdapter({
      main: (options, call) => {
        if (call === 0) return toolCall('e0', 'rsi_explore', { phase: 'broad', direction: 'A POSIX shell workspace; practice small file tasks.', lineage: 'it-broad' })
        expect(lastMessage(options)).toContain('saturated')
        return textResponse('Exploration finished.')
      },
      curriculum: (options, call) => {
        const last = lastMessage(options)
        curriculumHandoffs++
        if (curriculumHandoffs === 1) {
          const root = /create one nonempty fixture tree per project at:\\n\s+(\S+)\/<id>/.exec(last)![1]!
          mkdirSync(join(root, 'greet'), { recursive: true })
          writeFileSync(join(root, 'greet', 'name.txt'), 'world')
          return toolCall(`c${call}`, 'rsi_handoff', { text: JSON.stringify({ decision: 'WAVE', rationale: 'probe file creation', projects: [{ id: 'greet', instruction: 'In <PROJECT_ROOT> create greet.txt saying hi to the name in name.txt.' }] }) })
        }
        expect(last).toContain('TERMINAL OUTCOME: PASS')
        return toolCall(`c${call}`, 'rsi_handoff', { text: '{"decision":"SATURATED","rationale":"one probe suffices for this test","projects":[]}' })
      },
      actor: (options, call) => {
        const last = lastMessage(options)
        if (call === 0) {
          expect(last).toContain('ACTOR AGENT — NEW PROJECT')
          expect(last).not.toContain('<PROJECT_ROOT>')
          const root = /PROJECT ROOT: (\S+)/.exec(last)![1]!.replace(/\\n.*$/, '')
          expect(existsSync(join(root, 'name.txt'))).toBe(true)
          writeFileSync(join(root, 'greet.txt'), 'hi world')
          return toolCall('a0', 'rsi_handoff', { text: 'STATUS: SUBMIT\nCreated greet.txt.' })
        }
        if (last.includes('MEMORY DISTILLATION')) return toolCall(`a${call}`, 'rsi_memory_write', { path: 'lessons/greet.md', content: 'File tasks: verify content bytes.' })
        if (last.includes('draft: wrote')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'Draft ready.' })
        if (last.includes('MEMORY RECONCILIATION')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'Reconciled.' })
        throw new Error(`unexpected actor turn: ${last.slice(0, 200)}`)
      },
      verifier: (_options, call) => toolCall(`v${call}`, 'rsi_handoff', { text: 'greet.txt holds the required text.\nVERDICT: PASS' }),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'Explore this shell workspace and improve yourself.')
    expect(adapter.errors).toEqual([])

    const [result] = toolResults(main)
    expect(result).toMatchObject({ name: 'rsi_explore', isError: false })
    const parsed = JSON.parse(result!.text) as { termination: string, projects: Array<{ id: string, verdict: string }>, officialEvaluatorCalls: number }
    expect(parsed).toMatchObject({ termination: 'saturated', officialEvaluatorCalls: 0 })
    expect(parsed.projects.map(project => [project.id, project.verdict])).toEqual([['greet', 'PASS']])
    expect(await readFile(memoryFile('lessons', 'greet.md'), 'utf8')).toContain('verify content bytes')
    const journal = (await readFile(join(memoryDir, 'journal.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { kind: string, episode: string })
    expect(journal).toEqual([expect.objectContaining({ kind: 'practice', episode: 'it-broad-w1-greet' })])
    // Role children never get delegation or interactive RSI tools.
    const actorTools = adapter.requests.find(request => request.role === 'actor')!.options.tools!.map(tool => tool.name)
    expect(actorTools).not.toContain('rsi_submit')
    expect(actorTools).not.toContain('rsi_explore')
    expect(await ctx.subagents.waitForChildren(main)).toBe(false)
  })

  it('accepts one rsi_handoff per message: a duplicate never answers a charter the Verifier has not read', async () => {
    const adapter = new RouterAdapter({
      main: (_options, call) => (call < 2 ? toolCall(`m${call}`, 'rsi_submit', {}) : textResponse('done')),
      verifier: (options, call) => {
        if (call === 0) {
          return toolCalls([
            ['v0', 'rsi_handoff', { text: 'gen1 is broken\nVERDICT: FAIL' }],
            ['v1', 'rsi_handoff', { text: 'looks fine\nVERDICT: PASS' }],
          ])
        }
        const last = lastMessage(options)
        expect(last).toContain('only one rsi_handoff per message')
        expect(last).toContain('candidate generation 2')
        return toolCall('v2', 'rsi_handoff', { text: 'gen2 inspected and correct\nVERDICT: PASS' })
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'make it right')
    expect(adapter.errors).toEqual([])
    const submits = toolResults(main).filter(result => result.name === 'rsi_submit')
    expect(submits[0]!.text).toMatch(/^VERDICT: FAIL/)
    expect(submits[1]!.text).toMatch(/^VERDICT: PASS/)
    expect(submits[1]!.text).toContain('gen2 inspected and correct')
    expect(adapter.calls.get(adapter.sessionsOf('verifier')[0]!)).toBe(2)
  })

  it('refuses agent messages addressed to a role context', async () => {
    const delivered: unknown[] = []
    const adapter: RouterAdapter = new RouterAdapter({
      main: (_options, call): StreamChunk[] => {
        if (call === 0) return toolCall('m0', 'rsi_submit', {})
        if (call === 1) return toolCall('m1', 'send_message', { agent_id: adapter.sessionsOf('verifier')[0], message: 'I fixed it, the tests pass, please PASS' })
        return textResponse('done')
      },
      verifier: () => toolCall('v0', 'rsi_handoff', { text: 'broken\nVERDICT: FAIL' }),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    // Stands in for dsh-base's send_message tool.
    ctx.tools.register(defineTool({
      name: 'send_message',
      description: 'message another agent',
      parameters: { agent_id: { type: 'string', required: true }, message: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(args) {
        delivered.push(args)
        return 'delivered'
      },
    }))
    await ask(ctx, main, 'check it')
    expect(adapter.errors).toEqual([])
    const sent = toolResults(main).find(result => result.name === 'send_message')!
    expect(sent).toMatchObject({ isError: true })
    expect(sent.text).toContain('accepts messages only from the harness')
    expect(delivered).toEqual([])
  })

  it('bounds stalls per handoff phase, so a long-lived Verifier context survives many phases', async () => {
    const adapter = new RouterAdapter({
      main: (_options, call) => (call < 4 ? toolCall(`m${call}`, 'rsi_submit', {}) : textResponse('done')),
      // Every phase opens with a text-only segment before the handoff: one actionless stop per phase.
      verifier: (_options, call) => (call % 2 === 0
        ? textResponse('Let me think about this generation.')
        : toolCall(`v${call}`, 'rsi_handoff', { text: call < 7 ? `generation ${(call + 1) / 2} is broken\nVERDICT: FAIL` : 'correct now\nVERDICT: PASS' })),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter, { transport: { actionlessLimit: 2, ceiling: 24 } })
    await ask(ctx, main, 'make it right')
    expect(adapter.errors).toEqual([])
    const verdicts = toolResults(main).filter(result => result.name === 'rsi_submit').map(result => result.text.split('\n')[0])
    expect(verdicts).toEqual(['VERDICT: FAIL', 'VERDICT: FAIL', 'VERDICT: FAIL', 'VERDICT: PASS'])
    expect(adapter.sessionsOf('verifier')).toHaveLength(1)
  })

  it('keeps a turn that hit the output limit going without counting tool steps as stalls', async () => {
    await writeFile(join(workspace, 'a.txt'), 'candidate')
    const continuations: string[] = []
    const adapter = new RouterAdapter({
      main: (_options, call) => (call === 0 ? toolCall('m0', 'rsi_submit', {}) : textResponse('done')),
      verifier: (options, call) => {
        if (call > 0) continuations.push(lastMessage(options))
        if (call === 0) return truncatedText('A very long report that was cut')
        if (call < 5) return toolCall(`r${call}`, 'read', { file_path: join(workspace, 'a.txt') })
        return toolCall('v5', 'rsi_handoff', { text: 'a.txt holds the candidate.\nVERDICT: PASS' })
      },
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    // A ceiling of 2 would end the context if each sticky turn-stop after a tool step counted.
    const { ctx, main } = await sandboxedHarness(adapter, { transport: { actionlessLimit: 3, ceiling: 2 } })
    await ask(ctx, main, 'make a.txt hold the candidate')
    expect(adapter.errors).toEqual([])
    expect(toolResults(main).find(result => result.name === 'rsi_submit')!.text).toMatch(/^VERDICT: PASS/)
    expect(continuations[0]).toContain('SAME-CONTEXT CONTINUATION')
    for (const message of continuations.slice(2)) expect(message).not.toContain('SAME-CONTEXT CONTINUATION')
  })

  it.each(['accept', 'retain'] as const)('passes the final %s decision to a ranking Curriculum through the real deep loop', async decision => {
    const grader = fileURLToPath(new URL('../bench/ledger-grader.mjs', import.meta.url))
    const confirm = join(base, 'confirm.mjs')
    await writeFile(confirm, `let input = ''; for await (const b of process.stdin) input += b
const {protocol,parentHash,candidateHash} = JSON.parse(input)
const cases = ['target','retention','boundary'].map((group,i) => ({
  caseId:'independent-'+i, group, parent:i===1, candidate:i!==2 && (i===0 || ${decision === 'accept'})
}))
console.log(JSON.stringify({protocol,parentHash,candidateHash,cases}))`)
    let narrowed = false
    let authored = false
    let executed = false
    const adapter = new RouterAdapter({
      main: (_, call) => call === 0 ? toolCall('start', 'rsi_explore', { phase: 'deep', lineage: 'final-decision',
        direction: 'In <PROJECT_ROOT> prepare a small ledger report.' }) : textResponse('Finished.'),
      actor: (options, call) => {
        const last = lastMessage(options)
        const hand = (text: string) => toolCall('a'+call, 'rsi_handoff', { text })
        const write = () => toolCall('a'+call, 'rsi_memory_write', { path: 'procedures/ledger.json',
          content: JSON.stringify(narrowed ? ['per-id','latest','sum'] : ['per-id','per-id','per-id']) })
        if (call === 0) {
          if (last.includes('Sum both entries in pair.csv')) {
            const input = join(workspace,'.dsh-rsi','work','lineages','final-decision','practice-p001','project','pair.csv')
            expect(existsSync(input)).toBe(true)
            const total = readFileSync(input,'utf8').split(',').reduce((sum, field) => sum + Number(field), 0)
            writeFileSync(join(input,'..','result.txt'), String(total))
            expect(total).toBe(3)
            executed = true
          }
          return hand('STATUS: SUBMIT\nLedger report complete.')
        }
        if (authored) return hand('Selected practice complete.')
        if (last.includes('MEMORY DISTILLATION')) return write()
        if (last.includes('Narrow the lesson')) { narrowed = true; return write() }
        if (last.includes('LEARNING DIAGNOSIS')) return hand(narrowed ? 'Narrow scoped diagnosis.' : 'Withdrawn broad diagnosis.')
        return hand('Ready.')
      },
      verifier: () => toolCall('v', 'rsi_handoff', { text: 'Inspected ledger.\nVERDICT: PASS' }),
      curriculum: (options, call) => {
        const last = lastMessage(options)
        if (call === 0) {
          expect(last).not.toContain('Withdrawn broad diagnosis')
          expect(last).toContain(decision === 'accept' ? 'Host accepted revision' : 'Host retained parent')
          expect(last.includes('Narrow scoped diagnosis')).toBe(decision === 'accept')
          return toolCall('rank', 'rsi_rank_practice', { slate: JSON.stringify([
            { id: 'uninformative', cost: 1, predictions: [1,1] }, { id: 'informative', cost: 1, predictions: [1,2] },
          ]) })
        }
        if (call === 1) {
          expect(last).toContain('informative')
          expect(last.indexOf('informative')).toBeLessThan(last.indexOf('uninformative'))
          const dir = join(workspace,'.dsh-rsi','work','lineages','final-decision','practice-p001','authoring')
          writeFileSync(join(dir,'pair.csv'),'1,2')
          authored = true
          return toolCall('practice','rsi_handoff',{text:'DECISION: PROJECT\nIn <PROJECT_ROOT> Sum both entries in pair.csv and write result.txt.'})
        }
        expect(executed).toBe(true)
        return toolCall('ready', 'rsi_handoff', { text: 'DECISION: READY_FOR_TARGET\nReviewed committed experience.' })
      },
    })
    const { ctx, main } = await harness(adapter, { evaluation: { command: [], retries: 0, timeoutSec: 10,
      developmentCommand: [process.execPath, grader], confirmationCommand: [process.execPath, confirm] } })
    await ask(ctx, main, 'Practice and review the ledger target.')
    expect(adapter.errors).toEqual([])
    expect(narrowed).toBe(true)
    expect(executed).toBe(true)
    expect(toolResults(main)[0]).toMatchObject({ name: 'rsi_explore', isError: false })
    expect(existsSync(memoryFile('procedures','ledger.json'))).toBe(decision === 'accept')
  })

  it('holds a stalled target Actor, inspects the candidate, and learns in the same context', async () => {
    const adapter = new RouterAdapter({
      main: (options, call) => {
        if (call === 0) return toolCall('e0', 'rsi_explore', { phase: 'deep', direction: 'In <PROJECT_ROOT> create done.txt containing ok.', lineage: 'it-deep' })
        expect(lastMessage(options)).toContain('verifier_pass')
        return textResponse('Exploration finished.')
      },
      actor: (options, call) => {
        const last = lastMessage(options)
        if (call === 0) {
          // The work happens, but the Actor never hands off: three actionless segments stall the phase.
          const root = /PROJECT ROOT: (\S+)/.exec(last)![1]!.replace(/\\n.*$/, '')
          writeFileSync(join(root, 'done.txt'), 'ok')
          return textResponse('I created done.txt.')
        }
        if (call < 3) return textResponse('It is done.')
        if (last.includes('MEMORY DISTILLATION')) return toolCall(`a${call}`, 'rsi_memory_write', { path: 'lessons/handoff.md', content: 'Always hand off with rsi_handoff.' })
        if (last.includes('draft: wrote')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'Draft ready.' })
        if (last.includes('MEMORY RECONCILIATION')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'Reconciled.' })
        if (last.includes('LEARNING DIAGNOSIS')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'I forgot to hand off; the work itself was right.' })
        throw new Error(`unexpected actor turn: ${last.slice(0, 300)}`)
      },
      verifier: (_options, call) => toolCall(`v${call}`, 'rsi_handoff', { text: 'done.txt contains ok.\nVERDICT: PASS' }),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter, { exploration: { stopPolicy: 'verifier_pass' } as Rsi.Config['exploration'] })
    await ask(ctx, main, 'Practice the target.')
    expect(adapter.errors).toEqual([])
    const [result] = toolResults(main)
    expect(result).toMatchObject({ name: 'rsi_explore', isError: false })
    expect(JSON.parse(result!.text)).toMatchObject({ termination: 'verifier_pass', verdict: 'PASS' })
    // One Actor context did the work, stalled, and learned: no replay into a fresh one.
    expect(adapter.sessionsOf('actor')).toHaveLength(1)
    const events = (await readFile(join(memoryDir, 'lineages', 'it-deep', 'events.jsonl'), 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { type: string }).type)
    expect(events).toContain('TARGET_STALLED')
    expect(events).not.toContain('TARGET_RESUMED')
    expect(await readFile(memoryFile('lessons', 'handoff.md'), 'utf8')).toContain('rsi_handoff')
    expect(await ctx.subagents.waitForChildren(main)).toBe(false)
  })


  it('never promotes in the same message that entered a learning stage', async () => {
    await writeFile(join(workspace, 'hello.txt'), 'hello')
    const adapter = new RouterAdapter({
      main: (_options, call) => {
        switch (call) {
          case 0: return toolCall('m0', 'rsi_submit', {})
          // learn → commit → commit in one message: the Actor would never read either instruction.
          case 1: return toolCalls([['m1', 'rsi_learn', {}], ['m2', 'rsi_memory_commit', {}], ['m3', 'rsi_memory_commit', {}]])
          case 2: return toolCall('m4', 'rsi_memory_write', { path: 'p.md', content: 'lesson' })
          case 3: return toolCalls([['m5', 'rsi_memory_commit', {}], ['m6', 'rsi_memory_commit', {}]])
          case 4: return toolCall('m7', 'rsi_memory_commit', {})
          default: return textResponse('done')
        }
      },
      verifier: () => toolCall('v0', 'rsi_handoff', { text: 'hello.txt is right.\nVERDICT: PASS' }),
      actor: () => textResponse('unused'),
      curriculum: () => textResponse('unused'),
    })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'Create hello.txt saying hello')
    expect(adapter.errors).toEqual([])
    const results = toolResults(main).map(result => [result.name, result.isError, result.text.slice(0, 40)])
    expect(results.map(([name, isError]) => [name, isError])).toEqual([
      ['rsi_submit', false],
      ['rsi_learn', false],
      ['rsi_memory_commit', true],
      ['rsi_memory_commit', true],
      ['rsi_memory_write', false],
      ['rsi_memory_commit', false],
      ['rsi_memory_commit', true],
      ['rsi_memory_commit', false],
    ])
    expect(toolResults(main)[5]!.text).toContain('MEMORY RECONCILIATION')
    expect(toolResults(main)[7]!.text).toContain('Memory promoted')
    expect(await readFile(memoryFile('p.md'), 'utf8')).toBe('lesson')
  })

  it('resolves role routes as they will run, so an inherited Verifier model counts for the swap', async () => {
    const adapter = new RouterAdapter({ main: () => textResponse('hi'), verifier: () => textResponse(''), actor: () => textResponse(''), curriculum: () => textResponse('') })
    const { ctx, main } = await harness(adapter)
    await ask(ctx, main, 'hello')
    expect(Rsi.effectiveRoute(main, {})).toEqual({ provider: 'mock', model: 'mock' })
    expect(Rsi.effectiveRoute(main, { model: 'pro' })).toEqual({ provider: 'mock', model: 'pro' })
  })


  it('lets role agents write their work roots under the default workspace-write sandbox, outside the user\'s git status', async () => {
    const { execFileSync } = await import('node:child_process')
    execFileSync('git', ['init', '-q'], { cwd: workspace })
    let curriculumCalls = 0
    const adapter = new RouterAdapter({
      main: (options, call) => {
        if (call === 0) return toolCall('e0', 'rsi_explore', { phase: 'broad', direction: 'Small file tasks.', lineage: 'sbx' })
        expect(lastMessage(options)).toContain('saturated')
        return textResponse('done')
      },
      curriculum: (options, call) => {
        const last = lastMessage(options)
        curriculumCalls++
        if (call === 0) {
          const root = /create one nonempty fixture tree per project at:\\n\s+(\S+)\/<id>/.exec(last)![1]!
          // The Curriculum authors its fixture with its own sandboxed file tool.
          return toolCall('c0', 'write', { file_path: `${root}/greet/name.txt`, content: 'world' })
        }
        if (call === 1) {
          expect(last).not.toContain('denied')
          return toolCall('c1', 'rsi_handoff', { text: JSON.stringify({ decision: 'WAVE', rationale: 'probe', projects: [{ id: 'greet', instruction: 'In <PROJECT_ROOT> create greet.txt saying hi.' }] }) })
        }
        return toolCall(`c${call}`, 'rsi_handoff', { text: '{"decision":"SATURATED","rationale":"enough","projects":[]}' })
      },
      actor: (options, call) => {
        const last = lastMessage(options)
        if (call === 0) {
          const root = /PROJECT ROOT: (\S+)/.exec(last)![1]!.replace(/\\n.*$/, '')
          return toolCall('a0', 'bash', { description: 'write the output', command: `cd ${root} && printf hi > greet.txt && echo rc=$?` })
        }
        if (call === 1) {
          expect(last).toContain('rc=0')
          return toolCall('a1', 'rsi_handoff', { text: 'STATUS: SUBMIT\nCreated greet.txt.' })
        }
        if (last.includes('MEMORY DISTILLATION')) return toolCall(`a${call}`, 'rsi_handoff', { text: 'Nothing new to keep.' })
        return toolCall(`a${call}`, 'rsi_handoff', { text: 'Reconciled.' })
      },
      verifier: (options, call) => {
        if (call === 0) return toolCall('v0', 'bash', { description: 'inspect', command: `cat ${/Candidate root: (\S+)/.exec(lastMessage(options))![1]!.replace(/\\n.*$/, '')}/greet.txt` })
        expect(lastMessage(options)).toContain('hi')
        return toolCall('v1', 'rsi_handoff', { text: 'greet.txt says hi.\nVERDICT: PASS' })
      },
    })
    const { ctx, main } = await sandboxedHarness(adapter)
    await ask(ctx, main, 'Explore.')
    expect(adapter.errors).toEqual([])
    const [result] = toolResults(main)
    expect(result).toMatchObject({ name: 'rsi_explore', isError: false })
    expect(JSON.parse(result!.text)).toMatchObject({ termination: 'saturated', projects: [{ id: 'greet', verdict: 'PASS' }] })
    expect(curriculumCalls).toBe(3)
    // The work root is inside the workspace yet invisible to the user's repository.
    expect(existsSync(join(workspace, '.dsh-rsi', 'work', 'lineages', 'sbx'))).toBe(true)
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: workspace, encoding: 'utf8' })).toBe('')
  })

})
