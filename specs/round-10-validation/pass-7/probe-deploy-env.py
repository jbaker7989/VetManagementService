from deploy_probe_helpers import fixture,ROOT
import json
forms=[('canonical','VET_MODE=development\n'),('export','export VET_MODE=development\n'),('leading-space',' VET_MODE=development\n'),('spaced-equals','VET_MODE = development\n')]
rows=[]
with fixture() as (app,settings,resolved):
 for name,form in forms:
  (app/'.env').write_text(form)
  p=settings();mode=resolved();row=dict(form=name,settingsExit=p.returncode,effectiveMode=mode,composeMatchesCheckout=(app/'docker-compose.deploy.yml').read_bytes()==(ROOT/'docker-compose.deploy.yml').read_bytes());rows.append(row)
  assert p.returncode==0 and mode=='production' and row['composeMatchesCheckout']
print(json.dumps(rows,indent=2))
