import crypto from "node:crypto";
import { ensureDemoDay } from "./demo-day.mjs";
import express from "express";
import {
  getDummyPasswordHash,
  hashPassword,
  hashSecret,
  makeId,
  makeToken,
  passwordNeedsRehash,
  safeJsonParse,
  verifyPassword,
  verifyPasswordAsync,
} from "./db.mjs";
import {
  DEMO_EMAIL,
  LEGACY_DEMO_PASSWORD,
  demoPassword,
  audit,
  checkSetupToken,
  getClientIp,
  getSessionPolicy,
  getSetupToken,
  isDemoEnabled,
  isSetupTokenRequired,
  lembrarOrigem,
} from "./security.mjs";

import { decryptSecret, encryptSecret } from "./secrets.mjs";
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  verifyTotpCode,
} from "./totp.mjs";

export { getClientIp } from "./security.mjs";

export const SESSION_COOKIE_NAME = "pulso_session";
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 min
const RATE_LIMIT_MAX_ATTEMPTS = 12;
const LOGIN_MAX_FAILS_PER_ACCOUNT = 8; // por conta, de qualquer IP
const LOGIN_MAX_FAILS_PER_IP = 30; // por IP, somando todas as contas
const MIN_PASSWORD_LENGTH = 10;
const LAST_SEEN_WRITE_INTERVAL_MS = 60 * 1000;

