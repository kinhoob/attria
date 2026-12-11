import crypto from "node:crypto";

/**
 * TOTP (RFC 6238 / RFC 4226) + Base32 (RFC 4648) sem dependencias externas.
 * Usado para 2FA (Google Authenticator, Authy, 1Password, Microsoft Authenticator)
 * conforme requisito de autenticacao forte SBIS/CFM NGS2.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str) {
  const clean = String(str || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/[\s-]+/g, "");
  if (!clean) return Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Segredo Base32 invalido.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Gera segredo de 20 bytes (160 bits, recomendado pela RFC 4226) em Base32. */
export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function buildOtpAuthUri({ secret, accountName, issuer = "Attria" }) {
  const safeIssuer = encodeURIComponent(String(issuer || "Attria"));
  const safeAccount = encodeURIComponent(String(accountName || "usuario"));
  return `otpauth://totp/${safeIssuer}:${safeAccount}?secret=${encodeURIComponent(secret)}&issuer=${safeIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

export function generateTotpCode(secretBase32, { timestampMs = Date.now(), stepOffset = 0, period = TOTP_PERIOD_SECONDS, digits = TOTP_DIGITS } = {}) {
  const key = base32Decode(secretBase32);
  if (!key.length) throw new Error("Segredo TOTP vazio.");
  const step = Math.floor(timestampMs / 1000 / period) + stepOffset;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.max(0, step)));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const code = String(binary % 10 ** digits).padStart(digits, "0");
  return { code, step };
}

/**
 * Valida codigo TOTP de 6 digitos com tolerancia de +-window passos (padrao +-1 = +-30s)
 * e protecao contra replay via lastUsedStep.
 */
export function verifyTotpCode(secretBase32, rawCode, { timestampMs = Date.now(), window = 1, lastUsedStep = null } = {}) {
  const clean = String(rawCode || "").replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(clean)) return { valid: false, step: null };
  const inputBuf = Buffer.from(clean, "utf8");
  for (let delta = -window; delta <= window; delta += 1) {
    const { code, step } = generateTotpCode(secretBase32, { timestampMs, stepOffset: delta });
    const expectedBuf = Buffer.from(code, "utf8");
    if (inputBuf.length === expectedBuf.length && crypto.timingSafeEqual(inputBuf, expectedBuf)) {
      if (lastUsedStep !== null && lastUsedStep !== undefined && step <= Number(lastUsedStep)) {
        return { valid: false, step, replayed: true };
      }
      return { valid: true, step };
    }
  }
  return { valid: false, step: null };
}

/** Gera codigos de recuperacao de uso unico no formato XXXX-XXXX (sem caracteres ambiguos). */
export function generateRecoveryCodes(count = 8) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j += 1) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
