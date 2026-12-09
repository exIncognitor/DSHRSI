"""Use the configured free DSH provider, recording native usage separately from paid requests."""
from datetime import datetime,timezone
from pathlib import Path
import json
import os
import sqlite3
import subprocess
import time

ROOT=Path(__file__).resolve().parents[1]
DB=ROOT/'.dsh-rsi/free-usage.sqlite'
MODEL='deepseek-v4.1-flash-free'
PROVIDER='hms-free'

def _attempt(payload,label):
    raw=json.dumps(payload,ensure_ascii=False).encode()
    DB.parent.mkdir(parents=True,exist_ok=True)
    day=datetime.now(timezone.utc).date().isoformat()
    with sqlite3.connect(DB,timeout=30) as db:
        db.execute('create table if not exists calls (id integer primary key,day text,label text,reserve integer,tokens integer,usage text)')
        db.execute('begin immediate')
        used=db.execute('select coalesce(sum(coalesce(tokens,reserve)),0) from calls where day=?',(day,)).fetchone()[0]
        reserve=len(raw)+2048+payload['maxTokens']
        # Desktop use and changes to promotional quotas are enforced by the gateway itself.
        if used+reserve>500_000_000:raise RuntimeError('Daily free allocation reached')
        row=db.execute('insert into calls(day,label,reserve) values(?,?,?)',(day,label,reserve)).lastrowid
    binary=Path(os.environ['LOCALAPPDATA'])/'Programs/DeepSeek Harness/DeepSeek Harness.exe'
    run=subprocess.run([binary,'--expose-internals',ROOT/'bench/free-model.cjs'],input=raw,capture_output=True,
                       timeout=170,env={**os.environ,'ELECTRON_RUN_AS_NODE':'1'})
    if run.returncode:raise RuntimeError(run.stderr.decode(errors='replace')[-350:])
    r=json.loads(run.stdout.strip().splitlines()[-1])
    n=r['usage'].get('totalTokens')
    if r['provider']!=PROVIDER or r['model']!=MODEL or type(n)!=int or n<0:
        raise ValueError('Unexpected free provider or usage')
    with sqlite3.connect(DB,timeout=30) as db:
        db.execute('update calls set tokens=?,usage=? where id=?',(n,json.dumps(r['usage']),row))
    return r

def dispatch(payload,label):
    # Retry the same model request and conversation before delivering any tool action.
    # An interrupted stream has produced no effects in the simulator at this point.
    for delay in (3,9,27,None):
        try:
            return _attempt(payload,label)
        except (RuntimeError,subprocess.TimeoutExpired) as exc:
            transient=isinstance(exc,subprocess.TimeoutExpired) or any(
                code in str(exc) for code in ('SERVER','NETWORK','RATE_LIMIT','TIMEOUT','OVERLOADED','UNAVAILABLE'))
            if delay is None or not transient:raise
            time.sleep(delay)

def accounting(label):
    with sqlite3.connect(DB,timeout=30) as db:
        calls,tokens=db.execute('select count(*),coalesce(sum(coalesce(tokens,reserve)),0) from calls where label=?',(label,)).fetchone()
    return {'calls':calls,'tokens':tokens,'microCNY':0}
