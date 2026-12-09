import {run,root,save} from './session.mjs'
import {task} from './business.mjs'
import {join} from 'node:path'
const [study,label,kind,seed,size,mode='frozen',project='rental',provider='free',arm=project]=process.argv.slice(2)
for(const s of [study,label,arm])if(!/^[a-z0-9-]+$/.test(s))throw Error('invalid run identifier')
const studyDir=join(root,'evidence',study)
const r=await run({task:task(kind,+seed,+size),runDir:join(studyDir,'runs',label),storeDir:join(studyDir,'stores',arm),studyDir,provider,label:study+'/'+label,learn:mode==='learn',project})
await save(join(studyDir,label+'.json'),r)
console.log(JSON.stringify({label,correct:r.correct,box:r.box,decision:r.trace?.decision,outcome:r.trace?.outcome,reason:r.trace?.reason,steps:r.calls.length,infra:r.infra}))
