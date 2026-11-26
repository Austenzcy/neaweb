"""Build a self-contained update for upload through Aliyun Workbench.

Run before committing changed application files, or pass the previous source
commit as the first argument. The generated file contains source code only.
"""
import base64
import hashlib
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parents[1]
base = sys.argv[1] if len(sys.argv) > 1 else 'HEAD'
output = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else '/tmp/neaweb-profile-update.py')
names = ['assets/account.css', 'assets/account.js', 'assets/site.js', 'assets/portal-i18n.js',
         'server/app.mjs', 'server/db.mjs', 'server/render.mjs', 'server/security.mjs', 'test/app.test.mjs']
changes = []
for name in names:
    previous = subprocess.run(['git', 'show', base + ':' + name], cwd=str(root), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    expected = hashlib.sha256(previous.stdout).hexdigest() if previous.returncode == 0 else None
    changes.append([name, expected, base64.b64encode((root / name).read_bytes()).decode('ascii')])

script = r'''#!/usr/bin/env python3
import base64, hashlib, json, os, pathlib, shutil, subprocess, time, urllib.request
assert os.geteuid() == 0, 'Run with sudo'
os.umask(0o027)
live = pathlib.Path('/www/wwwroot/neaweb')
assert live.is_symlink(), 'Expected the existing release symlink'
previous = live.resolve()
node = '/opt/neaweb-node/bin/node'
changes = json.loads(PAYLOAD)
for name, expected, encoded in changes:
    source = previous / name
    if expected is None:
        assert not source.exists(), 'Unexpected existing file: ' + name
    else:
        assert hashlib.sha256(source.read_bytes()).hexdigest() == expected, 'Source changed: ' + name
stamp = time.strftime('%Y%m%d-%H%M%S')
release = pathlib.Path('/www/neaweb-releases/profile-' + stamp + '/neaweb')
shutil.copytree(str(previous), str(release), symlinks=True)
# Parent directories created under umask 027 otherwise block the service user.
release.parent.chmod(0o755)
for name, expected, encoded in changes:
    destination = release / name
    destination.write_bytes(base64.b64decode(encoded))
    destination.chmod(0o644)
check_env = dict(os.environ, NODE_ENV='test')
subprocess.check_call([node, '--test', 'test/app.test.mjs'], cwd=str(release), env=check_env)
for name in ['assets/account.js', 'assets/site.js', 'assets/portal-i18n.js']:
    subprocess.check_call([node, '--check', str(release / name)])
subprocess.check_call(['runuser', '-u', 'neaweb', '--', node, '--check', str(release / 'server/index.mjs')])
env = dict(os.environ)
for line in (previous / '.env').read_text().splitlines():
    if line.strip() and not line.lstrip().startswith('#'):
        key, value = line.split('=', 1)
        env[key.strip()] = value.strip().strip('"\'')
backup = pathlib.Path('/www/neaweb-before-profile-' + stamp)
backup.mkdir(mode=0o700)
env['BACKUP_DIR'] = str(backup)
subprocess.check_call(['systemctl', 'stop', 'neaweb'])
try:
    # The app is stopped during the database/files snapshot to avoid upload races.
    subprocess.check_call([node, str(previous / 'scripts/backup.mjs')], cwd=str(previous), env=env)
    next_link = pathlib.Path(str(live) + '.next')
    assert not next_link.exists()
    next_link.symlink_to(release)
    os.replace(str(next_link), str(live))
    subprocess.check_call(['systemctl', 'start', 'neaweb'])
    healthy = False
    for attempt in range(15):
        try:
            with urllib.request.urlopen('https://njunea.cn/health', timeout=5) as response:
                assert response.status == 200
                assert json.loads(response.read().decode())['status'] == 'ok'
            healthy = True
            break
        except Exception:
            time.sleep(1)
    assert healthy, 'Health check failed'
    with urllib.request.urlopen('https://njunea.cn/login.html', timeout=10) as response:
        login = response.read().decode()
        assert 'auth-intro' not in login and 'portal-i18n.js?v=20261126b' in login
except Exception:
    rollback = pathlib.Path(str(live) + '.rollback')
    rollback.symlink_to(previous)
    os.replace(str(rollback), str(live))
    subprocess.check_call(['systemctl', 'restart', 'neaweb'])
    raise
print('PROFILE_UPDATE_OK')
print('Release:', release)
print('Previous release:', previous)
print('Database and uploads backup:', backup)
subprocess.check_call(['systemctl', 'is-active', 'neaweb', 'nginx', 'neaweb-cert-renew.timer'])
'''.replace('PAYLOAD', repr(json.dumps(changes)))
output.write_text(script)
print(str(output))
print('SHA256:', hashlib.sha256(output.read_bytes()).hexdigest())
