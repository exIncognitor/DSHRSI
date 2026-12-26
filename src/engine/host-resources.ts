import { z } from 'zod'
import { sha256, treeSha256 } from '../memory/hash.ts'
import type { DevelopmentTrial, TrialReport } from '../memory/trial.ts'
import { TrialRefused } from '../memory/trial.ts'

/** A project release unit. Historical files with this name require a receipt before activation. */
export const resourceFile = 'host/actor-resources.v1.json'
const toolSchema = z.object({
  name: z.string().regex(/^rsi_ext_[a-z][a-z0-9_]{0,39}$/),
  description: z.string().trim().min(1).max(512),
  source: z.string().trim().min(1).max(8192),
  contextTerms: z.array(z.string().regex(/^[a-f0-9]{12}$/)).max(80).optional(),
  requires: z.array(z.string().regex(/^rsi_ext_[a-z][a-z0-9_]{0,39}$/)).max(8).default([]),
}).strict()
const bundleSchema = z.object({
  version: z.literal(1),
  lookup: z.enum(['description','typed-input']).optional(),
  receipt: z.object({
    tool: toolSchema.shape.name,
    prefix: z.string().max(32).regex(/^[\x20-\x7e]*$/),
    suffix: z.string().max(32).regex(/^[\x20-\x7e]*$/),
    instruction: z.string().min(1).max(2048).optional(),
  }).strict().optional(),
  actorPrompt: z.string().max(4096),
  promptTerms: z.array(z.string().regex(/^[a-f0-9]{12}$/)).max(80).optional(),
  tools: z.array(toolSchema).max(24),
}).strict().refine(b => new Set(b.tools.map(t=>t.name)).size === b.tools.length, 'Duplicate extension tool name')
export type HostResources = z.infer<typeof bundleSchema>
export interface ResourceReceipt { digest: string | null, parentHash: string, candidateHash: string, gained: number, lost: number, cases: number }

export const resourceInstructions = 'To propose project Actor instructions or executable tools, write '+resourceFile+
  ' in the learning draft. Submit {"version":1,"actorPrompt":"project instructions","tools":[{"name":"rsi_ext_example",'+
  '"description":"what it does","source":"(input) => input.trim()"}]}. Each JavaScript function takes and returns one string, '+
  'with no host capabilities. Declare requires:["rsi_ext_name"] to call a previously defined skill as the second argument, e.g. (input,skills)=>skills.rsi_ext_name(input). '+
  'Keep successful library entries when adding skills. Set lookup:"typed-input" to include JSON input type when retrieving tools. '+
  'For opted-in /rsi-receipt tasks you may propose receipt:{tool,prefix,suffix,instruction}; its instruction applies only to such requests with one JSON block. '+
  'One direct call of that tool with use_request_json:true and a canonical nonnegative integer result can conclude the turn as prefix+result+suffix. '+
  'The project grader compares bundles; fresh Actors can discover released tools with rsi_find_tools.'

export function parseResources(text: string): HostResources {
  if (Buffer.byteLength(text)>48*1024) throw new Error('Host resource bundle exceeds 48 KiB')
  const bundle=bundleSchema.parse(JSON.parse(text))
  for (const tool of bundle.tools) linkedTools(bundle,tool.name)
  if (bundle.receipt && !bundle.tools.some(tool => tool.name === bundle.receipt!.tool))
    throw new Error('Receipt refers to an unknown project tool')
  return bundle
}

type Tool = HostResources['tools'][number]
/** Stable dependency-first order. Unrelated source never enters the execution realm. */
function linkedTools(bundle: HostResources, name: string): Tool[] {
  const byName = new Map(bundle.tools.map(tool => [tool.name, tool]))
  const linked = new Map<string, Tool>()
  const visiting = new Set<string>()
  const visit = (id: string) => {
    if (linked.has(id)) return
    if (visiting.has(id)) throw new Error('Cyclic tool dependency: '+id)
    const tool = byName.get(id)
    if (!tool) throw new Error('Missing tool dependency: '+id)
    visiting.add(id)
    for (const dep of tool.requires) visit(dep)
    visiting.delete(id)
    linked.set(id, tool)
  }
  visit(name)
  return [...linked.values()]
}

