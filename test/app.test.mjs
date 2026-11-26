import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.mjs';
import { hashPassword, digest } from '../server/security.mjs';
import { applyMemberUpdate } from '../scripts/member-update.mjs';

const password = 'Nju-test-only-strong-passphrase!';
const hash = await hashPassword(password);
const origin = 'http://127.0.0.1:3000';
function setup(t, overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'neaweb-test-'));
  const app = createApp({dataDir,origin,...overrides});
  t.after(() => { app.close(); rmSync(dataDir,{recursive:true,force:true}); });
  return app;
}
function addUser(app, username, role = 'member', profileId = 4) {
  return Number(app.db.prepare('INSERT INTO users(username,display_name,password_hash,role,profile_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(username,username,hash,role,profileId,Date.now()).lastInsertRowid);
}
function client(app, ip = '127.0.0.1') {
  let cookie = '', csrf;
  return {
    get cookie() { return cookie; },
    get csrf() { return csrf; },
    async request(path, method = 'GET', body, extra = {}) {
      const response = await app.handle(new Request(app.origin + path,{method,headers:{
        ...(cookie ? {cookie} : {}),
        ...(body !== undefined ? {'content-type':'application/json',origin:app.origin} : {}),
        ...(csrf ? {'x-csrf-token':csrf} : {}),...extra
      },...(body !== undefined ? {body:JSON.stringify(body)} : {})}),{ip});
      const setCookie = response.headers.get('set-cookie'); if (setCookie) cookie = setCookie.split(';')[0];
      const text = await response.text();
      const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null;
      if (data?.csrf) csrf = data.csrf;
      return {status:response.status,headers:response.headers,text,data};
    },
    async login(username) {
      const result = await this.request('/api/login','POST',{username,password});
      assert.equal(result.status,200,result.text); return result;
    }
  };
}

test('seed imports exactly once; runtime home, directory and CV use the same escaped data', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM profiles').get().n,48);
  const initial=(await c.request('/api/my-profile')).data.profile;
  const result=await c.request('/api/profiles/4','PATCH',{version:initial.version,name:'测试成员 <img src=x onerror=alert(1)>',interests:'劳动经济学·更新',bio:'新的研究简历'});
  assert.equal(result.status,200,result.text);
  const guest=client(app);
  for(const path of ['/','/people.html','/profile.html?id=4']) {
    const page=await guest.request(path);
    assert.equal(page.status,200); assert.ok(page.text.includes('劳动经济学·更新'));
    assert.ok(page.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!page.text.includes('<!-- NEA_'));
  }
  const home=(await guest.request('/')).text;
  assert.equal((home.match(/class="roster-card"/g)||[]).length,48);
  assert.equal((home.match(/class="roster-sheet"/g)||[]).length,5);
});

test('guest and registered visitor cannot write profiles or access admin APIs', async t => {
  const app=setup(t); const guest=client(app);
  assert.equal((await guest.request('/api/profiles/4','PATCH',{version:1,bio:'attack'})).status,401);
  assert.equal((await guest.request('/api/admin/users')).status,401);
  addUser(app,'visitor','visitor',null); const c=client(app); await c.login('visitor');
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'attack'})).status,403);
  assert.equal((await c.request('/api/admin/users')).status,403);
  assert.equal((await c.request('/admin.html')).status,403);
  assert.equal((await c.request('/api/my-profile')).data.profile,null);
});

test('member writes only own profile; cannot change title, role, binding or kind', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal((await c.request('/api/profiles/5','PATCH',{version:1,bio:'attack'})).status,403);
  for(const field of ['role','profileId','title','kind']) {
    assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,[field]:'admin'})).status,400);
  }
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'My CV'})).status,200);
});

