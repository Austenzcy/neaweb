import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { openDatabase, profiles, profileRecord, publicProfile, optionalFields, transaction, audit } from './db.mjs';
import { HttpError, fail, token, digest, equal, hashPassword, hashInitialPassword, checkPassword, textField, usernameField } from './security.mjs';
import { renderer } from './render.mjs';

const sessionAge = 12 * 60 * 60 * 1000;
const roles = ['admin', 'member', 'visitor'];
const mimeTypes = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const memberFields = { name: 60, course: 160, interests: 500, bio: 50, achievements: 50, website: 500, publicEmail: 254 };
const requiredFields = { name: '姓名', course: '年级与专业', interests: '研究兴趣' };
const fieldLabels = { ...requiredFields, bio: '个人简介', achievements: '竞赛成果', website: '个人网站', publicEmail: '公开联系邮箱' };
const blank = name => ({ name, title: '协会成员', kind: 'member', course: '', interests: '', bio: '', education: '', research: '', achievements: '', website: '', publicEmail: '', photo: '', resume: '', published: false, sortOrder: 999 });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
const html = data => new Response(data, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const redirect = to => new Response(null, { status: 303, headers: { Location: to } });
function id(value) {
  if (!/^[1-9][0-9]{0,9}$/.test(String(value))) fail(400, '记录编号无效。');
  return Number(value);
}
function allowedKeys(body, names) {
  if (Object.keys(body).some(key => !names.includes(key))) fail(400, '提交内容包含不允许修改的字段。');
}
export function createApp(options = {}) {
  const root = options.root || resolve(new URL('..', import.meta.url).pathname);
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const origin = options.origin || process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:3000';
  const originUrl = new URL(origin);
  if (origin !== originUrl.origin || (production && originUrl.protocol !== 'https:')) throw new Error('PUBLIC_ORIGIN must be an HTTPS origin in production.');
  const dataDir = options.dataDir || process.env.DATA_DIR || join(root, 'data');
  const registration = options.registration ?? process.env.ALLOW_REGISTRATION !== 'false';
  const db = openDatabase(dataDir);
  const render = renderer(root);
  const cookieName = production ? '__Host-nea_session' : 'nea_session';
  let lastClean = 0;
  function cookie(raw, age = sessionAge / 1000) {
    return `${cookieName}=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${production ? '; Secure' : ''}`;
  }
  function current(request) {
    const raw = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    return db.prepare(`SELECT u.*, s.csrf, s.token_hash FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`).get(digest(raw), Date.now()) || null;
  }
  function requireUser(user) { if (!user) fail(401, '请先登录。'); return user; }
  function requireAdmin(user) { requireUser(user); if (user.role !== 'admin') fail(403, '仅管理员可以执行此操作。'); }
  function canEdit(user, profileId) {
    requireUser(user);
    if (user.role !== 'admin' && !(user.role === 'member' && user.profile_id === profileId)) fail(403, '你无权修改这份成员资料。');
  }
  function getProfile(profileId) {
    const p = profileRecord(db.prepare('SELECT * FROM profiles WHERE id=?').get(profileId));
    if (!p) fail(404, '未找到这份资料。');
    return p;
  }
  function userData(u) {
    return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, active: !!u.active, profileId: u.profile_id };
  }
  function rate(key, max, window = 15 * 60 * 1000) {
    const now = Date.now();
    const row = db.prepare(`INSERT INTO rate_limits(key,count,expires_at) VALUES(?,1,?)
      ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END,
      expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING count`).get(key, now + window, now, now);
    if (row.count > max) fail(429, '操作过于频繁，请稍后再试。');
  }
  function newSession(user) {
    const raw = token(), csrf = token();
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(digest(raw), user.id, csrf, Date.now() + sessionAge);
    return json({ user: userData(user), csrf }, 200, { 'Set-Cookie': cookie(raw) });
  }
  function invalidate(userId) {
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM reset_tokens WHERE user_id=?').run(userId);
  }
  function createReset(userId, actor, action) {
    const raw = token();
    invalidate(userId);
    db.prepare('INSERT INTO reset_tokens VALUES(?,?,?)').run(digest(raw), userId, Date.now() + 3600000);
    audit(db, actor, action, userId);
    return `${origin}/reset.html#token=${raw}`;
  }
  function validateBinding(profileId, role, userId = 0) {
    if (profileId === null) return;
    if (role === 'visitor') fail(400, '非协会访问者不能绑定成员资料。');
    getProfile(profileId);
    if (db.prepare('SELECT id FROM users WHERE profile_id=? AND id<>?').get(profileId, userId)) fail(409, '这份成员资料已绑定其他账号。');
  }
  function updateProfile(profileId, body, user) {
    canEdit(user, profileId);
    const old = getProfile(profileId);
    allowedKeys(body, [...Object.keys(memberFields), 'visibility', 'published', 'version', ...(user.role === 'admin' ? ['title', 'kind', 'sortOrder'] : [])]);
    if (body.version !== old.version) fail(409, '资料已被其他操作更新，请重新载入后再保存。');
    const next = { ...old };
    for (const [key, max] of Object.entries(memberFields)) if (key in body) next[key] = textField(body[key], fieldLabels[key], max, key in requiredFields);
    for (const [key, label] of Object.entries(requiredFields)) textField(next[key], label, memberFields[key], true);
    if (!next.photo) fail(400, '请先上传个人照片，再保存资料。');
    if ('visibility' in body) {
      if (!body.visibility || typeof body.visibility !== 'object' || Array.isArray(body.visibility)) fail(400, '展示选项格式不正确。');
      allowedKeys(body.visibility, optionalFields);
      for (const value of Object.values(body.visibility)) if (typeof value !== 'boolean') fail(400, '展示选项须为勾选状态。');
      next.visibility = { ...old.visibility, ...body.visibility };
    }
    if ('published' in body) { if (typeof body.published !== 'boolean') fail(400, '公开状态无效。'); next.published = body.published; }
    if (next.website) {
      let url; try { url = new URL(next.website); } catch { fail(400, '请输入完整的个人网站网址。'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(400, '个人网站只支持 HTTP 或 HTTPS。');
    }
    if (next.publicEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(next.publicEmail)) fail(400, '公开邮箱格式不正确。');
    if (user.role === 'admin') {
      if ('title' in body) next.title = textField(body.title, '协会职务', 80, true);
      if ('kind' in body) { if (!['member','faculty'].includes(body.kind)) fail(400, '人员类别无效。'); next.kind = body.kind; }
      if ('sortOrder' in body) { if (!Number.isInteger(body.sortOrder) || body.sortOrder < 0 || body.sortOrder > 999999) fail(400, '展示顺序无效。'); next.sortOrder = body.sortOrder; }
    }
    delete next.id; delete next.version;
    db.prepare('UPDATE profiles SET data=?,version=version+1,updated_at=? WHERE id=?').run(JSON.stringify(next), Date.now(), profileId);
    audit(db, user.id, 'profile.update', profileId);
    return getProfile(profileId);
  }
  function deleteUpload(uploadId) {
    db.prepare('DELETE FROM uploads WHERE id=?').run(uploadId);
    try { unlinkSync(join(dataDir, 'uploads', uploadId)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  function upload(profileId, body, user, remove = false) {
    canEdit(user, profileId);
    allowedKeys(body, remove ? ['kind','version'] : ['kind','data','version']);
    if (!['photo','resume'].includes(body.kind)) fail(400, '文件类别无效。');
    const p = getProfile(profileId);
    if (body.version !== p.version) fail(409, '资料已更新，请重新载入后再上传。');
    const kind = body.kind;
    if (remove && kind === 'photo') fail(400, '个人照片为必填项，请上传新照片替换。');
    let uploadId, mime;
    if (!remove) {
      if (typeof body.data !== 'string' || body.data.length > 7 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) fail(400, '文件数据无效。');
      const file = Buffer.from(body.data, 'base64');
      if (file.length > (kind === 'photo' ? 2 : 5) * 1024 * 1024) fail(413, '文件超过大小限制。');
      if (kind === 'resume' && file.subarray(0, 5).toString() === '%PDF-') mime = 'application/pdf';
      if (kind === 'photo') {
        if (file.length > 24 && file.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex'))) mime = 'image/png';
        else if (file.length > 16 && file[0] === 255 && file[1] === 216 && file[2] === 255) mime = 'image/jpeg';
        else if (file.length > 16 && file.subarray(0,4).toString() === 'RIFF' && file.subarray(8,12).toString() === 'WEBP') mime = 'image/webp';
      }
      if (!mime) fail(400, '仅支持 JPG、PNG、WebP 照片或 PDF 简历。');
      rate(`upload:${user.id}`, 30, 3600000);
      uploadId = token();
      writeFileSync(join(dataDir, 'uploads', uploadId), file, { mode: 0o600, flag: 'wx' });
    }
    const oldIds = db.prepare('SELECT id FROM uploads WHERE profile_id=? AND kind=?').all(profileId, kind);
    try {
      transaction(db, () => {
        if (uploadId) db.prepare('INSERT INTO uploads VALUES(?,?,?,?,?)').run(uploadId, profileId, kind, mime, Date.now());
        p[kind] = uploadId ? `/media/${uploadId}` : '';
        const { id: _, version: __, ...data } = p;
        db.prepare('UPDATE profiles SET data=?,version=version+1,updated_at=? WHERE id=?').run(JSON.stringify(data), Date.now(), profileId);
        audit(db, user.id, remove ? 'file.remove' : 'file.upload', `${profileId}:${kind}`);
      });
    } catch (error) { if (uploadId) deleteUpload(uploadId); throw error; }
    for (const { id: oldId } of oldIds) deleteUpload(oldId);
    return getProfile(profileId);
  }
  async function route(request, context = {}) {
    const url = new URL(request.url), path = url.pathname, method = request.method;
    const pageRedirect = target => redirect(target + (['en','zh'].includes(url.searchParams.get('lang')) ? `?lang=${url.searchParams.get('lang')}` : ''));
    if (url.origin !== origin) fail(400, '请求域名无效。');
    if (Date.now() - lastClean > 600000) {
      const now = Date.now();
      for (const table of ['sessions','reset_tokens','rate_limits']) db.prepare(`DELETE FROM ${table} WHERE expires_at<=?`).run(now);
      lastClean = now;
    }
    const user = current(request);
    const mutating = !['GET','HEAD'].includes(method);
    let body;
    if (mutating) {
      if (request.headers.get('origin') !== origin) fail(403, '请求来源无效，请从本站页面操作。');
      if (!request.headers.get('content-type')?.startsWith('application/json')) fail(415, '请求须为 JSON 格式。');
      if (user && !equal(request.headers.get('x-csrf-token'), user.csrf)) fail(403, '页面验证已失效，请刷新后重试。');
      const raw = await request.text();
      if (Buffer.byteLength(raw) > 8 * 1024 * 1024) fail(413, '请求过大。');
      try { body = JSON.parse(raw); } catch { fail(400, '请求内容不是有效 JSON。'); }
      if (!body || Array.isArray(body) || typeof body !== 'object') fail(400, '请求内容无效。');
      rate(`write:${context.ip || 'local'}`, 150, 60000);
    }
    if (path === '/health' && method === 'GET') { db.prepare('SELECT 1').get(); return json({ status: 'ok' }); }
    if (path === '/api/me' && method === 'GET') return json({ user: user ? userData(user) : null, csrf: user?.csrf || null, registration });
    if (path === '/api/register' && method === 'POST') {
      if (!registration) fail(403, '当前不开放自行注册，请联系管理员。');
      if (user) fail(409, '请先退出当前账号。');
      allowedKeys(body, ['username','displayName','password']);
      rate(`register:${context.ip || 'local'}`, 5, 3600000);
      const username = usernameField(body.username), name = textField(body.displayName, '姓名', 60, true);
      if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) fail(409, '该用户名已被使用。');
      const hash = await hashPassword(body.password);
      const result = db.prepare('INSERT INTO users(username,display_name,password_hash,created_at) VALUES(?,?,?,?)').run(username, name, hash, Date.now());
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(Number(result.lastInsertRowid));
      audit(db, u.id, 'account.register', u.id);
      return newSession(u);
    }
    if (path === '/api/login' && method === 'POST') {
      allowedKeys(body, ['username','password']);
      rate(`login-ip:${context.ip || 'local'}`, 30);
      const username = usernameField(body.username);
      rate(`login-user:${username}`, 10);
      const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
      const valid = await checkPassword(body.password, u?.password_hash);
      const fresh = u && db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
      if (!valid || !fresh?.active || fresh.password_hash !== u.password_hash) fail(401, '用户名或密码不正确，或账号尚未启用。');
      if (user) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(user.token_hash);
      audit(db, u.id, 'account.login', u.id);
      return newSession(fresh);
    }
    if (path === '/api/logout' && method === 'POST') {
      if (user) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(user.token_hash);
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    }
    if (path === '/api/password' && method === 'POST') {
      requireUser(user); allowedKeys(body, ['currentPassword','password']); rate(`password:${user.id}`, 5);
      if (!await checkPassword(body.currentPassword, user.password_hash)) fail(400, '当前密码不正确。');
      const hash = await hashPassword(body.password);
      if (!current(request) || db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id)?.password_hash !== user.password_hash) fail(401, '登录状态已失效，请重新登录。');
      transaction(db, () => {
        db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, user.id);
        invalidate(user.id); audit(db, user.id, 'password.change', user.id);
      });
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    }
    if (path === '/api/reset' && method === 'POST') {
      allowedKeys(body, ['token','password']); rate(`reset:${context.ip || 'local'}`, 10);
      if (typeof body.token !== 'string' || body.token.length !== 43) fail(400, '链接无效或已过期。');
      const lookup = () => db.prepare('SELECT r.* FROM reset_tokens r JOIN users u ON u.id=r.user_id WHERE r.token_hash=? AND r.expires_at>? AND u.active=1').get(digest(body.token), Date.now());
      if (!lookup()) fail(400, '链接无效或已过期。');
      const hash = await hashPassword(body.password);
      transaction(db, () => {
        const r = lookup(); if (!r) fail(400, '链接无效或已过期。');
        db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, r.user_id);
        invalidate(r.user_id); audit(db, r.user_id, 'password.reset', r.user_id);
      });
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    }
    if (path === '/api/profiles' && method === 'GET') return json({ profiles: profiles(db).filter(p => p.published).map(publicProfile) });
    if (path === '/api/my-profile' && method === 'GET') {
      requireUser(user);
      return json({ profile: user.role !== 'visitor' && user.profile_id ? getProfile(user.profile_id) : null });
    }
    let match = path.match(/^\/api\/profiles\/([0-9]+)(?:\/(upload|remove-file))?$/);
    if (match) {
      const profileId = id(match[1]);
      if (method === 'PATCH' && !match[2]) return json({ profile: transaction(db, () => updateProfile(profileId, body, user)) });
      if (method === 'POST' && match[2]) return json({ profile: upload(profileId, body, user, match[2] === 'remove-file') });
    }
    if (path.startsWith('/api/admin/')) {
      requireAdmin(user);
      if (path === '/api/admin/users' && method === 'GET') return json({ users: db.prepare('SELECT * FROM users ORDER BY id').all().map(userData) });
      if (path === '/api/admin/profiles' && method === 'GET') return json({ profiles: profiles(db) });
      if (path === '/api/admin/audit' && method === 'GET') return json({ entries: db.prepare('SELECT a.*,u.username FROM audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 100').all() });
      if (path === '/api/admin/profiles' && method === 'POST') {
        allowedKeys(body, ['name']);
        const p = blank(textField(body.name, '姓名', 60, true));
        const result = db.prepare('INSERT INTO profiles(data,updated_at) VALUES(?,?)').run(JSON.stringify(p), Date.now());
        const profileId = Number(result.lastInsertRowid); audit(db, user.id, 'profile.create', profileId);
        return json({ profile: getProfile(profileId) }, 201);
      }
      if (path === '/api/admin/users' && method === 'POST') {
        allowedKeys(body, ['username','displayName','role','profileId']);
        const username = usernameField(body.username), name = textField(body.displayName, '姓名', 60, true);
        if (!roles.includes(body.role)) fail(400, '身份无效。');
        const profileId = body.profileId == null ? null : id(body.profileId);
        validateBinding(profileId, body.role);
        if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) fail(409, '该用户名已被使用。');
        const hash = await hashInitialPassword();
        return transaction(db, () => {
          requireAdmin(current(request));
          validateBinding(profileId, body.role);
          if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) fail(409, '该用户名已被使用。');
          const result = db.prepare('INSERT INTO users(username,display_name,password_hash,role,profile_id,created_at) VALUES(?,?,?,?,?,?)').run(username, name, hash, body.role, profileId, Date.now());
          const userId = Number(result.lastInsertRowid);
          audit(db, user.id, 'account.create', userId);
          return json({ username, initialPassword: '123456' }, 201);
        });
      }
      match = path.match(/^\/api\/admin\/users\/([0-9]+)(?:\/(reset))?$/);
      if (match) {
        const userId = id(match[1]);
        const target = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        if (!target) fail(404, '账号不存在。');
        if (method === 'POST' && match[2]) {
          if (!target.active) fail(400, '请先启用该账号。');
          if (userId === user.id) fail(400, '请在个人中心修改自己的密码。');
          return json({ url: transaction(db, () => createReset(userId, user.id, 'account.reset-link')) });
        }
        if (method === 'PATCH' && !match[2]) {
          allowedKeys(body, ['displayName','role','active','profileId']);
          if (!roles.includes(body.role) || typeof body.active !== 'boolean') fail(400, '账号身份或状态无效。');
          const name = textField(body.displayName, '姓名', 60, true), profileId = body.profileId == null ? null : id(body.profileId);
          if (userId === user.id && (body.role !== 'admin' || !body.active)) fail(400, '不能取消自己当前的管理员权限或停用自己。');
          return transaction(db, () => {
            validateBinding(profileId, body.role, userId);
            db.prepare('UPDATE users SET display_name=?,role=?,active=?,profile_id=? WHERE id=?').run(name, body.role, Number(body.active), profileId, userId);
            invalidate(userId); audit(db, user.id, 'account.update', userId);
            return json({ ok: true });
          });
        }
      }
    }
    if (path.startsWith('/api/')) fail(404, '接口不存在。');
    if (!['GET','HEAD'].includes(method)) fail(405, '不支持此请求方式。');
    const publicPeople = profiles(db).filter(p => p.published).map(publicProfile);
    if (path === '/' || /^\/(index|people|research|seminars|contact)\.html$/.test(path)) return html(render.publicPage(path === '/' ? 'index' : path.slice(1,-5), publicPeople, user));
    if (path === '/login.html') return user ? pageRedirect('/account.html') : html(render.login(registration));
    if (path === '/reset.html') return html(render.reset());
    if (path === '/account.html') return user ? html(render.account(user)) : pageRedirect('/login.html');
    if (path === '/admin.html') { if (!user) return pageRedirect('/login.html'); requireAdmin(user); return html(render.admin(user)); }
    if (path === '/profile.html') {
      const p = getProfile(id(url.searchParams.get('id')));
      if (!p.published && !(user?.role === 'admin' || (user?.role === 'member' && user.profile_id === p.id))) fail(404, '这份资料尚未公开。');
      return html(render.profile(publicProfile(p), user));
    }
    match = path.match(/^\/media\/([A-Za-z0-9_-]{43})$/);
    if (match) {
      const file = db.prepare('SELECT * FROM uploads WHERE id=?').get(match[1]);
      if (!file) fail(404, '文件不存在。');
      const p = getProfile(file.profile_id);
      if ((!p.published || p.visibility[file.kind] === false) && !(user?.role === 'admin' || (user?.role === 'member' && user.profile_id === p.id))) fail(404, '文件不存在。');
      if (p[file.kind] !== path) fail(404, '文件不存在。');
      const headers = { 'Content-Type': file.mime, 'Content-Security-Policy': "default-src 'none'; sandbox" };
      if (file.kind === 'resume') headers['Content-Disposition'] = 'attachment; filename="resume.pdf"';
      return new Response(readFileSync(join(dataDir, 'uploads', file.id)), { headers });
    }
    if (path === '/favicon.ico' || /^\/assets\/[a-zA-Z0-9_.-]+$/.test(path)) {
      if (/^\/assets\/member-\d+-(home|profile)\.webp$/.test(path)) {
        const canonical = path.slice(1).replace('-home.', '-profile.');
        const owner = profiles(db).find(p => p.photo === canonical);
        if (!owner || ((!owner.published || owner.visibility.photo === false) && !(user?.role === 'admin' || (user?.role === 'member' && user.profile_id === owner.id)))) fail(404, '资源不存在。');
        return new Response(readFileSync(join(root,path.slice(1))), {headers:{'Content-Type':'image/webp','Cache-Control':'no-store'}});
      }
      const type = mimeTypes[extname(path)];
      if (!type || !existsSync(join(root, path.slice(1)))) fail(404, '资源不存在。');
      return new Response(readFileSync(join(root, path.slice(1))), { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' } });
    }
    fail(404, '页面不存在。');
  }
  async function handle(request, context) {
    let response;
    try { response = await route(request, context); }
    catch (error) {
      if (error instanceof HttpError) response = json({ error: error.message }, error.status);
      else if (error.code?.includes('CONSTRAINT') || error.message?.includes('UNIQUE constraint')) response = json({ error: '该记录已被使用，请刷新后重试。' }, 409);
      else { console.error('Request failed:', error.name, error.code || 'internal'); response = json({ error: '服务暂时不可用，请稍后重试。' }, 500); }
    }
    const headers = response.headers;
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
    if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    headers.set('X-Content-Type-Options','nosniff'); headers.set('X-Frame-Options','DENY');
    headers.set('Referrer-Policy','no-referrer'); headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    if (production) headers.set('Strict-Transport-Security','max-age=31536000');
    if (request.method === 'HEAD') return new Response(null, { status: response.status, headers });
    return response;
  }
  return { handle, db, close: () => db.close(), origin, dataDir };
}
