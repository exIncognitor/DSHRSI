import { observations } from './ledger.mjs'
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const input = JSON.parse(Buffer.concat(chunks))
if (input.protocol !== 1) throw new Error('Unsupported trial protocol')
console.log(JSON.stringify({ protocol: 1, parentHash: input.parentHash, candidateHash: input.candidateHash, cases: observations(input) }))
