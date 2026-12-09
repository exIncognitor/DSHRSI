// One bounded inference through the installed DSH services. The account plugin owns authentication.
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

async function main() {
  const request = JSON.parse(fs.readFileSync(0, 'utf8'))
  const modules = process.env.DSH_PACKAGE_ROOT ||
    path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')
  const native = createRequire(modules)
  const pkg = name => native('@deepseek-ai/' + name)
  const { Context } = pkg('cordis')
  const { default: Runtime, createUserMessage } = pkg('dsh-llm')
  const ctx = new Context()
  await ctx.plugin(pkg('dsh-credentials-local').default, { watch: false })
  await ctx.plugin(pkg('dsh-authorization').default)
  await ctx.plugin(pkg('dsh-deepseek-account').default)
  await ctx.plugin(Runtime)
  await ctx.plugin(pkg('dsh-llm-deepseek-account'))
  try {
    let text = ''
    let usage
    let finish
    const chunks = []
    const options = {
      provider: 'deepseek-account', model: 'deepseek-flash', maxTokens: request.maxTokens,
      reasoningEffort: request.reasoningEffort ?? 'off', system: request.system,
      messages: request.messages ?? [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request.prompt }] })],
      tools: request.tools ?? [], signal: AbortSignal.timeout(90000),
    }
    for await (const chunk of ctx.llm.stream(options)) {
      if (request.messages) chunks.push(chunk)
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') finish = chunk.reason
    }
    const exhausted = finish?.kind === 'max-tokens'
    if ((!text && !exhausted && !chunks.some(c => c.type === 'block-end' && c.block.type === 'tool-call')) || !usage || !finish || ['error', 'aborted'].includes(finish.kind)) {
      throw new Error('DSH inference unavailable: ' + (finish?.failure?.code || finish?.kind || 'missing reply'))
    }
    process.stdout.write(JSON.stringify({ text, usage, finish: finish.kind, chunks }) + '\n')
  } finally {
    await ctx.fiber.dispose()
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
