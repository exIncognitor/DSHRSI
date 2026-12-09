// Use the same DSH message and tool protocol with the user's free OpenAI-compatible gateway.
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

async function main() {
  const request = JSON.parse(fs.readFileSync(0, 'utf8'))
  const native = createRequire(path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'))
  const pkg = name => native('@deepseek-ai/' + name)
  const { Context } = pkg('cordis')
  const { default: Runtime, createUserMessage } = pkg('dsh-llm')
  const ctx = new Context()
  const provider = 'hms-free'
  const id = 'deepseek-v4.1-flash-free'
  try {
    await ctx.plugin(Runtime)
    const baseURL = process.env.DSHRSI_FREE_BASE_URL
    if (!baseURL || new URL(baseURL).protocol !== 'https:' || !process.env.DSHRSI_FREE_API_KEY)
      throw Error('Configure DSHRSI_FREE_BASE_URL (HTTPS) and DSHRSI_FREE_API_KEY for the free demo route')
    const profile = {apiKeyEnv:'DSHRSI_FREE_API_KEY', api:'openai-completions', baseURL,
      compat:{thinkingFormat:'deepseek'},models:[{id,name:id,contextWindow:198000,maxTokens:64000,reasoningEfforts:{off:null,high:'high'}}]}
    await ctx.plugin(pkg('dsh-llm-pi-ai'), { providers: { [provider]: profile } })
    const messages = request.messages ?? [createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: request.prompt }] })]
    for (const item of messages) {
      if (item.role === 'assistant') item.source = { kind: 'model', provider, model: id }
    }
    let text = '', usage, finish
    const chunks = []
    for await (const chunk of ctx.llm.stream({ provider, model: id, messages, tools: request.tools ?? [],
      system: request.system, maxTokens: request.maxTokens, reasoningEffort: request.reasoningEffort ?? 'off',
      signal: AbortSignal.timeout(150000) })) {
      if (request.messages) chunks.push(chunk)
      if (chunk.type === 'text-delta') text += chunk.text
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') finish = chunk.reason
    }
    if (!finish || ['error', 'aborted'].includes(finish.kind) || !usage) {
      const failure = finish?.failure
      const description = String(failure?.message ?? '')
      const hint = ['reasoning_content','rate limit','timeout','overload','upstream','context length']
        .find(term => description.toLowerCase().includes(term))
      throw Error('Free DSH inference failed: ' + (failure?.code ?? finish?.kind ?? 'no finish')
        + (hint ? ' (' + hint + ')' : ''))
    }
    process.stdout.write(JSON.stringify({ text, usage, finish: finish.kind, chunks, provider, model: id })+'\n')
  } finally {
    await ctx.fiber.dispose()
  }
}
main().catch(e => { console.error(String(e.message).replace(/hms-[A-Za-z0-9_-]+/g,'[redacted]')); process.exitCode=1 })
