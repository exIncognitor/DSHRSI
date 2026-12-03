import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { artifact, compileLayout } from '../lib/engine/column-skill.js'

const confirm = process.argv.includes('--confirmation')
const receipt = readFileSync(new URL('../evidence/column-skill-host-' + (confirm ? 'v2' : 'v1') + '.json', import.meta.url))
const host = JSON.parse(receipt)
const learned = host.release.program
if (artifact(learned) !== host.artifact || host.release.lost || host.release.witnesses.length !== 2 ||
    host.runs.at(-1).result.program !== learned || host.frozenWroteNewCommit !== false) throw Error('Invalid host release')
const programs = confirm ? {disabled: 'leaf', strongLabelSearch: 'leaf-band', explicitBand: 'path-band',
  firstRelease: 'merged-path', learned, fixedFullProgram: 'merged-band'} :
  {disabled: 'leaf', explicitPath: 'path', learned, fixedMergeAware: 'merged-path'}
const counts = () => ({correct: 0, wrongColumn: 0, abstainedOnKnown: 0, completeTables: 0})
const arms = Object.fromEntries(Object.keys(programs).map(a => [a, counts()]))
const negatives = Object.fromEntries(Object.keys(programs).map(a => [a, 0]))
const paired = {gained: 0, lost: 0, tied: 0}
const sources = {}
let queries = 0, empty = 0, invalidTables = 0, gained = 0, lost = 0, duplicates = 0
const tables = JSON.parse(readFileSync(0, 'utf8'))
for (const {source, headers, merges, queries: items, negative} of tables) {
  if (!items.length) { empty++; continue }
  const sums = Object.fromEntries(Object.keys(programs).map(a => [a, 0]))
  let invalid = false
  for (const {path, expected} of items) {
    queries++
    if (expected === null) duplicates++
    let layout
    try { layout = compileLayout({headers, merges, path}) } catch { invalid = true }
    const ok = {}
    for (const [arm, program] of Object.entries(programs)) {
      const predicted = layout?.resolve(program)
      ok[arm] = predicted === expected
      if (ok[arm]) { arms[arm].correct++; sums[arm]++ }
      else if (predicted === null && expected !== null) arms[arm].abstainedOnKnown++
      else if (predicted !== undefined) arms[arm].wrongColumn++
    }
    if (ok.learned && !ok.disabled) gained++
    if (ok.disabled && !ok.learned) lost++
  }
  if (invalid) invalidTables++
  try {
    const layout = compileLayout({headers, merges, path: negative})
    for (const [arm, program] of Object.entries(programs)) if (layout.resolve(program) === null) negatives[arm]++
  } catch { /* An invalid input receives no negative-control credit either. */ }
  for (const arm of Object.keys(programs)) if (sums[arm] === items.length) arms[arm].completeTables++
  const group = sources[source] ??= {tables: 0, queries: 0, floor: 0, learned: 0}
  group.tables++; group.queries += items.length; group.floor += sums.disabled; group.learned += sums.learned
  if (sums.learned > sums.disabled) paired.gained++
  else if (sums.learned < sums.disabled) paired.lost++
  else paired.tied++
}
console.log(JSON.stringify({hostSHA256: createHash('sha256').update(receipt).digest('hex'),
  tables: tables.length, queries, emptyTables: empty, invalidTables, ambiguousReferencePaths: duplicates, programs, arms,
  pairedQueries: {gained, lost}, pairedTables: paired, sources,
  negativeControl: {n: tables.length - empty, correctRejections: negatives}}))
