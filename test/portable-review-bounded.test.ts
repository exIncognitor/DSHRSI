import {describe,it,expect,vi} from 'vitest'
import {independentReview,reviewer} from '../src/host/portable-review.ts'
import type {Agent} from '@deepseek-ai/dsh-agent'
const request='Return only the count.\n\x60\x60\x60json\n[7,5]\n\x60\x60\x60'
const oracle='x=>String(JSON.parse(x).length)'
const draft=JSON.stringify({channel:'answer',rule:'length',oracle,target:'[8,4,7]',retention:'[4]',boundary:'[]'})
const confirm=JSON.stringify({oracle})
const read=async()=>undefined
describe('bounded independent verification',()=>{
  it('restarts one incomplete design without leaking the earlier text or Actor answer',async()=>{
    const trace={}
    const ask=vi.fn(async (_system:string,_input:unknown,_max:number)=>'')
      .mockRejectedValueOnce(Error('Incomplete review response'))
      .mockResolvedValueOnce(draft).mockResolvedValueOnce(confirm)
    const result=await independentReview(ask,request,'untrusted-result',trace,read)
    expect(trace).toMatchObject({compactRetry:'incomplete'})
    expect(result?.check.expected).toBe('2')
    expect(ask.mock.calls.map(x=>x[2])).toEqual([1900,1500,1300])
    expect(ask.mock.calls[0]![1]).toEqual(ask.mock.calls[1]![1])
    expect(JSON.stringify(ask.mock.calls)).not.toContain('untrusted-result')
    expect(JSON.stringify(ask.mock.calls[2])).not.toContain(oracle)
  })
  it('regenerates duplicate inputs once and refuses another duplicate or an abstention',async()=>{
    const duplicate=draft.replace('[8,4,7]','[7, 5]')
    const ask=vi.fn(async()=>duplicate)
    const trace={}
    expect(await independentReview(ask,request,'9',trace,read)).toBeUndefined()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(trace).toMatchObject({compactRetry:'duplicate',reason:'duplicate probes'})
    const recover=vi.fn(async()=>confirm).mockResolvedValueOnce(duplicate).mockResolvedValueOnce(draft)
    const result=await independentReview(recover,request,'1',{},read)
    expect(result?.check.expected).toBe('2')
    expect(recover).toHaveBeenCalledTimes(3)
    const abstain=vi.fn(async()=>'{"wait":"ambiguous"}')
    expect(await independentReview(abstain,request,'1',{},read)).toBeUndefined()
    expect(abstain).toHaveBeenCalledTimes(1)
  })
  it('never salvages partial JSON or retries invalid specifications and transport errors',async()=>{
    const twice=vi.fn(async()=>{throw Error('Incomplete review response')})
    await expect(independentReview(twice,request,'1',{},read)).rejects.toThrow('Incomplete')
    expect(twice).toHaveBeenCalledTimes(2)
    for(const fn of [async()=>'{',async()=>{throw Error('offline')}]){
      const ask=vi.fn(fn)
      await expect(independentReview(ask,request,'1',{},read)).rejects.toThrow()
      expect(ask).toHaveBeenCalledTimes(1)
    }
  })
  it('counts retry attempts against the same review budget and never publishes on ambiguity',async()=>{
    let calls=0
    const agent={ctx:{llm:{async *stream(){
      calls++
      yield {type:'text-delta',text:draft}
      yield {type:'finish',reason:{kind:'length'}}
    }}}} as unknown as Agent
    const trace={}
    const limited=reviewer(agent,{provider:'test',model:'test'},new AbortController().signal,trace,1)
    await expect(independentReview(limited,request,'1',trace,read)).rejects.toThrow('budget')
    expect(calls).toBe(1)
    const ask=vi.fn(async()=>draft).mockResolvedValueOnce(draft).mockResolvedValueOnce('{"wait":"ambiguous"}')
    const decision={}
    expect(await independentReview(ask,request,'3',decision,read)).toBeUndefined()
    expect(decision).toMatchObject({reason:'ambiguous'})
  })
})
