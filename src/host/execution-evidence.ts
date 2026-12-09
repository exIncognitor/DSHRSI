import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { sha256 } from '../memory/hash.ts'
import { z } from 'zod'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const observationSchema = z.object({tool:z.string(),callId:z.string(),argumentsHash:digest,resultHash:digest,error:z.boolean()})
const inspectionSchema = z.object({session:z.string(),observations:z.array(observationSchema).max(16)})

export interface ExecutionEvidence {
  requestHash: string
  reportHash: string
  observations: Array<z.infer<typeof observationSchema>>
  inspection?: z.infer<typeof inspectionSchema>
}

/** Bind completed native calls in the submitted task to the independent report.
 * Hashes locate observations in the DSH session. They confer no score or release authority. */
export function observedCalls(events:readonly SessionEvent[]): ExecutionEvidence['observations'] {
  const pending = new Map<string,{tool:string,argumentsHash:string}>()
  const observations:ExecutionEvidence['observations'] = []
  for (const event of events) {
    if (event.type === 'tool/call' && (!event.data.name.startsWith('rsi_') || event.data.name.startsWith('rsi_ext_'))) {
      pending.set(event.data.callId,{tool:event.data.name,argumentsHash:sha256(event.data.arguments)})
    } else if (event.type === 'tool/result' && event.surfaceOp === 'append') {
      const message = event.data.message
      const call = pending.get(message.toolCallId)
      if (!call) continue
      pending.delete(message.toolCallId)
      observations.push({...call,callId:message.toolCallId,resultHash:sha256(JSON.stringify(message.content)),error:message.isError === true})
      if (observations.length > 16) observations.shift()
    }
  }
  return observations
}

export function executionEvidence(events:readonly SessionEvent[], verdictSeq:number, report:string): ExecutionEvidence | undefined {
  const index=events.findIndex(e=>e.seq===verdictSeq)
  const verdict=events[index]
  if (!verdict || (verdict.type!=='tool/result' && verdict.type!=='tool/ptc-dispatch')) return undefined
  const meta = z.object({rsi:z.literal(1),op:z.literal('submit'),verdict:z.enum(['PASS','FAIL']),
    report:z.object({sha256:digest}),inspection:inspectionSchema.optional()}).safeParse((verdict.data as {meta?:unknown}).meta)
  if (!meta.success || meta.data.report.sha256!==sha256(report)) return undefined
  const prior=events.slice(0,index)
  const start=prior.findLastIndex(e=>e.type==='user/message' && e.data.source.kind==='user')
  const task=prior[start]
  if(task?.type!=='user/message') return undefined
  const observations=observedCalls(prior.slice(start+1))
  if (!observations.length && !meta.data.inspection?.observations.length) return undefined
  return {requestHash:sha256(JSON.stringify(task.data.content)),reportHash:meta.data.report.sha256,
    observations,...(meta.data.inspection?{inspection:meta.data.inspection}:{})}
}