test('public registration always creates visitor and rejects role injection', async t => {
  const app=setup(t); const c=client(app);
  assert.equal((await c.request('/api/register','POST',{username:'evil',displayName:'Evil',password,role:'admin'})).status,400);
  const result=await c.request('/api/register','POST',{username:'NEW_VISITOR',displayName:'新访客',password});
  assert.equal(result.status,200,result.text); assert.equal(result.data.user.role,'visitor'); assert.equal(result.data.user.profileId,null);
  assert.equal(result.data.user.username,'new_visitor');
  const row=app.db.prepare('SELECT password_hash FROM users WHERE username=?').get('new_visitor');
  assert.ok(row.password_hash.startsWith('scrypt$')); assert.ok(!row.password_hash.includes(password));
  assert.equal((await c.request('/api/admin/users')).status,403);
});

test('private profiles disappear from HTML/API and attachments enforce ownership', async t => {
  const app=setup(t); addUser(app,'member'); addUser(app,'other','member',5);
  const c=client(app); await c.login('member'); const other=client(app); await other.login('other');
  const pdf=Buffer.from('%PDF-1.4\nTest resume\n%%EOF').toString('base64');
  const upload=await c.request('/api/profiles/4/upload','POST',{kind:'resume',data:pdf,version:1});
  assert.equal(upload.status,200,upload.text); const url=upload.data.profile.resume;
  const privateResult=await c.request('/api/profiles/4','PATCH',{version:2,published:false}); assert.equal(privateResult.status,200);
  const guest=client(app);
  assert.equal((await guest.request('/profile.html?id=4')).status,404);
  assert.equal((await guest.request('/assets/member-04-profile.webp')).status,404);
  assert.equal((await guest.request('/assets/member-04-home.webp')).status,404);
  assert.equal((await c.request('/assets/member-04-profile.webp')).status,200);
  assert.equal((await guest.request(url)).status,404); assert.equal((await other.request(url)).status,404);
  assert.equal((await c.request(url)).status,200);
  assert.ok(!(await guest.request('/api/profiles')).data.profiles.some(p=>p.id===4));
  assert.ok(!(await guest.request('/people.html')).text.includes('data-profile="张宸奕"'));
  assert.ok(!(await guest.request('/')).text.includes('data-person="张宸奕"'));
  const publish=await c.request('/api/profiles/4','PATCH',{version:3,published:true}); assert.equal(publish.status,200);
  const download=await guest.request(url); assert.equal(download.status,200); assert.equal(download.headers.get('content-type'),'application/pdf');
  assert.match(download.headers.get('content-disposition'),/^attachment/);
});

test('CSRF and origin checks cover writes, login and registration', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'attack'},{origin:'https://attacker.example'})).status,403);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'attack'},{'x-csrf-token':''})).status,403);
  const guest=client(app);
  assert.equal((await guest.request('/api/login','POST',{username:'member',password},{origin:'https://attacker.example'})).status,403);
  assert.equal((await guest.request('/api/register','POST',{username:'new',password,displayName:'new'},{'content-type':'text/plain'})).status,415);
});

test('administrator binds exactly one profile; cannot bind visitor or take an occupied profile', async t => {
  const app=setup(t); addUser(app,'admin','admin',null); const uid=addUser(app,'member'); const c=client(app); await c.login('admin');
  assert.equal((await c.request('/api/admin/users','POST',{username:'second',displayName:'第二位',role:'member',profileId:4})).status,409);
  assert.equal((await c.request('/api/admin/users','POST',{username:'visitor',displayName:'访客',role:'visitor',profileId:5})).status,400);
  const created=await c.request('/api/admin/users','POST',{username:'second',displayName:'第二位',role:'member',profileId:5});
  assert.equal(created.status,201,created.text); assert.equal(created.data.initialPassword,'123456');
  const fresh=client(app);
  assert.equal((await fresh.request('/api/login','POST',{username:'second',password:'123456'})).status,200);
  assert.equal((await fresh.request('/api/password','POST',{currentPassword:'123456',password:'Updated-initial-passphrase!'})).status,200);
  assert.equal((await fresh.request('/api/login','POST',{username:'second',password:'123456'})).status,401);
  assert.equal((await fresh.request('/api/login','POST',{username:'second',password:'Updated-initial-passphrase!'})).status,200);
  const member=client(app); await member.login('member');
  assert.equal((await c.request(`/api/admin/users/${uid}`,'PATCH',{displayName:'member',role:'member',active:false,profileId:4})).status,200);
  assert.equal((await member.request('/api/my-profile')).status,401);
  assert.equal((await member.request('/api/login','POST',{username:'member',password})).status,401);
});

