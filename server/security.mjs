import { randomBytes, createHash, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(derive);
const cost = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
let hashing = 0;
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };
export const token = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function passwordPolicy(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128)
    fail(400, '密码须为 12–128 个字符。');
  if (/^(.)\1+$/.test(value) || ['password12345','123456789012','abcdefghijkl'].includes(value.toLowerCase()))
    fail(400, '请使用更难猜测的密码。');
  return value;
}
async function key(password, salt) {
  if (hashing >= 3) fail(503, '当前登录请求较多，请稍后再试。');
  hashing++;
  try { return await scrypt(password, salt, 64, cost); }
  finally { hashing--; }
}
export async function hashPassword(password) {
  passwordPolicy(password);
  return encodePassword(password);
}
// Only administrator-provisioned accounts receive the agreed initial password.
// User-selected passwords still pass the normal policy above.
export const hashInitialPassword = () => encodePassword('123456');
async function encodePassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${(await key(password, salt)).toString('hex')}`;
}
export async function checkPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [, salt, expected] = (stored || '').split('$');
  const actual = await key(password, salt || 'a51cfd61df4d684787a76dc1389cf723');
  return !!expected && equal(actual.toString('hex'), expected);
}
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function textField(value, label, max, required = false) {
  if (typeof value !== 'string') fail(400, `${label}格式不正确。`);
  const text = value.trim();
  if (Array.from(text).length > max || (required && !text)) fail(400, `${label}${required ? '不能为空，且' : ''}最多 ${max} 个字符。`);
  return text;
}
export function usernameField(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(value))
    fail(400, '用户名须为 3–32 位英文字母、数字、点、下划线或短横线。');
  return value.toLowerCase();
}
