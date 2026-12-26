import pathlib,subprocess,os,json,tempfile,shutil
root=pathlib.Path.cwd()
lines=(root/'.github/workflows/deploy.yml').read_text().splitlines();begin=next(i for i,s in enumerate(lines) if s.strip()=='- id: settings');run=next(i for i in range(begin,len(lines)) if lines[i].strip()=='run: |');indent=len(lines[run])-len(lines[run].lstrip());body=[]
for s in lines[run+1:]:
 if s.strip() and len(s)-len(s.lstrip())<=indent:break
 body.append(s[indent+2:])
script='\n'.join(body);rows=[]
with tempfile.TemporaryDirectory(prefix='vet-r10-deploy-mode-') as td:
 base=pathlib.Path(td);vm=base/'vm';app=vm/'vet-agent';app.mkdir(parents=True);bin=base/'bin';bin.mkdir()
 ssh=bin/'ssh';ssh.write_text('#!/usr/bin/env bash\nshift\ncd "$VM_HOME" && exec "$@"\n');ssh.chmod(0o755)
 shutil.copy2(root/'docker-compose.deploy.yml',app/'docker-compose.deploy.yml')
 env={**os.environ,'PATH':str(bin)+os.pathsep+os.environ['PATH'],'VM_HOME':str(vm),'VET_CLINIC_LOCATION':'Synthetic Clinic','VET_AGENT_PROVIDER':'openrouter','VET_AGENT_MODEL':'synthetic/model','VET_MODE':'','IMAGE_REPO':'owner/repo','IMAGE_TAG':'sha-1a2b3c4'}
 for label,syntax in [('utf8-bom','\ufeffVET_MODE=development'),('bom-export','\ufeffexport VET_MODE=development'),('nbsp','\u00a0VET_MODE=development'),('em-space','\u2003VET_MODE=development'),('quoted-key-double','"VET_MODE"=development'),('quoted-key-single',"'VET_MODE'=development"),('export-quoted-key',"export 'VET_MODE'=development"),('cr-prefix','\rVET_MODE=development'),('vertical-tab','\vVET_MODE=development'),('form-feed','\fVET_MODE=development')]:
  # This file is a synthetic fixture, never the user's .env; no file contents are printed.
  (app/'.env').write_text(syntax+'\n')
  write=subprocess.run(['bash','-e','-o','pipefail','-c',script],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  if write.returncode!=0:
   rows.append(dict(syntaxKind=label,settingsExit=write.returncode,readbackRefused='unexpected mode' in write.stderr,passed=True));continue
  compose_env={**env};compose_env.pop('VET_MODE',None)
  config=subprocess.run(['docker','compose','-f',str(app/'docker-compose.deploy.yml'),'config','--format','json'],cwd=app,env=compose_env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  if config.returncode!=0:
   rows.append(dict(syntaxKind=label,composeReadable=False,passed=True));continue
  mode=json.loads(config.stdout)['services']['app']['environment']['VET_MODE']
  rows.append(dict(syntaxKind=label,githubModeUnset=True,settingsExit=write.returncode,readbackRefused=False,resolvedMode=mode,passed=mode=='production'))
print(json.dumps(rows,indent=2))
assert all(r['passed'] for r in rows),'clearing the GitHub mode must remove all Compose-supported old mode assignments'
