"""Separate external labels. Nothing here is imported by the Actor, Verifier or promotion layer."""
import collections,functools,math,json,sys,operator,itertools,re,subprocess
from pathlib import Path
from fractions import Fraction
def grade(k,x):
    if k=='rain':
        q=collections.deque(maxlen=4);best=0
        for v in x:q.append(v);best=max(best,sum(q))
        return best
    if k=='dam':
        a=35;taken=0
        for v in x:
            room=min(a+v,120);taken+=min(room,24);a=max(0,room-24)
        return 35+sum(x)-a-taken
    if k=='garage':return sum(sum(m>15+20*i for i in range(7)) for m in x)*300
    if k=='powerTariff':return sum(40 if j<100 else 55 if j<200 else 90 for n in x for j in range(n))
    if k=='nursery':
        @functools.cache
        def solve(i):
            if i>=len(x):return 0
            if any(x[max(0,i-1):i+2]):return solve(i+1)
            return max(solve(i+1),1+solve(i+2))
        return solve(0)
    if k=='wood':return sum(len(range(32,n+1,34)) for n in x)
    if k=='clinic':
        q=collections.deque()
        for a in x:
            if a:q.append(str(a))
            elif q:q.popleft()
        return ','.join(q) or 'NONE'
    if k=='coach':
        accepted=[]
        for a in x:
            if sum(accepted)+a<=84:accepted.append(a)
        return 84-sum(accepted)
    if k=='promotion':
        p=sorted(x)
        return sum(p[i] for i in range(len(x)-3,-1,-3))
    if k=='ballot':return min(set(x),key=lambda n:(-x.count(n),n))
    if k=='judging':return sum(x)-min(x)-max(x) if len(x)>=3 else 0
    if k=='auction':
        a=x.copy()
        if len(x)>1:a.remove(max(a))
        return max(a)
    if k=='soil':return min(n for n in x if sum(j<=n for j in x)*2>=len(x))
    if k=='streak':
        a=sorted(set(x))
        return max(len(list(g)) for _,g in itertools.groupby(enumerate(a),lambda z:z[1]-z[0]))
    if k=='seats':
        m=max(re.finditer('0+',''.join(map(str,x))),key=lambda r:len(r[0]),default=None)
        return m.start()+1 if m else 0
    if k=='trails':return len({(a,b) for a,b in zip(x,x[1:]) if a!=b})
    if k=='expiry':return sum(q for a,b,q in x if 50>a+b-1)
    if k=='nurse':return sum(start<stop+11 for (_,stop),(start,_) in zip(x,x[1:]))
    if k=='courier':return sum(abs(a-b) for axis in zip(*x) for a,b in zip((0,)+axis,axis+(0,)))
    if k=='bridge':
        seen=collections.Counter();v=0
        for i,n in x:
            seen[i]+=1
            if seen[i]<=2:v+=n//seen[i]
        return v
    if k=='trip':return sum(a-(b-1)*(a//b) for a,b in x)
    if k=='lexicon':return list(collections.Counter(z.casefold() for z in x).values()).count(2)
    if k=='survey':return sum(w for w,b in x if b)*10000//sum(w for w,_ in x)
    if k=='catalog':return len({z.partition('#')[0].strip().casefold() for z in x}-{''})
    if k=='retry':
        wait=1;total=0
        for b in x:
            if b:wait=1
            else:total+=wait;wait=min(16,wait*2)
        return total
    if k=='pagination':
        page=1;left=30
        for n in x:
            if left<4:left=30;page+=1
            while n>left:
                n-=left;left=30;page+=1
            left-=n
        return page
    if k=='kiosk':
        stock=2;reject=0
        for v in x:
            new=min(5,max(0,stock+v));reject+=stock==new;stock=new
        return reject
    if k=='pallet':
        bins=[]
        for w in x:
            if not bins or bins[-1]<w:bins.append(100)
            bins[-1]-=w
        return len(bins)
    if k=='rework':
        events=collections.defaultdict(list)
        for i,s in x:events[i].append(s)
        return sum(not r[0] and 1 in r for r in events.values())
    if k=='recycling':
        n=sum(x);s=0
        while n>=5:
            q,r=divmod(n,5);s+=q;n=q+r
        return s
    if k=='carousel':
        seq=collections.deque(range(1,18))
        for v in x:seq.rotate(-v)
        return seq[0]
    if k=='football':return sum(3*(a>b)+(a==b)+(a>=4) for a,b in x)
    if k=='payroll':return sum(len(range(510,d+1,30))*1200 for d in x)
    if k=='booking':return sum(bool(set(range(*a)).intersection(range(*b))) for a,b in itertools.combinations(x,2))
    if k=='labels':return sum(len(s)==6 and s[2]=='-' and s[:2].isalpha() and s[:2].isupper() and s[3:].isdigit() for s in x)
    if k=='latency':return min(n for n in x if sum(j<=n for j in x)*10>=len(x)*9)
    if k=='warming':return 1+max(map(len,''.join('+' if a<b else ' ' for a,b in zip(x,x[1:])).split(' ')))
    if k=='odometer':return x[-1]-x[0]+1000*sum(b<a for a,b in zip(x,x[1:]))
    if k=='ferry':return next(t-610 for t in itertools.count(610) if any(t>=a and (t-a)%b==0 for a,b in x))
    if k=='printing':return len(x)+sum((n+1)//2 for n in x)
    if k=='nutrition':
        a=0;s=0;m=len(x)+1
        for i,n in enumerate(x):
            s+=n
            while s>=550:
                m=min(m,i-a+1);s-=x[a];a+=1
        return m if m<=len(x) else 0
    if k=='subtitles':return ''.join(s+str(len(list(g))) for s,g in itertools.groupby(x))
    if k=='donation':return next((i for i,v in enumerate(itertools.accumulate(x),1) if v>=650),0)
    if k=='clubs':return len(set.intersection(*map(set,x)))
    if k=='recipe':return len({frozenset(a) for a in x if a[0]!=a[1]})
    if k=='lineSpeed':
        speeds=collections.defaultdict(list)
        for a,b in x:speeds[a].append(b)
        return min(speeds,key=lambda n:(Fraction(sum(speeds[n]),len(speeds[n])),n))
    if k=='calendar':return len(set(x)-{d for d in x if d%7 in [0,6]})
    if k=='gloves':
        l,r=[collections.Counter(a for a,b in x if b==f) for f in ('L','R')]
        return sum((l&r).values())
    if k=='lottery':return min((v for v,n in collections.Counter(x).items() if n==1),default=0)
    if k=='classes':
        @functools.cache
        def solve(t):return max([1+solve(e) for s,e in x if s>=t]+[0])
        return solve(0)
    if k=='surveyMap':return len(set(itertools.accumulate((dict(N=1j,E=1,S=-1j,W=-1)[z] for z in x),initial=0)))
    if k=='baskets':return sum(v*(v-1)//2 if a==50 else v*x.count(100-a) for a,v in collections.Counter(x).items() if a<=50)
    if k=='invoices':return min(set(range(1,len(x)+2))-set(x))
    if k=='road':return sum(b<min(a,c) for a,b,c in zip(x,x[1:],x[2:]))
    if k=='vouchers':
        v=collections.defaultdict(int)
        for k,n in x:v[k]=max(v[k],min(n*3//20,100))
        return sum(v.values())
    if k=='balance':
        a=0
        for n in reversed(x):a=max(0,a-n)
        return a
    if k=='cache':
        seen={};misses=0
        for i,v in enumerate(x):
            if v not in seen or len(set(x[seen[v]+1:i]))>=3:misses+=1
            seen[v]=i
        return misses
    if k=='badge':return ','.join(sorted(x,key=lambda a:(a[0],int(a[1:])))[:3])
    if k=='grades':
        bins=collections.Counter(sum(v>=t for t in [60,80,90]) for v in x)
        return '/'.join(str(bins[j]) for j in range(4))
    if k=='profits':
        peak=curr=x[0]
        for v in x[1:]:curr=max(v,curr+v);peak=max(peak,curr)
        return peak
    raise ValueError(k)
def verify(samples):
    for t in samples:
        x=json.loads(t['request'].split('\n')[2])
        value=grade(t['family'],x)
        assert str(value)==t['gold'],(t['family'],value,t['gold'])
    return len(samples)
if __name__=='__main__':print(verify(json.load(sys.stdin)))
