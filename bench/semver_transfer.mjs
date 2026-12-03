import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {readFile, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {MemoryStore} from '../lib/memory/store.js'
import {gradeResources, parseResources, resourceFile, runResourceTool} from '../lib/engine/host-resources.js'
import {pairedDecision, TrialRefused} from '../lib/memory/trial.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const order = process.env.DSHRSI_SEMVER_SUITE === 'order'
const suite = order ? 'semver-order' : 'semver-transfer'
const candidatesFile = order ? 'semver-order-candidates-v1.json' : 'semver-candidates-v1.json'
const fallbackName = order ? 'naturalSort' : 'literal'
const cache = join(root,'.dsh-rsi',suite+'-v1')
const evidence = join(root,'evidence')
const read = async file => JSON.parse(await readFile(file,'utf8'))
const plan = await read(join(evidence,suite+'-plan-v1.json'))
const name = order ? 'rsi_ext_compare' : 'rsi_ext_satisfies'
const require = createRequire(import.meta.url)
const ref = require(join(root,'node_modules/.pnpm/semver@7.8.5/node_modules/semver'))
const dev = Object.entries(plan.groups).flatMap(([group,rows])=>rows.map(([range,version,label])=>({group,range,version,label})))
const reference = c => order ? ref.compare(c.range,c.version) : ref.satisfies(c.version,c.range)
const collator = new Intl.Collator('en',{numeric:true})
for (const c of dev) assert.equal(reference(c),c.label)
async function checked(file, value) {
  try {await writeFile(file, JSON.stringify(value,null,2)+'\n',{flag:'wx'})}
  catch (error) {if(error.code!=='EEXIST')throw error; assert.deepEqual(await read(file),value)}
}
function bundle(code) {
  return {version:1,actorPrompt:'Use the published dependency compatibility tool for version range checks.',
    tools:[{name,description:order?'Compare dependency version precedence.':'Check whether an npm dependency version satisfies a requested version range.',source:code,requires:[]}]}
}
async function apply(pack, c) {
  if (!pack) return String(order ? Math.sign(collator.compare(c.range,c.version)) : c.range===c.version)
  const input=order?{left:c.range,right:c.version}:{range:c.range,version:c.version}
  try {return await runResourceTool(pack,name,JSON.stringify(input))}
  catch {return 'EXECUTION_ERROR'}
}
async function grade(input) {
  const load = state => state[resourceFile] ? parseResources(state[resourceFile]) : null
  const parent=load(input.parent), candidate=load(input.candidate)
  const rows=[]
  for(const [index,c] of dev.entries()){
    const expected=String(c.label)
    rows.push({caseId:'dev-'+index,group:c.group,parent:await apply(parent,c)===expected,candidate:await apply(candidate,c)===expected})
  }
  return pairedDecision(input,rows)
}
const store=new MemoryStore(join(cache,'project'),{maxFiles:32,maxFileBytes:49152,maxTotalBytes:98304},
  {keepHistory:false,hostResourceTrial:grade})
async function develop(n) {
  await store.init()
  const filename=join(cache,'feedback-'+n+'.json')
  const draft=await read(join(cache,'draft-'+n+'.json'))
  const next=bundle(draft.source)
  const failures=[]
  let valid=true
  try {parseResources(JSON.stringify(next));await runResourceTool(next,name)}
  catch {valid=false;failures.push({reason:'The draft must compile as a single pure function expression within the source byte limit.'})}
  let decision='invalid-source'
  const episode='semver-author-'+n
  if(valid){
    for(const c of dev){
      const actual=await apply(next,c)
      if(actual!==String(c.label)) failures.push(order?{left:c.range,right:c.version,expected:c.label,actual}:{...c,actual})
    }
    if((await store.journal()).some(r=>r.episode===episode)) decision='accept'
    else {
      const d=await store.openDraft(episode,{fresh:true})
      await store.writeDraft(d,resourceFile,JSON.stringify(next))
      try {await store.commit(d,{kind:'practice',outcome:'PASS'});decision='accept'}
      catch(err) {if(!(err instanceof TrialRefused))throw err;decision=err.report.decision}
    }
  }
  await checked(filename,{decision,failures})
  console.log('draft',n,decision,'development failures',failures.length)
}
async function freeze() {
  await store.init()
  if(!(await store.isFrozen())) await store.freeze()
  await store.assertFrozenIntact()
  const drafts=[]
  for(let i=1;i<=3;i++){
    try{
      const draft=await read(join(cache,'draft-'+i+'.json'))
      const review=await read(join(cache,'feedback-'+i+'.json'))
      drafts.push({...draft,decision:review.decision,developmentFailures:review.failures.length})
    }catch(e){if(e.code==='ENOENT') break;throw e}
  }
  const journal=await store.journal()
  const chosen=await store.hostResources()
  const selected=chosen?drafts.findLastIndex(d=>d.decision==='accept'&&d.source===chosen.tools[0].source):-1
  if(chosen)assert(selected>=0)
  await checked(join(evidence,candidatesFile),{drafts,selected,tree:await store.treeHash(),
    releases:journal.map(r=>({episode:r.episode,tree:r.treeAfter,receipt:r.hostRelease}))})
}
async function score() {
  const sealed=await read(join(evidence,candidatesFile))
  const fixtures=JSON.parse(readFileSync(0,'utf8'))
  let first
  try {
    first=parseResources(JSON.stringify(bundle(sealed.drafts[0].source)))
    await runResourceTool(first,name)
  } catch { first=undefined }
  const selected=sealed.selected<0?null:bundle(sealed.drafts[sealed.selected].source)
  const rows=[]
  for(const c of fixtures.cases){
    const key=JSON.stringify([c.range,c.version])
    assert(!dev.some(d=>d.range===c.range&&d.version===c.version))
    const correct=String(c.label)
    rows.push({id:createHash('sha256').update(key).digest('hex'),label:c.label,
      [fallbackName]:await apply(null,c)===correct, first:first!==undefined && await apply(first,c)===correct,
      frozen:await apply(selected,c)===correct,reference:reference(c)===c.label})
  }
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length)
  const arms=Object.fromEntries([fallbackName,'first','frozen','reference'].map(k=>[k,rows.filter(r=>r[k]).length]))
  const report={n:rows.length,selection:fixtures.selection,arms,rows}
  await checked(join(evidence,suite+'-results-v1.json'),report)
  console.log(JSON.stringify({n:rows.length,arms,selection:fixtures.selection}))
}
async function replayGate() {
  const sealed=await read(join(evidence,candidatesFile))
  let parent, selected=-1
  const stages=[]
  for(const [index,draft] of sealed.drafts.entries()){
    const candidate=JSON.stringify(bundle(draft.source))
    let trial
    let decision='invalid-source'
    try {
      await gradeResources(parent,candidate,grade,async report=>{trial=report})
      decision='accept'
      parent=candidate
      selected=index
    } catch (err) {
      if (err instanceof TrialRefused) decision=err.report.decision
      else if(draft.decision!=='invalid-source') throw err
    }
    assert.equal(decision,draft.decision)
    stages.push({draft:index+1,decision,gained:trial?.gained??0,lost:trial?.lost??0,
      cases:trial?.cases.length??0})
  }
  assert.equal(selected,sealed.selected)
  await checked(join(evidence,suite+'-gate-v1.json'),{stages,selected})
  console.log(JSON.stringify(stages))
}
const [op,arg]=process.argv.slice(2)
if(op==='develop') await develop(Number(arg))
else if(op==='freeze') await freeze()
else if(op==='score') await score()
else if(op==='audit') await replayGate()
else throw Error('Expected develop, freeze, score or audit')
