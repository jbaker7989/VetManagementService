from deploy_probe_helpers import fixture,ROOT,step
import pathlib,subprocess,os,json,shutil,shlex

def named_step(name):
 lines=(ROOT/'.github/workflows/deploy.yml').read_text().splitlines();begin=next(i for i,s in enumerate(lines) if s.strip()=='name: '+name);run=next(i for i in range(begin,len(lines)) if lines[i].strip()=='run: |');indent=len(lines[run])-len(lines[run].lstrip());body=[]
 for s in lines[run+1:]:
  if s.strip() and len(s)-len(s.lstrip())<=indent:break
  body.append(s[indent+2:])
 return '\n'.join(body)
rows=[];real_docker=shutil.which('docker')
with fixture() as (app,settings,resolved):
 bin=app.parent.parent/'bin';record=app.parent.parent/'final-mode'
 ssh=bin/'ssh';text=ssh.read_text().replace('bash -c "$*"', 'VM_RECORD_UP='+shlex.quote(str(record))+' ${VM_LOGIN_COMPOSE_FILE:+COMPOSE_FILE="$VM_LOGIN_COMPOSE_FILE"} ${VM_LOGIN_COMPOSE_PROJECT_NAME:+COMPOSE_PROJECT_NAME="$VM_LOGIN_COMPOSE_PROJECT_NAME"} bash -c "$*"');ssh.write_text(text)
 wrapper='''#!/usr/bin/env bash
if [ -n "${VM_RECORD_UP:-}" ]; then
  [ "$1" = ps ] && exit 0
  args=()
  for arg in "$@"; do [ "$arg" = up ] && break; args+=("$arg"); done
  if [ "${#args[@]}" -lt "$#" ]; then
    REAL_DOCKER "${args[@]}" config --format json app 2>/dev/null > "$VM_RECORD_UP"
    exit "$?"
  fi
fi
exec REAL_DOCKER "$@"
'''.replace('REAL_DOCKER',shlex.quote(real_docker))
 (bin/'docker').write_text(wrapper);(bin/'docker').chmod(0o755)
 cases=[('default','','','',{}),('alternate-file','','alternate.env','',{}),('disable-default','development','','true',{}),('file-project-redirect','','','',{'VM_LOGIN_COMPOSE_FILE':'wrong.yml','VM_LOGIN_COMPOSE_PROJECT_NAME':'wrong-project'})]
 for label,intended,source,disable,extra in cases:
  (app/'.env').write_text('SYNTHETIC_MARKER=keep\nVET_MODE=production\n')
  (app/'alternate.env').write_text('VET_MODE=development\n')
  (app/'wrong.yml').write_text('services:\n  app:\n    image: ignored\n    environment:\n      VET_MODE: development\n')
  checked=settings(intended,compose_env_files=source,disable_env_file=disable)
  if record.exists():record.unlink()
  env={**os.environ,'PATH':str(bin)+os.pathsep+os.environ['PATH'],'VM_HOME':str(app.parent),'IMAGE_REPO':'owner/repo','IMAGE_TAG':'sha-1a2b3c4','VM_LOGIN_COMPOSE_ENV_FILES':source,'VM_LOGIN_COMPOSE_DISABLE_ENV_FILE':disable,**extra}
  deployed=subprocess.run(['bash','-e','-o','pipefail','-c',named_step('Switch to the new image')],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  payload=json.loads(record.read_text()) if record.exists() else {};effective=payload.get('services',{}).get('app',{}).get('environment',{});final=effective.get('VET_MODE');models=effective.get('VET_AGENT_MODELS');want=intended or 'production'
  row=dict(case=label,intended=want,settingsExit=checked.returncode,switchExit=deployed.returncode,finalMode=final,modelListMatches=models=='openrouter/synthetic-model,openai/synthetic-failover');rows.append(row)
  assert checked.returncode==0 and deployed.returncode==0 and final==want and row['modelListMatches'],row
 # Static check covers all remote Compose entry points, not only switch.
 workflow=(ROOT/'.github/workflows/deploy.yml').read_text()
 calls=[s.strip() for s in workflow.splitlines() if 'docker compose ' in s and not s.lstrip().startswith('#')]
 assert len(calls)==5
 assert all('--env-file' in s and '-f docker-compose.deploy.yml' in s for s in calls)
 assert workflow.count('unset COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE COMPOSE_FILE COMPOSE_PROJECT_NAME')==5
print(json.dumps(dict(cases=rows,allFiveComposeEntrypointsExplicit=True),indent=2))
