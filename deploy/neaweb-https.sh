#!/usr/bin/env bash
# Activate HTTPS after certbot certonly has issued both domain names.
set -euo pipefail
umask 027
test "$(id -u)" = 0
CERT=/etc/letsencrypt/live/njunea.cn
test -s "$CERT/fullchain.pem" && test -s "$CERT/privkey.pem"
openssl x509 -in "$CERT/fullchain.pem" -noout -checkend 86400
CONF=/etc/nginx/conf.d/neaweb-preview.conf
test -f "$CONF"
test ! -e /etc/nginx/neaweb-before-https.conf
cp -p "$CONF" /etc/nginx/neaweb-before-https.conf
cat > "$CONF" <<'NGINX'
server {
    listen 80;
    server_name njunea.cn www.njunea.cn 47.116.51.207;
    location ^~ /.well-known/acme-challenge/ { root /var/www/neaweb-acme; }
    location / { return 308 https://njunea.cn$request_uri; }
}
server {
    listen 443 ssl;
    server_name www.njunea.cn;
    ssl_certificate /etc/letsencrypt/live/njunea.cn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/njunea.cn/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    return 308 https://njunea.cn$request_uri;
}
server {
    listen 443 ssl;
    server_name njunea.cn;
    ssl_certificate /etc/letsencrypt/live/njunea.cn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/njunea.cn/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:NEASSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;
    client_max_body_size 8m;
    location / {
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
chmod 644 "$CONF"
if ! nginx -t; then
  cp -p /etc/nginx/neaweb-before-https.conf "$CONF"
  echo 'New config rejected; restored previous HTTP preview configuration.'
  exit 1
fi
systemctl reload nginx

# Use an independent timer so renewal does not rely on an active browser session.
install -d -m 755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/neaweb-nginx <<'HOOK'
#!/bin/sh
/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/neaweb-nginx
cat > /etc/systemd/system/neaweb-cert-renew.service <<'SERVICE'
[Unit]
Description=Renew NEA website TLS certificate
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/certbot renew --cert-name njunea.cn --quiet
SERVICE
cat > /etc/systemd/system/neaweb-cert-renew.timer <<'TIMER'
[Unit]
Description=Check NEA certificate renewal twice daily
[Timer]
OnCalendar=*-*-* 03,15:00:00
RandomizedDelaySec=1800
Persistent=true
[Install]
WantedBy=timers.target
TIMER
chmod 644 /etc/systemd/system/neaweb-cert-renew.service /etc/systemd/system/neaweb-cert-renew.timer
systemctl daemon-reload
systemctl enable --now neaweb-cert-renew.timer
echo '=== TLS certificate ==='
openssl x509 -in "$CERT/fullchain.pem" -noout -issuer -dates -ext subjectAltName
echo '=== Domain routing and HTTPS verification ==='
python3 - <<'PY'
import socket, subprocess, urllib.request
for host in ['njunea.cn','www.njunea.cn']:
    ips=sorted(set(row[4][0] for row in socket.getaddrinfo(host,443,socket.AF_INET)))
    print(host,ips)
    assert ips==['47.116.51.207'], 'DNS still mixed'
for url in ['http://njunea.cn/','http://www.njunea.cn/','https://www.njunea.cn/','https://njunea.cn/']:
    # The server's Python 3.6 urllib does not follow HTTP 308 redirects.
    # curl validates certificates and follows the canonical HTTPS redirect.
    result=subprocess.check_output([
        'curl','--fail','--silent','--show-error','--location','--max-time','20',
        '--proto','=http,https','--proto-redir','=https',
        '--write-out','\n%{http_code}\n%{url_effective}',url
    ],universal_newlines=True)
    body,status,final_url=result.rsplit('\n',2)
    assert status=='200' and final_url=='https://njunea.cn/', (url,status,final_url)
    assert '苏ICP备2026074433号-2' in body
    print(url,'=>',status,final_url)
for path in ['/health','/login.html','/people.html','/profile.html?id=4','/api/me']:
    with urllib.request.urlopen('https://njunea.cn'+path,timeout=20) as r:
        assert r.status==200
        print(path,r.status)
PY
systemctl is-active neaweb nginx neaweb-cert-renew.timer
echo 'HTTPS_ACTIVE_OK'
