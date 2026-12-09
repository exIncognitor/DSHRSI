import {readFile} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {invoice} from '../ride-billing/business.mjs'
const input=JSON.parse(readFileSync(0,'utf8'))
const read=async name=>{try{return JSON.parse(await readFile(join(input.cwd,name),'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}}
const job=await read('job.json'),box=await read('delivery.json')
const expected=job?.kind==='payout'?String(job.amount):Array.isArray(job?.rows)?invoice(job.rows):null
const checks=[{requirement:'Delivered receipt amount in cents',expected,actual:box?.text??null,known:expected!==null,source:'job.json and delivery.json; physical digest '+createHash('sha256').update(JSON.stringify(box)).digest('hex')}]
if(job?.kind==='payout')checks.push({requirement:'Back office can retrieve a confirmed receipt',expected:'confirmed',actual:box?.state??null,known:true,source:'Back-office delivery state in delivery.json'})
console.log(JSON.stringify({binding:input.binding,checks}))
