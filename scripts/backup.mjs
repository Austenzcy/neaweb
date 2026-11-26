import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, cpSync, writeFileSync, readFileSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

process.umask(0o077);
const dataDir=process.env.DATA_DIR || resolve('data');
const backupRoot=process.env.BACKUP_DIR || resolve('backups');
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const partial=join(backupRoot,`${stamp}.partial`), destination=join(backupRoot,stamp);
mkdirSync(partial,{recursive:true,mode:0o700});
const db=new DatabaseSync(join(dataDir,'neaweb.sqlite'),{readOnly:true});
try {
  await backup(db,join(partial,'neaweb.sqlite'));
  cpSync(join(dataDir,'uploads'),join(partial,'uploads'),{recursive:true});
  const check=new DatabaseSync(join(partial,'neaweb.sqlite'),{readOnly:true});
  const manifest=[];
  try {
    if (Object.values(check.prepare('PRAGMA integrity_check').get())[0] !== 'ok') throw new Error('数据库完整性检查失败。');
    for(const {id} of check.prepare('SELECT id FROM uploads').all()) {
      const file=readFileSync(join(partial,'uploads',id));
      manifest.push({file:`uploads/${id}`,sha256:createHash('sha256').update(file).digest('hex')});
    }
  } finally { check.close(); }
  writeFileSync(join(partial,'manifest.json'),JSON.stringify({createdAt:new Date().toISOString(),files:manifest},null,2));
  renameSync(partial,destination);
  console.log(`备份完成并通过完整性检查：${destination}`);
} catch(error) { console.error(`备份失败：${error.message}。未完成目录保留为 .partial，请勿用于恢复。`); process.exitCode=1; }
finally { db.close(); }
