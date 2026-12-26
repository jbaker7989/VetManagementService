from deploy_probe_helpers import fixture
import json
rows=[]
with fixture() as (app,settings,resolved):
 before=b'SYNTHETIC_MARKER=must-be-kept\nVET_MODE=production\n'
 (app/'.env').write_bytes(before)
 # Fail only normalization; the verifier's sed -n remains real, as does Docker Compose.
 sed=app.parent.parent/'bin'/'sed'
 sed.write_text('#!/usr/bin/env bash\nif [ "$1" = -e ]; then exit 74; fi\nexec /usr/bin/sed "$@"\n');sed.chmod(0o755)
 p=settings('production');after=(app/'.env').read_bytes()
 row=dict(normalizationExitInjected=74,settingsExit=p.returncode,oldFileUnchanged=after==before,unmanagedMarkerPreserved=b'SYNTHETIC_MARKER=must-be-kept' in after,finalMode=resolved(),candidateFiles=len(list(app.glob('.env.candidate.*'))));rows.append(row)
print(json.dumps(rows,indent=2))
assert p.returncode!=0 and after==before,'a source read/normalization failure must not replace the configuration with a partial candidate'