test('role changes and rebinding revoke existing sessions', async t => {
  const app=setup(t); addUser(app,'admin','admin',null); const uid=addUser(app,'member'); const admin=client(app); await admin.login('admin');
  const c=client(app); await c.login('member');
  const result=await admin.request(`/api/admin/users/${uid}`,'PATCH',{displayName:'member',role:'visitor',active:true,profileId:null}); assert.equal(result.status,200);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'attack'})).status,401);
  await c.login('member'); assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'attack'})).status,403);
});

test('administrator cannot demote or disable themselves', async t => {
  const app=setup(t); const uid=addUser(app,'admin','admin',null); const c=client(app); await c.login('admin');
  assert.equal((await c.request(`/api/admin/users/${uid}`,'PATCH',{displayName:'admin',role:'visitor',active:true,profileId:null})).status,400);
  assert.equal((await c.request(`/api/admin/users/${uid}`,'PATCH',{displayName:'admin',role:'admin',active:false,profileId:null})).status,400);
});

test('reset links are hashed, expiring, one-time and immediately revoke sessions', async t => {
  const app=setup(t); addUser(app,'admin','admin',null); const uid=addUser(app,'member'); const admin=client(app); await admin.login('admin');
  const member=client(app); await member.login('member');
  const generated=await admin.request(`/api/admin/users/${uid}/reset`,'POST',{});
  const raw=new URLSearchParams(new URL(generated.data.url).hash.slice(1)).get('token');
  const stored=app.db.prepare('SELECT * FROM reset_tokens WHERE user_id=?').get(uid);
  assert.equal(stored.token_hash,digest(raw)); assert.notEqual(stored.token_hash,raw);
  assert.equal((await member.request('/api/my-profile')).status,401);
  const guest=client(app); const reset=await guest.request('/api/reset','POST',{token:raw,password:'Replacement-secure-passphrase!'}); assert.equal(reset.status,200,reset.text);
  assert.equal((await guest.request('/api/reset','POST',{token:raw,password})).status,400);
  assert.equal((await guest.request('/api/login','POST',{username:'member',password})).status,401);
  assert.equal((await guest.request('/api/login','POST',{username:'member',password:'Replacement-secure-passphrase!'})).status,200);
  const second=await admin.request(`/api/admin/users/${uid}/reset`,'POST',{});
  app.db.prepare('UPDATE reset_tokens SET expires_at=? WHERE user_id=?').run(Date.now()-1,uid);
  const expired=new URLSearchParams(new URL(second.data.url).hash.slice(1)).get('token');
  assert.equal((await guest.request('/api/reset','POST',{token:expired,password})).status,400);
});

test('password change revokes every device and rejects incorrect current password', async t => {
  const app=setup(t); addUser(app,'member'); const a=client(app),b=client(app); await a.login('member'); await b.login('member');
  assert.equal((await a.request('/api/password','POST',{currentPassword:'incorrect',password:'Updated-secure-passphrase!'})).status,400);
  assert.equal((await a.request('/api/password','POST',{currentPassword:password,password:'Updated-secure-passphrase!'})).status,200);
  assert.equal((await b.request('/api/my-profile')).status,401);
  assert.equal((await a.request('/api/my-profile')).status,401);
});

