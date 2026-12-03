import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { compileLayout, missSchema, retentionSchema, type ColumnInput, type Miss, type SkillExperience } from '../engine/column-skill.ts'
import { sha256 } from '../memory/hash.ts'
import { z } from 'zod'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const source = z.string().trim().min(1).max(512)
const observation = z.object({pathHash: digest, inputHash: digest, source, column: z.number().int().nonnegative().nullable()})
const certificate = z.object({path: z.array(z.string().trim().min(1).max(1024)).min(1).max(16), column:z.number().int().nonnegative(),
  source, headers:z.array(z.array(z.string())), merges:z.array(z.array(z.number())).optional()}).strict()
const binding = (path: string, input: string, source: string) => JSON.stringify([path,input,source])

/** Replay only host-produced successful tool results from the user request leading to this verdict. */
export function columnExperience(events: readonly SessionEvent[], verdictSeq: number, verifiedReport?: string, protectLegacy = true): SkillExperience | undefined {
  let taskHash: string | undefined
  let requestExcerpt: string | undefined
  const calls = new Set<string>()
  const misses = new Map<string, Miss>()
  const retained = new Map<string, NonNullable<SkillExperience['retained']>[number]>()
  const layouts = new Map<string, ColumnInput>()
  const byPath = new Map<string, {input: string, column: number | null} | null>()
  const checks = new Map<string, number | null>()
  for (const line of (verifiedReport ?? '').split('\n')) {
    if (!line.startsWith('COLUMN_CHECK ')) continue
    try {
      const check = certificate.parse(JSON.parse(line.slice('COLUMN_CHECK '.length)))
      const table = compileLayout({path:check.path,headers:check.headers,merges:check.merges})
      if (check.column >= table.width) continue
      const key = binding(table.pathHash,table.inputHash,check.source)
      checks.set(key, checks.has(key) && checks.get(key) !== check.column ? null : check.column)
    } catch { /* An incomplete inspection cannot certify a column. */ }
  }
  const collect = (meta: unknown) => {
    const result = missSchema.safeParse(meta)
    if (result.success && misses.size < 16) misses.set(result.data.inputHash, result.data)
    const seen = observation.safeParse(meta)
    if (seen.success) {
      const {pathHash, inputHash, column} = seen.data
      const key = binding(pathHash,inputHash,seen.data.source)
      if (!checks.has(key)) return
      const prior = byPath.get(key)
      const input = (meta as {layout?: ColumnInput}).layout
      if (input && JSON.stringify(input).length <= 4096 && (layouts.size < 8 || layouts.has(inputHash))) {
        try {
          const table = compileLayout(input)
          if (table.inputHash === inputHash && table.pathHash === pathHash &&
              checks.get(key) !== null && checks.get(key)! < table.width) layouts.set(inputHash, input)
        } catch { /* A malformed or unbound layout cannot enter candidate replay. */ }
      }
      byPath.set(key, prior === undefined || (prior?.input === inputHash && prior.column === column)
        ? {input: inputHash, column} : null)
      const keep = retentionSchema.safeParse(meta)
      if (keep.success && retained.size < 16) retained.set(keep.data.inputHash, keep.data)
    }
  }
  for (const event of events) {
    if (event.seq >= verdictSeq) break
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const request = event.data.content.flatMap(b => b.type === 'text' ? [b.text] : []).join(' ').trim().replace(/\s+/g, ' ')
      taskHash = request ? sha256(request) : undefined
      requestExcerpt = request.slice(0, 1024)
      calls.clear()
      misses.clear()
      retained.clear()
      layouts.clear()
      byPath.clear()
    } else if (event.type === 'tool/call' && event.data.name === 'rsi_resolve_column') {
      calls.add(event.data.callId)
    } else if (event.type === 'tool/result' && event.surfaceOp === 'append' &&
        calls.delete(event.data.message.toolCallId) && !event.data.message.isError) {
      collect(event.data.meta)
    } else if (event.type === 'tool/ptc-dispatch' && event.data.name === 'rsi_resolve_column' && !event.data.isError) {
      collect((event.data as {meta?: unknown}).meta)
    }
  }
  const confirmed = [...byPath].flatMap(([key, ref]) => {
    const row = protectLegacy && ref && ref.column !== null && checks.get(key) === ref.column ? retained.get(ref.input) : undefined
    return row ? [row] : []
  })
  const checkedLayouts = [...byPath].flatMap(([key, ref]) => {
    const input = ref && layouts.get(ref.input), expected = checks.get(key)
    return ref && input && expected != null ? [{input, observed: ref.column, expected}] : []
  })
  if (!taskHash || (!misses.size && !confirmed.length && !checkedLayouts.length)) return undefined
  return {taskHash, misses: [...misses.values()],
    ...(confirmed.length ? {retained: confirmed} : {}), ...(checkedLayouts.length ? {checkedLayouts, request:requestExcerpt} : {}),
    ...((confirmed.length || checkedLayouts.length) && verifiedReport ? {verifiedReportSHA256: sha256(verifiedReport),layoutBound:true} : {})}
}
