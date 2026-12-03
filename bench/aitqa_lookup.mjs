import { readFileSync } from 'node:fs'
import { compileLayout } from '../lib/engine/column-skill.js'

const release = JSON.parse(readFileSync(new URL('../evidence/column-skill-host-v2.json', import.meta.url)))
if (release.frozenWroteNewCommit !== false || release.release.lost !== 0 ||
    release.runs.at(-1).result.program !== release.release.program) throw Error('Invalid frozen skill receipt')

const inputs = JSON.parse(readFileSync(0, 'utf8'))
function resolve({columns, path}) {
  const missing = {leaf: null, frozen: null, exact: null}
  if (!Array.isArray(path) || !path.length || path.length > 16 ||
      !path.every(x => typeof x === 'string' && x.trim() && x.trim().length <= 1024)) return missing
  const wanted = path.map(x => x.trim())
  const paths = columns.map(p => p.filter(x => x.trim()).map(x => x.trim()))
  const matches = paths.flatMap((p, c) => JSON.stringify(p) === JSON.stringify(wanted) ? [c] : [])
  const exact = matches.length === 1 ? matches[0] : null
  const depth = Math.max(...paths.map(p => p.length))
  const headers = Array.from({length: depth}, (_, r) => paths.map(p => p[r] ?? ''))
  // IBM supplies logical paths. Transpose these to the plugin's public input with no inferred Excel merges.
  const layout = compileLayout({headers, path: wanted, merges: []})
  return {leaf: layout.resolve('leaf-band'), frozen: layout.resolve(release.release.program), exact}
}
console.log(JSON.stringify(inputs.map(resolve)))
