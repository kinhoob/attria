/**
 * WhatsApp da Attria: Conversas + Conexoes, uma conexao por clinica.
 *
 * Provedores:
 *  - baileys   QR Code (WhatsApp Web, NAO oficial: volume baixo, risco de bloqueio do numero)
 *  - meta      API oficial da Meta (Cloud API)
 *  - evolution / zapi / uazapi / waha   gateways que recebem pelo webhook da Attria
 *
 * Portado do ZapFlow (mesmo autor), sem IA nem respostas automaticas: aqui so atendimento humano.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeId, normalizePhoneDigits } from "./db.mjs";
import { safeFetch } from "./net-guard.mjs";
import { decryptJson, encryptJson } from "./secrets.mjs";
import { isProduction } from "./security.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, "..", "data", "whatsapp");

export const WA_PROVIDERS = {
  baileys: { label: "QR Code (WhatsApp Web)", official: false, banRisk: true, fields: [] },
  meta: {
    label: "API oficial da Meta",
    official: true,
    banRisk: false,
    fields: [
      { key: "phoneNumberId", label: "Phone Number ID", secret: false, required: true },
      { key: "token", label: "Token de acesso", secret: true, required: true },
      { key: "verifyToken", label: "Verify token do webhook", secret: false, required: false },
      { key: "appSecret", label: "App Secret (assinatura do webhook)", secret: true, required: false },
    ],
  },
  evolution: {
    label: "Evolution API",
    official: false,
    banRisk: true,
    fields: [
      { key: "url", label: "URL da Evolution", secret: false, required: true },
      { key: "instancia", label: "Instância", secret: false, required: true },
      { key: "apiKey", label: "API Key", secret: true, required: true },
    ],
  },
  zapi: {
    label: "Z-API",
    official: false,
    banRisk: true,
    fields: [
      { key: "instancia", label: "ID da instância", secret: false, required: true },
      { key: "token", label: "Token da instância", secret: true, required: true },
      { key: "clientToken", label: "Client-Token (opcional)", secret: true, required: false },
    ],
  },
  uazapi: {
    label: "UAZAPI",
    official: false,
    banRisk: true,
    fields: [
      { key: "url", label: "URL da UAZAPI", secret: false, required: true },
      { key: "token", label: "Token", secret: true, required: true },
    ],
  },
  waha: {
    label: "WAHA",
    official: false,
    banRisk: true,
    fields: [
      { key: "url", label: "URL do WAHA", secret: false, required: true },
      { key: "session", label: "Sessão (padrão: default)", secret: false, required: false },
      { key: "apiKey", label: "X-Api-Key (opcional)", secret: true, required: false },
    ],
  },
};

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const MEDIA_EXT = {
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
export const MEDIA_FILE_RE = /^wa_[\w-]{1,80}\.(ogg|mp3|m4a|jpg|png|webp|pdf|bin)$/;

// Fila anti-bloqueio do QR: uma mensagem por vez por conversa, com "digitando..." e intervalo.
const SEND_GAP_MS = 1200;
const SEND_GAP_JITTER_MS = 800;
const TYPING_MS_PER_CHAR = 35;
const TYPING_MAX_MS = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createSendQueue(gap = () => SEND_GAP_MS + Math.random() * SEND_GAP_JITTER_MS) {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => {}).then(() => sleep(gap()));
    return run;
  };
}

const digitsOnly = (v) => String(v || "").replace(/\D/g, "");

/**
 * Mesmo telefone? Considera o 9o digito do celular brasileiro, que o WhatsApp as vezes omite
 * (55 11 9XXXX-XXXX x 55 11 XXXX-XXXX).
 */
export function samePhone(a, b) {
  const x = normalizePhoneDigits(a);
  const y = normalizePhoneDigits(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.startsWith("55") && y.startsWith("55") && x.slice(2, 4) === y.slice(2, 4)) {
    return x.slice(-8) === y.slice(-8);
  }
  return false;
}

function allowPrivateGateways() {
  if (process.env.PULSO_ALLOW_PRIVATE_GATEWAYS === "1") return true;
  if (process.env.PULSO_ALLOW_PRIVATE_GATEWAYS === "0") return false;
  return !isProduction();
}

