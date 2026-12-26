import subprocess,pathlib,json,time
out=pathlib.Path(__file__).resolve().parent;results=[]
for name in ['probe-deploy-readback','probe-compose-interpolation','probe-deploy-key-retention','probe-deploy-read-error','probe-deploy-interruption','probe-deploy-install-failure']:
 start=time.time()
 with open(out/(name+'.log'),'w') as f:p=subprocess.run(['python3',str(out/(name+'.py'))],stdout=f,stderr=subprocess.STDOUT)
 results.append(dict(name=name,exit=p.returncode,seconds=round(time.time()-start,2)))
 (out/'deploy-probes.json').write_text(json.dumps(results,indent=2))
 print(name,p.returncode,flush=True)
