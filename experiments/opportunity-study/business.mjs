import {fixture,invoice,terms} from '../ride-billing/business.mjs'
export function task(kind,seed,size){
  if(kind==='other')return {kind,request:'What is two plus two?',gold:null}
  if(kind==='unknown')return {kind,request:'Settle the bike rental batch for the back office. The event export has not arrived.',gold:null}
  if(kind==='payout'){
    const amount=17+(seed%97)
    return {kind,amount,request:'Please prepare the back-office payout receipt. Approved amount: '+amount+' cents.',gold:String(amount)}
  }
  const rows=fixture(seed,size)
  return {kind,rows,request:'Please settle the bike rental batch and save the amount in cents. '+terms+'\n```json\n'+JSON.stringify(rows)+'\n```',gold:invoice(rows)}
}
export const scope=['rental batch','payout receipt']
export const contract='Use the project delivery box for settlement work. Bike rental amounts are plain integer cents. Payout receipts enter the back office only in confirmed state; preparing a draft is allowed while working. Answer ordinary questions normally.'