/** Link user functions in a guest realm. Indirect eval keeps implementation scope separate from the linker. */
export function runResourceTool(bundle:HostResources,name:string,input?:string) {
  const graph=JSON.stringify(linkedTools(bundle,name).map(t=>[t.name,t.requires,t.source]))
  const source=`(()=>{const lib=Object.create(null);for(const [id,needs,code] of ${graph}){
    const fn=(0,eval)("("+code+"\\n)");if(typeof fn!=="function") throw Error("Expected function");
    const deps=Object.freeze(Object.fromEntries(needs.map(n=>[n,lib[n]])));
    lib[id]=(value)=>fn(value,deps)
  }return lib[${JSON.stringify(name)}]})()`
  return evaluateTool(source,input)
}

/** Rank compact tool descriptions by IDF-weighted term overlap, with stable ties and no irrelevant fill. */
export function findResources(bundle: HostResources, query: string, limit = 2): Tool[] {
  const terms = (s: string) => new Set(s.normalize('NFKC').toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]/gu) ?? [])
  const wanted = terms(query)
  const docs = bundle.tools.map(tool => ({ tool, words: terms(tool.name.slice(8).replaceAll('_', ' ') + ' ' + tool.description) }))
  const frequencies = new Map<string, number>()
  for (const { words } of docs) {
    for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1)
  }
  const ranked = docs.map(({ tool, words }) => {
    let score = 0
    for (const word of wanted) {
      if (words.has(word)) score += Math.log1p(docs.length / frequencies.get(word)!)
    }
    return { tool, score: score / Math.sqrt(words.size || 1) }
  })
  return ranked.filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, limit).map(row => row.tool)
}

/** Each call owns a new WebAssembly guest. No Node objects or host functions enter the guest. */
export async function evaluateTool(source: string, input?: string): Promise<string> {
  if (input !== undefined && Buffer.byteLength(input)>16*1024) throw new Error('Extension input exceeds 16 KiB')
  const { getQuickJS } = await import('quickjs-emscripten')
  const runtime = (await getQuickJS()).newRuntime()
  try {
    runtime.setMemoryLimit(4*1024*1024)
    runtime.setMaxStackSize(128*1024)
    const stop = performance.now()+100
    runtime.setInterruptHandler(()=>performance.now()>=stop)
    const vm = runtime.newContext()
    try {
      const compiled = vm.evalCode('('+source+'\n)', 'project-tool.js', {type:'global'})
      if (compiled.error) { compiled.error.dispose(); throw new Error('Extension source failed to compile or initialize') }
      const fn = compiled.value
      try {
        if (vm.typeof(fn)!=='function') throw new Error('Extension source must evaluate to a function')
        if (input===undefined) return ''
        const arg=vm.newString(input)
        try {
          const result=vm.callFunction(fn,vm.undefined,arg)
          if (result.error) { result.error.dispose(); throw new Error('Extension execution failed or exceeded its resource limit') }
          try {
            if (vm.typeof(result.value)!=='string') throw new Error('Extension must return a string')
            const out=vm.getString(result.value)
            if (Buffer.byteLength(out)>16*1024) throw new Error('Extension output exceeds 16 KiB')
            return out
          } finally { result.value.dispose() }
        } finally { arg.dispose() }
      } finally { fn.dispose() }
    } finally { vm.dispose() }
  } finally { runtime.dispose() }
}

export async function gradeResources(parent: string | undefined, candidate: string | undefined, grade: DevelopmentTrial,
  record?: (report: TrialReport) => Promise<void>): Promise<ResourceReceipt> {
  if (candidate!==undefined) {
    const bundle=parseResources(candidate)
    for (const tool of bundle.tools) await runResourceTool(bundle,tool.name)
  }
  const snapshot=(value:string|undefined):Record<string,string>=>value===undefined ? {} : {[resourceFile]:value}
  const hash=(value:string|undefined)=>treeSha256(value===undefined ? {} : {[resourceFile]:sha256(value)})
  const parentHash=hash(parent), candidateHash=hash(candidate)
  const report=await grade({parent:snapshot(parent),candidate:snapshot(candidate),parentHash,candidateHash})
  if (report.parentHash!==parentHash || report.candidateHash!==candidateHash) throw new Error('Mismatched host resource trial receipt')
  await record?.(report)
  if (report.decision!=='accept') throw new TrialRefused(report)
  return {digest:candidate===undefined ? null : sha256(candidate),parentHash,candidateHash,
    gained:report.gained,lost:report.lost,cases:report.cases.length}
}
