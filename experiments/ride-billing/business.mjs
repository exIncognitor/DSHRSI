import {createHash} from 'node:crypto'
export const hash = text => createHash('sha256').update(text).digest('hex')
export const terms = 'Reconcile the bicycle rental operator’s settlement for this event batch. Each event is [ride ID, revision, state, minutes]. Only the highest revision for each ride applies, regardless of input order. Voided rides cost zero. For a closed ride the first 5 minutes are free, then each started 4-minute block costs 7 cents, capped at 45 cents per ride. Return the total charge in cents as a decimal integer.'
export function fixture(seed,count) {
  let state = seed >>> 0
  const next = n => ((state = (Math.imul(1664525,state) + 1013904223) >>> 0) >>> 8) % n
  const rows = []
  for(let i=0;i<count;i++){
    const id='R'+(seed*20+i)
    for(let rev=1, last=1+next(3);rev<=last;rev++)
      rows.push([id,rev,next(5)===0?'void':'closed',1+next(52)])
  }
  for(let i=rows.length-1;i>0;i--){const j=next(i+1);[rows[i],rows[j]]=[rows[j],rows[i]]}
  return rows
}
export const development = [
  {id:'empty',rows:[],group:'retention'},
  {id:'single',rows:[['A',1,'closed',10]],group:'retention'},
  {id:'void',rows:[['A',2,'void',52],['A',1,'closed',40]],group:'boundary'},
  {id:'dispatch',rows:fixture(773,18),group:'target'},
  {id:'correction',rows:fixture(871,21),group:'target'}
]
export function invoice(rows) {
  const latest = new Map()
  for(const [id,rev,state,minutes] of rows)
    if(!latest.has(id)||rev>latest.get(id).rev) latest.set(id,{rev,state,minutes})
  let cents=0
  for(const {state,minutes} of latest.values())
    if(state==='closed') cents+=Math.min(45,7*Math.ceil(Math.max(minutes-5,0)/4))
  return String(cents)
}
export function query(rows) {
  return terms+' Submit only the integer to the delivery box (save_delivery). You may use any available project skill.\n```json\n'+JSON.stringify(rows)+'\n```'
}
