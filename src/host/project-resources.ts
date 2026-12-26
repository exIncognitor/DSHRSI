import type { Agent } from '@deepseek-ai/dsh-agent'
import { sha256 } from '../memory/hash.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { findResources, runResourceTool, type HostResources } from '../engine/host-resources.ts'

export const toolInputParameters = {
  input: {type:'string',description:'Literal string argument. Provide exactly one of input and use_request_json.'},
  use_request_json: {type:'boolean',description:'Use true to pass the sole fenced JSON block in the current request verbatim.'},
} as const

export function resolveToolInput(args: {input?: string | undefined, use_request_json?: boolean | undefined}, currentInput?: string) {
  const bound = args.use_request_json === true
  if (bound === (args.input !== undefined)) throw new Error('Choose exactly one input source')
  const input = bound ? currentInput : args.input
  if (input === undefined) throw new Error('The current request has no single valid fenced JSON block')
  return input
}

/** Only an explicitly requested structured receipt can end a turn at a verified scalar tool result. */
export function terminalReceipt(bundle: HostResources, tool: string, result: string, eligible: boolean): string | undefined {
  const rule = bundle.receipt
  if (!eligible || !rule || rule.tool !== tool || !/^(?:0|[1-9]\d{0,63})$/.test(result)) return undefined
  return rule.prefix + result + rule.suffix
}

export function receiptRequested(query: string) {
  return query.split(/\r?\n/, 1)[0]?.trim() === '/rsi-receipt'
}

export function projectActorPrompt(bundle: HostResources, receiptMode: boolean, query?:string): string {
  if(receiptMode && bundle.receipt?.instruction)return bundle.receipt.instruction
  if(query===undefined)return bundle.actorPrompt
  const current=new Set(contextTerms(query))
  if(bundle.promptTerms && !matchesContext(bundle.promptTerms,current))return ''
  // Compatibility with earlier releases where only the referenced tools carried a scope.
  const referenced=bundle.tools.filter(t=>t.contextTerms && bundle.actorPrompt.includes(t.name))
  if(referenced.length && !referenced.some(t=>matchesContext(t.contextTerms,current)))return ''
  return bundle.actorPrompt
}

