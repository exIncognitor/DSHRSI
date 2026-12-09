import sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'bench'))
r=json.load(sys.stdin)
if r['provider']=='free':
    from free_streams import dispatch
else:
    from inference import dispatch
    for m in r['payload'].get('messages',[]):
        if m['role']=='assistant':m['source']={'kind':'model','provider':'deepseek-account','model':'deepseek-flash'}
reply=dispatch(r['payload'],'opportunity/'+r['label'])
print(json.dumps({k:reply[k] for k in ('chunks','usage','text','finish')}))