test('concurrent stale edits cannot overwrite newer profile data', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'first'})).status,200);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'stale'})).status,409);
  assert.equal((await c.request('/api/my-profile')).data.profile.bio,'first');
});

test('upload rejects scripts and oversize files, prevents IDOR, removes old attachment access', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal((await c.request('/api/profiles/4/upload','POST',{version:1,kind:'photo',data:Buffer.from('<svg onload=alert(1)>').toString('base64')})).status,400);
  assert.equal((await c.request('/api/profiles/5/upload','POST',{version:1,kind:'resume',data:Buffer.from('%PDF-1.4 hi').toString('base64')})).status,403);
  const big=Buffer.alloc(2*1024*1024+1); big[0]=255; big[1]=216; big[2]=255;
  assert.equal((await c.request('/api/profiles/4/upload','POST',{version:1,kind:'photo',data:big.toString('base64')})).status,413);
  const png=readFileSync(resolve('assets/nea-mark.png')).toString('base64');
  const first=await c.request('/api/profiles/4/upload','POST',{version:1,kind:'photo',data:png}); assert.equal(first.status,200,first.text);
  const url=first.data.profile.photo;
  assert.equal((await client(app).request(url)).status,200);
  assert.equal((await c.request('/api/profiles/4/remove-file','POST',{version:2,kind:'photo'})).status,400);
  assert.equal((await c.request(url)).status,200);
});

test('invalid URLs, malformed IDs and dangerous data do not create executable content', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,website:'javascript:alert(1)'})).status,400);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,publicEmail:'a@b.com\r\nInjected:yes'})).status,400);
  assert.equal((await c.request('/profile.html?id=4%20OR%201=1')).status,400);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'x'.repeat(2001)})).status,400);
});

test('server never exposes source, database, seed records or environment files', async t => {
  const app=setup(t); const c=client(app);
  for(const path of ['/.env','/.git/config','/server/seed.json','/server/app.mjs','/data/neaweb.sqlite','/README.md','/assets/../server/seed.json','/assets/%2e%2e%2fserver%2fseed.json']) assert.equal((await c.request(path)).status,404,path);
  assert.equal((await c.request('/assets/site.js')).status,200);
  assert.equal((await c.request('/account.html')).headers.get('location'),'/login.html');
});

test('production sets secure cookies and security headers, rejects non-HTTPS origin', async t => {
  const app=setup(t,{production:true,origin:'https://njunea.cn'}); addUser(app,'member'); const c=client(app); const r=await c.login('member');
  assert.match(r.headers.get('set-cookie'),/^__Host-nea_session=/); assert.match(r.headers.get('set-cookie'),/Secure/); assert.match(r.headers.get('set-cookie'),/HttpOnly/);
  assert.equal(r.headers.get('cache-control'),'no-store'); assert.equal(r.headers.get('x-content-type-options'),'nosniff');
  assert.ok(r.headers.get('strict-transport-security')); assert.ok(r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  assert.throws(()=>createApp({production:true,origin:'http://njunea.cn'}),/HTTPS/);
  const bad=await app.handle(new Request('https://wrong.example/')); assert.equal(bad.status,400);
});

test('session storage contains only token hash; expired and logged-out sessions are unusable', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  const raw=c.cookie.split('=')[1]; assert.ok(app.db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(digest(raw)));
  assert.ok(!app.db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(raw));
  await c.request('/api/logout','POST',{}); assert.equal((await c.request('/api/my-profile')).status,401);
  await c.login('member'); app.db.exec('UPDATE sessions SET expires_at=1'); assert.equal((await c.request('/api/my-profile')).status,401);
});

test('login throttling persists in database and registration may be disabled', async t => {
  const app=setup(t,{registration:false}); const c=client(app);
  assert.equal((await c.request('/api/register','POST',{username:'visitor',displayName:'Visitor',password})).status,403);
  app.db.prepare('INSERT INTO rate_limits VALUES(?,?,?)').run('login-user:member',10,Date.now()+60000);
  assert.equal((await c.request('/api/login','POST',{username:'member',password})).status,429);
});

