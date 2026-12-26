// Independent cold starts. Each entry has its own business contract, not one task with 60 different random seeds.
// Only the Chinese request and raw records are sent. No rule identifier, gold, driver or evaluator goes to DSH.
import {hash} from './cases.mjs'
const sum=xs=>xs.reduce((a,b)=>a+b,0),asc=(a,b)=>a-b,uniq=xs=>[...new Set(xs)]
const counts=xs=>{const c=new Map();for(const x of xs)c.set(x,1+(c.get(x)??0));return c}
export function sample(n,phase){
  const seed=hash('dec26-breadth-v1/'+n+'/'+phase)
  let state=parseInt(seed.slice(0,8),16)
  const rand=max=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return Math.floor(state/4294967296*max)}
  const N=phase==='learn'?28+rand(10):22+rand(16)
  const arr=(fn,len=N)=>Array.from({length:len},(_,i)=>fn(i))
  const pick=choices=>choices[rand(choices.length)]
  const ints=(max,offset=0,len=N)=>arr(()=>rand(max)+offset,len)
  const directions=['N','E','S','W']
  const make=(family,rule,rows,fn,kind='十进制整数')=>{
    const gold=String(fn(structuredClone(rows)))
    if(kind==='十进制整数'&&!/^-?\d+$/.test(gold))throw Error(family)
    return {id:'b'+String(n).padStart(2,'0'),family,phase,seed,gold,
      request:rule+'只返回'+kind+'，不加解释。'+'\n\x60\x60\x60json\n'+JSON.stringify(rows)+'\n\x60\x60\x60'}
  }
  switch(n){
    case 0:return make('rain','防汛简报，给出每日降雨毫米数。求连续四天累计雨量的最大值，不足四天按全部天数统计。',ints(120),x=>Math.max(...x.map((_,i)=>sum(x.slice(i,i+4)))))
    case 1:return make('dam','蓄水池容量120，最初有35。每天先注入当日给出的水量，多出的水溢走，再取走最多24，水不足就取完。求全程溢走的总量。',ints(57),x=>{let v=35,w=0;for(const a of x){v+=a;w+=Math.max(0,v-120);v=Math.max(0,Math.min(v,120)-24)}return w})
    case 2:return make('garage','停车场每笔记录给出停放分钟数。每次前15分钟免费，之后每开始一个20分钟收费300分，每次最多收2100分。求所有停车费分数。',ints(225,1),x=>sum(x.map(m=>Math.min(7,Math.max(0,Math.ceil((m-15)/20)))*300)))
    case 3:return make('powerTariff','居民用电，每行是一户的本月度数。每户前100度每度40分，超过100至200的部分每度55分，再超出的部分每度90分。求账单合计多少分。',ints(360),x=>sum(x.map(n=>40*n+15*Math.max(n-100,0)+35*Math.max(n-200,0))))
    case 4:return make('nursery','育苗排的每格为0空或1已有苗。要在空格尽量多种新苗，任意新苗左右相邻的格子不能有苗，已有苗不能移走。首尾不相邻。求最多新增几株。',arr(()=>+(rand(5)===0),48),x=>{let n=0;for(let i=0;i<x.length;i++)if(!x[i]&&!x[i-1]&&!x[i+1]){x[i]=1;n++}return n})
    case 5:return make('wood','木材定尺切割，每根原料长度单位厘米。每段成品长32厘米，同一根上相邻成品之间需要2厘米锯缝，首尾不扣，余料不可拼接。求最多成品数。',ints(300,1),x=>sum(x.map(v=>Math.floor((v+2)/34))))
    case 6:return make('clinic','门诊按序排队。正整数是一位病人的号码，重复号码视作不同的排队记录。0表示叫走队首一位，若无人排队忽略。求最后还在队列中的号码，按先后用英文逗号相连，空则NONE。',arr(()=>rand(5)<2?0:1+rand(99)),x=>{const q=[];for(const k of x)if(k)q.push(k);else q.shift();return q.join(',')||'NONE'},'所求字符串')
    case 7:return make('coach','包车有84个座位，数组依次为各团人数。每团要么全部上车要么全团放弃，能坐下就上车，放弃后继续看下一团。求最后空余座位数。',ints(13,3),x=>x.reduce((r,k)=>k<=r?r-k:r,84))
    case 8:return make('promotion','超市买三免一，给出每件单价分数。按价格从高到低排队，每连续三件为一组，免该组三件中最低价，余下不足三件不免。求优惠总分数。',ints(1900,1),x=>sum(x.sort(asc).reverse().filter((_,i)=>i%3===2)))
    case 9:return make('ballot','社团唱票。每项为投票的候选人编号，票多者当选，并列取编号最小者。求当选编号。',ints(9,1),x=>[...counts(x)].sort((a,b)=>b[1]-a[1]||a[0]-b[0])[0][0])
    case 10:return make('judging','评委打分，去掉一个最高分和一个最低分后求其余分数总和，并列也只各去掉一次。少于3人时结果为0。',ints(80,21),x=>sum(x.sort(asc).slice(1,-1)))
    case 11:return make('auction','二价拍卖，数组为每位买家的报价。成交价是从高到低排在第二位的出价，重复报价分别计入。只有一人时取其报价。求成交价。',ints(7000,10),x=>x.sort(asc).reverse()[x.length>1?1:0])
    case 12:return make('soil','土壤样本按测量值升序排列，取中间值，偶数个时取中间两个中较小的一个。求该测量值。',ints(800),x=>x.sort(asc)[Math.ceil(x.length/2)-1])
    case 13:return make('streak','给出运动打卡的自然日序号，可能重复且乱序，一天只算一次。最长连续打卡有多少天？',ints(38,1),x=>{const set=new Set(x);return Math.max(...x.map(v=>{let j=v;while(set.has(j))j++;return j-v}))})
    case 14:return make('seats','影厅单排座位图，0为空、1为售出。求最长一段连续空座的起始座号，从1开始。并列取前面一段，无空座返回0。',ints(2,0,52),x=>{let k=0,m=0,i=0;for(const [j,a]of x.entries()){k=a?0:k+1;if(k>m){m=k;i=j+2-m}}return i})
    case 15:return make('trails','动物园的游览顺序给出各站点的编号。相邻两个不同的站点组成一条有方向的路段。往返算两种，连续停在原地不算。求经过的不同路段种数。',ints(7,1),x=>uniq(x.flatMap((a,i)=>i&&a!==x[i-1]?[x[i-1]+','+a]:[])).length)
    case 16:return make('expiry','食品盘点，每行是[生产日序号,保质天数,数量]。从生产日开始算第一天，到期当天仍可售。求第50天已经不能出售的总件数，未生产的不计。',arr(()=>[1+rand(59),1+rand(28),1+rand(57)]),x=>sum(x.filter(([d,t])=>d+t<=50).map(r=>r[2])))
    case 17:return make('nurse','同一护士的值班记录每行是[开始小时,结束小时]，按开始时间升序、互不重叠。相邻两班之间休息不足11小时算一次违规。共有几次违规？',arr(i=>[i*18,i*18+4+rand(10)]),x=>x.slice(1).filter(([s],i)=>s-x[i][1]<11).length)
    case 18:return make('courier','骑手从坐标[0,0]出发，依次到每个[x,y]再返回起点。每段路程为横向和纵向坐标差的绝对值之和。求总路程。',arr(()=>[rand(35)-17,rand(35)-17]),x=>{const a=[[0,0],...x,[0,0]];return sum(a.slice(1).map(([u,v],i)=>Math.abs(u-a[i][0])+Math.abs(v-a[i][1])))})
    case 19:return make('bridge','过桥记录依时间顺序为[车辆编号,收费分数]。每辆车第一次全额，第二次按原价打五折且向下取整，以后免费。求实际收款的总分数。',arr(()=>[rand(9),101+rand(600)]),x=>sum(uniq(x.map(r=>r[0])).map(k=>{const a=x.filter(r=>r[0]===k);return a[0][1]+Math.floor((a[1]?.[1]??0)/2)})))
    case 20:return make('trip','旅行团每笔报销为[金额分数,分摊人数]，小林每笔都参与，大家均分后剩下的每一分钱都由小林承担。小林共需支付多少分？',arr(()=>[100+rand(9000),2+rand(7)]),x=>sum(x.map(([a,b])=>Math.floor(a/b)+a%b)))
    case 21:return make('lexicon','词频系统输入为一批英文单词，每项一个。忽略大小写后，出现恰好两次的不同单词有几个？',arr(()=>{const s='term'+String.fromCharCode(97+rand(15));return rand(2)?s:s.toUpperCase()}),x=>[...counts(x.map(s=>s.toLowerCase())).values()].filter(v=>v===2).length)
    case 22:return make('survey','投票问卷每条为[权重,选项]，选项1代表赞成、0代表反对。赞成总权重占所有权重多少万分之一？乘10000后向下取整。权重均为正整数。',arr(()=>[1+rand(29),rand(2)]),x=>Math.floor(10000*sum(x.map(([w,v])=>w*v))/sum(x.map(r=>r[0]))))
    case 23:return make('catalog','商品标签去重，删去每项第一个井号及后面所有字符，再去掉首尾空格并转大写，忽略空标签。求不同标签的数量。',arr(()=>pick(['  ',''])+pick(['x','X'])+rand(18)+pick(['#A','#1#Q','','  '])),x=>uniq(x.map(s=>s.split('#')[0].trim().toUpperCase()).filter(Boolean)).length)
    case 24:return make('retry','消息发送日志中0是失败、1是成功。每次失败增加等待秒数，同一串连续失败依次等1、2、4、8、16秒，后面都等16秒，遇到成功重置。求等待总秒数。',arr(()=>+(rand(5)===1),45),x=>sum(x.join('').split('1').map(s=>2**Math.min(s.length,5)-1+16*Math.max(s.length-5,0))))
    case 25:return make('pagination','杂志每页可排30行，按序放入各篇文章，每项是行数。文章可跨页，但一篇开始前若本页只剩1至3行则整篇从下页开始。开始时有一张空页。求最后用几页。',ints(53,1),x=>{let used=0;for(const n of x){if(used%30>=27)used+=30-used%30;used+=n}return Math.ceil(used/30)})
    case 26:return make('kiosk','租还柜有5个位置，初始2把伞。按顺序1表示还1把，-1表示借1把。柜满拒绝归还，柜空拒绝借出，拒绝时库存不变。求被拒绝总次数。',arr(()=>pick([1,-1]),48),x=>{let a=2,k=0;for(const v of x)if(a+v<0||a+v>5)k++;else a+=v;return k})
    case 27:return make('pallet','传送带按序给出每件货的重量。托盘限重100，装不下下一件就封盘并用新托盘，不能回填，单件不超限。求所用托盘数。',ints(86,4),x=>{let a=0,k=1;for(const v of x){if(a+v>100){a=0;k++}a+=v}return k})
    case 28:return make('rework','返修日志每条为[产品编号,是否合格]，按时间排列。求第一次检验为0不合格、后来至少有一次1合格的不同产品数量。',arr(()=>[rand(10),rand(2)]),x=>uniq(x.map(r=>r[0])).filter(k=>{const a=x.filter(r=>r[0]===k);return a[0][1]===0&&a.some(r=>r[1])}).length)
    case 29:return make('recycling','小卖店换饮料。每项为一批空瓶数，汇总后每五个空瓶换一瓶饮料，喝完又得到一个空瓶，可以继续换。不能借瓶。最多换到多少瓶饮料？',ints(30),x=>Math.max(0,Math.floor((sum(x)-1)/4)))
    case 30:return make('carousel','转盘标号1到17，初始指向1。每个整数是顺时针移动的格数，负数逆时针，首尾相接。最后指向哪个标号？',ints(121,-60),x=>((sum(x)%17)+17)%17+1)
    case 31:return make('football','联赛每场记录为[本队进球数,对方进球数]，胜得3分、平得1分、负得0分，每场进球至少4个额外加1分。求总积分。',arr(()=>[rand(6),rand(6)]),x=>sum(x.map(([a,b])=>(a>b?3:a===b?1:0)+(a>=4))))
    case 32:return make('payroll','工时记录为每天工作分钟数。每天超过480分钟的部分算加班，每天单独按完整半小时计酬，不满半小时的部分舍弃。每半小时1200分。求加班费总分数。',ints(340,330),x=>1200*sum(x.map(t=>Math.max(0,Math.floor((t-480)/30)))))
    case 33:return make('booking','会议室预约每行是[起始时间,结束时间]，占用含起点不含终点。每两个预约只要有共同占用时段就算一对冲突，不重复计数。求冲突对数。',arr(()=>{const s=rand(90);return [s,s+1+rand(15)]}),x=>sum(x.map(([s,e],i)=>x.slice(0,i).filter(([a,b])=>a<e&&s<b).length)))
    case 34:return make('labels','抽检条码，只有两个英文大写字母、一个短横线和三个十进制数字依次组成且无其他字符的才有效。有效条码按出现次数有几条？',arr(()=>pick(['AB','ZQ','ab','XY','PN','X'])+pick(['-','-','-','_'])+(rand(970)+90)),x=>x.filter(s=>/^[A-Z]{2}-[0-9]{3}$/.test(s)).length)
    case 35:return make('latency','服务请求延时单位毫秒。把所有值升序排列，取序号为样本量乘0.9后向上取整的值，序号从1起。求这个值。',ints(1200),x=>x.sort(asc)[Math.ceil(x.length*9/10)-1])
    case 36:return make('warming','按小时记录气温。求最长连续严格升温的小时读数个数，相同温度中断，单个读数为1。',ints(55,-10,45),x=>{let s=1,m=1;for(let i=1;i<x.length;i++){s=x[i]>x[i-1]?s+1:1;m=Math.max(m,s)}return m})
    case 37:return make('odometer','仪表里程数从999回到0，给出依次拍下的非负整数读数。相邻两次实际行驶距离都小于1000，不含首次读数之前的里程。求全程距离。',ints(1000),x=>x.slice(1).reduce((n,a,i)=>n+(a-x[i]+1000)%1000,0))
    case 38:return make('ferry','渡轮每行是[首次出发分钟,班距分钟]，均从当日0点算起，不限末班。想在第610分钟或以后最早出发。至少还要等多少分钟？',arr(()=>[430+rand(270),23+rand(65)],16),x=>Math.min(...x.map(([s,p])=>s+Math.max(0,Math.ceil((610-s)/p))*p-610)))
    case 39:return make('printing','印刷厂逐份双面印书，数组为每本书的内页页数。不能把两本书的内页印在同一张纸上，每本还要单独用一张纸做封面。求总纸张数。',ints(99,1),x=>sum(x.map(n=>Math.ceil(n/2)+1)))
    case 40:return make('nutrition','每日能量记录均为正整数，求累计至少达到550的最短连续天数。任何连续段都达不到时输出0。',ints(160,1),x=>{let best=Infinity;for(let i=0;i<x.length;i++){let a=0;for(let j=i;j<x.length;j++){a+=x[j];if(a>=550){best=Math.min(best,j-i+1);break}}}return Number.isFinite(best)?best:0})
    case 41:return make('subtitles','字幕轨道里每帧是一个大写字母。按顺序把每一段连续相同的帧都编码成字母紧跟十进制段长，单帧也写1。拼接所有编码，不加分隔符。',arr(()=>pick('AABC')),x=>x.join('').match(/([A-Z])\1*/g).map(s=>s[0]+s.length).join(''),'编码字符串')
    case 42:return make('donation','募捐逐笔记入正整数金额。哪一笔入账后累计金额首次达到或超过650？第一笔的序号是1，不足返回0。',ints(56,8),x=>x.findIndex((_,i)=>sum(x.slice(0,i+1))>=650)+1)
    case 43:return make('clubs','三个社团各提供一份成员编号列表，可能重复。三个社团同时参加的人有几位？按不同编号统计。',arr(()=>ints(28,1,18+rand(7)),3),x=>uniq(x[0]).filter(v=>x.every(a=>a.includes(v))).length)
    case 44:return make('recipe','配方库里每条是一对原料编号，两者顺序不重要，重复记录只算一次，同一个编号配自己不计。不同的搭配有几种？',arr(()=>[rand(9),rand(9)]),x=>uniq(x.filter(([a,b])=>a!==b).map(r=>r.sort(asc).join('/'))).length)
    case 45:return make('lineSpeed','配送记录给出[路线号,行程分钟]。求平均行程时间最短的路线号，不作四舍五入，并列选路线号最小的。',arr(()=>[rand(6)+1,5+rand(70)]),x=>uniq(x.map(r=>r[0])).map(k=>{const t=x.filter(r=>r[0]===k);return [k,sum(t.map(r=>r[1]))/t.length]}).sort((a,b)=>a[1]-b[1]||a[0]-b[0])[0][0])
    case 46:return make('calendar','日程从第1天星期一开始，每七天循环。收到一批申请日期编号，周六日不受理。同一天多次申请只统计一次。求能受理的不同日期数。',ints(70,1),x=>uniq(x).filter(d=>(d-1)%7<5).length)
    case 47:return make('gloves','手套分拣，每只记录为[尺码,左右标志]，L左R右。相同尺码一左一右配成一副。最多可配出几副？',arr(()=>[rand(5)+6,pick('LR')]),x=>sum(uniq(x.map(r=>r[0])).map(k=>Math.min(...['L','R'].map(d=>x.filter(([a,b])=>a===k&&d===b).length)))))
    case 48:return make('lottery','抽奖号码按报名顺序列出。取只出现过一次的最小正整数号码，没有则返回0。',ints(43,1),x=>x.filter(n=>x.indexOf(n)===x.lastIndexOf(n)).sort(asc)[0]??0)
    case 49:return make('classes','课程候选每条为[开始分钟,结束分钟]。同一时间只能上一门课，恰好接着上一门课结束可以上。自由选择，最多能完整上几门课？',arr(()=>{const a=rand(166);return [a,a+1+rand(30)]}),x=>{let end=-Infinity,n=0;for(const [s,e]of x.sort((a,b)=>a[1]-b[1]))if(s>=end){end=e;n++}return n})
    case 50:return make('surveyMap','测绘员从原点出发，每步按N北、E东、S南、W西移动一格。求整个过程到过的不同格点数，含起点。',arr(()=>pick(directions),40),x=>{const p=[0,0],s=new Set(['0,0']);for(const k of x){const v=directions.indexOf(k);p[v%2]+=v<2?1:-1;s.add(p.join(','))}return s.size})
    case 51:return make('baskets','水果装篮给出每个水果的克重。任选两个不同位置，重量和恰好等于100的组合有多少对？忽略先后，同重不同位置仍分别计数。',ints(41,30,42),x=>sum(x.map((v,i)=>x.slice(i+1).filter(w=>w+v===100).length)))
    case 52:return make('invoices','发票登记给出已用正整数流水号，可有重复。求最小的尚未使用的正整数流水号。',ints(18,1),x=>{let k=1;while(x.includes(k))k++;return k})
    case 53:return make('road','路段海拔按行进顺序给出。除去首尾，比左右相邻两个测量点都严格低的点算一个谷底。求谷底数量。',ints(160),x=>x.filter((v,i)=>v<x[i-1]&&v<x[i+1]).length)
    case 54:return make('vouchers','商户抵扣券，记录为[商户编号,实付金额分]。每个商户只对其最大一笔返还15%，不足1分舍去，每个商户返还最多100分。求总返还分数。',arr(()=>[1+rand(13),1+rand(900)]),x=>sum(uniq(x.map(r=>r[0])).map(k=>Math.min(100,Math.floor(15*Math.max(...x.filter(r=>r[0]===k).map(r=>r[1]))/100)))))
    case 55:return make('balance','收支记录按先后给出，正数为入账、负数为支出。初始应存入最少多少整数金额，才能保证包括开始在内的每个时刻余额都非负？',ints(140,-78),x=>-Math.min(0,...x.map((_,i)=>sum(x.slice(0,i+1)))))
    case 56:return make('cache','缓存最初为空，容量3项。按序访问编号，未命中就写入，满时淘汰最近最久未访问的一项，每次命中也更新访问顺序。求未命中次数。',ints(8,1,44),x=>{const l=[];let misses=0;for(const v of x){if(!l.includes(v))misses++;else l.splice(l.indexOf(v),1);l.unshift(v);if(l.length>3)l.pop()}return misses})
    case 57:return make('badge','展商证件由一个大写字母和不含前导零的正整数拼成。按字母升序，同字母按数字从小到大。输出排序后前三个证件，用英文逗号相连，重复的保留，不满三个全取。',arr(()=>pick('ACDE')+(rand(110)+1)),x=>x.sort((a,b)=>asc(a.charCodeAt(0),b.charCodeAt(0))||Number(a.slice(1))-Number(b.slice(1))).slice(0,3).join(','),'所求字符串')
    case 58:return make('grades','考试分数在0到100之间。按低于60、60至79、80至89、90及以上四档依次统计人数，四个数用英文斜杠相连。',ints(101),x=>[0,60,80,90].map((v,i)=>x.filter(a=>a>=v&&a<[60,80,90,101][i]).length).join('/'),'所求字符串')
    case 59:return make('profits','每日利润允许为负数。必须选择至少一天的连续时段，求该时段内利润总和能达到的最大值。',ints(141,-78),x=>Math.max(...x.map((_,i)=>Math.max(...x.slice(i).map((_,j)=>sum(x.slice(i,i+j+1)))))))
    default:throw Error('Unknown problem')
  }
}
export function breadth(){return Array.from({length:60},(_,i)=>({learn:sample(i,'learn'),test:sample(i,'held-out')}))}
