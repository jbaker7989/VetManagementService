import pathlib,subprocess,os,json
root=pathlib.Path.cwd()
def step(step_id):
 lines=(root/'.github/workflows/deploy.yml').read_text().splitlines()
 begin=next(i for i,s in enumerate(lines) if s.strip()=='- id: '+step_id)
 run=next(i for i in range(begin,len(lines)) if lines[i].strip()=='run: |')
 indent=len(lines[run])-len(lines[run].lstrip());body=[]
 for s in lines[run+1:]:
  if s.strip() and len(s)-len(s.lstrip())<=indent:break
  body.append(s[indent+2:])
 return '\n'.join(body)
env={**os.environ,'IMAGE_TAG':'sha-1a2b3c4','DEPLOY_HOST':'vm.example','DEPLOY_USER':'deploy','APP_URL':'https://clinic.internal','VET_CLINIC_LOCATION':'Synthetic Clinic','VET_AGENT_PROVIDER':'openrouter','VET_AGENT_MODEL':'synthetic/model','GITHUB_REPOSITORY':'owner/repo','GITHUB_OUTPUT':'/dev/null','GITHUB_ENV':'/dev/null'}
rows=[]
for target in ['production','Production','PRODUCTION','staging']:
 for mode in ['','production','development','Development',' production','development ','development\t']:
  p=subprocess.run(['bash','-e','-o','pipefail','-c',step('target')],env={**env,'ENVIRONMENT':target,'VET_MODE':mode},stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
  must_refuse=mode not in ('','production','development') or (target.lower()=='production' and mode=='development')
  rows.append(dict(environment=target,mode=mode,exit=p.returncode,mustRefuse=must_refuse,passed=(p.returncode!=0)==must_refuse))
print(json.dumps(rows,indent=2))
assert all(r['passed'] for r in rows),'production environment aliases must refuse development mode'
