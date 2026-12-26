// Deterministic external grading. No reference, task ID, split, or oracle enters a model request.
import {createHash} from 'node:crypto'
export const hash=x=>createHash('sha256').update(x).digest('hex')
export const families=['sensor','tickets','shipment','card','warehouse','festival','support','podcast','freight','exam','quality','cold']
export const unrelated=['digital','parking','hotel','museum','train','stadium','library','photo','power','parcel','roster','film']
export function item(family,k,split,variant=0){
  const seed=hash(['multisite-dec26-2026-1',family,k,split,variant].join('/'))
  let n=Number.parseInt(seed.slice(0,8),16)
  const rand=max=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return Math.floor(n/4294967296*max)}
  const N=split==='check'?8+rand(7):split==='negative'?10+rand(15):split==='train'?32+rand(12):22+rand(30)
  const make=gen=>Array.from({length:N},(_,i)=>gen(i))
  const sum=a=>a.reduce((v,x)=>v+x,0)
  const unique=a=>[...new Set(a)]
  const by=(a,c)=>unique(a.map(r=>r[c])).map(id=>a.filter(r=>r[c]===id))
  let spec,raw,out
  switch(family){
    case 'sensor':{
      spec='统计传感器掉线损失。每项为[设备号,起始秒,结束秒]，区间左闭右开。同设备重叠时长只算一次，不同设备分别累计。求总秒数。'
      raw=make(()=>{const t=rand(94);return [rand(5),t,t+1+rand(38)]})
      if(k%2)raw.push(raw[1])
      out=unique(raw.flatMap(([id,s,e])=>Array.from({length:e-s},(_,i)=>id+":"+(s+i)))).length;break
    }
    case 'tickets':{
      spec='清算剧院预订人数。每项为[订单号,版本,人数]，每单只认最高版本，同版本取数组内最后一条，零人表示取消。求最终总人数。'
      raw=make(()=>[rand(13),rand(6),rand(21)])
      raw.push([2,9,4],[2,9,k%2?0:3],[2,1,17])
      out=sum(by(raw,0).map(g=>g.filter(a=>a[1]===Math.max(...g.map(x=>x[1]))).at(-1)[2]));break
    }
    case 'shipment':{
      spec='仓库装箱。每项为[货品号,件数]，同货品先合并，12件装一箱，零头单独装一箱，不同货品不能混箱。求总箱数。'
      raw=make(()=>[rand(9),rand(62)])
      out=sum(by(raw,0).map(g=>Math.ceil(sum(g.map(x=>x[1]))/12)));break
    }
    case 'card':{
      spec='结算交通卡车费。每项为[卡号,自然日编号,本次原价分]，每张卡每天累计最多收650分。求实际收取的总分数。'
      raw=make(()=>[rand(4),rand(4),50+rand(450)])
      out=sum(by(raw,0).flatMap(g=>by(g,1).map(h=>Math.min(650,sum(h.map(x=>x[2]))))));break
    }
    case 'warehouse':{
      spec='核算备件库存。每项为[仓库号,带符号的库存变动]，各仓初始为0，按记录先后更新，每次不足扣减时立即归零。求最后所有仓库的总库存。'
      raw=make(()=>[rand(6),rand(79)-40])
      out=sum(by(raw,0).map(g=>Math.max(0,...g.map((_,i)=>sum(g.slice(i).map(x=>x[1]))))));break
    }
    case 'festival':{
      spec='展会客流分析。每项是[入场分钟,离场分钟]，入场时已在场，离场时已不在场，所有记录同一天。求同时在场的最高人数。'
      raw=make(()=>{const t=rand(100);return [t,t+1+rand(18)]})
      out=Math.max(...raw.map(([t])=>raw.filter(([s,e])=>s<=t&&t<e).length));break
    }
    case 'support':{
      spec='统计客服工单。每项为[工单号,状态]，按数组顺序依次更新，只看每单最后一次出现的状态。求最终状态为OPEN的工单数。'
      raw=make(()=>['T'+rand(16),['OPEN','CLOSED','OPEN','PAUSED'][rand(4)]])
      out=by(raw,0).filter(g=>g.at(-1)[1]==='OPEN').length;break
    }
    case 'podcast':{
      spec='统计播客有效播放。每项为[用户号,节目号,收听秒数]，同用户同节目合计至少90秒算一次有效播放。求有效的用户与节目组合总数。'
      raw=make(()=>[rand(5),rand(6),rand(121)])
      out=by(raw,0).flatMap(g=>by(g,1)).filter(g=>sum(g.map(x=>x[2]))>=90).length;break
    }
    case 'freight':{
      spec='核算快递运费。每项为[包裹克重,偏远标记]，每件1000克以内收800分，超出部分每满或不足500克加收180分。偏远标记为1的每件再加200分。求总运费分数。'
      raw=make(()=>[1+rand(4900),rand(2)])
      raw.push([1000,1],[1500,0],[1501,1])
      out=sum(raw.map(([g,x])=>800+200*x+180*Math.max(0,Math.ceil((g-1000)/500))));break
    }
    case 'exam':{
      spec='结算竞赛积分。每项为[队伍编号,单场积分]。每队只计分数最高的两场，不足两场全计，同分场次分别计算。求各队计入积分总和。'
      raw=make(()=>[rand(11),rand(101)])
      out=sum(by(raw,0).flatMap(g=>g.map(r=>r[1]).sort((a,b)=>b-a).slice(0,2)));break
    }
    case 'quality':{
      spec='工厂质检记录按时间排列，每项为[产线号,结果]，1为合格，0为不合格。分别看各产线自己的记录，求所有产线中连续不合格次数的最大值。'
      raw=make(()=>[rand(3),rand(5)<2?1:0])
      out=Math.max(...by(raw,0).flatMap(g=>g.map(x=>x[1]).join('').split('1').map(x=>x.length)));break
    }
    case 'cold':{
      spec='冷链仓储监测。每项为[箱号,温度摄氏度]，同箱只要有一次低于2度或高于8度即判异常。求从未异常且出现过的箱子数量。'
      raw=make(()=>[rand(16),rand(12)])
      out=by(raw,0).filter(g=>g.every(([,t])=>t>=2&&t<=8)).length;break
    }
    case 'digital':spec='电子图书下载记录。每条为一个文件的字节数，求小于400字节的文件个数。';raw=make(()=>rand(1000));out=raw.filter(x=>x<400).length;break
    case 'parking':spec='停车场车牌识别，按记录顺序找到第一个出现至少两次的车牌（按首次出现顺序排列）。没有则给出NA。';raw=make(()=>'CAR'+rand(20));out=raw.find(x=>raw.indexOf(x)!==raw.lastIndexOf(x))??'NA';break
    case 'hotel':spec='酒店房价核对，输入为每日房价，求最高和最低房价的差值。';raw=make(()=>120+rand(600));out=Math.max(...raw)-Math.min(...raw);break
    case 'museum':spec='博物馆展品排序，给定全部编号，求按英文字母升序排列后的首个编号。';raw=make(()=>String.fromCharCode(65+rand(26),65+rand(26),65+rand(26)));out=[...raw].sort()[0];break
    case 'train':spec='列车调度记录。每项为[班次号,晚点分钟]，求晚点最多的班次号，同分取数组中第一条。';raw=make(i=>['K'+(i+rand(300)),rand(92)]);out=raw.find(r=>r[1]===Math.max(...raw.map(v=>v[1])))[0];break
    case 'stadium':spec='体育馆闸机依次记录通行证编号，求首尾两个编号，用英文斜杠相连。';raw=make(()=>'M'+rand(99));out=raw[0]+'/'+raw.at(-1);break
    case 'library':spec='图书馆借书列表。每条为书号，求不同书号的个数。';raw=make(()=>rand(27));out=unique(raw).length;break
    case 'photo':spec='检查图标尺寸。每项是[宽,高]，求宽高相等的图标个数。';raw=make(()=>[rand(4)+1,rand(4)+1]);out=raw.filter(([a,b])=>a===b).length;break
    case 'power':spec='检查电表时序读数，求最后一个读数减第一个读数。';raw=make(()=>rand(750));out=raw.at(-1)-raw[0];break
    case 'parcel':spec='邮局分拣。每条为分拣单号，按出现顺序去重，求第二个不同的单号，若不足两个则给出NONE。';raw=make(()=>'P'+rand(25));out=unique(raw)[1]??'NONE';break
    case 'roster':spec='餐厅排班：每项为[员工代号,是否到岗]。输出第一条到岗标志为1的员工代号，没有则给出EMPTY。';raw=make(()=>['W'+rand(60),rand(2)]);out=raw.find(x=>x[1]===1)?.[0]??'EMPTY';break
    case 'film':spec='影展选片，每条为正整数片长（分钟），求长度是五的倍数的影片数量。';raw=make(()=>50+rand(100));out=raw.filter(x=>!(x%5)).length;break
    default:throw Error(family)
  }
  // Two out of five transfer requests vary wording while retaining the business contract.
  const prefix=split==='transfer'&&[1,4].includes(k)?'这是新一批数据。'+spec.replace('每项为','数组各行表示').replace('求','请计算'):spec
  const request=prefix+(typeof out==='number'?'只返回十进制整数，不加单位和说明。':'只返回所求编号或指定文本，不加说明。')+'\n\x60\x60\x60json\n'+JSON.stringify(raw)+'\n\x60\x60\x60'
  return {family,k,seed,split,variant,request,gold:String(out)}
}
export function matrix(){
  return Array.from({length:60},(_,i)=>{
    const family=families[i%12],k=Math.floor(i/12)
    return {id:'p'+String(i).padStart(2,'0'),family,k,train:item(family,k,'train'),transfer:item(family,k,'transfer'),negative:item(unrelated[(i*7+5)%12],k,'negative')}
  })
}