test('restarting application preserves profile edits and never reseeds or resets accounts', async t => {
  const dir=mkdtempSync(join(tmpdir(),'neaweb-restart-'));
  let app=createApp({dataDir:dir,origin});
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true});});
  addUser(app,'member'); const c=client(app); await c.login('member');
  await c.request('/api/profiles/4','PATCH',{version:1,bio:'persistent biography',published:false});
  app.close(); app=createApp({dataDir:dir,origin});
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM profiles').get().n,48);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n,1);
  const reopened=client(app); await reopened.login('member'); const p=(await reopened.request('/api/my-profile')).data.profile;
  assert.equal(p.bio,'persistent biography'); assert.equal(p.published,false);
});

test('admin can add an unpublished profile and edit association titles; audit has no secrets', async t => {
  const app=setup(t); addUser(app,'admin','admin',null); const c=client(app); await c.login('admin');
  const created=await c.request('/api/admin/profiles','POST',{name:'新成员'}); assert.equal(created.status,201);
  const p=created.data.profile; assert.equal(p.published,false);
  const fields={course:'2026级 · 经济学',interests:'劳动经济学',title:'学术部成员',kind:'member',sortOrder:100};
  const missing=await c.request(`/api/profiles/${p.id}`,'PATCH',{version:1,...fields});
  assert.equal(missing.status,400); assert.match(missing.data.error,/个人照片/);
  const upload=await c.request(`/api/profiles/${p.id}/upload`,'POST',{version:1,kind:'photo',data:readFileSync(resolve('assets/nea-mark.png')).toString('base64')});
  assert.equal(upload.status,200);
  const edited=await c.request(`/api/profiles/${p.id}`,'PATCH',{version:upload.data.profile.version,...fields}); assert.equal(edited.status,200);
  const log=await c.request('/api/admin/audit'); assert.ok(log.data.entries.some(x=>x.action==='profile.update'));
  assert.ok(!log.text.includes(password)); assert.ok(!log.text.includes(hash));
});

test('required profile fields and 50-character limits are enforced server-side', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member');
  for (const key of ['name','course','interests']) {
    assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,[key]:'  '})).status,400,key);
  }
  for (const key of ['bio','achievements']) {
    assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,[key]:'字'.repeat(51)})).status,400,key);
  }
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:1,bio:'字'.repeat(50),achievements:'🎓'.repeat(50)})).status,200);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:2,bio:'',achievements:'',website:'',publicEmail:''})).status,200);
  for (const key of ['education','research']) assert.equal((await c.request('/api/profiles/4','PATCH',{version:3,[key]:'旧字段'})).status,400);
});

