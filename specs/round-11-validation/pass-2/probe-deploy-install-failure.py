from deploy_probe_helpers import step
import pathlib,tempfile,subprocess,base64,time,json,uuid,os
script=step('settings').split("<<'REMOTE'\n",1)[1].rsplit('\nREMOTE',1)[0]
def encoded(value):return 'v'+base64.b64encode(value.encode()).decode()
rows=[]
for signal in [None]:
 with tempfile.TemporaryDirectory(prefix='vet-r10-interrupted-vm-') as td:
  vm=pathlib.Path(td);app=vm/'vet-agent';app.mkdir();bin=vm/'bin';bin.mkdir()
  before=b'SYNTHETIC_MARKER=old\nVET_MODE=production\n';(app/'.env').write_bytes(before)
  (vm/'remote-settings.sh').write_text(script)
  # A delayed read-back that will report production; intended development must be refused and restored.
  (bin/'docker').write_text('#!/usr/bin/env bash\ntouch /work/readback-started\nwhile [ ! -f /work/release ]; do sleep 0.05; done\nprintf \'    "VET_MODE": "development"\\n\'\n');(bin/'docker').chmod(0o755)
  (bin/'mv').write_text('#!/usr/bin/env bash\ncase "$1" in .env.candidate.*) exit 66;; esac\nexec /bin/mv "$@"\n');(bin/'mv').chmod(0o755)
  name='vet-r10-settings-install-'+uuid.uuid4().hex[:10]
  command=['docker','run','-d','--name',name,'--user',f'{os.getuid()}:{os.getgid()}','-v',str(vm)+':/work','-w','/work','-e','PATH=/work/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin','--entrypoint','bash','node:24-slim','-c','bash /work/remote-settings.sh "$@" & target=$!; printf "%s" "$target" > /work/remote.pid; wait "$target"','controller',encoded('Synthetic Clinic'),encoded('openrouter'),encoded('synthetic/model'),encoded('development'),'owner/repo','sha-test',encoded('openrouter/synthetic-model,openai/synthetic-failover')]
  try:
   subprocess.run(command,check=True,stdout=subprocess.DEVNULL)
   deadline=time.monotonic()+10
   while not (vm/'readback-started').exists() and time.monotonic()<deadline:time.sleep(.05)
   assert (vm/'readback-started').exists(),'must reach verification after installing candidate'
   assert (app/'.env').read_bytes()==before,'old file must remain installed until verification'
   candidates=list(app.glob('.env.candidate.*'));assert len(candidates)==1
   sameFilesystem=candidates[0].stat().st_dev==(app/'.env').stat().st_dev
   if signal:
    subprocess.run(['docker','exec',name,'bash','-c',f'kill -{signal} "$(cat /work/remote.pid)"'],check=True,stdout=subprocess.DEVNULL)
   (vm/'release').touch()
   result=subprocess.run(['docker','wait',name],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=10)
   assert result.returncode==0
   row=dict(trigger='install-mv-command-failure',remoteExit=int(result.stdout.strip()),envExists=(app/'.env').exists(),restored=(app/'.env').exists() and (app/'.env').read_bytes()==before,backupFiles=len(list(app.glob('.env.previous.*'))),candidateFiles=len(list(app.glob('.env.candidate.*'))),sameFilesystem=sameFilesystem)
   rows.append(row)
  finally:subprocess.run(['docker','rm','-f','-v',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
print(json.dumps(rows,indent=2))
assert all(r['restored'] and r['candidateFiles']==0 and r['sameFilesystem'] for r in rows),'failed/interrupted settings must keep the old file and remove the candidate'
