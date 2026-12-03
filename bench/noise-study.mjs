// Calibrate the gate against known ground truth under finite, noisy development panels.
import { writeFile } from 'node:fs/promises'
import { pairedDecision, confirmTrial } from '../lib/memory/trial.js'

const trials = 4000, panelSize = 9
const input = { parent: {}, candidate: {}, parentHash: 'simulated-parent', candidateHash: 'simulated-candidate' }
let state = 1729
function random() {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0
  return state / 2 ** 32
}
function panel(delta, name) {
  return Array.from({ length: panelSize }, (_, i) => {
    const group = ['target', 'retention', 'boundary'][i % 3]
    const regular = { target: 0.42, retention: 0.82, boundary: 0.56 }[group]
    // Correlated parent/child outcomes on the same case; one fifth are resampled independently.
    const draw = random()
    return { caseId: name + i, group, parent: draw < regular, candidate: (random() < .2 ? random() : draw) < regular + delta }
  })
}
const results = {}
for (const delta of [-0.08, 0, 0.08]) {
  const counts = { screen: 0, confirmed: 0, pooled: 0, confirmedCases: 0 }
  for (let i = 0; i < trials; i++) {
    const a = panel(delta, 'discovery-'), b = panel(delta, 'confirmation-')
    const first = pairedDecision(input, a)
    if (first.decision === 'accept') counts.screen++
    const result = await confirmTrial(async () => first, async () => pairedDecision(input,b))(input)
    if (result.decision === 'accept') counts.confirmed++
    if (pairedDecision(input,[...a,...b]).decision === 'accept') counts.pooled++
    counts.confirmedCases += result.confirmation ? 2*panelSize : panelSize
  }
  results[String(delta)] = counts
}
const report = { seed:1729, trialsPerCondition:trials, panelSize, results,
  scope:'Monte Carlo gate operating characteristics with known latent changes; no model calls or public benchmark scores.' }
const out = JSON.stringify(report,null,2)+'\n'
if (process.argv[2]) await writeFile(process.argv[2], out, { flag:'wx' })
else process.stdout.write(out)