/** Gateway configurado pela clinica: em producao so endereco publico (evita SSRF entre clinicas). */
async function gatewayFetch(url, init) {
  if (allowPrivateGateways()) return fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  const { res } = await safeFetch(url, { ...init, timeoutMs: 12000, maxBytes: 1024 * 1024 });
  return res;
}

export function createWhatsAppService(db, { dataDir = process.env.PULSO_WHATSAPP_DIR || DEFAULT_DATA_DIR, log = console } = {}) {
  const sessions = new Map(); // clinicId -> estado do Baileys
  let baileysLib = null;
  const hooks = { onInbound: [], onHumanReply: [] };

  /** Varios modulos ouvem (IA, multiatendimento): cada chamada acrescenta, nao substitui. */
  function setHooks(next = {}) {
    for (const [name, fn] of Object.entries(next)) {
      if (typeof fn === "function" && hooks[name]) hooks[name].push(fn);
    }
  }

  function fireHook(name, payload) {
    for (const fn of hooks[name] || []) {
      try {
        const out = fn(payload);
        if (out && typeof out.catch === "function") {
          out.catch((err) => log.error?.(`[whatsapp] hook ${name}:`, err?.message || err));
        }
      } catch (err) {
        log.error?.(`[whatsapp] hook ${name}:`, err?.message || err);
      }
    }
  }

  async function loadBaileys() {
    if (!baileysLib) {
      const mod = await import("@whiskeysockets/baileys");
      const pino = (await import("pino")).default;
      const QRCode = (await import("qrcode")).default;
      baileysLib = { mod, makeWASocket: mod.default, pino, QRCode };
    }
    return baileysLib;
  }

  const authDir = (clinicId) => path.join(dataDir, "sessions", clinicId.replace(/[^\w-]/g, ""));
  const mediaDir = (clinicId) => path.join(dataDir, "media", clinicId.replace(/[^\w-]/g, ""));

  // -------------------------------------------------------------------------
  // Configuracao da conexao
  // -------------------------------------------------------------------------

  function getConnection(clinicId) {
    let row = db.prepare("SELECT * FROM wa_connections WHERE clinic_id = ?").get(clinicId);
    if (!row) {
      db.prepare(
        "INSERT OR IGNORE INTO wa_connections (clinic_id, provider, config_enc, webhook_token, updated_at) VALUES (?, 'baileys', '', ?, ?)",
      ).run(clinicId, "pwh_" + crypto.randomBytes(20).toString("hex"), new Date().toISOString());
      row = db.prepare("SELECT * FROM wa_connections WHERE clinic_id = ?").get(clinicId);
    }
    return row;
  }

  function getProviderConfig(clinicId, provider) {
    const all = decryptJson(getConnection(clinicId).config_enc, {});
    return all[provider] || {};
  }

  /** Configuracao para a tela: segredos nunca saem, so "configurado: sim/nao". */
  function getPublicConfig(clinicId) {
    const conn = getConnection(clinicId);
    const all = decryptJson(conn.config_enc, {});
    const providers = {};
    for (const [id, def] of Object.entries(WA_PROVIDERS)) {
      const cfg = all[id] || {};
      providers[id] = {
        id,
        label: def.label,
        official: def.official,
        banRisk: def.banRisk,
        fields: def.fields.map((f) => ({
          key: f.key,
          label: f.label,
          secret: f.secret,
          required: f.required,
          value: f.secret ? "" : String(cfg[f.key] || ""),
          configured: Boolean(cfg[f.key]),
        })),
      };
    }
    return { activeProvider: conn.provider, providers };
  }

  function saveConfig(clinicId, provider, input = {}) {
    const def = WA_PROVIDERS[provider];
    if (!def) throw Object.assign(new Error("Provedor de WhatsApp desconhecido."), { status: 400 });
    const conn = getConnection(clinicId);
    const all = decryptJson(conn.config_enc, {});
    const current = all[provider] || {};
    const next = { ...current };
    for (const f of def.fields) {
      const raw = input[f.key];
      if (raw === undefined) continue;
      const value = String(raw).trim().slice(0, 600);
      // Segredo em branco = manter o que ja estava salvo.
      if (f.secret && !value) continue;
      next[f.key] = value;
    }
    for (const f of def.fields) {
      if (f.key === "url" && next.url) {
        let u;
        try {
          u = new URL(next.url);
        } catch {
          throw Object.assign(new Error("URL inválida."), { status: 400 });
        }
        if (u.protocol !== "http:" && u.protocol !== "https:") {
          throw Object.assign(new Error("A URL precisa começar com http:// ou https://."), { status: 400 });
        }
      }
    }
    const missing = def.fields.filter((f) => f.required && !next[f.key]).map((f) => f.label);
    if (missing.length) {
      throw Object.assign(new Error(`Preencha: ${missing.join(", ")}.`), { status: 400 });
    }
    all[provider] = next;
    db.prepare("UPDATE wa_connections SET provider = ?, config_enc = ?, updated_at = ? WHERE clinic_id = ?").run(
      provider,
      encryptJson(all),
      new Date().toISOString(),
      clinicId,
    );
    return getPublicConfig(clinicId);
  }

  function setActiveProvider(clinicId, provider) {
    if (!WA_PROVIDERS[provider]) throw Object.assign(new Error("Provedor desconhecido."), { status: 400 });
    getConnection(clinicId);
    db.prepare("UPDATE wa_connections SET provider = ?, updated_at = ? WHERE clinic_id = ?").run(
      provider,
      new Date().toISOString(),
      clinicId,
    );
  }

  function rotateWebhookToken(clinicId) {
    getConnection(clinicId);
    const token = "pwh_" + crypto.randomBytes(20).toString("hex");
    db.prepare("UPDATE wa_connections SET webhook_token = ?, updated_at = ? WHERE clinic_id = ?").run(
      token,
      new Date().toISOString(),
      clinicId,
    );
    return token;
  }

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  function baileysState(clinicId) {
    const s = sessions.get(clinicId);
    return {
      status: s?.status || "disconnected",
      qrDataUrl: s?.qrDataUrl || null,
      connectedUser: s?.connectedUser || null,
      lastError: s?.lastError || null,
      hasSavedSession: fs.existsSync(path.join(authDir(clinicId), "creds.json")),
    };
  }

  function getStatus(clinicId) {
    const conn = getConnection(clinicId);
    const provider = conn.provider;
    const def = WA_PROVIDERS[provider] || WA_PROVIDERS.baileys;
    if (provider === "baileys") {
      return { provider, label: def.label, official: false, banRisk: true, ...baileysState(clinicId) };
    }
    const cfg = getProviderConfig(clinicId, provider);
    const configured = def.fields.filter((f) => f.required).every((f) => Boolean(cfg[f.key]));
    return {
      provider,
      label: def.label,
      official: def.official,
      banRisk: def.banRisk,
      status: configured ? "connected" : "disconnected",
      qrDataUrl: null,
      connectedUser: configured ? { id: cfg.phoneNumberId || cfg.instancia || cfg.session || "", name: def.label } : null,
      lastError: configured ? null : "Preencha as credenciais e salve.",
      hasSavedSession: false,
    };
  }

  // -------------------------------------------------------------------------
  // Contatos e mensagens
  // -------------------------------------------------------------------------

  function findPatientIdByPhone(clinicId, phone) {
    const rows = db.prepare("SELECT id, phone FROM patients WHERE clinic_id = ? ORDER BY updated_at DESC").all(clinicId);
    const hit = rows.find((p) => samePhone(p.phone, phone));
    return hit?.id || null;
  }

  function findContactByPhone(clinicId, phone) {
    const clean = digitsOnly(phone);
    const exact = db.prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND phone = ?").get(clinicId, clean);
    if (exact) return exact;
    const candidates = db
      .prepare("SELECT * FROM wa_contacts WHERE clinic_id = ? AND substr(phone, -8) = ?")
      .all(clinicId, clean.slice(-8));
    return candidates.find((c) => samePhone(c.phone, clean)) || null;
  }

  function upsertContact(clinicId, { phone, name, jid }) {
    const clean = digitsOnly(phone);
    if (!clean) throw Object.assign(new Error("Telefone inválido."), { status: 400 });
    let contact = findContactByPhone(clinicId, clean);
    const now = new Date().toISOString();
    if (!contact) {
      const id = makeId("wac");
      db.prepare(`
        INSERT INTO wa_contacts (id, clinic_id, phone, name, jid, patient_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        clinicId,
        clean,
        String(name || "").trim().slice(0, 120) || `Contato ${clean.slice(-4)}`,
        jid || null,
        findPatientIdByPhone(clinicId, clean),
        now,
      );
      contact = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(id);
    } else if (jid && contact.jid !== jid) {
      db.prepare("UPDATE wa_contacts SET jid = ? WHERE id = ?").run(jid, contact.id);
      contact.jid = jid;
    }
    return contact;
  }

  function insertMessage(clinicId, contactId, { direction, author = "", body, meta = {}, waId = null, status, error = null }) {
    const id = makeId("wam");
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO wa_messages (id, clinic_id, contact_id, direction, author, body, meta_json, wa_id, status, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, clinicId, contactId, direction, author, body, JSON.stringify(meta || {}), waId, status, error, now);
    const preview = String(body || "").replace(/\s+/g, " ").slice(0, 140);
    if (direction === "in") {
      db.prepare(
        "UPDATE wa_contacts SET last_message_at = ?, last_preview = ?, unread_count = unread_count + 1 WHERE id = ?",
      ).run(now, preview, contactId);
    } else {
      db.prepare("UPDATE wa_contacts SET last_message_at = ?, last_preview = ? WHERE id = ?").run(now, preview, contactId);
    }
    return db.prepare("SELECT * FROM wa_messages WHERE id = ?").get(id);
  }

  function isDuplicate(clinicId, waId) {
    return Boolean(
      waId && db.prepare("SELECT 1 FROM wa_messages WHERE clinic_id = ? AND wa_id = ? LIMIT 1").get(clinicId, waId),
    );
  }

  /** Mensagem recebida de um paciente/lead (qualquer provedor). */
  function handleInbound(clinicId, { phone, name, text, waId = null, meta = {}, jid = null }) {
    const body = String(text || "").trim().slice(0, 8000);
    if (!digitsOnly(phone) || !body) return null;
    if (isDuplicate(clinicId, waId)) return { duplicate: true };
    const isNew = !findContactByPhone(clinicId, phone);
    const contact = upsertContact(clinicId, { phone, name, jid });
    const message = insertMessage(clinicId, contact.id, { direction: "in", body, meta, waId, status: "received" });
    fireHook("onInbound", { clinicId, contactId: contact.id, text: body, mediaOnly: Boolean(meta?.media && !meta.media.caption), isNew });
    return { contactId: contact.id, messageId: message.id };
  }

  /** Resposta que o atendente mandou direto do celular: entra na conversa (so de contato que ja existe). */
  function recordOutgoingFromPhone(clinicId, { phone, text, waId }) {
    const body = String(text || "").trim();
    if (!body || isDuplicate(clinicId, waId)) return null;
    const contact = findContactByPhone(clinicId, phone);
    if (!contact) return null;
    fireHook("onHumanReply", { clinicId, contactId: contact.id });
    return insertMessage(clinicId, contact.id, {
      direction: "out",
      author: "Celular",
      body,
      meta: { fromPhone: true },
      waId: waId || null,
      status: "sent",
    });
  }

  // -------------------------------------------------------------------------
  // Envio
  // -------------------------------------------------------------------------

  async function sendViaProvider(clinicId, contact, text, { typing = false } = {}) {
    const provider = getConnection(clinicId).provider;
    const digits = digitsOnly(contact.phone);
    const cfg = getProviderConfig(clinicId, provider);

    try {
      if (provider === "baileys") {
        const s = sessions.get(clinicId);
        if (!s?.sock || s.status !== "connected") {
          return { sent: false, reason: "WhatsApp não conectado. Leia o QR em Conexões." };
        }
        const jid = contact.jid || `${digits}@s.whatsapp.net`;
        const result = await humanSend(s, jid, { text }, typing ? text.length : -1);
        if (result?.key?.id) rememberSent(s, result.key.id);
        return { sent: true, waId: result?.key?.id || null };
      }

      if (provider === "meta") {
        if (!cfg.phoneNumberId || !cfg.token) return { sent: false, reason: "API oficial não configurada." };
        const resp = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              messaging_product: "whatsapp",
              recipient_type: "individual",
              to: digits,
              type: "text",
              text: { preview_url: false, body: text },
            }),
            signal: AbortSignal.timeout(12000),
          },
        );
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) return { sent: false, reason: json?.error?.message || `Meta HTTP ${resp.status}` };
        return { sent: true, waId: json?.messages?.[0]?.id || null };
      }

      if (provider === "evolution") {
        const base = String(cfg.url || "").replace(/\/+$/, "");
        const resp = await gatewayFetch(`${base}/message/sendText/${encodeURIComponent(cfg.instancia)}`, {
          method: "POST",
          headers: { apikey: cfg.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({ number: digits, text }),
        });
        return resp.ok ? { sent: true } : { sent: false, reason: `Evolution HTTP ${resp.status}` };
      }

      if (provider === "zapi") {
        const headers = { "Content-Type": "application/json" };
        if (cfg.clientToken) headers["Client-Token"] = cfg.clientToken;
        const resp = await fetch(
          `https://api.z-api.io/instances/${encodeURIComponent(cfg.instancia)}/token/${encodeURIComponent(cfg.token)}/send-text`,
          { method: "POST", headers, body: JSON.stringify({ phone: digits, message: text }), signal: AbortSignal.timeout(12000) },
        );
        return resp.ok ? { sent: true } : { sent: false, reason: `Z-API HTTP ${resp.status}` };
      }

      if (provider === "uazapi") {
        const base = String(cfg.url || "").replace(/\/+$/, "");
        const resp = await gatewayFetch(`${base}/send/text`, {
          method: "POST",
          headers: { token: cfg.token, "Content-Type": "application/json" },
          body: JSON.stringify({ number: digits, text }),
        });
        return resp.ok ? { sent: true } : { sent: false, reason: `UAZAPI HTTP ${resp.status}` };
      }

      if (provider === "waha") {
        const base = String(cfg.url || "").replace(/\/+$/, "");
        const headers = { "Content-Type": "application/json" };
        if (cfg.apiKey) headers["X-Api-Key"] = cfg.apiKey;
        const resp = await gatewayFetch(`${base}/api/sendText`, {
          method: "POST",
          headers,
          body: JSON.stringify({ session: cfg.session || "default", chatId: `${digits}@c.us`, text }),
        });
        return resp.ok ? { sent: true } : { sent: false, reason: `WAHA HTTP ${resp.status}` };
      }
    } catch (err) {
      return { sent: false, reason: err?.message || "Erro de rede ao enviar." };
    }
    return { sent: false, reason: "Provedor não configurado." };
  }

  /**
   * Envia texto para um contato. A mensagem fica na conversa mesmo se o envio falhar
   * (marcada "não enviada", com o motivo), para o atendente ver e tentar de novo.
   */
  async function sendText(clinicId, contactId, text, { author = "", meta = {}, typing = false, userId = null, silentHuman = false } = {}) {
    const body = String(text || "").trim().slice(0, 4000);
    if (!body) throw Object.assign(new Error("Mensagem vazia."), { status: 400 });
    const contact = db.prepare("SELECT * FROM wa_contacts WHERE id = ? AND clinic_id = ?").get(contactId, clinicId);
    if (!contact) throw Object.assign(new Error("Conversa não encontrada."), { status: 404 });
    // Atendente (pessoa) respondeu: a IA sai de cena nesta conversa.
    if (author !== "IA" && !silentHuman) fireHook("onHumanReply", { clinicId, contactId: contact.id, userId });
    const result = await sendViaProvider(clinicId, contact, body, { typing });
    return insertMessage(clinicId, contact.id, {
      direction: "out",
      author,
      body,
      meta,
      waId: result.waId || null,
      status: result.sent ? "sent" : "failed",
      error: result.sent ? null : result.reason || "Não enviada.",
    });
  }

  // -------------------------------------------------------------------------
  // Baileys (QR) por clinica
  // -------------------------------------------------------------------------

  function rememberSent(s, id) {
    s.sentIds.add(id);
    if (s.sentIds.size > 1000) s.sentIds.delete(s.sentIds.values().next().value);
  }

  function humanSend(s, jid, content, textLength) {
    if (!s.queues.has(jid)) {
      if (s.queues.size > 500) s.queues.delete(s.queues.keys().next().value);
      s.queues.set(jid, createSendQueue());
    }
    return s.queues.get(jid)(async () => {
      if (!s.sock || s.status !== "connected") throw new Error("WhatsApp não conectado.");
      if (textLength >= 0) {
        try {
          await s.sock.sendPresenceUpdate("composing", jid);
        } catch {}
        await sleep(Math.min(TYPING_MAX_MS, 500 + textLength * TYPING_MS_PER_CHAR));
        try {
          await s.sock.sendPresenceUpdate("paused", jid);
        } catch {}
      }
      return s.sock.sendMessage(jid, content);
    });
  }

  async function readIncomingMedia(clinicId, m, downloadMediaMessage) {
    const msg = m.message;
    const doc = msg.documentMessage || msg.documentWithCaptionMessage?.message?.documentMessage;
    const kind = msg.audioMessage ? "audio" : msg.imageMessage ? "image" : doc ? "document" : null;
    if (!kind) return null;
    const part = msg.audioMessage || msg.imageMessage || doc;
    const mimetype = String(part.mimetype || "").split(";")[0];
    const size = Number(part.fileLength?.toString?.() ?? part.fileLength ?? 0);
    if (size > MAX_MEDIA_BYTES) {
      return { text: `📎 ${part.fileName || "Arquivo"} (${Math.round(size / 1048576)} MB): grande demais, veja no celular`, meta: {} };
    }
    const buffer = await downloadMediaMessage(m, "buffer", {});
    const dir = mediaDir(clinicId);
    fs.mkdirSync(dir, { recursive: true });
    const file = `wa_${String(m.key.id).replace(/[^\w-]/g, "").slice(0, 80)}.${MEDIA_EXT[mimetype] || "bin"}`;
    fs.writeFileSync(path.join(dir, file), buffer, { mode: 0o600 });
    const caption = String(part.caption || "").trim();
    if (kind === "audio") return { text: "🎤 Áudio", meta: { media: { kind, file, mimetype } } };
    if (kind === "image") return { text: caption || "📷 Imagem", meta: { media: { kind, file, mimetype, caption } } };
    return {
      text: caption || `📄 ${part.fileName || "Documento"}`,
      meta: { media: { kind, file, mimetype, fileName: String(part.fileName || "").slice(0, 160) } },
    };
  }

  async function connect(clinicId) {
    getConnection(clinicId);
    let s = sessions.get(clinicId);
    if (s && (s.status === "connecting" || s.status === "connected" || s.status === "qr")) return baileysState(clinicId);
    if (!s) {
      s = { sock: null, status: "disconnected", qrDataUrl: null, connectedUser: null, lastError: null, tries: 0, manualStop: false, sentIds: new Set(), queues: new Map() };
      sessions.set(clinicId, s);
    }
    s.manualStop = false;
    s.status = "connecting";
    s.qrDataUrl = null;
    s.lastError = null;

    try {
      const { mod, makeWASocket, pino, QRCode } = await loadBaileys();
      const { DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion, downloadMediaMessage } = mod;
      const dir = authDir(clinicId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const { state, saveCreds } = await useMultiFileAuthState(dir);
      let version;
      try {
        version = (await fetchLatestBaileysVersion()).version;
      } catch {
        version = undefined;
      }
      const sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: ["Attria", "Chrome", "1.0.0"],
        syncFullHistory: false,
      });
      s.sock = sock;
      sock.ev.on("creds.update", saveCreds);

      sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
        if (s.sock !== sock) return;
        if (qr) {
          s.status = "qr";
          try {
            s.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
          } catch (err) {
            s.lastError = err.message;
          }
        }
        if (connection === "open") {
          s.status = "connected";
          s.tries = 0;
          s.qrDataUrl = null;
          s.lastError = null;
          s.connectedUser = { id: sock?.user?.id || "", name: sock?.user?.name || "WhatsApp conectado" };
        }
        if (connection === "close") {
          const code = lastDisconnect?.error?.output?.statusCode;
          s.status = "disconnected";
          s.qrDataUrl = null;
          s.connectedUser = null;
          s.sock = null;
          if (code === DisconnectReason.loggedOut) {
            s.lastError = "Sessão desconectada no celular. Clique em Conectar para gerar novo QR.";
            fs.rmSync(dir, { recursive: true, force: true });
          } else if (!s.manualStop) {
            s.lastError = code === DisconnectReason.restartRequired ? null : `Conexão interrompida (código ${code || "?"}). Reconectando…`;
            s.tries += 1;
            const wait = code === DisconnectReason.restartRequired ? 500 : Math.min(30_000, 1000 * 2 ** Math.min(s.tries, 5));
            setTimeout(() => connect(clinicId).catch(() => {}), wait);
          }
        }
      });

      sock.ev.on("messages.upsert", async ({ messages, type }) => {
        if (type !== "notify" && type !== "append") return;
        for (const m of messages) {
          try {
            if (!m.message) continue;
            const remoteJid = m.key.remoteJid || "";
            if (!remoteJid || remoteJid.endsWith("@g.us") || remoteJid.endsWith("@broadcast") || remoteJid.endsWith("@newsletter")) continue;

            if (m.key.fromMe) {
              const outText = m.message.conversation || m.message.extendedTextMessage?.text || "";
              if (!outText.trim() || s.sentIds.has(m.key.id)) continue;
              const phone = remoteJid.endsWith("@lid")
                ? db.prepare("SELECT phone FROM wa_contacts WHERE clinic_id = ? AND jid = ?").get(clinicId, remoteJid)?.phone
                : remoteJid.replace(/[:@].+$/, "");
              if (phone) recordOutgoingFromPhone(clinicId, { phone, text: outText, waId: m.key.id });
              continue;
            }
            if (type !== "notify") continue;

            let body = m.message.conversation || m.message.extendedTextMessage?.text || "";
            let meta = {};
            if (!body.trim()) {
              let media = null;
              try {
                media = await readIncomingMedia(clinicId, m, downloadMediaMessage);
              } catch (err) {
                media = { text: "📎 Mídia recebida (não foi possível baixar)", meta: {} };
              }
              if (!media) continue;
              body = media.text;
              meta = media.meta;
            }
            // Contas novas chegam como @lid: o numero real vem em senderPn.
            const pnJid = remoteJid.endsWith("@lid") ? m.key.senderPn || remoteJid : remoteJid;
            const phone = pnJid.replace(/[:@].+$/, "");
            handleInbound(clinicId, {
              phone,
              name: m.pushName,
              text: body,
              waId: m.key.id,
              meta,
              jid: remoteJid,
            });
          } catch (err) {
            log.error?.("[whatsapp] erro ao processar mensagem:", err?.message || err);
          }
        }
      });
    } catch (err) {
      s.status = "disconnected";
      s.lastError = err?.message || "Falha ao iniciar o WhatsApp.";
    }
    return baileysState(clinicId);
  }

  async function disconnect(clinicId, { wipe = false } = {}) {
    const s = sessions.get(clinicId);
    if (s) {
      s.manualStop = true;
      try {
        if (s.sock) {
          if (wipe) await s.sock.logout().catch(() => {});
          s.sock.end(undefined);
        }
      } catch {}
      s.sock = null;
      s.status = "disconnected";
      s.qrDataUrl = null;
      s.connectedUser = null;
    }
    if (wipe) fs.rmSync(authDir(clinicId), { recursive: true, force: true });
    return baileysState(clinicId);
  }

  /** Ao subir o servidor: reconecta as clinicas que ja tinham lido o QR. */
  async function resumeSavedSessions() {
    const rows = db.prepare("SELECT clinic_id FROM wa_connections WHERE provider = 'baileys'").all();
    for (const r of rows) {
      if (fs.existsSync(path.join(authDir(r.clinic_id), "creds.json"))) {
        connect(r.clinic_id).catch(() => {});
      }
    }
  }

  async function shutdown() {
    for (const clinicId of sessions.keys()) {
      const s = sessions.get(clinicId);
      s.manualStop = true;
      try {
        s.sock?.end(undefined);
      } catch {}
    }
    sessions.clear();
  }

  function mediaFilePath(clinicId, file) {
    if (!MEDIA_FILE_RE.test(String(file || ""))) return null;
    const full = path.join(mediaDir(clinicId), file);
    return fs.existsSync(full) ? full : null;
  }

  // -------------------------------------------------------------------------
  // Webhook (API oficial + gateways)
  // -------------------------------------------------------------------------

  function checkWebhookAuth(clinicId, req) {
    const conn = db.prepare("SELECT * FROM wa_connections WHERE clinic_id = ?").get(clinicId);
    if (!conn) return { ok: false };
    const meta = getProviderConfig(clinicId, "meta");
    const sig = String(req.headers["x-hub-signature-256"] || "");
    // Com App Secret, tudo que vem no formato da Meta (ou com o header de assinatura) só entra
    // com HMAC válido. Sem isso, o token da URL (que aparece em log de proxy) bastava para
    // injetar mensagem falsa "da Meta". Gateways (WAHA, Evolution) seguem pelo token.
    const body = req.body || {};
    const formatoMeta = Boolean(sig) || body.object === "whatsapp_business_account" || Array.isArray(body.entry);
    if (meta.appSecret && formatoMeta) {
      if (!sig || !req.rawBody) return { ok: false, conn };
      const expected = "sha256=" + crypto.createHmac("sha256", meta.appSecret).update(req.rawBody).digest("hex");
      const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
      return { ok, conn };
    }
    const provided = Buffer.from(String(req.query?.token || req.headers["x-pulso-token"] || ""));
    const expected = Buffer.from(conn.webhook_token);
    return { ok: provided.length === expected.length && crypto.timingSafeEqual(provided, expected), conn };
  }

  function verifyMetaChallenge(clinicId, query) {
    const meta = getProviderConfig(clinicId, "meta");
    if (query["hub.mode"] === "subscribe" && meta.verifyToken && query["hub.verify_token"] === meta.verifyToken) {
      return String(query["hub.challenge"] || "");
    }
    return null;
  }

  /** Le o payload de qualquer provedor e grava as mensagens recebidas. Devolve quantas entraram. */
  function ingestWebhook(clinicId, body = {}) {
    let count = 0;
    const take = (r) => {
      if (r && !r.duplicate) count += 1;
    };

    // 1) Meta Cloud API
    if (Array.isArray(body.entry)) {
      for (const entry of body.entry) {
        for (const change of entry.changes || []) {
          const val = change.value || {};
          for (const msg of val.messages || []) {
            const from = digitsOnly(msg.from);
            const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || "";
            if (!from || !text) continue;
            const name = (val.contacts || []).find((c) => digitsOnly(c.wa_id) === from)?.profile?.name || from;
            take(handleInbound(clinicId, { phone: from, name, text, waId: msg.id }));
          }
        }
      }
      return count;
    }

    // 2) WAHA
    if (typeof body.event === "string" && body.payload && typeof body.payload === "object") {
      const p = body.payload;
      const jid = String(p.from || "");
      const direct = jid.endsWith("@c.us") || jid.endsWith("@s.whatsapp.net");
      if (body.event === "message" && !p.fromMe && direct && p.body) {
        take(
          handleInbound(clinicId, {
            phone: jid.split("@")[0],
            name: p._data?.notifyName || p._data?.pushName || "",
            text: String(p.body),
            waId: p.id,
          }),
        );
      }
      return count;
    }

    // 3) Evolution / Z-API / UAZAPI
    const phone = digitsOnly(body.phone || body.from || body.data?.key?.remoteJid || "");
    const text =
      body.text?.message ||
      body.message?.conversation ||
      body.data?.message?.conversation ||
      body.data?.message?.extendedTextMessage?.text ||
      (typeof body.body === "string" ? body.body : "") ||
      "";
    const chat = String(body.data?.key?.remoteJid || body.message?.chatid || body.chatId || body.phone || body.from || "");
    const fromMe = Boolean(body.fromMe || body.data?.key?.fromMe || body.message?.fromMe);
    const notChat =
      Boolean(body.isGroup || body.message?.isGroup) || /@g\.us$|@broadcast$|@newsletter$|-group$/i.test(chat);
    if (!fromMe && !notChat && phone && text) {
      take(
        handleInbound(clinicId, {
          phone,
          name: body.pushName || body.senderName || "",
          text: String(text),
          waId: body.data?.key?.id || body.messageId || body.id || null,
        }),
      );
    }
    return count;
  }

  return {
    setHooks,
    getConnection,
    getPublicConfig,
    saveConfig,
    setActiveProvider,
    rotateWebhookToken,
    getStatus,
    connect,
    disconnect,
    resumeSavedSessions,
    shutdown,
    upsertContact,
    insertMessage,
    handleInbound,
    sendText,
    mediaFilePath,
    checkWebhookAuth,
    verifyMetaChallenge,
    ingestWebhook,
  };
}
