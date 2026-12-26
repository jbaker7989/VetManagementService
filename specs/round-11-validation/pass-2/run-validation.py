import subprocess, os, json, time, secrets, pathlib
root=pathlib.Path(__file__).resolve().parents[3]; out=pathlib.Path(__file__).resolve().parent; results=[]
def run(name,cmd,env=None):
 start=time.time()
 with open(out/(name+'.log'),'w') as f:
  p=subprocess.run(cmd,shell=True,cwd=root,env=env,stdout=f,stderr=subprocess.STDOUT)
 results.append(dict(name=name,command=cmd,exit=p.returncode,seconds=round(time.time()-start,2)))
 (out/'commands.json').write_text(json.dumps(results,indent=2))
 print(name,p.returncode,flush=True)
env=os.environ.copy()
# Preserve no inherited provider credentials in child test environments.
env={k:v for k,v in env.items() if not k.startswith(('OPENAI_', 'OPENROUTER_'))}
run('npm-ci','npm ci',env)
password=subprocess.check_output(['openssl','rand','-hex','16'],text=True).strip()
pg=env.copy(); pg['POSTGRES_PASSWORD']=password
try:
 subprocess.run(['docker','run','-d','--name','vet-pg-r11-validate','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=vet_test','-p','127.0.0.1::5432','postgres:16'],env=pg,check=True,stdout=subprocess.DEVNULL)
 port=subprocess.check_output(['docker','port','vet-pg-r11-validate','5432'],text=True).strip().split(':')[-1]
 for i in range(120):
  if subprocess.run(['docker','exec','vet-pg-r11-validate','pg_isready','-U','postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0: break
  time.sleep(.5)
 pgtests=env.copy();pgtests['VET_PG_TEST_URL']='postgresql://postgres:'+password+'@127.0.0.1:'+port+'/vet_test'
 run('npm-test-postgres','npm test -- --test-concurrency=2',pgtests)
 run('durable-state-alone','node --test test/durable-state-integration.test.js',pgtests)
finally:
 with open(out/'postgres-cleanup.log','w') as f: subprocess.run(['docker','rm','-fv','vet-pg-r11-validate'],stdout=f,stderr=subprocess.STDOUT)
run('npm-test-no-postgres','npm test -- --test-concurrency=2',env)
env['QA_CHROME']='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
run('browser','npm run test:browser -- --test-concurrency=2',env)
run('docker','npm run test:docker',env)
run('archive','npm run test:archive',env)
run('eval','npm run test:eval -- --replay',env)
run('eval-rx','npm run test:eval -- --suite rx --replay',env)
run('actionlint','actionlint',env)
run('audit-gate','node scripts/audit-gate.js',env)
run('diff-check','git diff --check',env)
run('cumulative-diff-check','git diff --check origin/main...HEAD',env)
