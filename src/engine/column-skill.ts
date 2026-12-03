import { z } from 'zod'
import { sha256 } from '../memory/hash.ts'

// Programs are data. Each extra operation has a cost; equally capable programs prefer the simpler one.
export const programs = ['leaf', 'path', 'merged-path', 'leaf-band', 'path-band', 'merged-band'] as const
export type ColumnProgram = typeof programs[number]
export const skillFile = 'skills/dshrsi-column-v1.json'
const label = z.string().max(1024)
const rect = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(),
  z.number().int().nonnegative(), z.number().int().nonnegative()])
const layout = z.object({
  headers: z.array(z.array(label).min(1).max(512)).min(1).max(16),
  path: z.array(label.trim().min(1)).min(1).max(16),
  merges: z.array(rect).max(2048).default([]),
}).strict()
export type ColumnInput = z.input<typeof layout>

export function compileLayout(input: unknown) {
  const { headers, path, merges } = layout.parse(input)
  const width = headers[0]!.length
  if (headers.some(row => row.length !== width)) throw new Error('Expected rectangular header rows')
  const owner = headers.map((row, r) => row.map((_, c) => r * width + c))
  const occupied = new Set<number>()
  for (const [top, left, bottom, right] of merges) {
    if (bottom < top || right < left || bottom >= headers.length || right >= width)
      throw new Error('Invalid header merge bounds')
    for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) {
      const key = r * width + c
      if (occupied.has(key) || (key !== top * width + left && headers[r]![c]!.trim()))
        throw new Error('Overlapping merge or non-empty covered cell')
      occupied.add(key)
      owner[r]![c] = top * width + left
    }
  }
  const paths = (expand: boolean) => Array.from({ length: width }, (_, c) => {
    const values: string[] = []
    let previous = -1
    for (let r = 0; r < headers.length; r++) {
      const index = expand ? owner[r]![c]! : r * width + c
      const value = headers[Math.floor(index / width)]![index % width]!.trim()
      if (value && index !== previous) values.push(value)
      previous = index
    }
    return values
  })
  const plain = paths(false)
  const expanded = paths(true)
  return {
    width,
    paths: (expand: boolean) => expand ? expanded : plain,
    pathHash: sha256(JSON.stringify(path)),
    inputHash: sha256(JSON.stringify([headers, path, [...merges].sort((a,b) => a[0]-b[0] || a[1]-b[1])])),
    resolve(program: ColumnProgram): number | null {
      const wanted = program === 'leaf' || program === 'leaf-band' ? path.slice(-1) : path
      const columns = program === 'merged-path' || program === 'merged-band' ? expanded : plain
      let match: number | null = null
      for (const [c, values] of columns.entries()) {
        const start = program.endsWith('-band') ? 0 : Math.max(0, values.length - wanted.length)
        let found = false
        for (let at = start; at <= values.length - wanted.length; at++) {
          if (wanted.every((v,i) => values[at+i] === v)) { found = true; break }
        }
        if (!found) continue
        if (match !== null) return null
        match = c
      }
      return match
    },
  }
}

const programSchema = z.enum(programs)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const missSchema = z.object({ inputHash: digest, parent: programSchema, alternatives: z.array(programSchema).max(programs.length - 1) })
export type Miss = z.infer<typeof missSchema>
export const retentionSchema = z.object({ inputHash: digest, changes: z.array(programSchema).max(programs.length - 1) })
export interface SkillExperience {
  taskHash: string
  request?: string
  layoutBound?: boolean
  misses: Miss[]
  checkedLayouts?: Array<{input: ColumnInput, observed: number | null, expected: number}>
  retained?: z.infer<typeof retentionSchema>[]
  verifiedReportSHA256?: string
}
export interface SkillRelease {
  parent: ColumnProgram, program: ColumnProgram, witnesses: string[], gained: number, lost: number, cases: number
}

