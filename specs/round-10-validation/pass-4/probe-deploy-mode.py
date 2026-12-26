import pathlib,subprocess,os,json
root=pathlib.Path.cwd()
def step(step_id):
 ref=os.environ.get('VALIDATOR_DEPLOY_SOURCE_REF')
 text=subprocess.check_output(['git','show',ref+':.github/workflows/deploy.yml'],text=True) if ref else (root/'.github/workflows/deploy.yml').read_text()
 lines=text.splitlines()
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
  case_env={**env,'ENVIRONMENT':target,'VET_MODE':mode}
  command=['docker','run','--rm','--entrypoint','bash']
  for key in ['IMAGE_TAG','DEPLOY_HOST','DEPLOY_USER','APP_URL','VET_CLINIC_LOCATION','VET_AGENT_PROVIDER','VET_AGENT_MODEL','GITHUB_REPOSITORY','GITHUB_OUTPUT','GITHUB_ENV','ENVIRONMENT','VET_MODE']:command.extend(['-e',key+'='+case_env[key]])
  command.extend(['node:24-slim','-e','-o','pipefail','-c',step('target')])
  p=subprocess.run(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
  must_refuse=mode not in ('','production','development') or (target.lower()=='production' and mode=='development')
  rows.append(dict(environment=target,mode=mode,exit=p.returncode,mustRefuse=must_refuse,passed=(p.returncode!=0)==must_refuse))
print(json.dumps(rows,indent=2))
assert all(r['passed'] for r in rows),'production environment aliases must refuse development mode'
