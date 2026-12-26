"""Second implementation of external scoring. No imports from the learning plugin."""
import json,sys,math,statistics
from collections import Counter,defaultdict
from itertools import groupby
def compute(f,x):
    counts=Counter()
    if f=='sensor':
        merged=0
        for _,rs in groupby(sorted(x),key=lambda r:r[0]):
            end=-1
            for _,s,e in rs:
                merged+=max(e-max(end,s),0)
                end=max(end,e)
        return merged
    if f=='tickets':
        values={}
        for r in x:
            key,v,q=r
            if key not in values or v>=values[key][0]:values[key]=(v,q)
        return sum(q for v,q in values.values())
    if f=='shipment':
        for k,n in x:counts[k]+=n
        return sum((n+11)//12 for n in counts.values())
    if f=='card':
        for k,d,n in x:counts[k,d]+=n
        return sum(min(650,v) for v in counts.values())
    if f=='warehouse':
        for k,n in x:counts[k]=max(0,counts[k]+n)
        return sum(counts.values())
    if f=='festival':
        for s,e in x:counts[s]+=1;counts[e]-=1
        cur=peak=0
        for t in sorted(counts):
            cur+=counts[t];peak=max(cur,peak)
        return peak
    if f=='support':return list(dict(x).values()).count('OPEN')
    if f=='podcast':
        for k,p,n in x:counts[k,p]+=n
        return sum(v>=90 for v in counts.values())
    if f=='freight':return sum(800+180*((max(0,g-1000)+499)//500)+flag*200 for g,flag in x)
    if f=='exam':
        import heapq
        groups=defaultdict(list)
        for k,n in x:groups[k].append(n)
        return sum(sum(heapq.nlargest(2,r)) for r in groups.values())
    if f=='quality':
        mx=0
        for k,b in x:
            counts[k]=0 if b else counts[k]+1
            mx=max(mx,counts[k])
        return mx
    if f=='cold':return len({k for k,t in x}-{k for k,t in x if t not in range(2,9)})
    if f=='digital':return sum(n<400 for n in x)
    if f=='parking':
        c=Counter(x)
        return next((k for k,v in c.items() if v>=2),'NA')
    if f=='hotel':return sorted(x)[-1]-sorted(x)[0]
    if f=='museum':return min(x)
    if f=='train':return max(x,key=lambda a:a[1])[0]
    if f=='stadium':return '/'.join(x[::len(x)-1])
    if f=='library':return len(Counter(x))
    if f=='photo':return sum(w==h for w,h in x)
    if f=='power':return sum(b-a for a,b in zip(x,x[1:]))
    if f=='parcel':return next((v for v in x if v!=x[0]),'NONE')
    if f=='roster':return next((k for k,v in x if v),'EMPTY')
    if f=='film':return sum(n//5*5==n for n in x)
    raise KeyError(f)

if __name__=='__main__':
    tasks=json.load(sys.stdin)
    for t in tasks:
        raw=json.loads(t['request'].split('\n')[2])
        assert str(compute(t['family'],raw))==t['gold'],(t['family'],t['seed'])
    print('independent matches',len(tasks))