test('each optional field is independently hidden from all public surfaces and kept in the editor', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member'); const guest=client(app);
  let p=(await c.request('/api/my-profile')).data.profile;
  const values={bio:'Private biography marker',achievements:'Private prize marker',website:'https://example.com/private-cv',publicEmail:'private@example.com'};
  p=(await c.request('/api/profiles/4','PATCH',{version:p.version,...values})).data.profile;
  for (const key of Object.keys(values)) {
    p=(await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{[key]:false}})).data.profile;
    assert.equal(p[key],values[key]);
    assert.ok(!(await guest.request('/profile.html?id=4')).text.includes(values[key]));
    assert.equal((await guest.request('/api/profiles')).data.profiles.find(x=>x.id===4)[key],'');
    p=(await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{[key]:true}})).data.profile;
    assert.ok((await guest.request('/profile.html?id=4')).text.includes(values[key]));
  }
  p=(await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{photo:false}})).data.profile;
  for (const path of ['/','/people.html','/profile.html?id=4']) assert.ok(!(await guest.request(path)).text.includes('assets/member-04-'));
  assert.equal((await guest.request('/assets/member-04-profile.webp')).status,404);
  assert.equal((await guest.request('/assets/member-04-home.webp')).status,404);
  assert.equal((await c.request('/assets/member-04-profile.webp')).status,200);
  const pdf=Buffer.from('%PDF-1.4\nPrivate resume\n%%EOF').toString('base64');
  p=(await c.request('/api/profiles/4/upload','POST',{version:p.version,kind:'resume',data:pdf})).data.profile;
  const resume=p.resume;
  p=(await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{resume:false}})).data.profile;
  assert.equal((await guest.request(resume)).status,404); assert.equal((await c.request(resume)).status,200);
  assert.ok(!(await guest.request('/profile.html?id=4')).text.includes(resume));
  const publicData=(await guest.request('/api/profiles')).data.profiles.find(x=>x.id===4);
  assert.equal(publicData.resume,''); assert.ok(!('education' in publicData)); assert.ok(!('research' in publicData));
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{resume:'false'}})).status,400);
  assert.equal((await c.request('/api/profiles/4','PATCH',{version:p.version,visibility:{name:false}})).status,400);
});

test('replacement uploads revoke old file URLs and failed replacements preserve the current file', async t => {
  const app=setup(t); addUser(app,'member'); const c=client(app); await c.login('member'); const guest=client(app);
  let p=(await c.request('/api/my-profile')).data.profile;
  for (const kind of ['photo','resume']) {
    const data=kind==='photo' ? readFileSync(resolve('assets/nea-mark.png')).toString('base64') : Buffer.from('%PDF-1.4\nReplacement test\n%%EOF').toString('base64');
    p=(await c.request('/api/profiles/4/upload','POST',{version:p.version,kind,data})).data.profile;
    const old=p[kind]; assert.equal((await guest.request(old)).status,200);
    assert.equal((await c.request('/api/profiles/4/upload','POST',{version:p.version,kind,data:'aW52YWxpZA=='})).status,400);
    assert.equal((await guest.request(old)).status,200);
    p=(await c.request('/api/profiles/4/upload','POST',{version:p.version,kind,data})).data.profile;
    assert.notEqual(p[kind],old); assert.equal((await guest.request(old)).status,404); assert.equal((await guest.request(p[kind])).status,200);
  }
  assert.equal((await guest.request('/assets/member-04-profile.webp')).status,404);
});

