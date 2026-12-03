import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {parseResources, runResourceTool} from '../lib/engine/host-resources.js'

const root=fileURLToPath(new URL('../',import.meta.url))
const evidence=join(root,'evidence')
const read=async name=>JSON.parse(await readFile(join(evidence,name),'utf8'))
const plan=await read('npm-release-order-plan-v1.json')
const require=createRequire(import.meta.url)
const semver=require(join(root,'node_modules/.pnpm/semver@7.8.5/node_modules/semver'))
const sign=n=>Math.sign(n) || 0
const sha=text=>createHash('sha256').update(text).digest('hex')
async function checked(name,obj) {
  try {await writeFile(join(evidence,name),JSON.stringify(obj,null,2)+'\n',{flag:'wx'})}
  catch(e) {if(e.code!=='EEXIST') throw e;assert.deepEqual(await read(name),obj)}
}
async function registry(pkg) {
  const res=await fetch('https://registry.npmjs.org/'+pkg,{signal:AbortSignal.timeout(90000)})
  if(!res.ok) throw Error(pkg+': registry HTTP '+res.status)
  const p=await res.json()
  const eligible=Object.entries(p.time).filter(([v,t])=>semver.valid(v) && p.versions[v] &&
    Number.isFinite(Date.parse(t)) && Date.parse(t)<Date.parse(plan.cutoffExclusive))
  eligible.sort(([a,t],[b,u])=>Date.parse(t)-Date.parse(u) || (a<b?-1:a>b?1:0))
  return {package:pkg,eligible:eligible.length,versions:eligible.slice(-plan.perPackage).map(([v,date])=>({v,date}))}
}
// Stable merge sort: comparable behaviour across both sync and sandboxed comparator calls.
async function ordered(arr,compare) {
  if(arr.length<=1) return arr
  const m=Math.floor(arr.length/2)
  const left=await ordered(arr.slice(0,m),compare), right=await ordered(arr.slice(m),compare)
  const sorted=[]
  let i=0,j=0
  while(i<left.length && j<right.length){
    const s=await compare(left[i],right[j])
    if(![-1,0,1].includes(s)) throw Error('Invalid comparator output')
    if(s<=0) sorted.push(left[i++])
    else sorted.push(right[j++])
  }
  return sorted.concat(left.slice(i),right.slice(j))
}
const sealed=await read('semver-order-candidates-v1.json')
assert(sealed.selected>=0)
const toolName='rsi_ext_compare'
const pack=parseResources(JSON.stringify({version:1,actorPrompt:'Use the published dependency compatibility tool for version range checks.',
  tools:[{name:toolName,description:'Compare dependency version precedence.',source:sealed.drafts[sealed.selected].source,requires:[]}]}))
assert.equal(sha(JSON.stringify(pack)),sealed.releases.at(-1).receipt.digest)
const dataName='npm-release-order-inputs-v1.json'
if(process.argv[2]==='capture'){
  const windows=[]
  for(const name of plan.packages) windows.push(await registry(name))
  await checked(dataName,windows)
}
const windows=await read(dataName)
assert.deepEqual(windows.map(w=>w.package),plan.packages)
const collator=new Intl.Collator('en',{numeric:true})
const memo=new Map()
async function frozen(left,right) {
  const json=JSON.stringify({left,right})
  if(!memo.has(json)){
    const value=await runResourceTool(pack,toolName,json)
    if(!['0','-1','1'].includes(value)) throw Error('Unexpected result from frozen tool')
    memo.set(json,Number(value))
  }
  return memo.get(json)
}
const rows=[]
for(const win of windows){
  const list=win.versions.map(x=>x.v)
  assert.equal(new Set(list).size,list.length)
  assert.equal(list.length,Math.min(win.eligible,plan.perPackage))
  assert(win.versions.every((x,i)=>semver.valid(x.v)&&Date.parse(x.date)<Date.parse(plan.cutoffExclusive)&&(!i||Date.parse(win.versions[i-1].date)<=Date.parse(x.date))))
  const truth=list.toSorted(semver.compare)
  const stats={}
  for(const [arm,compare] of Object.entries({natural:(a,b)=>sign(collator.compare(a,b)),frozen,reference:semver.compare})){
    let correct=0
    for(let i=1;i<list.length;i++) correct+=Number(await compare(list[i-1],list[i])===semver.compare(list[i-1],list[i]))
    const output=await ordered(list,compare)
    stats[arm]={correct,fullOrder:JSON.stringify(output)===JSON.stringify(truth)}
  }
  rows.push({package:win.package,versions:list.length,pairs:list.length-1,stats})
}
const totals={}
for(const arm of ['natural','frozen','reference']){
  totals[arm]={correct:rows.reduce((n,r)=>n+r.stats[arm].correct,0),fullOrders:rows.filter(r=>r.stats[arm].fullOrder).length}
}
const result={release:sealed.tree,sourceSHA256:sha(pack.tools[0].source),rows,totals,
  pairs:rows.reduce((n,r)=>n+r.pairs,0),versions:rows.reduce((n,r)=>n+r.versions,0)}
await checked('npm-release-order-results-v1.json',result)
const training=await read('semver-order-plan-v1.json')
const pairKey=(a,b)=>JSON.stringify([a,b].sort())
const trained=new Set(Object.values(training.groups).flat().map(([a,b])=>pairKey(a,b)))
const disjoint={pairs:0,natural:0,frozen:0,reference:0,overlap:[],packagesWithoutDevelopmentPairs:[]}
for(const win of windows){
  const versions=win.versions.map(x=>x.v)
  if(!versions.some((a,i)=>versions.slice(i+1).some(b=>trained.has(pairKey(a,b)))))
    disjoint.packagesWithoutDevelopmentPairs.push(win.package)
  for(let i=1;i<versions.length;i++){
    const [a,b]=versions.slice(i-1,i+1)
    if(trained.has(pairKey(a,b))){disjoint.overlap.push({package:win.package,a,b});continue}
    const expected=semver.compare(a,b)
    disjoint.pairs++
    disjoint.natural+=Number(sign(collator.compare(a,b))===expected)
    disjoint.frozen+=Number(await frozen(a,b)===expected)
    disjoint.reference++
  }
}
await checked('npm-release-order-overlap-v1.json',disjoint)
console.log(JSON.stringify({packages:rows.length,pairs:result.pairs,versions:result.versions,totals}))