/** Select only an unambiguous, explicit JSON block from the current task. Never inspect files or tool output. */
export function requestJson(text: string): string | undefined {
  const blocks = text.matchAll(/^[^\S\r\n]*```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gmi)
  const first = blocks.next().value
  if (!first || !blocks.next().done) return undefined
  const value = first[1]!.replace(/\r?\n$/, '')
  if (!value || Buffer.byteLength(value) > 16 * 1024) return undefined
  try { JSON.parse(value) } catch { return undefined }
  return value
}

/** Type terms describe the supplied input, without indexing every record or forcing a tool name. */
export function contextTerms(query:string){
  const instruction=query.replace(/^[^\S\r\n]*\x60{3}json[^\S\r\n]*\r?\n[\s\S]*?^\x60{3}[^\S\r\n]*$/gmi,'')
    .normalize('NFKC').toLowerCase().slice(0,2048)
  const terms=instruction.match(/[a-z]{3,}|[\p{Script=Han}]+/gu)??[]
  const grams=terms.flatMap(t=>/^[a-z]/.test(t)?[t]:Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)))
  return [...new Set(grams)].slice(0,80).map(x=>sha256(x).slice(0,12))
}

/** Only auto-learned tools carry relevance evidence. Explicit discovery remains available for other work. */
function matchesContext(terms:string[]|undefined,current:Set<string>){
  if(!terms || terms.length<4)return true
  const overlap=terms.filter(t=>current.has(t)).length
  return overlap>=2 && overlap/Math.min(terms.length,current.size)>=0.4
}

function eligibleTools(bundle:HostResources,query:string){
  if(requestJson(query)===undefined)return bundle
  const current=new Set(contextTerms(query))
  return {...bundle,tools:bundle.tools.filter(tool=>matchesContext(tool.contextTerms,current))}
}

export function findForRequest(library: HostResources, query: string) {
  const bundle=eligibleTools(library,query)
  if(requestJson(query)!==undefined){
    const terms=new Set(contextTerms(query))
    const score=(tool:HostResources['tools'][number])=>tool.contextTerms?.filter(t=>terms.has(t)).length??0
    const ranked=bundle.tools.filter(t=>score(t)>=2).sort((a,b)=>score(b)-score(a))
    if(ranked.length)return ranked.slice(0,2)
  }
  if (bundle.lookup !== 'typed-input') return findResources(bundle, query.slice(0, 4096))
  const raw = requestJson(query)
  if (raw === undefined) return findResources(bundle, query.slice(0, 4096))
  const value: unknown = JSON.parse(raw)
  const terms = ['JSON']
  if (Array.isArray(value)) {
    terms.push('array')
    if (value.length && value.every(item => typeof item === 'string')) terms.push('string')
  } else terms.push(value === null ? 'null' : typeof value)
  const instruction = query.replace(/^```json[^\S\r\n]*\r?\n[\s\S]*?^```[^\S\r\n]*$/gmi, '')
  return findResources(bundle, instruction.slice(0, 4096) + ' ' + terms.join(' '))
}

/** One immutable library per Actor session, including its prompt and tool dependency versions. */
export function mountResources(agent:Agent,bundle:HostResources,exposure:'all'|'search') {
  const tools=agent.ctx.tools
  const visible=new Map<string,()=>void>()
  let currentInput: string | undefined
  let currentRequest:string|undefined
  let requestWantsReceipt = false
  let receiptMode = false
  const output={schema:{type:'string' as const},render:(_args:unknown,value:string)=>[{type:'text' as const,text:value}]}
  const show=(selected:HostResources['tools'])=>{
    const added=new Map<string,()=>void>()
    try {
      for(const tool of selected) {
        if (visible.has(tool.name)) continue
        if (tools.get(tool.name,agent)) throw new Error('Host tool name already in use: '+tool.name)
        added.set(tool.name,tools.register(defineTool({
          name:tool.name,description:tool.description,parameters:toolInputParameters,output,
          execute:async(args,exec)=>{
            if (exec.agent!==agent) throw new Error('Project tool belongs to another session')
            const input = resolveToolInput(args,currentInput)
            const wantsReceipt = requestWantsReceipt && args.use_request_json === true &&
              agent.session.header.origin !== 'subagent' && exec.parent === undefined
            const result = await runResourceTool(bundle,tool.name,input)
            if (wantsReceipt) {
              const latest = agent.session.snapshotEvents().findLast(e => e.type === 'assistant/message')
              const calls = latest?.data.message.content.filter(block => block.type === 'tool-call')
              const receipt = terminalReceipt(bundle,tool.name,result,calls?.length === 1 && calls[0]?.name === tool.name)
              if (receipt !== undefined) {
                requestWantsReceipt = false
                exec.concludeTurn()
                return receipt
              }
            }
            return result
          },
        })))
      }
    } catch(error) {for(const dispose of added.values()) dispose(); throw error}
    for(const [name,dispose] of visible) if(!selected.some(t=>t.name===name)){dispose();visible.delete(name)}
    for(const [name,dispose] of added) visible.set(name,dispose)
  }
  let eligible=bundle
  let discovery:(()=>void)|undefined
  if (exposure==='all') show(bundle.tools)
  const discover=()=>{
    if(discovery || exposure==='all' || !eligible.tools.length)return
    if (tools.get('rsi_find_tools',agent)) throw new Error('Host tool name already in use: rsi_find_tools')
    discovery=tools.register(defineTool({
      name:'rsi_find_tools',description:'Find project skills matching a short task description. Up to two matching tools become callable on the next step.',
      parameters:{query:{type:'string',required:true}},output,
      execute:async(args,exec)=>{
        if(exec.agent!==agent || args.query.length>1024) throw new Error('Invalid project tool query')
        const matches=findResources(eligible,args.query)
        show(matches)
        return JSON.stringify(matches.map(({name,description})=>({name,description})))
      },
    }))
  }
  discover()
  return {
    select(query:string) {
      eligible=eligibleTools(bundle,query)
      if(!eligible.tools.length){discovery?.();discovery=undefined}
      else discover()
      currentRequest=query
      currentInput = requestJson(query)
      receiptMode = receiptRequested(query) && currentInput !== undefined
      requestWantsReceipt = receiptMode
      if(exposure==='search') show(findForRequest(bundle,query))
    },
    prompt() { return projectActorPrompt(bundle,receiptMode,currentRequest) },
    receiptTool() { return receiptMode ? bundle.receipt?.tool : undefined },
    dispose() { discovery?.();for(const dispose of visible.values()) dispose();visible.clear() },
  }
}