export function runColumn(program: ColumnProgram, input: unknown, row?: string[]) {
  const table = compileLayout(input)
  if (row !== undefined && (row.length !== table.width || row.some(v => typeof v !== 'string')))
    throw new Error('Data row must match the header width and contain cell strings')
  const column = table.resolve(program)
  // Agreement on today's column doesn't make two programs interchangeable on the host's guards.
  const alternatives = programs.filter(candidate => table.resolve(candidate) !== column)
  const miss: Miss | null = alternatives.length ? { parent: program, inputHash: table.inputHash, alternatives } : null
  const retained = column !== null && alternatives.length ? { inputHash: table.inputHash, changes: alternatives } : null
  const trace = {inputHash: table.inputHash, pathHash: table.pathHash, column}
  return { column, program, ...(row !== undefined && column !== null ? {value: row[column]!} : {}),
    miss: column === null ? miss : null, retained, trace }
}

// Small executable contract, held by the host. Alternatives proposed by a miss can still be wrong.
// Independent published tables are reserved for the external transfer evaluation.
export function panel(): Array<{ input: ColumnInput, expected: number | null }> {
  const headers = [['Actual', '', 'Plan', ''], ['North', 'South', 'North', 'South']]
  const merges: NonNullable<ColumnInput['merges']> = [[0,0,0,1], [0,2,0,3]]
  return [
    { input: { headers: [['ID','Total']], path: ['Total'] }, expected: 1 },
    { input: { headers, merges, path: ['North'] }, expected: null },
    { input: { headers, merges, path: ['Actual','North'] }, expected: 0 },
    { input: { headers, merges, path: ['Plan','South'] }, expected: 3 },
    { input: { headers, merges, path: ['Missing','South'] }, expected: null },
    { input: { headers: [['X',''],['Count','Cost']], path: ['X','Cost'] }, expected: null },
    { input: { headers: [['X','X'],['Cost','Cost']], path: ['X','Cost'] }, expected: null },
    { input: { headers: [...headers, ['kg','kg','kg','kg']], merges, path: ['Plan','South'] }, expected: 3 },
    { input: { headers: [...headers, ['kg','kg','kg','kg']], merges, path: ['South'] }, expected: null },
  ]
}

export function selectRelease(parent: ColumnProgram, experiences: readonly SkillExperience[]): SkillRelease | undefined {
  const cases = panel().map(c => ({ table: compileLayout(c.input), expected: c.expected }))
  const breaksRetained = new Set(experiences.flatMap(e =>
    digest.safeParse(e.verifiedReportSHA256).success ? e.retained?.flatMap(r => r.changes) ?? [] : []))
  for (const program of programs) {
    if (program === parent || breaksRetained.has(program)) continue
    const witnesses = new Map<string, Set<string>>()
    for (const {taskHash, misses} of experiences) {
      for (const miss of misses) if (miss.parent === parent && miss.alternatives.includes(program)) {
        if (!witnesses.has(taskHash)) witnesses.set(taskHash, new Set())
        witnesses.get(taskHash)!.add(miss.inputHash)
      }
    }
    // Require distinct task texts AND distinct inputs. A retry, fork or second call cannot supply both.
    const entries = [...witnesses]
    if (entries.length < 2) continue
    const [firstTask, firstInputs] = entries[0]!
    const pair = entries.slice(1).find(([, inputs]) =>
      inputs.size > 1 || firstInputs.size > 1 || !inputs.has([...firstInputs][0]!))
    if (!pair) continue
    let gained = 0, lost = 0
    for (const {table, expected} of cases) {
      const oldCorrect = table.resolve(parent) === expected
      const newCorrect = table.resolve(program) === expected
      if (oldCorrect && !newCorrect) lost++
      if (!oldCorrect && newCorrect) gained++
    }
    // Prefer the least complex program that explains the misses and passes all retention checks.
    if (lost === 0 && gained > 0)
      return {parent, program, witnesses: [firstTask, pair[0]], gained, lost, cases: cases.length}
  }
  return undefined
}

export const artifact = (program: ColumnProgram) => JSON.stringify({version: 1, skill: 'column', program}) + '\n'
