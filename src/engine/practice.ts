import { z } from 'zod'

const slate = z.array(z.object({
  id: z.string().min(1).max(160),
  cost: z.number().finite().positive(),
  predictions: z.array(z.union([z.string().max(256), z.number().finite(), z.boolean()])).min(1).max(256),
}).strict()).min(1).max(128)

/** Utility is the expected number of eliminated hypotheses per unit cost, under a uniform prior. */
export function rankPractice(value: unknown) {
  const probes = slate.parse(value)
  const count = probes[0]!.predictions.length
  if (new Set(probes.map(p => p.id)).size !== probes.length || probes.some(p => p.predictions.length !== count))
    throw new Error('Each probe needs a unique ID and one prediction per hypothesis in the same order')
  return probes.map(probe => {
    const groups = new Map<string | number | boolean, number>()
    for (const prediction of probe.predictions) groups.set(prediction, (groups.get(prediction) ?? 0) + 1)
    const remaining = [...groups.values()].reduce((sum, size) => sum + size * size, 0) / count
    const eliminated = count - remaining
    return { id: probe.id, cost: probe.cost, eliminated, utility: eliminated / probe.cost }
  }).sort((a,b) => b.utility - a.utility || a.cost - b.cost || a.id.localeCompare(b.id))
}
