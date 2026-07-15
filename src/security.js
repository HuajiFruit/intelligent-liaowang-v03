const crypto = require('crypto');

const SCRYPT_PREFIX = 'scrypt';
const KEY_LENGTH = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, KEY_LENGTH).toString('hex');
  return `${SCRYPT_PREFIX}$${salt}$${derivedKey}`;
}

function verifyPassword(password, encodedHash) {
  if (!encodedHash || typeof encodedHash !== 'string') return false;

  if (encodedHash.startsWith(`${SCRYPT_PREFIX}$`)) {
    const [, salt, storedKey] = encodedHash.split('$');
    if (!salt || !storedKey) return false;
    const actualKey = crypto.scryptSync(password, salt, KEY_LENGTH);
    const expectedKey = Buffer.from(storedKey, 'hex');
    return actualKey.length === expectedKey.length && crypto.timingSafeEqual(actualKey, expectedKey);
  }

  // Accept the legacy SHA-256 format from the source project during migration.
  if (/^[a-f0-9]{64}$/i.test(encodedHash)) {
    const actualHash = crypto.createHash('sha256').update(password, 'utf8').digest();
    const expectedHash = Buffer.from(encodedHash, 'hex');
    return crypto.timingSafeEqual(actualHash, expectedHash);
  }

  return false;
}

function createCsrfToken() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = {
  createCsrfToken,
  hashPassword,
  verifyPassword
};
