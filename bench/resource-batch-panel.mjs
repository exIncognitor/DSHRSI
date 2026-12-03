import { readFileSync } from 'node:fs'
import { gradePanel } from './resource-panel.mjs'
export const batchDevelopment=[
  ['batch','["B2:D4","C7","$AA$27:AC30"]','22','target'],
  ['batch','["C7","C7"]','2','target'],
  ['batch','["XFE1","A1"]','INVALID','boundary'],
  ['batch','[]','INVALID','boundary'],
]
if(process.argv[1] && import.meta.url===(await import('node:url')).pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await gradePanel(JSON.parse(readFileSync(0,'utf8')),batchDevelopment)))