export function createRateLimiter({
  windowMs = RATE_LIMIT_WINDOW_MS,
  maxAttempts = RATE_LIMIT_MAX_ATTEMPTS,
} = {}) {
  const buckets = new Map();

  function cleanup(now) {
    if (buckets.size < 250) return;
    for (const [key, entry] of buckets.entries()) {
      if (now - entry.windowStart >= windowMs) {
        buckets.delete(key);
      }
    }
  }

  return {
    check(key) {
      const now = Date.now();
      cleanup(now);
      const entry = buckets.get(key);
      if (!entry || now - entry.windowStart >= windowMs) {
        return { allowed: true, remaining: maxAttempts, retryAfterSec: 0 };
      }
      if (entry.count >= maxAttempts) {
        const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
        return { allowed: false, remaining: 0, retryAfterSec };
      }
      return { allowed: true, remaining: maxAttempts - entry.count, retryAfterSec: 0 };
    },
    hit(key) {
      const now = Date.now();
      const entry = buckets.get(key);
      if (!entry || now - entry.windowStart >= windowMs) {
        buckets.set(key, { count: 1, windowStart: now });
      } else {
        entry.count += 1;
      }
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

export function parseCookies(req) {
  const header = req.headers?.cookie;
  const result = {};
  if (!header || typeof header !== "string") return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

export function setSessionCookie(req, res, rawToken, maxAgeSeconds = getSessionPolicy().maxSeconds) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    // Strict: o cookie nunca acompanha requisicao iniciada por outro site.
    "SameSite=Strict",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  // req.secure respeita o "trust proxy" (antes o X-Forwarded-Proto era aceito de qualquer um).
  if (req.secure) {
    parts.push("Secure");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(req, res) {
  setSessionCookie(req, res, "", 0);
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    defaultClinicId: user.default_clinic_id || null,
    avatarUrl: user.avatar_url || "",
    totpEnabled: Boolean(user.totp_enabled),
    totpVerifiedAt: user.totp_verified_at || null,
    createdAt: user.created_at,
  };
}

// ---------------------------------------------------------------------------
// Isolamento multi-clinica: cada usuario so enxerga as clinicas em que e membro.
// ---------------------------------------------------------------------------

export function getMembershipRole(db, userId, clinicId) {
  if (!userId || !clinicId) return null;
  const row = db
    .prepare("SELECT role FROM clinic_members WHERE user_id = ? AND clinic_id = ? LIMIT 1")
    .get(userId, clinicId);
  return row ? row.role : null;
}

export function addClinicMember(db, userId, clinicId, role = "owner") {
  db.prepare(
    "INSERT OR IGNORE INTO clinic_members (user_id, clinic_id, role, created_at) VALUES (?, ?, ?, ?)",
  ).run(userId, clinicId, role, new Date().toISOString());
}

export function listClinicsForUser(db, userId) {
  if (!userId) return [];
  return db
    .prepare(`
      SELECT c.id, c.slug, c.name, c.specialty, c.logo_url, c.palette, c.primary_color, c.city, c.state, c.is_demo,
             m.role AS member_role, m.accesses AS member_accesses, m.professional_id AS member_professional_id
      FROM clinics c
      JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
      ORDER BY c.is_demo DESC, c.created_at ASC
    `)
    .all(userId)
    .map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      specialty: c.specialty,
      logoUrl: c.logo_url || "",
      palette: c.palette,
      primaryColor: c.primary_color,
      city: c.city,
      state: c.state,
      isDemo: Boolean(c.is_demo),
      role: c.member_role,
      accesses: [...parseAccesses(c.member_accesses, c.member_role, c.member_professional_id)],
      professionalId: c.member_professional_id || null,
    }));
}

function pickDefaultClinicId(db, user, clinics) {
  const preferred = user?.defaultClinicId || user?.default_clinic_id;
  // Quem já tem clínica de verdade entra nela, não na de exemplo (senão o primeiro acesso
  // de uma clínica criada e não terminada nunca aparece).
  let reais = [];
  try {
    const ids = clinics.map((c) => c.id);
    if (ids.length) {
      reais = db
        .prepare(`SELECT id FROM clinics WHERE id IN (${ids.map(() => "?").join(",")}) AND COALESCE(exemplo, 0) = 0`)
        .all(...ids)
        .map((r) => r.id);
    }
  } catch {
    reais = [];
  }
  if (preferred && clinics.some((c) => c.id === preferred) && (!reais.length || reais.includes(preferred))) return preferred;
  return clinics.find((c) => reais.includes(c.id))?.id || clinics[0]?.id || null;
}

/**
 * Resolve a clinica ativa SOMENTE entre as clinicas do usuario logado.
 * Retorna { clinic } ou { error: 403|404 }.
 */
export function resolveClinicForUser(db, req) {
  const userId = req.user?.id;
  const requested = String(
    req.query?.clinicId || req.headers?.["x-clinic-id"] || req.body?.clinicId || "",
  ).trim();

  if (requested) {
    const found = db
      .prepare(`
        SELECT c.* FROM clinics c
        JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
        WHERE c.id = ? OR c.slug = ?
        LIMIT 1
      `)
      .get(userId, requested, requested);
    // Mesma resposta para "nao existe" e "nao e sua": nao revela ids de outras clinicas.
    if (!found) return { error: 403 };
    return { clinic: found };
  }

  const fallback =
    (req.user?.defaultClinicId &&
      db
        .prepare(`
          SELECT c.* FROM clinics c
          JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
          WHERE c.id = ? LIMIT 1
        `)
        .get(userId, req.user.defaultClinicId)) ||
    db
      .prepare(`
        SELECT c.* FROM clinics c
        JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
        ORDER BY c.is_demo DESC, c.created_at ASC LIMIT 1
      `)
      .get(userId);
  return fallback ? { clinic: fallback } : { error: 404 };
}

/*
 * Acessos por equipe (no espirito das lotacoes do PEC/e-SUS APS). Uma pessoa pode ter varios.
 * - recepcao: agenda, fila, conversas, cadastro, tarefas, baixa do pagamento do dia. Nunca prontuario.
 * - enfermagem: fila, escuta inicial, prontuario.
 * - profissional: fila, atendimento, prontuario, exames.
 * - gestao: tudo (dono e administrador).
 * O seletor de espaco do painel e so interface: aqui vale a soma dos acessos da pessoa.
 */
export const ACCESSES = ["recepcao", "enfermagem", "profissional", "gestao"];

export function parseAccesses(raw, role, professionalId = null) {
  const list = String(raw || "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => ACCESSES.includes(a));
  const set = new Set(list);
  if (set.size === 0) {
    if (role === "atendente") set.add("recepcao");
    else {
      set.add("gestao");
      if (professionalId) set.add("profissional");
    }
  }
  // O dono nunca perde a gestao da propria clinica.
  if (role === "owner") set.add("gestao");
  return set;
}

export function getMembership(db, userId, clinicId) {
  if (!userId || !clinicId) return null;
  const row = db
    .prepare("SELECT role, accesses, professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ? LIMIT 1")
    .get(userId, clinicId);
  if (!row) return null;
  return {
    role: row.role,
    professionalId: row.professional_id || null,
    accesses: parseAccesses(row.accesses, row.role, row.professional_id),
  };
}

/** Quem pode ver dado clinico (prontuario, alergia, queixa, sinais vitais, resultado de exame). */
export function hasClinicalAccess(req) {
  const a = req.clinicAccesses;
  return Boolean(a && (a.has("gestao") || a.has("profissional") || a.has("enfermagem")));
}

export function hasAccess(req, ...names) {
  const a = req.clinicAccesses;
  return Boolean(a && (a.has("gestao") || names.some((n) => a.has(n))));
}

/** Rotas de /api/admin que cada acesso alcanca. Gestao alcanca tudo. */
export function isAllowedByAccess(req) {
  const a = req.clinicAccesses || new Set();
  if (a.has("gestao")) return true;
  const path = String(req.originalUrl || "").split("?")[0].replace(/^\/api\/admin/, "") || "/";
  const m = req.method;
  const R = a.has("recepcao");
  const clinical = a.has("profissional") || a.has("enfermagem");

  if (path === "/context") return m === "GET";
  // Fila, tarefas, exames e anexos: o roteador de atendimento confere acesso por acao.
  if (/^\/(fila|tarefas|exames|anexos)(\/|$)/.test(path)) return true;
  if (path === "/patients") return m === "GET" || m === "POST";
  // Ficha: recepcao recebe a versao sem dado clinico e nao grava campo clinico (ver filtros).
  if (/^\/patients\/[^/]+$/.test(path)) return m === "GET" || m === "PATCH";
  if (/^\/patients\/[^/]+\/stage$/.test(path)) return R;
  if (/^\/patients\/[^/]+\/(notes|allergies|medications)(\/|$)/.test(path)) return clinical;
  if (/^\/certificates(\/|$)/.test(path)) return clinical;
  if (/^\/patients\/[^/]+\/break-glass$/.test(path)) return m === "POST" && clinical;
  // Problemas do paciente: enfermagem vê; quem atende abre, resolve e reabre.
  if (/^\/patients\/[^/]+\/problemas(\/|$)/.test(path)) return m === "GET" ? clinical : a.has("profissional");
  if (/^\/patients\/[^/]+\/proposals$/.test(path) || /^\/proposals(\/|$)/.test(path)) return R || a.has("profissional");
  if (path === "/appointments" || path.startsWith("/appointments/")) {
    if (R) return true;
    return m === "GET";
  }
  if (path.startsWith("/whatsapp/")) return R;
  if (/^\/sus\/(search|procedures|cids)(\/|$)/.test(path)) return clinical;
  // Conferir se o SUS aceita o procedimento (idade, sexo, CID, profissão) antes de faturar.
  if (path === "/sus/validate") return m === "POST" && clinical;
  // Meu perfil: cada pessoa vê e ajusta os próprios dados.
  if (path === "/me/perfil") return m === "GET" || m === "PUT";
  // Minha foto: cada pessoa troca a própria (quem atende troca também a do site).
  if (path === "/midia/minha-foto") return m === "POST";
  if (path === "/clinic-services") return m === "GET" && (clinical || R);
  // Recepção fecha contrato com paciente e cobra as parcelas no Pix (o roteador barra convênio).
  if (path === "/contracts") return R && (m === "GET" || m === "POST");
  if (/^\/contracts\/[^/]+$/.test(path) && path !== "/contracts/payers") return R && (m === "GET" || m === "PUT" || m === "DELETE");
  if (/^\/contracts\/[^/]+\/(status|parcelas\/[^/]+\/(pix|recebido))$/.test(path)) return R && m === "POST";
  if (path === "/finance/pix-charge") return R && m === "POST";
  // Caixa de hoje da recepção (o que ela recebeu, por forma de pagamento).
  if (path === "/caixa/hoje") return R && m === "GET";
  // Link da TV com o código (a rota confere se a pessoa é da recepção/gestão daquela clínica).
  if (path === "/tv/chave") return m === "GET";
  // Preço dos serviços para montar o pacote do contrato (só leitura).
  if (path === "/studio/services") return R && m === "GET";
  // Agenda: lista de convênios ativos para escolher quem paga o atendimento.
  if (path === "/contracts/payers") return m === "GET" && (R || clinical);
  return false;
}

function roleGuard(db, req, res, next) {
  if (!isAllowedByAccess(req)) {
    audit(db, req, "access.denied_role", { meta: { accesses: [...(req.clinicAccesses || [])] }, status: 403 });
    return res.status(403).json({ error: "Seu acesso nesta clínica não inclui esta área.", code: "ROLE_FORBIDDEN" });
  }
  return next();
}

export const VER_COMO = ["recepcao", "enfermagem", "profissional"];

/**
 * Modo visitante: a gestão vê o sistema como uma equipe (cabeçalho X-Pulso-Ver-Como).
 * O servidor passa a tratar a requisição com os acessos dessa equipe, então o que aparece é o que ela vê de verdade.
 * Só para olhar: nada é gravado nesse modo.
 */
function applyVerComo(db, req) {
  const ver = String(req.headers?.["x-pulso-ver-como"] || "").trim();
  if (!ver) return null;
  if (!req.clinicAccesses.has("gestao") || !VER_COMO.includes(ver)) {
    return { status: 403, body: { error: "Só a gestão usa o modo visitante.", code: "VISITOR_FORBIDDEN" } };
  }
  req.verComo = ver;
  req.clinicAccesses = new Set([ver]);
  req.clinicRole = "atendente";
  if (ver === "profissional") {
    const wanted = String(req.headers?.["x-pulso-ver-como-prof"] || "").trim();
    const prof =
      (wanted && db.prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ? AND active = 1").get(wanted, req.clinic.id)) ||
      db.prepare("SELECT id FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY name LIMIT 1").get(req.clinic.id);
    req.professionalId = prof?.id || null;
  } else {
    req.professionalId = null;
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return { status: 403, body: { error: "Modo visitante: aqui é só para ver. Saia do modo visitante para fazer alterações.", code: "VISITOR_READ_ONLY" } };
  }
  return null;
}

export function createActiveClinicMiddleware(db) {
  return function activeClinic(req, res, next) {
    if (req.clinic) return roleGuard(db, req, res, next);
    const result = resolveClinicForUser(db, req);
    if (result.clinic) {
      req.clinic = result.clinic;
      const membership = getMembership(db, req.user?.id, result.clinic.id);
      req.clinicRole = membership?.role || null;
      req.clinicAccesses = membership?.accesses || new Set();
      req.professionalId = membership?.professionalId || null;
      const visitor = applyVerComo(db, req);
      if (visitor) return res.status(visitor.status).json(visitor.body);
      return roleGuard(db, req, res, next);
    }
    if (result.error === 403) {
      audit(db, req, "access.denied_clinic", {
        meta: { requested: String(req.headers?.["x-clinic-id"] || req.query?.clinicId || "").slice(0, 80) },
        status: 403,
      });
      return res.status(403).json({
        error: "Voce nao tem acesso a esta clinica.",
        code: "CLINIC_FORBIDDEN",
      });
    }
    return res.status(404).json({
      error: "Nenhuma clinica vinculada a sua conta.",
      code: "CLINIC_NOT_FOUND",
    });
  };
}

// ---------------------------------------------------------------------------
// Sessoes
// ---------------------------------------------------------------------------

export function createSession(db, userId, req) {
  // Quem entra é da equipe: o endereço por onde entrou vira o dos links que vão para o paciente.
  if (req) lembrarOrigem(db, req);
  const rawToken = makeToken(32);
  const tokenHash = hashSecret(rawToken);
  const now = new Date();
  const { maxSeconds } = getSessionPolicy();
  const expiresAt = new Date(now.getTime() + maxSeconds * 1000).toISOString();

  try {
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString());
  } catch {
    // ignora
  }

  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, expires_at, ip, user_agent, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    makeId("ses"),
    userId,
    tokenHash,
    expiresAt,
    getClientIp(req),
    String(req.headers["user-agent"] || "").slice(0, 200),
    now.toISOString(),
    now.toISOString(),
  );

  return { rawToken, expiresAt };
}

export function getSessionUser(db, req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = hashSecret(rawToken);
  const row = db
    .prepare(`
      SELECT
        s.id AS session_id,
        s.expires_at,
        s.last_seen_at,
        s.locked_at,
        s.created_at AS session_created_at,
        u.id, u.name, u.email, u.role, u.default_clinic_id, u.active, u.totp_enabled, u.totp_verified_at, u.created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
      LIMIT 1
    `)
    .get(tokenHash);

  if (!row || !row.active) return null;
  const now = Date.now();
  const lastSeen = new Date(row.last_seen_at || row.session_created_at).getTime();
  const expired = new Date(row.expires_at).getTime() <= now;
  const idle = now - lastSeen > getSessionPolicy().idleMs;
  if (expired || idle) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
    return null;
  }
  if (!row.locked_at && now - lastSeen > LAST_SEEN_WRITE_INTERVAL_MS) {
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.session_id);
  }

  return {
    sessionId: row.session_id,
    locked: Boolean(row.locked_at),
    lockedAt: row.locked_at || null,
    user: sanitizeUser(row),
  };
}

