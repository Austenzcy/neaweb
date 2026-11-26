import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase, transaction, audit } from '../server/db.mjs';
import { hashInitialPassword, usernameField } from '../server/security.mjs';

// Run once after a verified backup. Re-running never resets an existing password
// and never replaces a photo already supplied by a member.
export async function applyMemberUpdate(db, plan) {
  const hashes = new Map();
  for (const a of plan.admins) {
    assert.equal(usernameField(a.username), a.username);
    hashes.set(a.username, await hashInitialPassword());
  }
  return transaction(db, () => {
    const report = { created: [], existing: [], photosAdded: [], photosKept: [], renamed: false };
    const profile = (id, name) => {
      const row = db.prepare('SELECT * FROM profiles WHERE id=?').get(id);
      assert.ok(row, `Missing profile: ${id}`);
      assert.equal(JSON.parse(row.data).name, name, `Profile identity mismatch: ${id}`);
      return row;
    };
    const r = plan.rename;
    profile(r.profileId, r.displayName);
    const old = db.prepare('SELECT * FROM users WHERE username=?').get(r.from);
    const renamed = db.prepare('SELECT * FROM users WHERE username=?').get(r.to);
    assert.ok(old || renamed, 'Original account not found');
    assert.ok(!(old && renamed), 'Rename target already occupied');
    const current = old || renamed;
    assert.equal(current.profile_id, r.profileId);
    assert.equal(current.role, 'admin');
    if (old) {
      db.prepare('UPDATE users SET username=?,display_name=? WHERE id=?').run(r.to, r.displayName, old.id);
      audit(db, old.id, 'account.rename', old.id);
      report.renamed = true;
    } else assert.equal(current.display_name, r.displayName);
    assert.equal(db.prepare('SELECT password_hash FROM users WHERE id=?').get(current.id).password_hash, current.password_hash);
    for (const a of plan.admins) {
      profile(a.profileId, a.displayName);
      const existing = db.prepare('SELECT * FROM users WHERE username=? OR profile_id=?').all(a.username, a.profileId);
      if (existing.length) {
        assert.equal(existing.length, 1, `Account conflict: ${a.username}`);
        const u = existing[0];
        assert.equal(u.username, a.username); assert.equal(u.profile_id, a.profileId);
        assert.equal(u.role, 'admin'); assert.equal(u.active, 1); assert.equal(u.display_name, a.displayName);
        report.existing.push(a.username);
        continue;
      }
      const result = db.prepare('INSERT INTO users(username,display_name,password_hash,role,profile_id,created_at) VALUES(?,?,?,?,?,?)')
        .run(a.username, a.displayName, hashes.get(a.username), 'admin', a.profileId, Date.now());
      audit(db, current.id, 'account.create', Number(result.lastInsertRowid));
      report.created.push(a.username);
    }
    for (const p of plan.photos) {
      const row = profile(p.id, p.name), data = JSON.parse(row.data);
      assert.match(p.photo, /^assets\/member-\d+-profile\.webp$/);
      if (data.photo) { report.photosKept.push(p.id); continue; }
      data.photo = p.photo;
      db.prepare('UPDATE profiles SET data=?,version=version+1,updated_at=? WHERE id=?').run(JSON.stringify(data), Date.now(), p.id);
      audit(db, current.id, 'photo.import', p.id);
      report.photosAdded.push(p.id);
    }
    return report;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.ok(process.env.DATA_DIR, 'DATA_DIR is required');
  assert.ok(existsSync(join(process.env.DATA_DIR, 'neaweb.sqlite')), 'Existing database is required');
  const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const p of plan.photos) {
    for (const path of [p.photo, p.photo.replace('-profile.', '-home.')]) assert.ok(existsSync(resolve(path)), `Missing asset: ${path}`);
  }
  const db = openDatabase(process.env.DATA_DIR);
  try { console.log(JSON.stringify(await applyMemberUpdate(db, plan))); }
  finally { db.close(); }
}
