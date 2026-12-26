from deploy_probe_helpers import fixture
import subprocess,os,json
rows=[]
with fixture() as (app,settings,resolved):
 for source,disable,wanted in [('', '', 'production'),('alternate.env','','production'),('', 'true', 'development')]:
  (app/'.env').write_text('SYNTHETIC_MARKER=old\nVET_MODE=production\n')
  (app/'alternate.env').write_text('VET_MODE=development\n')
  intended='' if wanted=='production' else 'development'
  p=settings(intended,compose_env_files=source,disable_env_file=disable)
  env={'PATH':os.environ['PATH'],'HOME':os.environ['HOME'],'IMAGE_REPO':'owner/repo','IMAGE_TAG':'sha-1a2b3c4'}
  if source:env['COMPOSE_ENV_FILES']=source
  if disable:env['COMPOSE_DISABLE_ENV_FILE']=disable
  config=subprocess.run(['docker','compose','-f','docker-compose.deploy.yml','config','--format','json','app'],cwd=app,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  actual=json.loads(config.stdout)['services']['app']['environment']['VET_MODE'] if config.returncode==0 else 'unreadable'
  rows.append(dict(composeEnvFiles=source or 'default',disableDefaultEnv=disable or 'false',settingsExit=p.returncode,wanted=wanted,finalMode=actual,passed=p.returncode!=0 or actual==wanted))
print(json.dumps(rows,indent=2))
assert all(r['passed'] for r in rows),'verified candidate and final up interpolation must resolve the same intended mode'