// ---------------------------------------------------------------------------
// Chaves de API v1
// ---------------------------------------------------------------------------

export function authenticateApiKey(db, req) {
  const authHeader = String(req.headers.authorization || "");
  const headerKey = String(req.headers["x-api-key"] || "");
  let rawKey = "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    rawKey = authHeader.slice(7).trim();
  } else if (headerKey.trim()) {
    rawKey = headerKey.trim();
  }
  if (!rawKey || !rawKey.startsWith("pls_")) return null;

  const keyHash = hashSecret(rawKey);
  const row = db
    .prepare(`
      SELECT id, clinic_id, name, key_prefix, scopes_json, active
      FROM api_keys
      WHERE key_hash = ? AND active = 1
      LIMIT 1
    `)
    .get(keyHash);

  if (!row) return null;

  try {
    db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      row.id,
    );
  } catch {
    // ignora
  }

  return {
    id: row.id,
    clinicId: row.clinic_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: safeJsonParse(row.scopes_json, ["read", "write"]),
  };
}

export function createRequireAuth(db) {
  return function requireAuth(req, res, next) {
    const session = getSessionUser(db, req);
    if (session) {
      if (session.locked) {
        return res.status(423).json({
          error: "Sessão clínica bloqueada. Informe sua senha para desbloquear.",
          code: "SESSION_LOCKED",
          locked: true,
          lockedAt: session.lockedAt,
        });
      }
      req.user = session.user;
      req.sessionId = session.sessionId;
      return next();
    }
    return res.status(401).json({
      error: "Sessao expirada ou nao autenticada. Faca login para continuar.",
      code: "UNAUTHORIZED",
    });
  };
}

