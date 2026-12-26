import pathlib, subprocess, tempfile, shutil, json, os
root=pathlib.Path.cwd();out=root/'specs/round-11-validation';results=[]
with tempfile.TemporaryDirectory(prefix='vet-r11-mutations-') as directory:
 copy=pathlib.Path(directory)
 for name in subprocess.check_output(['git','ls-files','-z']).decode().split('\0'):
  if not name or name.startswith('agent-home/memory/') or name.startswith('specs/round-11-validation/'):continue
  src=root/name
  if not src.is_file():continue
  dest=copy/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src,dest)
 (copy/'node_modules').symlink_to(root/'node_modules',target_is_directory=True)
 cases=[
 ('214','lib/agents/providerPool.js','    const { evalSuite } = registry.get(agentId);','    return { list: models, reason: null };\n    const { evalSuite } = registry.get(agentId);','test/ha10-provider-pool-unit.test.js','K2: an unevaluated model'),
 ('185','lib/agents/jobs.js','status: "deferred", attempts: Math.max(0, job.attempts - 1)','status: "queued", attempts: job.attempts','test/ha09-provider-outage-unit.test.js','deferring gives the attempt back'),
 ('208','agent-home/mcp/server.js','if (identity.clinicId) return;','return;' ,'test/mcp-direct-writes-removed.test.js','integration AC1'),
 ('88','lib/intake.js','if (now.some((change) => !seen.has(sameChange(change)))) return { rejected: CHANGED_SINCE_PREVIEW };','if (false) return { rejected: CHANGED_SINCE_PREVIEW };','test/bulk-upload-diff-unit.test.js','confirm re-plans;'),
 ('74','lib/rxAgent.js','if (isDeceased(patient)) return','if (false) return','test/rx-deceased-unit.test.js','Rx agent refuses an inactive patient')]
 env={k:v for k,v in os.environ.items() if not k.startswith(('OPENAI_','OPENROUTER_'))}
 for issue,file,old,new,test,pattern in cases:
  path=copy/file;original=path.read_text()
  if old not in original:
   results.append(dict(issue=issue,error='mutation hunk not found'));continue
  cmd=['node','--test','--test-name-pattern='+pattern,test]
  for state in ['red','restored']:
   path.write_text(original.replace(old,new,1) if state=='red' else original)
   with open(out/('mutation-'+issue+'-'+state+'.log'),'w') as f:p=subprocess.run(cmd,cwd=copy,env=env,stdout=f,stderr=subprocess.STDOUT)
   results.append(dict(issue=issue,state=state,exit=p.returncode,command=cmd))
 (out/'mutations.json').write_text(json.dumps(results,indent=2))
