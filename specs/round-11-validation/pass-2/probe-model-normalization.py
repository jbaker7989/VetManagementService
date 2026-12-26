from deploy_probe_helpers import fixture
import subprocess, os, json

forms = [
    ('bom', '\ufeffVET_AGENT_MODELS=old/a\n'),
    ('bom-export', '\ufeffexport VET_AGENT_MODELS=old/a\n'),
    ('spaces', '  export VET_AGENT_MODELS = old/a\n'),
    ('colon', 'VET_AGENT_MODELS: old/a\n'),
    ('crlf', 'VET_AGENT_MODELS=old/a\r\n'),
    ('bom-crlf', '\ufeffexport VET_AGENT_MODELS = old/a\r\n'),
]
rows = []
with fixture() as (app, settings, resolved):
    for name, old in forms:
        for models in ['', 'openai/synthetic', 'openrouter/vendor/model:free,openai/o4@2026+x']:
            before = old + 'VET_AGENT_MODELS=old/b\nOTHER=preserved\nexport RETAINED="synthetic value"\nVET_MODE=development\n'
            (app / '.env').write_bytes(before.encode())
            result = settings('production', models=models)
            assert result.returncode == 0, (name, result.returncode)
            clean = {'PATH': os.environ['PATH'], 'HOME': os.environ['HOME'], 'IMAGE_REPO': 'owner/repo', 'IMAGE_TAG': 'sha-1a2b3c4'}
            parsed = subprocess.run(['docker', 'compose', '--env-file', '.env', '-f', 'docker-compose.deploy.yml', 'config', '--format', 'json', 'app'], cwd=app, env=clean, capture_output=True, text=True)
            assert parsed.returncode == 0
            environment = json.loads(parsed.stdout)['services']['app']['environment']
            after = (app / '.env').read_bytes()
            expected = models if models else None
            actual = environment.get('VET_AGENT_MODELS')
            managed = [line for line in after.decode().splitlines() if line.startswith('VET_AGENT_MODELS=')]
            row = dict(form=name, listSet=bool(models), exit=result.returncode,
                       modelListMatches=actual == expected,
                       mode=environment['VET_MODE'],
                       retained=environment.get('OTHER') == 'preserved' and environment.get('RETAINED') == 'synthetic value',
                       singleAssignment=len(managed) == (1 if models else 0),
                       normalized=b'\xef\xbb\xbf' not in after and b'\r' not in after,
                       noCandidate=not list(app.glob('.env.candidate.*')))
            rows.append(row)
            assert all(row[k] for k in ['modelListMatches', 'retained', 'singleAssignment', 'normalized', 'noCandidate']) and row['mode'] == 'production', row
print(json.dumps(rows, indent=2))