// Chave errada em sequência (adivinhação): 20 tentativas por IP a cada 10 minutos.
const apiKeyFailures = createRateLimiter({ windowMs: 10 * 60 * 1000, maxAttempts: 20 });

export function createRequireApiKey(db, requiredScope = "read") {
  return function requireApiKey(req, res, next) {
    const ipKey = `apikey:${getClientIp(req)}`;
    const limite = apiKeyFailures.check(ipKey);
    if (!limite.allowed) {
      res.setHeader("Retry-After", String(limite.retryAfterSec));
      return res.status(429).json({ error: "Muitas tentativas com chave inválida. Espere alguns minutos.", code: "RATE_LIMITED" });
    }
    const apiKey = authenticateApiKey(db, req);
    if (!apiKey) {
      apiKeyFailures.hit(ipKey);
      return res.status(401).json({
        error: "Chave API ausente ou invalida. Envie Authorization: Bearer pls_...",
        code: "INVALID_API_KEY",
      });
    }
    if (requiredScope && !apiKey.scopes.includes(requiredScope) && !apiKey.scopes.includes("*")) {
      return res.status(403).json({
        error: `Esta chave API nao possui permissao '${requiredScope}'.`,
        code: "INSUFFICIENT_SCOPE",
      });
    }
    req.apiKey = apiKey;
    return next();
  };
}

// ---------------------------------------------------------------------------
// Endurecimento na inicializacao
// ---------------------------------------------------------------------------

/**
 * Fora do modo demo: desativa a conta demo se ela ainda usa a senha publica e,
 * se a instalacao ainda nao tem dono, imprime o codigo de instalacao no log.
 */
/**
 * Equipe de demonstração: uma pessoa de cada acesso na clínica demo, para ver o
 * Attria como a recepção, a enfermagem e o médico veem. Não têm senha conhecida
 * (senha aleatória): só entram pelo botão da demo, e só com o modo demo ligado.
 */
export const DEMO_TEAM = {
  recepcao: { id: "usr_demo_recepcao", email: "recepcao@demo.pulso.clinic", name: "Rita Souza", accesses: "recepcao", professionalId: null },
  enfermagem: { id: "usr_demo_enfermagem", email: "enfermagem@demo.pulso.clinic", name: "Enf. Lia Martins", accesses: "enfermagem", professionalId: null },
  medico: { id: "usr_demo_medico", email: "medico@demo.pulso.clinic", name: "Dr. Rafael Nogueira", accesses: "profissional", professionalId: "prof_rafael", profSeed: { role: "Cardiologista", cbo: "2251-20", specialtyKey: "cardiologia", registry: "CRM-SP 164210", room: "Consultório 02" } },
  clinico: { id: "usr_demo_clinico", email: "clinico@demo.pulso.clinic", name: "Dra. Helena Vilar", accesses: "profissional", professionalId: "prof_helena", profSeed: { role: "Médica Clínica", cbo: "2251-25", specialtyKey: "geral", registry: "CRM-SP 148920", room: "Consultório 01" } },
  cardiologia: { id: "usr_demo_cardiologia", email: "cardiologia@demo.pulso.clinic", name: "Dr. Rafael Nogueira", accesses: "profissional", professionalId: "prof_rafael", profSeed: { role: "Cardiologista", cbo: "2251-20", specialtyKey: "cardiologia", registry: "CRM-SP 164210", room: "Consultório 02" } },
  dentista: { id: "usr_demo_dentista", email: "dentista@demo.pulso.clinic", name: "Dra. Camila Duarte", accesses: "profissional", professionalId: "prof_camila", profSeed: { role: "Cirurgiã-Dentista", cbo: "2232-08", specialtyKey: "odontologia", registry: "CRO-SP 98421", room: "Consultório Odonto 03" } },
  fisioterapia: { id: "usr_demo_fisioterapia", email: "fisioterapia@demo.pulso.clinic", name: "Dr. Lucas Andrade", accesses: "profissional", professionalId: "prof_lucas", profSeed: { role: "Fisioterapeuta", cbo: "2236-05", specialtyKey: "fisioterapia", registry: "CREFITO-3 142890-F", room: "Sala Fisio 04" } },
};
const DEMO_CLINIC_ID = "cli_helena";

