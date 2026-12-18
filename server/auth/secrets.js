// At-rest encryption for stored secrets (SSH passwords/passphrases, registry passwords) using
// AES-256-GCM. No external dependency. The master key comes from env DG_MASTER_KEY (64 hex chars),
// else a random key is generated once and persisted to data/.master.key (mode 0600).
//
// Format:  enc:v1:<ivHex>:<tagHex>:<ciphertextHex>
// Both functions are IDEMPOTENT: encrypt() leaves already-encrypted values untouched; decrypt()
// passes plaintext (no enc: prefix) straight through - so a half-migrated DB never breaks.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREFIX = 'enc:v1:';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');

let _key = null;
function getKey() {
  if (_key) return _key;
  if (process.env.DG_MASTER_KEY) {
    const k = Buffer.from(process.env.DG_MASTER_KEY, 'hex');
    if (k.length !== 32) throw new Error('DG_MASTER_KEY must be 32 bytes (64 hex chars)');
    _key = k;
    return _key;
  }
  const keyFile = path.join(DATA_DIR, '.master.key');
  try {
    if (fs.existsSync(keyFile)) {
      const k = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
      if (k.length === 32) { _key = k; return _key; }
    }
  } catch (e) { /* fall through to generate */ }
  _key = crypto.randomBytes(32);
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(keyFile, _key.toString('hex'), { mode: 0o600 });
  } catch (e) { console.warn('[secrets] could not persist master key, using in-memory:', e.message); }
  return _key;
}

function isEncrypted(v) { return typeof v === 'string' && v.startsWith(PREFIX); }

/** Encrypt a string. Empty/null and already-encrypted values are returned unchanged (idempotent). */
function encrypt(plain) {
  if (plain == null || plain === '' || isEncrypted(plain)) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + iv.toString('hex') + ':' + tag.toString('hex') + ':' + ct.toString('hex');
}

/** Decrypt a value. Non-encrypted (plaintext / null) values pass through unchanged (idempotent). */
function decrypt(value, { strict = false } = {}) {
  if (!isEncrypted(value)) return value;
  try {
    const [ivHex, tagHex, dataHex] = value.slice(PREFIX.length).split(':');
    if (!ivHex || !tagHex || !dataHex) {
      if (strict) throw new Error('Malformed encrypted secret format');
      return value;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch (e) {
    console.error('[secrets] Decryption failed (master key mismatch or corrupt secret):', e.message);
    if (strict) {
      const err = new Error('Failed to decrypt secret: master key mismatch or corrupt data. Ensure data/.master.key persists or DG_MASTER_KEY is configured.');
      err.statusCode = 500;
      throw err;
    }
    return value;
  }
}

function decryptStrict(value) {
  return decrypt(value, { strict: true });
}

/**
 * A keyed fingerprint of a value (HMAC-SHA256, hex, with a key derived from the master key): it tells "the same as"
 * without letting someone who has only the database check guessed values (an .env password) offline.
 */
function fingerprint(value) {
  const k = crypto.createHmac('sha256', getKey()).update('dockgate:fingerprint:v1').digest();
  return crypto.createHmac('sha256', k).update(String(value)).digest('hex');
}

/** The key every stored secret is encrypted with, hex. Only for DockGate's own backup, which is encrypted itself. */
function masterKeyHex() { return getKey().toString('hex'); }

const TOKEN = /enc:v1:([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)/g;
/**
 * Encrypt every stored secret inside a text (a column, a JSON record) again: from the key of another DockGate
 * (fromHex) to the key of this one. One that fromHex can not read stays as it is and is reported to unreadable().
 */
function rekey(text, fromHex, unreadable = () => {}) {
  if (typeof text !== 'string' || !text.includes(PREFIX)) return text;
  const from = Buffer.from(fromHex, 'hex');
  if (from.equals(getKey())) return text;
  return text.replace(TOKEN, (whole, iv, tag, data) => {
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', from, Buffer.from(iv, 'hex'));
      d.setAuthTag(Buffer.from(tag, 'hex'));
      return encrypt(Buffer.concat([d.update(Buffer.from(data, 'hex')), d.final()]).toString('utf8'));
    } catch (e) { unreadable(e); return whole; }
  });
}

module.exports = { encrypt, decrypt, decryptStrict, isEncrypted, fingerprint, masterKeyHex, rekey };

