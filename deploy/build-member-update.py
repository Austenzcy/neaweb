"""Build an account/photo update for the existing Aliyun release.

Usage: python3 deploy/build-member-update.py private-plan.json BASE_COMMIT OUTPUT
The private account plan is an input, not a public repository asset.
"""
import base64
import hashlib
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parents[1]
plan = json.loads(pathlib.Path(sys.argv[1]).read_text())
base = sys.argv[2]
output = pathlib.Path(sys.argv[3])
names = ['assets/account.js', 'assets/portal-i18n.js', 'server/app.mjs',
         'server/render.mjs', 'server/security.mjs', 'server/seed.json',
         'scripts/member-update.mjs', 'test/app.test.mjs']
for p in plan['photos']:
    names.extend([p['photo'], p['photo'].replace('-profile.', '-home.')])
changes = []
for name in names:
    previous = subprocess.run(['git', 'show', base + ':' + name], cwd=root,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    expected = hashlib.sha256(previous.stdout).hexdigest() if previous.returncode == 0 else None
    changes.append([name, expected, base64.b64encode((root / name).read_bytes()).decode()])

script = r'''#!/usr/bin/env python3
import base64, hashlib, http.cookiejar, json, os, pathlib, shutil, subprocess, time, urllib.request
assert os.geteuid() == 0, 'Run with sudo'
os.umask(0o027)
live = pathlib.Path('/www/wwwroot/neaweb')
assert live.is_symlink(), 'Expected release symlink'
previous = live.resolve()
node = '/opt/neaweb-node/bin/node'
changes, plan = json.loads(PAYLOAD)
for name, expected, encoded in changes:
    source = previous / name
    assert (not source.exists()) if expected is None else hashlib.sha256(source.read_bytes()).hexdigest() == expected, 'Unexpected source: ' + name
stamp = time.strftime('%Y%m%d-%H%M%S')
release = pathlib.Path('/www/neaweb-releases/members-' + stamp + '/neaweb')
shutil.copytree(previous, release, symlinks=True)
release.parent.chmod(0o755)
for name, expected, encoded in changes:
    target = release / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(base64.b64decode(encoded))
    target.chmod(0o644)
subprocess.check_call([node, '--test', 'test/app.test.mjs'], cwd=release, env=dict(os.environ, NODE_ENV='test'))
subprocess.check_call(['runuser', '-u', 'neaweb', '--', node, '--check', str(release / 'server/index.mjs')])
env = dict(os.environ)
for line in (previous / '.env').read_text().splitlines():
    if line.strip() and not line.lstrip().startswith('#'):
        key, value = line.split('=', 1)
        env[key.strip()] = value.strip().strip('"\'')
backup = pathlib.Path('/www/neaweb-before-members-' + stamp)
backup.mkdir(mode=0o700)
env['BACKUP_DIR'] = str(backup)
data = pathlib.Path(env['DATA_DIR'])
plan_path = release / '.member-update-plan.json'
plan_path.write_text(json.dumps(plan)); plan_path.chmod(0o600)
snapshot = None
subprocess.check_call(['systemctl', 'stop', 'neaweb'])
try:
    subprocess.check_call([node, str(previous / 'scripts/backup.mjs')], cwd=previous, env=env)
    snapshots = list(backup.glob('*/neaweb.sqlite'))
    assert len(snapshots) == 1, 'Expected one complete backup'
    snapshot = snapshots[0]
    subprocess.check_call([node, str(release / 'scripts/member-update.mjs'), str(plan_path)], cwd=release, env=env)
    subprocess.check_call(['chown', '-R', 'neaweb:neaweb', str(data)])
    plan_path.unlink()
    next_link = pathlib.Path(str(live) + '.next')
    assert not next_link.exists()
    next_link.symlink_to(release); os.replace(next_link, live)
    subprocess.check_call(['systemctl', 'start', 'neaweb'])
    healthy = False
    for attempt in range(15):
        try:
            with urllib.request.urlopen('https://njunea.cn/health', timeout=5) as response:
                assert json.loads(response.read())['status'] == 'ok'
            healthy = True; break
        except Exception: time.sleep(1)
    assert healthy, 'Health check failed'
    # Verify newly created accounts, language controls and required photo in production.
    # Passwords, cookies and CSRF values are never printed.
    for admin in plan['admins']:
        jar = http.cookiejar.CookieJar()
        client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        req = urllib.request.Request('https://njunea.cn/api/login', data=json.dumps({'username':admin['username'],'password':'123456'}).encode(), headers={'Content-Type':'application/json','Origin':'https://njunea.cn'})
        with client.open(req, timeout=10) as response: logged = json.loads(response.read())
        assert logged['user']['role'] == 'admin' and logged['user']['profileId'] == admin['profileId']
        with client.open('https://njunea.cn/account.html?lang=zh', timeout=10) as response: page = response.read().decode()
        assert '20261126c' in page and 'language-toggle' in page
        assert '在网站公开展示我的名片与简历' not in page and '红色星号为必填项。' not in page
        assert '<span>个人照片</span><span class="required"' in page
        req = urllib.request.Request('https://njunea.cn/api/logout', data=b'{}', headers={'Content-Type':'application/json','Origin':'https://njunea.cn','X-CSRF-Token':logged['csrf']})
        client.open(req, timeout=10).close()
    with urllib.request.urlopen('https://njunea.cn/api/profiles', timeout=10) as response: public = json.loads(response.read())['profiles']
    for photo in plan['photos']:
        visible = next((p for p in public if p['id'] == photo['id']), None)
        if visible and visible['photo']:
            for path in [visible['photo'], visible['photo'].replace('-profile.', '-home.')]:
                with urllib.request.urlopen('https://njunea.cn/' + path.lstrip('/'), timeout=10) as response:
                    assert response.headers['Content-Type'].startswith('image/')
    print('MEMBER_UPDATE_OK')
except Exception:
    subprocess.check_call(['systemctl', 'stop', 'neaweb'])
    if snapshot:
        for suffix in ['', '-wal', '-shm']:
            path = data / ('neaweb.sqlite' + suffix)
            if path.exists(): path.unlink()
        shutil.copy2(snapshot, data / 'neaweb.sqlite')
        subprocess.check_call(['chown', '-R', 'neaweb:neaweb', str(data)])
    rollback = pathlib.Path(str(live) + '.rollback')
    rollback.symlink_to(previous); os.replace(rollback, live)
    subprocess.check_call(['systemctl', 'start', 'neaweb'])
    print('ROLLED_BACK_TO_PREVIOUS_RELEASE')
    raise
finally:
    if plan_path.exists(): plan_path.unlink()
print('Release:', release)
print('Backup:', snapshot.parent)
subprocess.check_call(['systemctl', 'is-active', 'neaweb', 'nginx', 'neaweb-cert-renew.timer'])
'''.replace('PAYLOAD', repr(json.dumps([changes, plan])))
output.write_text(script)
print(output)
print('SHA256:', hashlib.sha256(output.read_bytes()).hexdigest())