test('portal retains language controls, three required text fields and required photo', async t => {
  const app=setup(t); addUser(app,'admin','admin',4); const c=client(app); await c.login('admin');
  for (const path of ['/account.html','/admin.html']) {
    const page=(await c.request(path)).text;
    const nav=page.match(/<nav class="main-nav"[\s\S]*?<\/nav>/)[0];
    assert.ok(nav.includes('个人中心')); assert.ok(nav.includes('管理后台')); assert.ok(!page.includes('成员页面'));
    assert.ok(page.includes('class="language-toggle"')); assert.ok(page.includes('assets/site.js?')); assert.ok(page.includes('assets/portal-i18n.js?'));
  }
  const page=(await c.request('/account.html')).text;
  const form=page.match(/<form [^>]*id="profile-form"[\s\S]*?<\/form>/)[0];
  assert.equal((form.match(/<input\b[^>]*\brequired\b[^>]*>/g)||[]).length,3);
  assert.ok(!form.includes('协会职务')); assert.ok(!form.includes('教育经历')); assert.ok(!form.includes('研究与项目'));
  assert.equal((page.match(/name="show_/g)||[]).length,6);
  assert.ok(!page.includes('data-remove='));
  assert.ok(page.includes('<span>个人照片</span><span class="required"'));
  assert.ok(!page.includes('在网站公开展示我的名片与简历'));
  assert.ok(!page.includes('红色星号为必填项。'));
  assert.ok(!form.includes('name="published"'));
  const login=(await client(app).request('/login.html')).text;
  assert.ok(!login.includes('auth-intro')); assert.ok(login.includes('auth-panel')); assert.ok(login.includes('placeholder="例：linzhiyuan"'));
});

test('account forms fail closed without JavaScript, never submit passwords through GET', async t => {
  const app=setup(t); const c=client(app);
  for (const path of ['/login.html','/reset.html']) {
    const page=await c.request(path);
    const forms=page.text.match(/<form\b[^>]*>/g);
    assert.ok(forms?.length);
    for (const form of forms) assert.match(form,/method="post" action="\/api\/form-unavailable"/);
    assert.ok(page.text.includes('账号功能需要启用 JavaScript'));
  }
});

test('member migration preserves original password, binds admins, fills only missing photos and is repeatable', async t => {
  const app=setup(t); const originalId=addUser(app,'austen','admin',4);
  const plan={rename:{from:'austen',to:'251000004',displayName:'张宸奕',profileId:4},admins:[{username:'251000005',displayName:'李奕贤',profileId:5},{username:'231000003',displayName:'刘棣文',profileId:3},{username:'241000002',displayName:'李金泽',profileId:2}],photos:[{id:35,name:'严欣语',photo:'assets/member-35-profile.webp'},{id:4,name:'张宸奕',photo:'assets/member-04-profile.webp'}]};
  const row=app.db.prepare('SELECT data FROM profiles WHERE id=35').get();
  const data=JSON.parse(row.data); data.photo=''; data.visibility={bio:false};
  app.db.prepare('UPDATE profiles SET data=? WHERE id=35').run(JSON.stringify(data));
  const imported=await applyMemberUpdate(app.db,plan);
  assert.equal(imported.created.length,3); assert.deepEqual(imported.photosAdded,[35]); assert.deepEqual(imported.photosKept,[4]);
  const renamed=app.db.prepare('SELECT * FROM users WHERE id=?').get(originalId);
  assert.equal(renamed.username,'251000004'); assert.equal(renamed.password_hash,hash); assert.equal(renamed.display_name,'张宸奕');
  assert.equal(app.db.prepare('SELECT id FROM users WHERE username=?').get('austen'),undefined);
  const c=client(app); await c.login('251000004');
  for (const admin of plan.admins) {
    const a=client(app); const login=await a.request('/api/login','POST',{username:admin.username,password:'123456'});
    assert.equal(login.status,200); assert.equal(login.data.user.role,'admin'); assert.equal(login.data.user.profileId,admin.profileId);
  }
  const newAdmin=client(app); await newAdmin.request('/api/login','POST',{username:'251000005',password:'123456'});
  assert.equal((await newAdmin.request('/api/password','POST',{currentPassword:'123456',password:'Changed-after-first-login!'})).status,200);
  const repeat=await applyMemberUpdate(app.db,plan); assert.equal(repeat.created.length,0); assert.equal(repeat.photosAdded.length,0);
  assert.equal((await newAdmin.request('/api/login','POST',{username:'251000005',password:'Changed-after-first-login!'})).status,200);
  const photo=JSON.parse(app.db.prepare('SELECT data FROM profiles WHERE id=35').get().data);
  assert.equal(photo.photo,plan.photos[0].photo); assert.equal(photo.visibility.bio,false);
});

test('member migration rolls back rename and new accounts on conflicting profile identity', async t => {
  const app=setup(t); const id=addUser(app,'austen','admin',4);
  const plan={rename:{from:'austen',to:'251000004',displayName:'张宸奕',profileId:4},admins:[{username:'251000005',displayName:'李奕贤',profileId:5},{username:'231000003',displayName:'错误姓名',profileId:3}],photos:[]};
  await assert.rejects(applyMemberUpdate(app.db,plan),/Profile identity mismatch/);
  assert.equal(app.db.prepare('SELECT username FROM users WHERE id=?').get(id).username,'austen');
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n,1);
});
