from deploy_probe_helpers import fixture
import json
forms=[('bom','\ufeffVET_MODE=development\nOTHER=1\n'),('bom-export','\ufeffexport VET_MODE=development\nOTHER=1\n'),('bom-spaced','\ufeff VET_MODE = development\nOTHER=1\n'),('crlf','VET_MODE=development\r\nOTHER=1\r\n'),('bom-crlf','\ufeffVET_MODE=development\r\nOTHER=1\r\n')]
rows=[]
with fixture() as (app,settings,resolved):
 for name,form in forms:
  for mode,want in [('', 'production'),('production','production'),('development','development')]:
   (app/'.env').write_bytes(form.encode());p=settings(mode);actual=resolved();content=(app/'.env').read_bytes()
   row=dict(form=name,intended=mode or 'unset',settingsExit=p.returncode,effectiveMode=actual,bomOrCRRemains=b'\xef\xbb\xbf' in content or b'\r' in content,backupsRemain=any(app.glob('.env.previous.*')));rows.append(row)
   assert p.returncode==0 and actual==want and not row['bomOrCRRemains'] and not row['backupsRemain']
 before=b'SYNTHETIC_MARKER=keep\nVET_MODE=production\n'
 for intended,login in [('', 'development'),('development','production')]:
  (app/'.env').write_bytes(before);p=settings(intended,login)
  row=dict(case='login-mode-mismatch',intended=intended or 'unset',loginMode=login,settingsExit=p.returncode,restored=(app/'.env').read_bytes()==before,diagnosticSafe='SYNTHETIC_MARKER' not in p.stderr and '"services"' not in p.stderr,backupsRemain=any(app.glob('.env.previous.*')));rows.append(row)
  assert p.returncode!=0 and row['restored'] and row['diagnosticSafe'] and not row['backupsRemain']
print(json.dumps(rows,indent=2))
