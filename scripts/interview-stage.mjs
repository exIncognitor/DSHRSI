import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {task} from '../experiments/opportunity-study/business.mjs'
const [kind='payout',minutesText='13']=process.argv.slice(2)
if(!['payout','rental'].includes(kind))throw Error('Use payout or rental')
const demo=JSON.parse(await readFile(new URL('../evidence/ordinary-turn-demo.json',import.meta.url),'utf8'))
const record=demo.episodes[kind],bundle=JSON.parse(record.resourceJSON)
assert.equal(createHash('sha256').update(record.resourceJSON).digest('hex'),record.release.digest)
assert.equal(record.release.gained,record.gate.filter(x=>!x.parent&&x.candidate).length)
assert.equal(record.release.lost,record.gate.filter(x=>x.parent&&!x.candidate).length)
console.log('\n【1 用户业务请求 · 历史实测回放】\n'+record.request.split('```')[0].trim())
console.log('\n【2 实际交件与独立核验】',record.artifact)
for(const c of record.checks)console.log(c.requirement,'| 应有',c.expected,'| 实有',c.actual)
console.log('\n【3 模型选择的改法】\n'+record.candidate.reason)
if(kind==='payout'){
 assert.equal(record.candidate.action.actorPrompt,bundle.actorPrompt)
 console.log('发布的 Actor 指令\n'+bundle.actorPrompt)
}else{
 assert.equal(record.candidate.action.upsert[0].source,bundle.tools[0].source)
 console.log('模型新增函数',bundle.tools[0].name)
 const minutes=Number(minutesText)
 if(!Number.isSafeInteger(minutes)||minutes<0||minutes>10000)throw Error('minutes must be an integer in 0..10000')
 const {runResourceTool}=await import('../lib/engine/host-resources.js')
 const rows=[['R',2,'closed',minutes],['R',1,'closed',40],['V',2,'void',50],['V',1,'closed',50]]
 const total=await runResourceTool(bundle,bundle.tools[0].name,JSON.stringify(rows))
 console.log('现在执行冻结函数 · 新输入',JSON.stringify(rows),'→',total,'分')
 assert.equal(total,String(Math.min(45,7*Math.ceil(Math.max(0,minutes-5)/4))))
}
console.log('\n【4 宿主开发门控】')
console.table(record.gate.map(x=>({用例:x.caseId,分组:x.group,原资源:x.parent,候选:x.candidate})))
console.log('发布摘要',record.release.digest)
const bad=demo.rejected;assert.equal(bad.before,bad.after)
console.log('拒绝对照 · 另一次计费交件',bad.artifact.text,'应交',bad.expected,'·',bad.reason,'· 现役资源未变')
console.log('\n【5 新会话配对 · 同一请求，两种项目资源】')
for(const cohort of ['opportunity-v8','opportunity-confirm']){
 let before=0,after=0,gains=0,losses=0,requests=[0,0],first=true
 const rows=demo.pairs.filter(p=>p.kind===kind&&p.cohort===cohort)
 for(const r of rows){
   assert.equal(r.gold,task(kind,r.seed,r.size).gold)
   const exact=b=>b?.state==='confirmed'&&b.text===r.gold
   const a=exact(r.empty),b=exact(r.learned)
   before+=Number(a);after+=Number(b);gains+=Number(!a&&b);losses+=Number(a&&!b)
   r.requests.forEach((x,i)=>requests[i]+=x)
   if(first&&!a&&b){console.log('逐题样例',r.index,'应交',r.gold,'空经验',r.empty,'学后',r.learned);first=false}
 }
 console.log(cohort,before+'/'+rows.length,'→',after+'/'+rows.length,'挽回',gains,'退步',losses,'模型请求',requests.join(' → '))
}
