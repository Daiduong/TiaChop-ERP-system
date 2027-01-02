// server/crypto_vault.js - Mã hóa AES-256-GCM cho Token / API Key / Mật khẩu tích hợp lưu trong SQLite
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREFIX = 'enc:v1:';
const KEY_FILE = path.join(__dirname, '..', 'data', '.vault.key');

const SENSITIVE_SETTING_KEYS = [
  'gemini_api_key',
  'openrouter_api_key',
  'telegram_bot_token',
  'vietqr_webhook_secret',
  'wp_app_password',
  'gdrive_service_account_json'
];

let cachedKey = null;

function getMasterKey() {
  if (cachedKey) return cachedKey;

  // 1. Ưu tiên khóa từ biến môi trường (ERP_ENCRYPTION_KEY)
  const envKey = String(process.env.ERP_ENCRYPTION_KEY || '').trim();
  if (envKey) {
    cachedKey = crypto.createHash('sha256').update(envKey).digest();
    return cachedKey;
  }

  // 2. Tự động tạo & lưu khóa 32-byte riêng trên đĩa (ngoài file .db, không commit Git)
  const dir = path.dirname(KEY_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(KEY_FILE)) {
    const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      cachedKey = Buffer.from(hex, 'hex');
      return cachedKey;
    }
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex') + '\n', { mode: 0o600 });
  cachedKey = key;
  return cachedKey;
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function encryptSecret(plainText) {
  if (plainText === null || plainText === undefined) return '';
  const str = String(plainText);
  if (!str) return '';
  if (isEncrypted(str)) return str; // idempotent

  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(stored) {
  if (stored === null || stored === undefined) return '';
  const str = String(stored);
  if (!str) return '';
  if (!isEncrypted(str)) return str; // tương thích ngược với dữ liệu plaintext cũ

  try {
    const parts = str.slice(PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const [ivB64, tagB64, ctB64] = parts;
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]);
    return dec.toString('utf8');
  } catch (err) {
    console.warn('⚠️ [CryptoVault] Không thể giải mã secret (khóa không khớp hoặc dữ liệu lỗi):', err.message);
    return '';
  }
}

// Migration an toàn 1 lần / idempotent: mã hóa mọi token/key plaintext đang có trong DB
function migrateExistingSecrets(db) {
  let migrated = 0;
  try {
    const sel = db.prepare('SELECT key, value FROM settings WHERE key = ?');
    const upd = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
    for (const k of SENSITIVE_SETTING_KEYS) {
      const row = sel.get(k);
      if (row && row.value && String(row.value).trim() !== '' && !isEncrypted(row.value)) {
        upd.run(encryptSecret(row.value), k);
        migrated++;
      }
    }
  } catch (_) {}

  try {
    const rows = db.prepare('SELECT id, access_token, app_secret FROM chat_channels').all();
    const updCh = db.prepare('UPDATE chat_channels SET access_token = ?, app_secret = ? WHERE id = ?');
    for (const r of rows) {
      const needTok = r.access_token && String(r.access_token).trim() !== '' && !isEncrypted(r.access_token);
      const needSec = r.app_secret && String(r.app_secret).trim() !== '' && !isEncrypted(r.app_secret);
      if (needTok || needSec) {
        updCh.run(
          needTok ? encryptSecret(r.access_token) : r.access_token,
          needSec ? encryptSecret(r.app_secret) : r.app_secret,
          r.id
        );
        migrated++;
      }
    }
  } catch (_) {}

  return migrated;
}

module.exports = {
  SENSITIVE_SETTING_KEYS,
  isEncrypted,
  encryptSecret,
  decryptSecret,
  migrateExistingSecrets
};
