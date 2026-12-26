import pathlib, subprocess, tempfile, shutil, json, os

root = pathlib.Path.cwd()
out = pathlib.Path(__file__).resolve().parent
focus = os.environ.get('MUTATION_CASE')
results = json.loads((out / 'mutations.json').read_text()) if focus else []
if focus:
    results = [r for r in results if r['name'] != focus]
with tempfile.TemporaryDirectory(prefix='vet-r11-fix-mutations-') as directory:
    copy = pathlib.Path(directory)
    for name in subprocess.check_output(['git', 'ls-files', '-z']).decode().split('\0'):
        if not name or name.startswith(('agent-home/memory/', 'specs/round-11-validation/')):
            continue
        src = root / name
        if src.is_file():
            dest = copy / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
    (copy / 'node_modules').symlink_to(root / 'node_modules', target_is_directory=True)
    cases = [
        ('214-N1', '.github/workflows/deploy.yml', 'baseline', 'test/workflows.test.js', '#214 N1 deploy'),
        ('214-N3', 'lib/agents/failoverSession.js', 'no-model', 'test/ha10-provider-pool-unit.test.js', '#214 N3 production'),
        ('185-N2-unit', 'public/rx.js', 'baseline', 'test/ha09-provider-outage-unit.test.js', 'Ask Rx page shows the outage message'),
        ('185-N2-browser', 'public/rx.js', 'baseline', 'test/browser/rx-outage.browser.test.js', '#185 browser'),
        ('185-N4', 'test/ha09-provider-outage-integration.test.js', 'baseline', 'test/ha09-provider-outage-integration.test.js', 'AC3.*#214 provider pool'),
        ('185-N5', 'test/ha09-provider-outage-integration.test.js', 'baseline', 'test/ha09-provider-outage-integration.test.js', 'GET /api/agents/status reports'),
        ('208-N6', 'test/mcp-bulk-sensitive-updates.test.js', 'baseline', 'test/mcp-bulk-sensitive-updates.test.js', ''),
    ]
    env = {k: v for k, v in os.environ.items() if not k.startswith(('OPENAI_', 'OPENROUTER_'))}
    env['QA_CHROME'] = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    for name, file, mutation, test, pattern in cases:
        if focus and name != focus:
            continue
        path = copy / file
        original = path.read_text()
        if mutation == 'baseline':
            changed = subprocess.check_output(['git', 'show', 'b6667e9:' + file], text=True)
        else:
            changed = original.replace('if (!pool.models.length && pool.mode !== "production") {', 'if (!pool.models.length) return session;\n  if (false) {', 1)
            assert changed != original
        cmd = ['node', '--test', '--test-concurrency=2']
        if pattern:
            cmd += ['--test-name-pattern=' + pattern]
        cmd += [test]
        for state in ['red', 'restored']:
            path.write_text(changed if state == 'red' else original)
            with open(out / ('mutation-' + name + '-' + state + '.log'), 'w') as f:
                p = subprocess.run(cmd, cwd=copy, env=env, stdout=f, stderr=subprocess.STDOUT)
            results.append(dict(name=name, state=state, exit=p.returncode, command=cmd))
            (out / 'mutations.json').write_text(json.dumps(results, indent=2))
            print(name, state, p.returncode, flush=True)
