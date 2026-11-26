#!/usr/bin/env bash
# Initial installation on the user's Alibaba Cloud Linux server.
# Does not change DNS, create login credentials, or enable account use over HTTP.
set -euo pipefail
umask 027
test "$(id -u)" = 0 || { echo 'Run with sudo bash'; exit 1; }
ARCHIVE=/home/admin/neaweb_accounts_deploy.zip
RELEASE=/www/neaweb-releases/45249b4
APP=/www/wwwroot/neaweb
NODE=/opt/neaweb-node/bin/node
echo '=== Checking deployment package ==='
echo 'd3113b68f1867a9c5cbaa26cc610182a827cbd7e678bb91936a0f8ee0fb55c04  /home/admin/neaweb_accounts_deploy.zip' | sha256sum -c -
test ! -e "$APP" && test ! -L "$APP" || { echo 'Existing website found; refusing to overwrite'; exit 1; }
test ! -e /etc/systemd/system/neaweb.service || { echo 'Existing service found; refusing to overwrite'; exit 1; }
test ! -e /etc/nginx/conf.d/neaweb-preview.conf || { echo 'Existing nginx config found'; exit 1; }
test "$(uname -m)" = x86_64

echo '=== Installing runtime from official Node.js distribution ==='
dnf --disableexcludes=all install -y nginx
dnf install -y unzip curl xz
if [ ! -x "$NODE" ]; then
  install -d /opt/neaweb-download
  cd /opt/neaweb-download
  curl --fail --location --retry 2 --connect-timeout 15 --max-time 120 -o SHASUMS256.txt https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
  NODE_TARBALL=$(awk '$2 ~ /^node-v24\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz$/ {print $2}' SHASUMS256.txt)
  test -n "$NODE_TARBALL" && test "$(printf '%s\n' "$NODE_TARBALL" | wc -l)" = 1
  curl --fail --location --retry 2 --connect-timeout 15 --max-time 300 -o "$NODE_TARBALL" "https://nodejs.org/dist/latest-v24.x/$NODE_TARBALL"
  awk -v name="$NODE_TARBALL" '$2 == name' SHASUMS256.txt | sha256sum -c -
  install -d /opt/neaweb-node
  tar -xJf "$NODE_TARBALL" --strip-components=1 -C /opt/neaweb-node
  chmod -R a+rX /opt/neaweb-node
fi
"$NODE" --version
"$NODE" -e "if(process.versions.node.split('.')[0]!=='24')process.exit(1)"

echo '=== Extracting release and running application tests ==='
test ! -e "$RELEASE" || { echo 'Existing release found; inspect before retrying'; exit 1; }
install -d "$RELEASE" /www/wwwroot
unzip -q "$ARCHIVE" -d "$RELEASE"
cd "$RELEASE/neaweb"
"$NODE" --test test/*.test.mjs
getent passwd neaweb >/dev/null || useradd --system --user-group --home-dir /www/neaweb-data --shell /sbin/nologin neaweb
install -d -m 700 -o neaweb -g neaweb /www/neaweb-data
chmod -R a+rX "$RELEASE"
ln -s "$RELEASE/neaweb" "$APP"
cat > "$APP/.env" <<'ENV'
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
PUBLIC_ORIGIN=https://njunea.cn
DATA_DIR=/www/neaweb-data
TRUST_PROXY=true
ALLOW_REGISTRATION=true
ENV
chmod 600 "$APP/.env"
sed -e 's/User=www/User=neaweb/' -e 's/Group=www/Group=neaweb/' -e 's|/usr/local/bin/node|/opt/neaweb-node/bin/node|' deploy/neaweb.service > /etc/systemd/system/neaweb.service
chmod 644 /etc/systemd/system/neaweb.service
systemctl daemon-reload
systemctl enable --now neaweb
for attempt in 1 2 3 4 5; do
  if curl -fsS -H 'Host: njunea.cn' http://127.0.0.1:3000/health; then break; fi
  sleep 1
done
curl -fsS -H 'Host: njunea.cn' http://127.0.0.1:3000/health

echo '=== Enabling read-only HTTP preview; accounts wait for HTTPS ==='
install -d /etc/nginx/conf.d /var/www/neaweb-acme/.well-known/acme-challenge
cat > /etc/nginx/conf.d/neaweb-preview.conf <<'NGINX'
server {
    listen 80;
    server_name njunea.cn www.njunea.cn 47.116.51.207;
    client_max_body_size 8m;
    location ^~ /.well-known/acme-challenge/ { root /var/www/neaweb-acme; }
    location ^~ /api/ { default_type text/plain; return 503 "Account features await HTTPS activation.\n"; }
    location ~ ^/(login|account|admin|reset|reset-password)\.html$ { default_type text/plain; return 503 "Account features await HTTPS activation.\n"; }
    location / {
        limit_except GET HEAD { deny all; }
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host njunea.cn;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
    }
}
NGINX
nginx -t
systemctl enable --now nginx
systemctl reload nginx
echo '=== Verification ==='
systemctl is-active neaweb nginx
curl -fsS -H 'Host: njunea.cn' http://127.0.0.1/health
curl -s -o /dev/null -w 'Homepage HTTP %{http_code}\n' -H 'Host: njunea.cn' http://127.0.0.1/
curl -s -o /dev/null -w 'Login blocked pending HTTPS: HTTP %{http_code}\n' -H 'Host: njunea.cn' http://127.0.0.1/login.html
ss -lntp
python3 -c 'import socket; print("Current njunea.cn IPv4:", sorted(set(x[4][0] for x in socket.getaddrinfo("njunea.cn", 80, socket.AF_INET))))'
echo 'DEPLOYMENT_STAGED_OK -- DNS unchanged; HTTPS and first administrator activation pending.'