function ensureDemoMember(db, key) {
  const p = DEMO_TEAM[key];
  if (!p) return null;
  if (!db.prepare("SELECT 1 FROM clinics WHERE id = ?").get(DEMO_CLINIC_ID)) return null;
  let prof = p.professionalId ? db.prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ?").get(p.professionalId, DEMO_CLINIC_ID) : null;
  if (p.professionalId && p.profSeed) {
    const nowProf = new Date().toISOString();
    if (!prof) {
      db.prepare(`
        INSERT INTO professionals (id, clinic_id, name, role, cbo_code, specialty_key, registry, bio, avatar_url, room_name, commission_pct, slot_interval_min, schedule_json, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', '/clinica/medico-2.webp', ?, 45, 30, '{}', 1, ?)
      `).run(p.professionalId, DEMO_CLINIC_ID, p.name, p.profSeed.role, p.profSeed.cbo, p.profSeed.specialtyKey, p.profSeed.registry, p.profSeed.room, nowProf);
      prof = { id: p.professionalId };
    } else {
      db.prepare("UPDATE professionals SET cbo_code = COALESCE(NULLIF(cbo_code, ''), ?), specialty_key = COALESCE(NULLIF(specialty_key, ''), ?) WHERE id = ?")
        .run(p.profSeed.cbo, p.profSeed.specialtyKey, p.professionalId);
    }
  }
  const now = new Date().toISOString();
  let row = db.prepare("SELECT * FROM users WHERE id = ?").get(p.id);
  if (!row) {
    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at)
      VALUES (?, ?, ?, ?, 'atendente', ?, 1, ?)
    `).run(p.id, p.name, p.email, hashPassword(crypto.randomBytes(24).toString("base64url")), DEMO_CLINIC_ID, now);
  } else if (!row.active) {
    db.prepare("UPDATE users SET active = 1 WHERE id = ?").run(p.id);
  }
  db.prepare(`
    INSERT INTO clinic_members (user_id, clinic_id, role, accesses, professional_id, created_at)
    VALUES (?, ?, 'atendente', ?, ?, ?)
    ON CONFLICT(user_id, clinic_id) DO UPDATE SET accesses = excluded.accesses, professional_id = excluded.professional_id
  `).run(p.id, DEMO_CLINIC_ID, p.accesses, prof ? p.professionalId : null, now);
  return db.prepare("SELECT * FROM users WHERE id = ?").get(p.id);
}

export function hardenInstallation(db, { log = console } = {}) {
  // Conta demo de versao antiga, com a senha publica de antes: troca a senha (demo ligada)
  // ou desativa (demo desligada, logo abaixo). Ninguem entra mais com a senha conhecida.
  const antiga = db.prepare("SELECT id, password_hash FROM users WHERE lower(email) = ? LIMIT 1").get(DEMO_EMAIL);
  if (antiga && isDemoEnabled() && verifyPassword(LEGACY_DEMO_PASSWORD, antiga.password_hash)) {
    const nova = demoPassword();
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(nova), antiga.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(antiga.id);
    log.log?.(`[pulso] A conta demo usava a senha publica antiga e ganhou uma nova: ${DEMO_EMAIL} / ${nova}`);
  }
  if (!isDemoEnabled()) {
    // Equipe da demo fora do ar quando a demo está desligada.
    for (const p of Object.values(DEMO_TEAM)) {
      db.prepare("UPDATE users SET active = 0 WHERE id = ? AND active = 1").run(p.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(p.id);
    }
    const demo = db
      .prepare("SELECT id, password_hash FROM users WHERE lower(email) = ? AND active = 1 LIMIT 1")
      .get(DEMO_EMAIL);
    if (demo && verifyPassword(LEGACY_DEMO_PASSWORD, demo.password_hash)) {
      db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(demo.id);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(demo.id);
      log.warn?.(
        `[pulso] Conta demo ${DEMO_EMAIL} (senha publica) foi DESATIVADA porque o modo demo esta desligado.`,
      );
    }
  }
  const activeUsers = db.prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1").get()?.n || 0;
  const totalUsers = db.prepare("SELECT COUNT(*) AS n FROM users").get()?.n || 0;
  if (totalUsers === 0 && isSetupTokenRequired()) {
    log.log?.(
      `\n[pulso] Instalacao sem administrador. Codigo de instalacao: ${getSetupToken()}\n` +
        "        Abra /admin e informe esse codigo para criar a conta dona.\n",
    );
  } else if (activeUsers === 0 && totalUsers > 0) {
    log.warn?.(
      "[pulso] Nenhum usuario ativo. Crie um com: node scripts/usuario.mjs --email voce@clinica.com --senha 'SuaSenhaForte'",
    );
  }
}

// ---------------------------------------------------------------------------
// Rotas /api/auth
// ---------------------------------------------------------------------------

function tooMany(res, retryAfterSec, message) {
  res.setHeader("Retry-After", String(retryAfterSec));
  return res.status(429).json({
    error: message || `Muitas tentativas de acesso. Tente novamente em ${retryAfterSec} segundos.`,
    code: "RATE_LIMITED",
    retryAfterSec,
  });
}

export function createAuthRouter(db, { rateLimiter = createRateLimiter() } = {}) {
  const router = express.Router();
  const accountLimiter = createRateLimiter({ maxAttempts: LOGIN_MAX_FAILS_PER_ACCOUNT });
  const ipLimiter = createRateLimiter({ maxAttempts: LOGIN_MAX_FAILS_PER_IP });

  function getAuthMeta() {
    const userCount = db.prepare("SELECT COUNT(*) AS total FROM users").get()?.total || 0;
    const demoUser = db
      .prepare("SELECT id FROM users WHERE lower(email) = ? AND active = 1 LIMIT 1")
      .get(DEMO_EMAIL);
    return {
      needsSetup: userCount === 0,
      setupTokenRequired: userCount === 0 && isSetupTokenRequired(),
      demoAvailable: isDemoEnabled() && Boolean(demoUser),
      // Pessoas da equipe demo que dá para "ser" no login (só com a clínica demo).
      demoRoles:
        isDemoEnabled() && demoUser && db.prepare("SELECT 1 FROM clinics WHERE id = ?").get(DEMO_CLINIC_ID)
          ? ["gestao", ...Object.keys(DEMO_TEAM)]
          : [],
    };
  }

  function authPayload(userRow) {
    const user = sanitizeUser(userRow);
    // Sem foto própria: quem atende usa a foto que a clínica já mostra no site.
    if (!user.avatarUrl) {
      const prof = db
        .prepare(`
          SELECT p.avatar_url FROM clinic_members m JOIN professionals p ON p.id = m.professional_id
          WHERE m.user_id = ? AND p.avatar_url != '' ORDER BY (m.clinic_id = ?) DESC LIMIT 1
        `)
        .get(user.id, user.defaultClinicId || "");
      if (prof?.avatar_url) user.avatarUrl = prof.avatar_url;
    }
    const clinics = listClinicsForUser(db, user.id);
    return {
      authenticated: true,
      user,
      clinics,
      activeClinicId: pickDefaultClinicId(db, user, clinics),
    };
  }

  router.get("/me", (req, res) => {
    const meta = getAuthMeta();
    const session = getSessionUser(db, req);
    if (!session) {
      return res.json({ authenticated: false, user: null, ...meta });
    }
    const clinics = listClinicsForUser(db, session.user.id);
    return res.json({
      authenticated: true,
      locked: session.locked,
      lockedAt: session.lockedAt,
      user: session.user,
      clinics,
      activeClinicId: pickDefaultClinicId(db, session.user, clinics),
      ...meta,
    });
  });

  router.post("/setup", (req, res) => {
    const ip = getClientIp(req);
    const gate = ipLimiter.check(`setup:${ip}`);
    if (!gate.allowed) return tooMany(res, gate.retryAfterSec);

    const existingCount = db.prepare("SELECT COUNT(*) AS total FROM users").get()?.total || 0;
    if (existingCount > 0) {
      return res.status(409).json({
        error: "O administrador inicial ja foi configurado. Use a tela de login.",
        code: "ALREADY_CONFIGURED",
      });
    }

    if (!checkSetupToken(req.body?.setupToken)) {
      ipLimiter.hit(`setup:${ip}`);
      audit(db, req, "auth.setup_denied", { status: 403 });
      return res.status(403).json({
        error: "Codigo de instalacao invalido. Ele aparece no log do servidor ao iniciar.",
        code: "INVALID_SETUP_TOKEN",
      });
    }

    const name = String(req.body?.name || "").trim().slice(0, 120);
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 160);
    const password = String(req.body?.password || "");

    if (name.length < 2) {
      return res.status(400).json({ error: "Informe o nome do responsavel.", code: "INVALID_NAME" });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Informe um e-mail valido.", code: "INVALID_EMAIL" });
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 256) {
      return res.status(400).json({
        error: `A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
        code: "WEAK_PASSWORD",
      });
    }

    const firstClinic = db.prepare("SELECT id FROM clinics ORDER BY created_at ASC LIMIT 1").get();
    const userId = makeId("usr");
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, active, created_at)
      VALUES (?, ?, ?, ?, 'owner', ?, 1, ?)
    `).run(userId, name, email, hashPassword(password), firstClinic?.id || null, nowIso);

    // O dono da instalacao assume as clinicas que ja existem nela.
    for (const c of db.prepare("SELECT id FROM clinics").all()) addClinicMember(db, userId, c.id, "owner");

    const { rawToken } = createSession(db, userId, req);
    setSessionCookie(req, res, rawToken);
    audit(db, req, "auth.setup", { userId, status: 201 });

    const userRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
    return res.status(201).json(authPayload(userRow));
  });

  router.post("/login", async (req, res) => {
    const ip = getClientIp(req);
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 160);
    const password = String(req.body?.password || "").slice(0, 256);
    const ipKey = `login-ip:${ip}`;
    const accountKey = `login-acct:${email || "_"}`;

    const ipGate = ipLimiter.check(ipKey);
    if (!ipGate.allowed) return tooMany(res, ipGate.retryAfterSec);
    const accountGate = accountLimiter.check(accountKey);
    if (!accountGate.allowed) {
      audit(db, req, "auth.login_locked", { status: 429, meta: { email } });
      return tooMany(
        res,
        accountGate.retryAfterSec,
        `Conta bloqueada temporariamente por excesso de tentativas. Tente em ${accountGate.retryAfterSec} segundos.`,
      );
    }

    if (!email || !password) {
      ipLimiter.hit(ipKey);
      return res.status(400).json({
        error: "Informe e-mail e senha para entrar.",
        code: "MISSING_CREDENTIALS",
      });
    }

    const userRow = db
      .prepare("SELECT * FROM users WHERE lower(email) = ? AND active = 1 LIMIT 1")
      .get(email);

    // Sempre calcula um hash, mesmo sem usuario: tempo de resposta igual nos dois casos.
    const ok = await verifyPasswordAsync(password, userRow ? userRow.password_hash : getDummyPasswordHash());

    if (!userRow || !ok) {
      ipLimiter.hit(ipKey);
      accountLimiter.hit(accountKey);
      audit(db, req, "auth.login_failed", { userId: userRow?.id || null, status: 401, meta: { email } });
      return res.status(401).json({
        error: "E-mail ou senha incorretos.",
        code: "INVALID_CREDENTIALS",
      });
    }

    let mfaMethod = null;
    if (userRow.totp_enabled) {
      const rawCode = String(req.body?.totpCode || "").trim();
      if (!rawCode) {
        return res.status(401).json({
          error: "Informe o código de 6 dígitos do aplicativo autenticador (ou um código de recuperação).",
          code: "TOTP_REQUIRED",
          totpRequired: true,
        });
      }
      const secret = decryptSecret(userRow.totp_secret_enc);
      const totpRes = secret ? verifyTotpCode(secret, rawCode, { lastUsedStep: userRow.totp_last_step }) : { valid: false };
      if (totpRes.valid) {
        db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ?").run(totpRes.step, userRow.id);
        mfaMethod = "totp";
      } else {
        const norm = normalizeRecoveryCode(rawCode);
        const hashes = safeJsonParse(userRow.totp_recovery_hashes_json, []);
        const targetHash = norm.length >= 8 ? hashSecret(norm) : "";
        const idx = targetHash ? hashes.indexOf(targetHash) : -1;
        if (idx >= 0) {
          hashes.splice(idx, 1);
          db.prepare("UPDATE users SET totp_recovery_hashes_json = ? WHERE id = ?").run(JSON.stringify(hashes), userRow.id);
          mfaMethod = "recovery_code";
        } else {
          ipLimiter.hit(ipKey);
          accountLimiter.hit(accountKey);
          audit(db, req, "auth.totp_failed", { userId: userRow.id, status: 401, meta: { replayed: Boolean(totpRes.replayed) } });
          return res.status(401).json({
            error: totpRes.replayed
              ? "Este código de 6 dígitos já foi usado. Aguarde o próximo código."
              : "Código de autenticação inválido.",
            code: "INVALID_TOTP",
            totpRequired: true,
          });
        }
      }
    }

    accountLimiter.reset(accountKey);
    if (passwordNeedsRehash(userRow.password_hash)) {
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), userRow.id);
    }

    const { rawToken } = createSession(db, userRow.id, req);
    setSessionCookie(req, res, rawToken);
    audit(db, req, "auth.login", { userId: userRow.id, status: 200, meta: mfaMethod ? { mfa: mfaMethod } : {} });
    return res.json(authPayload(userRow));
  });

  router.post("/demo-login", (req, res) => {
    if (!isDemoEnabled()) {
      return res.status(403).json({
        error: "O acesso rapido de demonstracao esta desativado neste ambiente.",
        code: "DEMO_DISABLED",
      });
    }

    const ip = getClientIp(req);
    const rateKey = `demo:${ip}`;
    const gate = rateLimiter.check(rateKey);
    if (!gate.allowed) return tooMany(res, gate.retryAfterSec);

    // Somente a conta demo. Nunca cai para "o primeiro usuario" (isso entregaria o dono real).
    const owner = db
      .prepare("SELECT * FROM users WHERE lower(email) = ? AND active = 1 LIMIT 1")
      .get(DEMO_EMAIL);
    // Entrar como alguém da equipe demo (recepção, enfermagem, médico). Só se a dona demo existe.
    const as = String(req.body?.as || "").trim();
    if (as && as !== "gestao" && !DEMO_TEAM[as]) {
      return res.status(400).json({ error: "Escolha recepção, enfermagem ou médico.", code: "INVALID_DEMO_ROLE" });
    }
    const demoUser = owner && DEMO_TEAM[as] ? ensureDemoMember(db, as) : owner;

    if (!demoUser) {
      return res.status(404).json({
        error: "Nenhuma conta de demonstracao disponivel.",
        code: "DEMO_NOT_FOUND",
      });
    }

    rateLimiter.hit(rateKey);
    // Clínica demo sem ninguém marcado hoje: monta um dia com gente em cada etapa.
    try {
      ensureDemoDay(db);
    } catch {
      /* a demo abre mesmo sem o dia montado */
    }
    const { rawToken } = createSession(db, demoUser.id, req);
    setSessionCookie(req, res, rawToken);
    audit(db, req, "auth.demo_login", { userId: demoUser.id, status: 200 });
    return res.json(authPayload(demoUser));
  });

  router.post("/password", async (req, res) => {
    const session = getSessionUser(db, req);
    if (!session) {
      return res.status(401).json({ error: "Faca login para continuar.", code: "UNAUTHORIZED" });
    }
    const current = String(req.body?.currentPassword || "").slice(0, 256);
    const next = String(req.body?.newPassword || "");
    const accountKey = `login-acct:${String(session.user.email).toLowerCase()}`;
    const gate = accountLimiter.check(accountKey);
    if (!gate.allowed) return tooMany(res, gate.retryAfterSec);

    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(session.user.id);
    if (!row || !(await verifyPasswordAsync(current, row.password_hash))) {
      accountLimiter.hit(accountKey);
      audit(db, req, "auth.password_change_failed", { userId: session.user.id, status: 401 });
      return res.status(401).json({ error: "Senha atual incorreta.", code: "INVALID_CREDENTIALS" });
    }
    if (next.length < MIN_PASSWORD_LENGTH || next.length > 256) {
      return res.status(400).json({
        error: `A nova senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
        code: "WEAK_PASSWORD",
      });
    }
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(next), row.id);
    // Troca de senha derruba todas as outras sessoes (ex.: celular roubado).
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(row.id, session.sessionId);
    audit(db, req, "auth.password_changed", { userId: row.id, status: 200 });
    return res.json({ ok: true });
  });

  router.post("/logout", (req, res) => {
    const cookies = parseCookies(req);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      const session = getSessionUser(db, req);
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashSecret(rawToken));
      if (session) audit(db, req, "auth.logout", { userId: session.user.id, status: 200 });
    }
    clearSessionCookie(req, res);
    return res.json({ ok: true, authenticated: false });
  });

  router.post("/logout-all", (req, res) => {
    const session = getSessionUser(db, req);
    if (session) {
      const removed = db.prepare("DELETE FROM sessions WHERE user_id = ?").run(session.user.id);
      audit(db, req, "auth.logout_all", {
        userId: session.user.id,
        status: 200,
        meta: { sessions: Number(removed?.changes || 0) },
      });
    }
    clearSessionCookie(req, res);
    return res.json({ ok: true, authenticated: false });
  });


  // -------------------------------------------------------------------------
  // 2FA / TOTP (RFC 6238 — SBIS/CFM NGS2)
  // -------------------------------------------------------------------------

  router.get("/2fa/status", (req, res) => {
    const session = getSessionUser(db, req);
    if (!session || session.locked) {
      return res.status(401).json({ error: "Faça login para continuar.", code: "UNAUTHORIZED" });
    }
    const row = db
      .prepare("SELECT totp_enabled, totp_verified_at, totp_recovery_hashes_json FROM users WHERE id = ?")
      .get(session.user.id);
    const hashes = safeJsonParse(row?.totp_recovery_hashes_json, []);
    return res.json({
      enabled: Boolean(row?.totp_enabled),
      verifiedAt: row?.totp_verified_at || null,
      recoveryCodesRemaining: Array.isArray(hashes) ? hashes.length : 0,
    });
  });

  router.post("/2fa/setup", (req, res) => {
    const session = getSessionUser(db, req);
    if (!session || session.locked) {
      return res.status(401).json({ error: "Faça login para continuar.", code: "UNAUTHORIZED" });
    }
    const row = db.prepare("SELECT id, email, totp_enabled FROM users WHERE id = ?").get(session.user.id);
    if (!row) return res.status(404).json({ error: "Usuário não encontrado.", code: "NOT_FOUND" });
    if (row.totp_enabled) {
      return res.status(409).json({ error: "O 2FA já está ativo nesta conta. Desative antes de reconfigurar.", code: "TOTP_ALREADY_ENABLED" });
    }
    const secret = generateTotpSecret();
    const encrypted = encryptSecret(secret);
    db.prepare("UPDATE users SET totp_secret_enc = ?, totp_enabled = 0, totp_last_step = NULL WHERE id = ?").run(encrypted, row.id);
    audit(db, req, "auth.totp_setup_started", { userId: row.id, status: 200 });
    return res.json({
      secret,
      otpauthUrl: buildOtpAuthUri({ secret, accountName: row.email, issuer: "Attria" }),
      issuer: "Attria",
      accountName: row.email,
    });
  });

  router.post("/2fa/enable", (req, res) => {
    const session = getSessionUser(db, req);
    if (!session || session.locked) {
      return res.status(401).json({ error: "Faça login para continuar.", code: "UNAUTHORIZED" });
    }
    const code = String(req.body?.code || "").trim();
    const row = db.prepare("SELECT id, totp_secret_enc, totp_enabled FROM users WHERE id = ?").get(session.user.id);
    if (!row || !row.totp_secret_enc) {
      return res.status(400).json({ error: "Inicie a configuração do 2FA primeiro.", code: "TOTP_NOT_INITIALIZED" });
    }
    if (row.totp_enabled) {
      return res.status(409).json({ error: "O 2FA já está ativo nesta conta.", code: "TOTP_ALREADY_ENABLED" });
    }
    const secret = decryptSecret(row.totp_secret_enc);
    const check = secret ? verifyTotpCode(secret, code) : { valid: false };
    if (!check.valid) {
      audit(db, req, "auth.totp_enable_failed", { userId: row.id, status: 400 });
      return res.status(400).json({ error: "Código de 6 dígitos inválido. Confira o horário do celular e tente novamente.", code: "INVALID_TOTP" });
    }
    const recoveryCodes = generateRecoveryCodes(8);
    const recoveryHashes = recoveryCodes.map((c) => hashSecret(normalizeRecoveryCode(c)));
    const nowIso = new Date().toISOString();
    db.prepare(
      "UPDATE users SET totp_enabled = 1, totp_verified_at = ?, totp_last_step = ?, totp_recovery_hashes_json = ? WHERE id = ?",
    ).run(nowIso, check.step, JSON.stringify(recoveryHashes), row.id);
    audit(db, req, "auth.totp_enabled", { userId: row.id, status: 200 });
    return res.json({
      enabled: true,
      verifiedAt: nowIso,
      recoveryCodes,
      recoveryCodesRemaining: recoveryCodes.length,
    });
  });

  router.post("/2fa/disable", async (req, res) => {
    const session = getSessionUser(db, req);
    if (!session || session.locked) {
      return res.status(401).json({ error: "Faça login para continuar.", code: "UNAUTHORIZED" });
    }
    const currentPassword = String(req.body?.currentPassword || "").slice(0, 256);
    const code = String(req.body?.code || "").trim();
    const accountKey = `login-acct:${String(session.user.email).toLowerCase()}`;
    const gate = accountLimiter.check(accountKey);
    if (!gate.allowed) return tooMany(res, gate.retryAfterSec);

    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(session.user.id);
    if (!row || !row.totp_enabled) {
      return res.status(400).json({ error: "O 2FA não está ativo nesta conta.", code: "TOTP_NOT_ENABLED" });
    }
    const pwdOk = await verifyPasswordAsync(currentPassword, row.password_hash);
    if (!pwdOk) {
      accountLimiter.hit(accountKey);
      audit(db, req, "auth.totp_disable_failed", { userId: row.id, status: 401 });
      return res.status(401).json({ error: "Senha atual incorreta.", code: "INVALID_CREDENTIALS" });
    }
    const secret = decryptSecret(row.totp_secret_enc);
    const totpRes = secret ? verifyTotpCode(secret, code, { lastUsedStep: row.totp_last_step }) : { valid: false };
    let codeOk = totpRes.valid;
    if (!codeOk) {
      const norm = normalizeRecoveryCode(code);
      const hashes = safeJsonParse(row.totp_recovery_hashes_json, []);
      if (norm.length >= 8 && hashes.includes(hashSecret(norm))) codeOk = true;
    }
    if (!codeOk) {
      accountLimiter.hit(accountKey);
      audit(db, req, "auth.totp_disable_failed", { userId: row.id, status: 401 });
      return res.status(401).json({ error: "Código 2FA ou de recuperação inválido.", code: "INVALID_TOTP" });
    }
    accountLimiter.reset(accountKey);
    db.prepare(
      "UPDATE users SET totp_enabled = 0, totp_secret_enc = '', totp_verified_at = NULL, totp_last_step = NULL, totp_recovery_hashes_json = '[]' WHERE id = ?",
    ).run(row.id);
    audit(db, req, "auth.totp_disabled", { userId: row.id, status: 200 });
    return res.json({ enabled: false });
  });

  // -------------------------------------------------------------------------
  // Bloqueio rápido de sessão clínica (SBIS/CFM NGS2)
  // -------------------------------------------------------------------------

  router.post("/session/lock", (req, res) => {
    const session = getSessionUser(db, req);
    if (!session) {
      return res.status(401).json({ error: "Sessão não encontrada.", code: "UNAUTHORIZED" });
    }
    const nowIso = new Date().toISOString();
    const reason = String(req.body?.reason || "manual").slice(0, 40);
    db.prepare("UPDATE sessions SET locked_at = ? WHERE id = ?").run(nowIso, session.sessionId);
    audit(db, req, "auth.session_locked", { userId: session.user.id, status: 200, meta: { reason } });
    return res.json({ locked: true, lockedAt: nowIso });
  });

  router.post("/session/unlock", async (req, res) => {
    const session = getSessionUser(db, req);
    if (!session) {
      return res.status(401).json({ error: "Sessão expirada. Faça login novamente.", code: "UNAUTHORIZED" });
    }
    const password = String(req.body?.password || "").slice(0, 256);
    const totpCode = String(req.body?.totpCode || "").trim();
    const accountKey = `login-acct:${String(session.user.email).toLowerCase()}`;
    const gate = accountLimiter.check(accountKey);
    if (!gate.allowed) return tooMany(res, gate.retryAfterSec);

    const row = db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").get(session.user.id);
    const pwdOk = row ? await verifyPasswordAsync(password, row.password_hash) : false;
    if (!row || !pwdOk) {
      accountLimiter.hit(accountKey);
      audit(db, req, "auth.session_unlock_failed", { userId: session.user.id, status: 401 });
      return res.status(401).json({ error: "Senha incorreta.", code: "INVALID_CREDENTIALS" });
    }
    if (row.totp_enabled) {
      if (!totpCode) {
        return res.status(401).json({
          error: "Informe o código de 6 dígitos do autenticador para desbloquear.",
          code: "TOTP_REQUIRED",
          totpRequired: true,
        });
      }
      const secret = decryptSecret(row.totp_secret_enc);
      const totpRes = secret ? verifyTotpCode(secret, totpCode, { lastUsedStep: row.totp_last_step }) : { valid: false };
      if (totpRes.valid) {
        db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ?").run(totpRes.step, row.id);
      } else {
        const norm = normalizeRecoveryCode(totpCode);
        const hashes = safeJsonParse(row.totp_recovery_hashes_json, []);
        const idx = norm.length >= 8 ? hashes.indexOf(hashSecret(norm)) : -1;
        if (idx >= 0) {
          hashes.splice(idx, 1);
          db.prepare("UPDATE users SET totp_recovery_hashes_json = ? WHERE id = ?").run(JSON.stringify(hashes), row.id);
        } else {
          accountLimiter.hit(accountKey);
          audit(db, req, "auth.session_unlock_failed", { userId: row.id, status: 401, meta: { reason: "invalid_totp" } });
          return res.status(401).json({ error: "Código 2FA inválido.", code: "INVALID_TOTP", totpRequired: true });
        }
      }
    }
    accountLimiter.reset(accountKey);
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE sessions SET locked_at = NULL, last_seen_at = ? WHERE id = ?").run(nowIso, session.sessionId);
    audit(db, req, "auth.session_unlocked", { userId: row.id, status: 200 });
    return res.json({ locked: false, unlockedAt: nowIso });
  });

  return router;
}
