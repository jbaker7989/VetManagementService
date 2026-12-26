from deploy_probe_helpers import fixture
import json
rows=[]
with fixture() as (app,settings,resolved):
 bin=app.parent.parent/'bin'
 # Expected grep exit 1 is valid when only managed assignments exist.
 (app/'.env').write_text('VET_MODE=production\nVET_AGENT_PROVIDER=old\n')
 p=settings('production');rows.append(dict(case='no-unmanaged-keys',exit=p.returncode,mode=resolved()))
 assert p.returncode==0
 before=b'SYNTHETIC_MARKER=preserve\nexport RETAINED=1\nVET_MODE=production\n'
 (app/'.env').write_bytes(before)
 grep=bin/'grep';grep.write_text('#!/usr/bin/env bash\ncat > /dev/null\nexit 1\n');grep.chmod(0o755)
 p=settings('production');row=dict(case='filter-silently-drops-all-keys',exit=p.returncode,oldUnchanged=(app/'.env').read_bytes()==before,candidates=len(list(app.glob('.env.candidate.*'))));rows.append(row)
 assert p.returncode!=0 and row['oldUnchanged'] and row['candidates']==0
 grep.write_text('#!/usr/bin/env bash\ncat > /dev/null\nexit 2\n')
 p=settings('production');row=dict(case='filter-error-exit-2',exit=p.returncode,oldUnchanged=(app/'.env').read_bytes()==before,candidates=len(list(app.glob('.env.candidate.*'))));rows.append(row)
 assert p.returncode!=0 and row['oldUnchanged'] and row['candidates']==0
print(json.dumps(rows,indent=2))
