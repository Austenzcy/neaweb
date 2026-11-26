import { resolve } from 'node:path';
import { openDatabase, transaction, audit } from '../server/db.mjs';
import { token, digest, usernameField, textField } from '../server/security.mjs';

process.umask(0o077);
const [rawUsername, rawName, rawProfile] = process.argv.slice(2);
if (!rawUsername || !rawName) {
  console.error('用法：npm run admin -- <用户名> <姓名> [成员资料编号]');
  process.exit(1);
}
const origin = process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:3000';
const db = openDatabase(process.env.DATA_DIR || resolve('data'));
try {
  const username = usernameField(rawUsername), name = textField(rawName,'姓名',60,true);
  if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) throw new Error('用户名已存在；该命令不会覆盖现有账号。');
  const profileId = rawProfile ? Number(rawProfile) : null;
  if (profileId !== null && (!Number.isInteger(profileId) || !db.prepare('SELECT id FROM profiles WHERE id=?').get(profileId))) throw new Error('成员资料编号不存在。');
  const raw = token();
  transaction(db, () => {
    const result = db.prepare("INSERT INTO users(username,display_name,role,profile_id,created_at) VALUES(?,?,'admin',?,?)").run(username,name,profileId,Date.now());
    const userId = Number(result.lastInsertRowid);
    db.prepare('INSERT INTO reset_tokens VALUES(?,?,?)').run(digest(raw),userId,Date.now()+3600000);
    audit(db,userId,'admin.bootstrap',userId);
  });
  console.log('管理员已创建。请由账号本人打开以下一次性链接设置密码（1 小时内有效）：');
  console.log(`${origin}/reset.html#token=${raw}`);
  console.log('此链接具有账号激活权限，请勿提交到 Git 或公开分享。');
} catch (error) { console.error(error.message); process.exitCode=1; }
finally { db.close(); }
