import crypto from "node:crypto";
import express from "express";
import { CBO_FORA_DA_LISTA, formatCbo, isAllowedCbo, isOfficialCbo, normalizeCbo, specialtyFromCbo } from "./cbo.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addClinicMember,
  createActiveClinicMiddleware,
  createRequireApiKey,
  createRequireAuth,
  getMembershipRole,
} from "./auth.mjs";
import { audit, origemDoPainel } from "./security.mjs";
import {
  hashSecret,
  makeId,
  makeToken,
  normalizePhoneDigits,
  safeJsonParse,
} from "./db.mjs";
import {
  detectPixKeyType,
  generatePixPayload,
  generatePixQr,
  makePixTxid,
} from "./pix.mjs";
import {
  addDaysToDateStr,
  getSaoPauloTodayDateStr,
  isProfessionalSlotFree,
  toSaoPauloIso,
} from "./routes-public.mjs";
import { conferirUrlDeWebhook, deliverWebhook, dispatchWebhookEvent } from "./webhooks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_CLINICA_DIR = path.resolve(__dirname, "..", "public", "clinica");

export const PALETTE_PRESETS = [
  { key: "azul", label: "Azul Clínico", primaryColor: "#1a5cff" },
  { key: "esmeralda", label: "Esmeralda Saúde", primaryColor: "#0f766e" },
  { key: "terracota", label: "Terracota Acolhedor", primaryColor: "#b45309" },
  { key: "petroleo", label: "Petróleo Cirúrgico", primaryColor: "#0369a1" },
  { key: "grafite", label: "Grafite Editorial", primaryColor: "#18181b" },
];

export const WEBHOOK_EVENTS = [
  { event: "*", label: "Todos os eventos" },
  { event: "appointment.created", label: "Nova consulta agendada" },
  { event: "appointment.updated", label: "Consulta atualizada" },
  { event: "appointment.confirmed", label: "Presença confirmada" },
  { event: "appointment.checked_in", label: "Check-in na recepção" },
  { event: "appointment.called", label: "Chamado na TV da recepção" },
  { event: "appointment.cancelled", label: "Consulta cancelada" },
  { event: "pix.paid", label: "Pix confirmado / baixado" },
  { event: "transaction.created", label: "Novo lançamento financeiro" },
  { event: "transaction.paid", label: "Lançamento financeiro pago" },
  { event: "triage.completed", label: "Pré-triagem concluída" },
  { event: "patient.created", label: "Novo paciente / lead" },
  { event: "patient.stage_changed", label: "Paciente movido no CRM" },
  { event: "proposal.created", label: "Proposta criada" },
  { event: "proposal.accepted", label: "Proposta aceita pelo paciente" },
  { event: "recovery.contacted", label: "Contato de recuperação registrado" },
  { event: "recovery.recovered", label: "Receita recuperada no Radar" },
  { event: "webhook.test", label: "Disparo de teste manual" },
];

const VALID_QUEUE_TYPES = new Set(["anti_noshow", "stalled_proposal", "overdue_return"]);
const VALID_RECOVERY_STATUSES = new Set(["contacted", "recovered", "dismissed"]);
const VALID_TX_TYPES = new Set(["income", "expense"]);
const VALID_TX_STATUSES = new Set(["pending", "paid", "cancelled"]);
// O banco usa os nomes em português; os em inglês (antigos) viram português ao gravar.
const VALID_TX_METHODS = new Set(["pix", "dinheiro", "cartao_credito", "cartao_debito", "transferencia", "boleto", "sus"]);
const TX_METHOD_ALIAS = { cash: "dinheiro", credit_card: "cartao_credito", debit_card: "cartao_debito", transfer: "transferencia" };
const txMethod = (v) => {
  const m = String(v || "");
  return TX_METHOD_ALIAS[m] || m;
};

const DEFAULT_OPENING_HOURS = {
  0: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
  1: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  2: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  3: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  4: { enabled: true, start: "08:00", end: "19:00", lunchStart: "12:00", lunchEnd: "13:00" },
  5: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  6: { enabled: true, start: "08:00", end: "13:00", lunchStart: "", lunchEnd: "" },
};

function formatMoneyBr(cents) {
  return (Number(cents || 0) / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function formatDateBrShort(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return "";
  const parts = dateStr.slice(0, 10).split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function formatDateFromIso(isoStr) {
  const sp = toSaoPauloIso(isoStr);
  return sp ? sp.slice(0, 10) : "";
}

function formatTimeFromIso(isoStr) {
  const sp = toSaoPauloIso(isoStr);
  return sp ? sp.slice(11, 16) : "";
}

function buildWhatsAppUrl(phone, message) {
  const digits = normalizePhoneDigits(phone);
  if (!digits) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

const getBaseOrigin = (req) => origemDoPainel(req);

function slugify(value) {
  const base = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `clinica-${crypto.randomBytes(3).toString("hex")}`;
}

function normalizeClinicCnpj(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length !== 14 || /^([0-9])\1{13}$/.test(digits)) return null;
  const digit = (base, weights) => {
    const sum = [...base].reduce((total, char, index) => total + Number(char) * weights[index], 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = digit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = digit(digits.slice(0, 12) + first, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return digits[12] === String(first) && digits[13] === String(second) ? digits : null;
}

function ensureUniqueSlug(db, desiredSlug, excludeClinicId = null) {
  let candidate = slugify(desiredSlug);
  if (candidate.length < 3) {
    candidate = `${candidate}-clinica`;
  }
  let suffix = 1;
  while (true) {
    const row = excludeClinicId
      ? db
          .prepare("SELECT id FROM clinics WHERE slug = ? AND id != ? LIMIT 1")
          .get(candidate, excludeClinicId)
      : db.prepare("SELECT id FROM clinics WHERE slug = ? LIMIT 1").get(candidate);
    if (!row) return candidate;
    suffix += 1;
    candidate = `${slugify(desiredSlug).slice(0, 42)}-${suffix}`;
  }
}

function isValidTimeHHMM(val) {
  if (val === "" || val == null) return true;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(val));
}

function sanitizeOpeningHours(raw, fallback = DEFAULT_OPENING_HOURS) {
  if (!raw || typeof raw !== "object") return fallback;
  const out = {};
  for (let d = 0; d <= 6; d += 1) {
    const src = raw[d] || raw[String(d)] || fallback[d] || DEFAULT_OPENING_HOURS[d];
    const start = isValidTimeHHMM(src?.start) && src?.start ? String(src.start) : "08:00";
    const end = isValidTimeHHMM(src?.end) && src?.end ? String(src.end) : "18:00";
    const lunchStart = isValidTimeHHMM(src?.lunchStart) ? String(src?.lunchStart || "") : "";
    const lunchEnd = isValidTimeHHMM(src?.lunchEnd) ? String(src?.lunchEnd || "") : "";
    out[d] = {
      enabled: Boolean(src?.enabled),
      start,
      end,
      lunchStart: lunchStart && lunchEnd ? lunchStart : "",
      lunchEnd: lunchStart && lunchEnd ? lunchEnd : "",
    };
  }
  return out;
}

function sanitizeTestimonials(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => ({
      id: String(item?.id || `dep_${idx + 1}`).slice(0, 40),
      author: String(item?.author || item?.name || "").trim().slice(0, 100),
      role: String(item?.role || item?.procedure || "Paciente").trim().slice(0, 100),
      rating: Math.min(5, Math.max(1, Number(item?.rating || 5))),
      text: String(item?.text || item?.quote || "").trim().slice(0, 600),
      dateLabel: String(item?.dateLabel || item?.date || "").trim().slice(0, 40),
    }))
    .filter((item) => item.author && item.text)
    .slice(0, 20);
}

function sanitizeFaqs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => ({
      id: String(item?.id || `faq_${idx + 1}`).slice(0, 40),
      question: String(item?.question || item?.q || "").trim().slice(0, 240),
      answer: String(item?.answer || item?.a || "").trim().slice(0, 1000),
    }))
    .filter((item) => item.question && item.answer)
    .slice(0, 25);
}

function sanitizeGallery(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === "string") {
        return { url: item.trim().slice(0, 300), caption: "" };
      }
      return {
        url: String(item?.url || item?.src || "").trim().slice(0, 300),
        caption: String(item?.caption || item?.alt || "").trim().slice(0, 160),
      };
    })
    .filter((item) => item.url)
    .slice(0, 16);
}

function validateWebhookUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { ok: false, error: "Informe a URL do webhook." };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "A URL do webhook precisa usar http:// ou https://." };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "URL do webhook inválida." };
  }
}

function maskSecret(secret) {
  const s = String(secret || "");
  if (!s) return "";
  if (s.length <= 10) return `${s.slice(0, 3)}***`;
  return `${s.slice(0, 8)}...(${s.length} chars)`;
}

function listLocalClinicaMedia() {
  try {
    if (!fs.existsSync(PUBLIC_CLINICA_DIR)) return [];
    return fs
      .readdirSync(PUBLIC_CLINICA_DIR)
      .filter((f) => /\.(webp|jpe?g|png|avif)$/i.test(f))
      .sort()
      .map((f) => ({
        filename: f,
        url: `/clinica/${f}`,
        kind: f.startsWith("medico-") ? "portrait" : "clinic",
      }));
  } catch {
    return [];
  }
}

function formatClinicFull(clinic, baseOrigin = "") {
  if (!clinic) return null;
  const landingPath = `/c/${clinic.slug}`;
  const bookingPath = `/agendar/${clinic.slug}`;
  const tvPath = `/tv/${clinic.slug}`;
  return {
    id: clinic.id,
    slug: clinic.slug,
    name: clinic.name,
    cnes: clinic.cnes || "",
    cnpj: clinic.cnpj || "",
    specialty: clinic.specialty,
    tagline: clinic.tagline,
    heroHeadline: clinic.hero_headline,
    heroSubheadline: clinic.hero_subheadline,
    palette: clinic.palette,
    primaryColor: clinic.primary_color,
    phone: clinic.phone,
    whatsapp: clinic.whatsapp,
    email: clinic.email,
    address: clinic.address,
    city: clinic.city,
    state: clinic.state,
    mapsUrl: clinic.maps_url,
    googleRating: clinic.google_rating,
    googleReviewsCount: clinic.google_reviews_count,
    pixKey: clinic.pix_key,
    pixKeyType: clinic.pix_key_type,
    pixMerchantName: clinic.pix_merchant_name,
    pixMerchantCity: clinic.pix_merchant_city,
    pixConfigured: Boolean(clinic.pix_key && clinic.pix_key.trim()),
    depositPolicy: clinic.deposit_policy,
    depositRequired: Boolean(clinic.deposit_required),
    payAtClinic: clinic.pay_at_clinic == null ? true : Boolean(clinic.pay_at_clinic),
    avgTicketCents: clinic.avg_ticket_cents,
    openingHours: sanitizeOpeningHours(safeJsonParse(clinic.opening_hours_json, DEFAULT_OPENING_HOURS)),
    openingHoursLabel: clinic.opening_hours_label,
    heroImage: clinic.hero_image,
    gallery: safeJsonParse(clinic.gallery_json, []),
    testimonials: safeJsonParse(clinic.testimonials_json, []),
    faqs: safeJsonParse(clinic.faqs_json, []),
    tvNotice: clinic.tv_notice,
    isDemo: Boolean(clinic.is_demo),
    createdAt: clinic.created_at,
    updatedAt: clinic.updated_at,
    urls: {
      landingPath,
      bookingPath,
      tvPath,
      landingUrl: baseOrigin ? `${baseOrigin}${landingPath}` : landingPath,
      bookingUrl: baseOrigin ? `${baseOrigin}${bookingPath}` : bookingPath,
      tvUrl: baseOrigin ? `${baseOrigin}${tvPath}` : tvPath,
    },
  };
}

function formatServiceRow(s) {
  return {
    id: s.id,
    clinicId: s.clinic_id,
    name: s.name,
    category: s.category,
    description: s.description,
    durationMin: s.duration_min,
    priceCents: s.price_cents,
    depositCents: s.deposit_cents,
    returnCycleDays: s.return_cycle_days,
    featured: Boolean(s.featured),
    active: Boolean(s.active),
    sortOrder: s.sort_order,
    sigtapCode: s.sigtap_code || "",
    sigtapName: s.sigtap_name || "",
    createdAt: s.created_at,
  };
}

/** Código SIGTAP: 10 dígitos (aceita com pontos e traço). Vazio desliga. undefined = não mexer. */
function cleanSigtap(body, existing = null) {
  if (body.sigtapCode === undefined) return existing ? [existing.sigtap_code, existing.sigtap_name] : ["", ""];
  const code = String(body.sigtapCode || "").replace(/\D/g, "");
  if (!code) return ["", ""];
  if (code.length !== 10) {
    throw Object.assign(new Error("O código SUS (SIGTAP) tem 10 dígitos."), { status: 400, code: "INVALID_SIGTAP" });
  }
  return [code, String(body.sigtapName || "").trim().slice(0, 250)];
}

function formatProfessionalRow(p) {
  return {
    id: p.id,
    clinicId: p.clinic_id,
    name: p.name,
    role: p.role,
    registry: p.registry,
    bio: p.bio,
    avatarUrl: p.avatar_url,
    roomName: p.room_name,
    commissionPct: p.commission_pct,
    slotIntervalMin: p.slot_interval_min,
    schedule: safeJsonParse(p.schedule_json, {}),
    active: Boolean(p.active),
    createdAt: p.created_at,
  };
}

function formatTransactionRow(row) {
  return {
    id: row.id,
    clinicId: row.clinic_id,
    patientId: row.patient_id || null,
    patientName: row.patient_name || "",
    patientPhone: row.patient_phone || "",
    appointmentId: row.appointment_id || null,
    proposalId: row.proposal_id || null,
    professionalId: row.professional_id || null,
    professionalName: row.professional_name || "",
    type: row.type,
    category: row.category,
    description: row.description,
    amountCents: row.amount_cents,
    method: row.method,
    status: row.status,
    pixTxid: row.pix_txid || "",
    pixPayload: row.pix_payload || "",
    dueDate: row.due_date,
    paidAt: row.paid_at || null,
    createdAt: row.created_at,
  };
}

function formatRecoveryActionRow(row) {
  return {
    id: row.id,
    clinicId: row.clinic_id,
    patientId: row.patient_id,
    patientName: row.patient_name || "",
    patientPhone: row.patient_phone || "",
    appointmentId: row.appointment_id || null,
    proposalId: row.proposal_id || null,
    queueType: row.queue_type,
    status: row.status,
    potentialCents: row.potential_cents,
    recoveredCents: row.recovered_cents,
    scriptUsed: row.script_used || "",
    channel: row.channel || "whatsapp",
    notes: row.notes || "",
    createdAt: row.created_at,
    resolvedAt: row.resolved_at || null,
  };
}

function recoveryError(status, payload) {
  return Object.assign(new Error(payload.error), { status, code: payload.code });
}

/**
 * Registra uma ação do Radar de Recuperação (contatado, recuperado, dispensado).
 * Usado pela tela do Radar e pelo envio pelo WhatsApp da Attria. Lança erro com status em dado inválido.
 */
export function recordRecoveryAction(db, clinic, body = {}) {
    const queueType = String(body.queueType || "").trim();
    // A tela antiga mandava "outcome"; os dois nomes valem.
    const status = String(body.status || body.outcome || "contacted").trim();
    const patientId = String(body.patientId || "").trim();

    if (!VALID_QUEUE_TYPES.has(queueType)) {
      throw recoveryError(400, {
        error: "queueType inválido. Use anti_noshow, stalled_proposal ou overdue_return.",
        code: "INVALID_QUEUE_TYPE",
      });
    }
    if (!VALID_RECOVERY_STATUSES.has(status)) {
      throw recoveryError(400, {
        error: "status inválido. Use contacted, recovered ou dismissed.",
        code: "INVALID_STATUS",
      });
    }
    if (!patientId) {
      throw recoveryError(400, {
        error: "patientId é obrigatório.",
        code: "MISSING_PATIENT",
      });
    }

    const patient = db
      .prepare("SELECT id, name, phone FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(patientId, clinic.id);
    if (!patient) {
      throw recoveryError(404, {
        error: "Paciente não encontrado nesta clínica.",
        code: "PATIENT_NOT_FOUND",
      });
    }

    const appointmentId = body.appointmentId ? String(body.appointmentId).trim() : null;
    const proposalId = body.proposalId ? String(body.proposalId).trim() : null;
    const potentialCents = Math.max(0, Math.round(Number(body.potentialCents || 0)));
    let recoveredCents = Math.max(0, Math.round(Number(body.recoveredCents ?? 0)));
    if (status === "recovered" && recoveredCents === 0 && potentialCents > 0) {
      recoveredCents = potentialCents;
    }
    if (status !== "recovered") {
      recoveredCents = 0;
    }

    const scriptUsed = String(body.scriptUsed || "").trim().slice(0, 200);
    const channel = String(body.channel || "whatsapp").trim().slice(0, 40) || "whatsapp";
    const notes = String(body.notes || "").trim().slice(0, 600);
    const nowIso = new Date().toISOString();
    const resolvedAt = status === "recovered" || status === "dismissed" ? nowIso : null;
    const id = makeId("rec");

    db.prepare(`
      INSERT INTO recovery_actions (
        id, clinic_id, patient_id, appointment_id, proposal_id, queue_type, status,
        potential_cents, recovered_cents, script_used, channel, notes, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      clinic.id,
      patient.id,
      appointmentId,
      proposalId,
      queueType,
      status,
      potentialCents,
      recoveredCents,
      scriptUsed,
      channel,
      notes,
      nowIso,
      resolvedAt,
    );

    if (status === "recovered" && appointmentId && body.confirmAppointment) {
      db.prepare(`
        UPDATE appointments
        SET status = CASE WHEN status = 'scheduled' THEN 'confirmed' ELSE status END,
            confirmed_at = COALESCE(confirmed_at, ?),
            updated_at = ?
        WHERE id = ? AND clinic_id = ?
      `).run(nowIso, nowIso, appointmentId, clinic.id);
    }

    const created = db
      .prepare(`
        SELECT r.*, p.name AS patient_name, p.phone AS patient_phone
        FROM recovery_actions r
        LEFT JOIN patients p ON p.id = r.patient_id
        WHERE r.id = ? LIMIT 1
      `)
      .get(id);

    const formatted = formatRecoveryActionRow(created);
    const eventName = status === "recovered" ? "recovery.recovered" : "recovery.contacted";
    void dispatchWebhookEvent(db, clinic.id, eventName, formatted);

    return formatted;
}

/**
 * Constrói o relatório completo do Radar de Recuperação (3 filas acionáveis + histórico).
 */
export function buildRecoveryReport(
  db,
  clinic,
  {
    baseOrigin = "",
    stalledDays = 3,
    noshowHours = 48,
    returnDays = 150,
    includeDismissed = false,
  } = {},
) {
  const todayStr = getSaoPauloTodayDateStr();
  const start30dIso = `${addDaysToDateStr(todayStr, -29)}T00:00:00`;
  const nowMs = Date.now();
  const hoursWindow = Math.max(12, Math.min(168, Number(noshowHours) || 48));
  const windowEndMs = nowMs + hoursWindow * 3600_000;
  const stalledDaysNum = Math.max(0, Math.min(90, Number(stalledDays) || 3));
  const returnDaysNum = Math.max(30, Math.min(730, Number(returnDays) || 150));

  const allActions = db
    .prepare(`
      SELECT r.*, p.name AS patient_name, p.phone AS patient_phone
      FROM recovery_actions r
      LEFT JOIN patients p ON p.id = r.patient_id
      WHERE r.clinic_id = ?
      ORDER BY r.created_at DESC
    `)
    .all(clinic.id);

  const lastActionByAppt = new Map();
  const lastActionByProposal = new Map();
  const lastActionByReturnPatient = new Map();

  let recovered30dCents = 0;
  let recoveredTotalCents = 0;
  let recoveredCount = 0;
  let contactedCount = 0;
  let dismissedCount = 0;

  for (const act of allActions) {
    if (act.status === "recovered") {
      recoveredTotalCents += Number(act.recovered_cents || 0);
      recoveredCount += 1;
      if ((act.resolved_at || act.created_at) >= start30dIso) {
        recovered30dCents += Number(act.recovered_cents || 0);
      }
    } else if (act.status === "contacted") {
      contactedCount += 1;
    } else if (act.status === "dismissed") {
      dismissedCount += 1;
    }

    if (act.appointment_id && !lastActionByAppt.has(act.appointment_id)) {
      lastActionByAppt.set(act.appointment_id, act);
    }
    if (act.proposal_id && !lastActionByProposal.has(act.proposal_id)) {
      lastActionByProposal.set(act.proposal_id, act);
    }
    if (act.queue_type === "overdue_return" && act.patient_id && !lastActionByReturnPatient.has(act.patient_id)) {
      lastActionByReturnPatient.set(act.patient_id, act);
    }
  }

  // FILA 1: Anti-No-Show (próximas 48h sem confirmação ou com sinal Pix pendente)
  const upcomingAppts = db
    .prepare(`
      SELECT
        a.*,
        p.name AS patient_name, p.phone AS patient_phone, p.email AS patient_email, p.stage AS patient_stage,
        pr.name AS professional_name, pr.room_name AS professional_room_name,
        s.name AS service_name
      FROM appointments a
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN professionals pr ON pr.id = a.professional_id
      LEFT JOIN services s ON s.id = a.service_id
      WHERE a.clinic_id = ?
        AND a.kind != 'block'
        AND a.status NOT IN ('cancelled', 'no_show', 'completed')
        AND a.starts_at >= ?
      ORDER BY a.starts_at ASC
    `)
    .all(clinic.id, `${todayStr}T00:00:00`);

  const antiNoshow = [];
  for (const row of upcomingAppts) {
    const startMs = new Date(row.starts_at).getTime();
    if (Number.isNaN(startMs) || startMs > windowEndMs) continue;
    const depositPending = Number(row.deposit_cents || 0) > 0 && row.deposit_status === "pending";
    const unconfirmed = row.status === "scheduled";
    if (!depositPending && !unconfirmed) continue;

    const lastAct = lastActionByAppt.get(row.id) || null;
    if (!includeDismissed && lastAct && (lastAct.status === "dismissed" || lastAct.status === "recovered")) {
      continue;
    }

    const hoursUntil = Math.max(0, Math.round((startMs - nowMs) / 3600_000));
    const dateStr = formatDateFromIso(row.starts_at);
    const timeStr = formatTimeFromIso(row.starts_at);
    const firstName = String(row.patient_name || "").split(/\s+/)[0] || "paciente";
    const serviceName = row.service_name || row.title || "consulta";
    const confirmPath = row.confirm_token ? `/confirmar/${row.confirm_token}` : "";
    const confirmUrl = confirmPath && baseOrigin ? `${baseOrigin}${confirmPath}` : confirmPath;

    const scriptText = depositPending
      ? `Olá ${firstName}! Aqui é da ${clinic.name}. Seu horário de ${serviceName} está reservado para ${formatDateBrShort(dateStr)} às ${timeStr}. Para manter a vaga blindada (o sinal de ${formatMoneyBr(row.deposit_cents)} é 100% abatido no valor final), confirme em 1 clique aqui: ${confirmUrl || "responda SIM"}`
      : `Olá ${firstName}! Aqui é da ${clinic.name}. Passando para confirmar sua presença em ${serviceName} no dia ${formatDateBrShort(dateStr)} às ${timeStr}. Confirme em 1 clique por aqui: ${confirmUrl || "responda SIM"}`;

    antiNoshow.push({
      id: `q_noshow_${row.id}`,
      queueType: "anti_noshow",
      urgency: hoursUntil <= 24 ? "critical" : "high",
      hoursUntil,
      patientId: row.patient_id,
      patientName: row.patient_name,
      patientPhone: row.patient_phone,
      appointmentId: row.id,
      proposalId: null,
      title: serviceName,
      subtitle: `${formatDateBrShort(dateStr)} às ${timeStr} · ${row.professional_name || "Equipe"}`,
      reason: depositPending ? "Sinal Pix pendente" : "Horário sem confirmação",
      startsAt: row.starts_at,
      status: row.status,
      depositStatus: row.deposit_status,
      potentialCents: Number(row.price_cents || clinic.avg_ticket_cents || 0),
      depositCents: Number(row.deposit_cents || 0),
      confirmUrl,
      scriptTitle: depositPending ? "Blindagem com Sinal Pix (Anti-No-Show)" : "Confirmação 1-Clique 24h",
      scriptText,
      whatsappUrl: buildWhatsAppUrl(row.patient_phone, scriptText),
      lastAction: lastAct ? formatRecoveryActionRow(lastAct) : null,
    });
  }

  // FILA 2: Orçamentos / Propostas paradas (> stalledDays dias)
  const openProposals = db
    .prepare(`
      SELECT pr.*, p.name AS patient_name, p.phone AS patient_phone, pf.name AS professional_name
      FROM proposals pr
      JOIN patients p ON p.id = pr.patient_id
      LEFT JOIN professionals pf ON pf.id = pr.professional_id
      WHERE pr.clinic_id = ?
        AND pr.status IN ('sent', 'viewed')
      ORDER BY pr.final_cents DESC, pr.created_at ASC
    `)
    .all(clinic.id);

  const stalledProposals = [];
  for (const prop of openProposals) {
    const refIso = prop.sent_at || prop.created_at;
    const refMs = new Date(refIso).getTime();
    const daysWaiting = Number.isNaN(refMs)
      ? stalledDaysNum
      : Math.max(0, Math.floor((nowMs - refMs) / (24 * 3600_000)));
    if (daysWaiting < stalledDaysNum) continue;

    const lastAct = lastActionByProposal.get(prop.id) || null;
    if (!includeDismissed && lastAct && (lastAct.status === "dismissed" || lastAct.status === "recovered")) {
      continue;
    }

    const firstName = String(prop.patient_name || "").split(/\s+/)[0] || "paciente";
    const publicPath = `/p/${prop.token}`;
    const publicUrl = baseOrigin ? `${baseOrigin}${publicPath}` : publicPath;
    const scriptText =
      `Olá ${firstName}! Aqui é da ${clinic.name}. Vi que você recebeu o plano ${prop.title} (${formatMoneyBr(prop.final_cents)} — ${prop.installments_label || "condição facilitada"}). ` +
      `Ficou alguma dúvida técnica ou sobre o parcelamento? ${prop.guarantee_text ? prop.guarantee_text + " " : ""}Se quiser, já reservo sua vaga esta semana por aqui: ${publicUrl}`;

    stalledProposals.push({
      id: `q_prop_${prop.id}`,
      queueType: "stalled_proposal",
      urgency: prop.status === "viewed" || daysWaiting >= 5 ? "critical" : "high",
      daysWaiting,
      patientId: prop.patient_id,
      patientName: prop.patient_name,
      patientPhone: prop.patient_phone,
      appointmentId: null,
      proposalId: prop.id,
      title: prop.title,
      subtitle: `${prop.status === "viewed" ? "Visualizou e não aprovou" : "Enviada sem retorno"} · há ${daysWaiting} dia(s)`,
      reason: prop.status === "viewed" ? "Visualizou proposta sem fechar" : `Parada há ${daysWaiting} dias`,
      proposalStatus: prop.status,
      potentialCents: Number(prop.final_cents || 0),
      depositCents: Number(prop.deposit_cents || 0),
      publicUrl,
      scriptTitle: "Resgate de Orçamento com Garantia",
      scriptText,
      whatsappUrl: buildWhatsAppUrl(prop.patient_phone, scriptText),
      lastAction: lastAct ? formatRecoveryActionRow(lastAct) : null,
    });
  }

  // FILA 3: Retornos vencidos (sem consulta futura agendada)
  const overdueCutoffIso = `${addDaysToDateStr(todayStr, -returnDaysNum)}T23:59:59`;
  const overdueCandidates = db
    .prepare(`
      SELECT
        p.*,
        (
          SELECT s.name FROM appointments a2
          JOIN services s ON s.id = a2.service_id
          WHERE a2.patient_id = p.id AND a2.status = 'completed'
          ORDER BY a2.starts_at DESC LIMIT 1
        ) AS last_service_name,
        (
          SELECT s.return_cycle_days FROM appointments a2
          JOIN services s ON s.id = a2.service_id
          WHERE a2.patient_id = p.id AND a2.status = 'completed'
          ORDER BY a2.starts_at DESC LIMIT 1
        ) AS last_service_cycle_days,
        (
          SELECT s.price_cents FROM appointments a2
          JOIN services s ON s.id = a2.service_id
          WHERE a2.patient_id = p.id AND a2.status = 'completed'
          ORDER BY a2.starts_at DESC LIMIT 1
        ) AS last_service_price_cents
      FROM patients p
      WHERE p.clinic_id = ? AND p.archived_at IS NULL
        AND p.last_visit_at IS NOT NULL
        AND p.last_visit_at <= ?
        AND NOT EXISTS (
          SELECT 1 FROM appointments a
          WHERE a.patient_id = p.id
            AND a.starts_at >= ?
            AND a.status NOT IN ('cancelled', 'no_show')
        )
      ORDER BY p.last_visit_at ASC
    `)
    .all(clinic.id, overdueCutoffIso, `${todayStr}T00:00:00`);

  const bookingPath = `/agendar/${clinic.slug}`;
  const bookingUrl = baseOrigin ? `${baseOrigin}${bookingPath}` : bookingPath;
  const overdueReturns = [];

  for (const pat of overdueCandidates) {
    const lastAct = lastActionByReturnPatient.get(pat.id) || null;
    if (
      !includeDismissed &&
      lastAct &&
      (lastAct.status === "dismissed" || lastAct.status === "recovered") &&
      lastAct.created_at >= start30dIso
    ) {
      continue;
    }

    const lastMs = new Date(pat.last_visit_at).getTime();
    const daysSinceVisit = Number.isNaN(lastMs)
      ? returnDaysNum
      : Math.max(returnDaysNum, Math.floor((nowMs - lastMs) / (24 * 3600_000)));
    const cycleDays = Number(pat.last_service_cycle_days || returnDaysNum);
    const overdueByDays = Math.max(0, daysSinceVisit - cycleDays);
    const potentialCents = Math.max(
      Number(pat.last_service_price_cents || 0),
      Number(pat.estimated_value_cents || 0),
      Number(clinic.avg_ticket_cents || 35000),
    );
    const firstName = String(pat.name || "").split(/\s+/)[0] || "paciente";
    const lastVisitLabel = formatDateBrShort(formatDateFromIso(pat.last_visit_at));
    const scriptText =
      `Olá ${firstName}! Aqui é da ${clinic.name}. Faz ${Math.round(daysSinceVisit / 30)} meses desde sua última consulta (${lastVisitLabel}) e abrimos horários prioritários de revisão esta semana. ` +
      `Você pode escolher o melhor dia direto aqui em 30 segundos: ${bookingUrl}`;

    overdueReturns.push({
      id: `q_ret_${pat.id}`,
      queueType: "overdue_return",
      urgency: daysSinceVisit >= 210 ? "high" : "medium",
      daysSinceVisit,
      overdueByDays,
      cycleDays,
      lastVisitAt: pat.last_visit_at,
      lastServiceName: pat.last_service_name || "Revisão periódica",
      patientId: pat.id,
      patientName: pat.name,
      patientPhone: pat.phone,
      appointmentId: null,
      proposalId: null,
      title: pat.last_service_name ? `Retorno · ${pat.last_service_name}` : "Revisão semestral VIP",
      subtitle: `Última visita há ${daysSinceVisit} dias (${lastVisitLabel})`,
      reason: `Ciclo de ${cycleDays}d vencido`,
      potentialCents,
      depositCents: 0,
      bookingUrl,
      scriptTitle: "Convite VIP de Retorno (LTV)",
      scriptText,
      whatsappUrl: buildWhatsAppUrl(pat.phone, scriptText),
      lastAction: lastAct ? formatRecoveryActionRow(lastAct) : null,
    });
  }

  const antiNoshowCents = antiNoshow.reduce((acc, it) => acc + it.potentialCents, 0);
  const stalledProposalsCents = stalledProposals.reduce((acc, it) => acc + it.potentialCents, 0);
  const overdueReturnsCents = overdueReturns.reduce((acc, it) => acc + it.potentialCents, 0);

  return {
    clinicId: clinic.id,
    generatedAt: new Date().toISOString(),
    params: {
      stalledDays: stalledDaysNum,
      noshowHours: hoursWindow,
      returnDays: returnDaysNum,
    },
    summary: {
      totalAtRiskCents: antiNoshowCents + stalledProposalsCents + overdueReturnsCents,
      antiNoshowCents,
      antiNoshowCount: antiNoshow.length,
      stalledProposalsCents,
      stalledProposalsCount: stalledProposals.length,
      overdueReturnsCents,
      overdueReturnsCount: overdueReturns.length,
      totalItems: antiNoshow.length + stalledProposals.length + overdueReturns.length,
      recovered30dCents,
      recoveredTotalCents,
      recoveredCount,
      contactedCount,
      dismissedCount,
    },
    queues: {
      antiNoshow,
      stalledProposals,
      overdueReturns,
    },
    history: allActions.slice(0, 40).map(formatRecoveryActionRow),
  };
}

/**
 * Constrói resumo financeiro completo, repasse por profissional e lista de lançamentos.
 */
export function buildFinanceSummary(db, clinic, filters = {}) {
  const todayStr = getSaoPauloTodayDateStr();
  const from = String(filters.from || addDaysToDateStr(todayStr, -29)).slice(0, 10);
  const to = String(filters.to || addDaysToDateStr(todayStr, 30)).slice(0, 10);

  const conditions = ["t.clinic_id = ?", "t.due_date >= ?", "t.due_date <= ?"];
  const params = [clinic.id, from, to];

  if (filters.type && VALID_TX_TYPES.has(String(filters.type))) {
    conditions.push("t.type = ?");
    params.push(String(filters.type));
  }
  if (filters.status && VALID_TX_STATUSES.has(String(filters.status))) {
    conditions.push("t.status = ?");
    params.push(String(filters.status));
  }
  if (filters.category) {
    conditions.push("t.category = ?");
    params.push(String(filters.category));
  }
  if (filters.method && VALID_TX_METHODS.has(txMethod(filters.method))) {
    conditions.push("t.method = ?");
    params.push(txMethod(filters.method));
  }
  if (filters.professionalId) {
    conditions.push("t.professional_id = ?");
    params.push(String(filters.professionalId));
  }
  if (filters.search) {
    const q = `%${String(filters.search).trim().toLowerCase()}%`;
    conditions.push("(LOWER(t.description) LIKE ? OR LOWER(COALESCE(p.name, '')) LIKE ? OR LOWER(t.category) LIKE ?)");
    params.push(q, q, q);
  }

  const rows = db
    .prepare(`
      SELECT
        t.*,
        p.name AS patient_name,
        p.phone AS patient_phone,
        pr.name AS professional_name
      FROM transactions t
      LEFT JOIN patients p ON p.id = t.patient_id
      LEFT JOIN professionals pr ON pr.id = t.professional_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY t.due_date DESC, t.created_at DESC
    `)
    .all(...params);

  let receivedCents = 0;
  let pendingDepositsCents = 0;
  let receivableCents = 0;
  let expensesCents = 0;
  let expensesPendingCents = 0;
  let paidIncomeCount = 0;
  let pendingIncomeCount = 0;

  const byMethodMap = new Map();
  const byCategoryMap = new Map();
  const dailyMap = new Map();
  const profStatsMap = new Map();

  for (const row of rows) {
    if (row.status === "cancelled") continue;
    const amt = Number(row.amount_cents || 0);
    const dayKey = String(row.due_date || "").slice(0, 10);

    if (!dailyMap.has(dayKey)) {
      dailyMap.set(dayKey, { date: dayKey, incomePaidCents: 0, incomePendingCents: 0, expenseCents: 0 });
    }
    const dayBucket = dailyMap.get(dayKey);

    if (row.type === "income") {
      if (row.status === "paid") {
        receivedCents += amt;
        paidIncomeCount += 1;
        dayBucket.incomePaidCents += amt;

        const m = byMethodMap.get(row.method) || { method: row.method, totalCents: 0, count: 0 };
        m.totalCents += amt;
        m.count += 1;
        byMethodMap.set(row.method, m);

        const c = byCategoryMap.get(row.category) || { category: row.category, type: "income", totalCents: 0, count: 0 };
        c.totalCents += amt;
        c.count += 1;
        byCategoryMap.set(row.category, c);

        if (row.professional_id) {
          const ps = profStatsMap.get(row.professional_id) || {
            grossPaidCents: 0,
            pendingCents: 0,
            txCount: 0,
          };
          ps.grossPaidCents += amt;
          ps.txCount += 1;
          profStatsMap.set(row.professional_id, ps);
        }
      } else if (row.status === "pending") {
        receivableCents += amt;
        pendingIncomeCount += 1;
        dayBucket.incomePendingCents += amt;
        if (row.category === "sinal_pix") {
          pendingDepositsCents += amt;
        }
        if (row.professional_id) {
          const ps = profStatsMap.get(row.professional_id) || {
            grossPaidCents: 0,
            pendingCents: 0,
            txCount: 0,
          };
          ps.pendingCents += amt;
          profStatsMap.set(row.professional_id, ps);
        }
      }
    } else if (row.type === "expense") {
      if (row.status === "paid") {
        expensesCents += amt;
        dayBucket.expenseCents += amt;
      } else if (row.status === "pending") {
        expensesPendingCents += amt;
      }
      const cKey = `exp:${row.category}`;
      const c = byCategoryMap.get(cKey) || { category: row.category, type: "expense", totalCents: 0, count: 0 };
      c.totalCents += amt;
      c.count += 1;
      byCategoryMap.set(cKey, c);
    }
  }

  const professionals = db
    .prepare("SELECT id, name, role, commission_pct, avatar_url, active FROM professionals WHERE clinic_id = ? ORDER BY active DESC, name ASC")
    .all(clinic.id);

  const professionalPayouts = professionals.map((prof) => {
    const stats = profStatsMap.get(prof.id) || { grossPaidCents: 0, pendingCents: 0, txCount: 0 };
    const commissionPct = Number(prof.commission_pct || 0);
    const payoutCents = Math.round((stats.grossPaidCents * commissionPct) / 100);
    const clinicMarginCents = stats.grossPaidCents - payoutCents;
    return {
      professionalId: prof.id,
      name: prof.name,
      role: prof.role,
      avatarUrl: prof.avatar_url,
      active: Boolean(prof.active),
      commissionPct,
      grossPaidCents: stats.grossPaidCents,
      pendingCents: stats.pendingCents,
      payoutCents,
      clinicMarginCents,
      transactionsCount: stats.txCount,
    };
  });

  const totalPayoutCents = professionalPayouts.reduce((acc, p) => acc + p.payoutCents, 0);

  return {
    clinicId: clinic.id,
    period: { from, to },
    summary: {
      receivedCents,
      pendingDepositsCents,
      receivableCents,
      expensesCents,
      expensesPendingCents,
      totalPayoutCents,
      netBalanceCents: receivedCents - expensesCents,
      netAfterPayoutsCents: receivedCents - expensesCents - totalPayoutCents,
      projectedNetCents: receivedCents + receivableCents - (expensesCents + expensesPendingCents),
      paidIncomeCount,
      pendingIncomeCount,
      avgTicketCents: paidIncomeCount > 0 ? Math.round(receivedCents / paidIncomeCount) : 0,
    },
    byMethod: Array.from(byMethodMap.values()).sort((a, b) => b.totalCents - a.totalCents),
    byCategory: Array.from(byCategoryMap.values()).sort((a, b) => b.totalCents - a.totalCents),
    professionalPayouts,
    dailySeries: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    transactions: rows.map(formatTransactionRow),
  };
}

/**
 * Cria uma cobrança Pix avulsa real (EMVCo BACEN + QR Code DataURL + registro financeiro).
 */
async function createStandalonePixCharge(db, clinic, body = {}) {
  const amountCents = Math.round(Number(body.amountCents || 0));
  if (!Number.isFinite(amountCents) || amountCents < 100) {
    return { error: "Informe um valor válido em centavos (mínimo R$ 1,00).", status: 400 };
  }
  if (!clinic.pix_key || !clinic.pix_key.trim()) {
    return {
      error: "Configure a chave Pix da clínica no Estúdio do Site antes de gerar cobranças Pix.",
      status: 400,
    };
  }

  const description = String(body.description || "Cobrança Pix Avulsa").trim().slice(0, 160);
  const category = String(body.category || "cobranca_pix").trim().slice(0, 60) || "cobranca_pix";
  const dueDate = String(body.dueDate || getSaoPauloTodayDateStr()).slice(0, 10);
  const patientId = body.patientId ? String(body.patientId).trim() : null;
  const professionalId = body.professionalId ? String(body.professionalId).trim() : null;
  const appointmentId = body.appointmentId ? String(body.appointmentId).trim() : null;
  const proposalId = body.proposalId ? String(body.proposalId).trim() : null;

  let patient = null;
  if (patientId) {
    patient = db
      .prepare("SELECT id, name, phone FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(patientId, clinic.id);
    if (!patient) {
      return { error: "Paciente informado não encontrado nesta clínica.", status: 404 };
    }
  }

  if (professionalId) {
    const prof = db
      .prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(professionalId, clinic.id);
    if (!prof) {
      return { error: "Profissional informado não encontrado nesta clínica.", status: 404 };
    }
  }

  const txid = makePixTxid("PIX");
  const pix = await generatePixQr({
    key: clinic.pix_key,
    keyType: clinic.pix_key_type,
    merchantName: clinic.pix_merchant_name || clinic.name,
    merchantCity: clinic.pix_merchant_city || clinic.city || "SAO PAULO",
    amountCents,
    txid,
    description: description.slice(0, 40),
  });

  const id = makeId("tx");
  const nowIso = new Date().toISOString();

  db.prepare(`
    INSERT INTO transactions (
      id, clinic_id, patient_id, appointment_id, proposal_id, professional_id,
      type, category, description, amount_cents, method, status,
      pix_txid, pix_payload, due_date, paid_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'income', ?, ?, ?, 'pix', 'pending', ?, ?, ?, NULL, ?)
  `).run(
    id,
    clinic.id,
    patient ? patient.id : null,
    appointmentId,
    proposalId,
    professionalId,
    category,
    description,
    amountCents,
    pix.txid,
    pix.payload,
    dueDate,
    nowIso,
  );

  const createdRow = db
    .prepare(`
      SELECT t.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS professional_name
      FROM transactions t
      LEFT JOIN patients p ON p.id = t.patient_id
      LEFT JOIN professionals pr ON pr.id = t.professional_id
      WHERE t.id = ? LIMIT 1
    `)
    .get(id);

  const patientPhone = patient?.phone || String(body.phone || "").trim();
  const firstName = (patient?.name || String(body.payerName || "")).split(/\s+/)[0] || "olá";
  const whatsappMessage = `Olá ${firstName}! Segue o Pix copia e cola da ${clinic.name} referente a ${description} no valor de ${formatMoneyBr(amountCents)}:\n\n${pix.payload}`;

  void dispatchWebhookEvent(db, clinic.id, "transaction.created", {
    transactionId: id,
    type: "income",
    method: "pix",
    amountCents,
    description,
    pixTxid: pix.txid,
  });

  return {
    status: 201,
    transaction: formatTransactionRow(createdRow),
    pix: {
      txid: pix.txid,
      payload: pix.payload,
      qrDataUrl: pix.qrDataUrl,
      amountCents,
      key: clinic.pix_key,
      merchantName: clinic.pix_merchant_name || clinic.name,
    },
    whatsappUrl: patientPhone ? buildWhatsAppUrl(patientPhone, whatsappMessage) : "",
  };
}

/**
 * Router Admin complementar (M04):
 * - Radar de Recuperação (/recovery)
 * - Financeiro Pix & Repasses (/finance/*)
 * - Estúdio do Site (/studio/*)
 * - Modo Agência (/agency/*)
 * - Chaves API v1 (/api-keys/*)
 * - Webhooks (/webhooks/*)
 */
export function createGrowthAdminRouter(db) {
  const router = express.Router();
  const requireAuth = createRequireAuth(db);

  router.use(requireAuth);

  router.use(createActiveClinicMiddleware(db));

  // =========================================================================
  // 1. RADAR DE RECUPERAÇÃO
  // =========================================================================

  router.get("/recovery", (req, res) => {
    const report = buildRecoveryReport(db, req.clinic, {
      baseOrigin: getBaseOrigin(req),
      stalledDays: req.query.stalledDays != null ? Number(req.query.stalledDays) : 3,
      noshowHours: req.query.noshowHours != null ? Number(req.query.noshowHours) : 48,
      returnDays: req.query.returnDays != null ? Number(req.query.returnDays) : 150,
      includeDismissed: req.query.includeDismissed === "1" || req.query.includeDismissed === "true",
    });
    return res.json(report);
  });

  router.post("/recovery/actions", (req, res) => {
    try {
      return res.status(201).json({ action: recordRecoveryAction(db, req.clinic, req.body || {}) });
    } catch (err) {
      return res.status(Number(err.status) || 500).json({ error: err.message, code: err.code || "RECOVERY_ERROR" });
    }
  });

  router.patch("/recovery/actions/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM recovery_actions WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Ação de recuperação não encontrada.", code: "NOT_FOUND" });
    }

    const body = req.body || {};
    const status = body.status != null ? String(body.status).trim() : existing.status;
    if (!VALID_RECOVERY_STATUSES.has(status)) {
      return res.status(400).json({ error: "Status inválido.", code: "INVALID_STATUS" });
    }

    let recoveredCents =
      body.recoveredCents != null
        ? Math.max(0, Math.round(Number(body.recoveredCents)))
        : existing.recovered_cents;
    if (status === "recovered" && recoveredCents === 0 && existing.potential_cents > 0) {
      recoveredCents = existing.potential_cents;
    }
    if (status !== "recovered") {
      recoveredCents = 0;
    }

    const notes = body.notes != null ? String(body.notes).trim().slice(0, 600) : existing.notes;
    const nowIso = new Date().toISOString();
    const resolvedAt =
      status === "recovered" || status === "dismissed" ? existing.resolved_at || nowIso : null;

    db.prepare(`
      UPDATE recovery_actions
      SET status = ?, recovered_cents = ?, notes = ?, resolved_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(status, recoveredCents, notes, resolvedAt, existing.id, clinic.id);

    const updated = db
      .prepare(`
        SELECT r.*, p.name AS patient_name, p.phone AS patient_phone
        FROM recovery_actions r
        LEFT JOIN patients p ON p.id = r.patient_id
        WHERE r.id = ? LIMIT 1
      `)
      .get(existing.id);

    const formatted = formatRecoveryActionRow(updated);
    if (status === "recovered" && existing.status !== "recovered") {
      void dispatchWebhookEvent(db, clinic.id, "recovery.recovered", formatted);
    }

    return res.json({ action: formatted });
  });

  // =========================================================================
  // 2. FINANCEIRO PIX & REPASSES
  // =========================================================================

  router.get("/finance/summary", (req, res) => {
    const data = buildFinanceSummary(db, req.clinic, req.query || {});
    return res.json(data);
  });

  /** Painel do Financeiro: 12 meses, mês até hoje × mesmo período do mês passado, a receber, últimos recebimentos. */
  router.get("/finance/painel", (req, res) => {
    const cid = req.clinic.id;
    const hojeStr = getSaoPauloTodayDateStr();
    const [y, m, d] = hojeStr.split("-").map(Number);
    const mesKey = (yy, mm) => `${yy}-${String(mm).padStart(2, "0")}`;
    const meses = [];
    for (let k = 11; k >= 0; k -= 1) {
      const dt = new Date(Date.UTC(y, m - 1 - k, 1));
      meses.push(mesKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1));
    }
    const atual = meses[11];
    const anterior = meses[10];
    const dia = String(d).padStart(2, "0");
    const porMes = db
      .prepare(`
        SELECT substr(paid_at, 1, 7) AS mes,
          SUM(CASE WHEN type = 'income' THEN amount_cents ELSE 0 END) AS rec,
          SUM(CASE WHEN type = 'expense' THEN amount_cents ELSE 0 END) AS desp,
          COUNT(CASE WHEN type = 'income' THEN 1 END) AS n
        FROM transactions WHERE clinic_id = ? AND status = 'paid' AND paid_at IS NOT NULL AND substr(paid_at, 1, 7) >= ?
        GROUP BY 1
      `)
      .all(cid, meses[0]);
    const mapa = new Map(porMes.map((r) => [r.mes, r]));
    // Mês até hoje e o mesmo pedaço do mês passado (comparação justa).
    const ate = (mes) =>
      db
        .prepare(`
          SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_cents END), 0) AS rec,
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_cents END), 0) AS desp,
            COUNT(CASE WHEN type = 'income' THEN 1 END) AS n,
            COUNT(DISTINCT CASE WHEN type = 'income' THEN patient_id END) AS pacientes
          FROM transactions WHERE clinic_id = ? AND status = 'paid' AND substr(paid_at, 1, 7) = ? AND substr(paid_at, 9, 2) <= ?
        `)
        .get(cid, mes, dia);
    const agora = ate(atual);
    const antes = ate(anterior);
    const pend = db
      .prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN type = 'income' THEN amount_cents END), 0) AS receber,
          COUNT(CASE WHEN type = 'income' THEN 1 END) AS nReceber,
          COALESCE(SUM(CASE WHEN type = 'income' AND due_date < ? THEN amount_cents END), 0) AS atrasado,
          COUNT(CASE WHEN type = 'income' AND due_date < ? THEN 1 END) AS nAtrasado,
          COALESCE(SUM(CASE WHEN type = 'income' AND substr(due_date, 1, 7) = ? THEN amount_cents END), 0) AS receberMes,
          COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_cents END), 0) AS pagar,
          COUNT(CASE WHEN type = 'expense' THEN 1 END) AS nPagar
        FROM transactions WHERE clinic_id = ? AND status = 'pending'
      `)
      .get(hojeStr, hojeStr, atual, cid);
    const recMesTodo = mapa.get(atual)?.rec || 0;
    const metodos = db
      .prepare(`SELECT method, SUM(amount_cents) AS v FROM transactions WHERE clinic_id = ? AND status = 'paid' AND type = 'income' AND substr(paid_at, 1, 7) = ? GROUP BY method ORDER BY v DESC`)
      .all(cid, atual)
      .map((r) => ({ method: r.method, cents: r.v }));
    const recentes = db
      .prepare(`
        SELECT t.id, t.description, t.amount_cents, t.method, t.paid_at, p.name AS patient_name
        FROM transactions t LEFT JOIN patients p ON p.id = t.patient_id
        WHERE t.clinic_id = ? AND t.status = 'paid' AND t.type = 'income'
        ORDER BY t.paid_at DESC LIMIT 7
      `)
      .all(cid)
      .map((r) => ({ id: r.id, description: r.description, amountCents: r.amount_cents, method: r.method, paidAt: r.paid_at, patientName: r.patient_name || "" }));
    const pct = (a, b) => (b !== 0 ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null);
    return res.json({
      hoje: hojeStr,
      mes: atual,
      meses: meses.map((k) => ({ mes: k, receitaCents: mapa.get(k)?.rec || 0, despesaCents: mapa.get(k)?.desp || 0 })),
      mesAteHoje: {
        receitaCents: agora.rec,
        despesaCents: agora.desp,
        resultadoCents: agora.rec - agora.desp,
        recebimentos: agora.n,
        pacientes: agora.pacientes,
        ticketCents: agora.n ? Math.round(agora.rec / agora.n) : 0,
      },
      mesmoPeriodoAnterior: {
        receitaCents: antes.rec,
        despesaCents: antes.desp,
        resultadoCents: antes.rec - antes.desp,
        recebimentos: antes.n,
        pacientes: antes.pacientes,
        ticketCents: antes.n ? Math.round(antes.rec / antes.n) : 0,
      },
      variacao: {
        receita: pct(agora.rec, antes.rec),
        despesa: pct(agora.desp, antes.desp),
        resultado: pct(agora.rec - agora.desp, antes.rec - antes.desp),
        pacientes: pct(agora.pacientes, antes.pacientes),
        ticket: pct(agora.n ? agora.rec / agora.n : 0, antes.n ? antes.rec / antes.n : 0),
      },
      previstoMes: { recebidoCents: recMesTodo, previstoCents: recMesTodo + pend.receberMes },
      aReceber: { cents: pend.receber, n: pend.nReceber, atrasadoCents: pend.atrasado, nAtrasado: pend.nAtrasado },
      aPagar: { cents: pend.pagar, n: pend.nPagar },
      metodos,
      recentes,
    });
  });

  router.get("/finance/transactions", (req, res) => {
    const data = buildFinanceSummary(db, req.clinic, req.query || {});
    return res.json({
      period: data.period,
      total: data.transactions.length,
      transactions: data.transactions,
    });
  });

  router.post("/finance/transactions", async (req, res) => {
    try {
      const clinic = req.clinic;
      const body = req.body || {};
      const type = String(body.type || "income").trim();
      const status = String(body.status || "pending").trim();
      const method = txMethod(String(body.method || "pix").trim());
      const category = String(body.category || (type === "expense" ? "despesa_fixa" : "consulta"))
        .trim()
        .slice(0, 60);
      const description = String(body.description || "").trim().slice(0, 200);
      const amountCents = Math.round(Number(body.amountCents || 0));
      const dueDate = String(body.dueDate || getSaoPauloTodayDateStr()).slice(0, 10);

      if (!VALID_TX_TYPES.has(type)) {
        return res.status(400).json({ error: "type deve ser income ou expense.", code: "INVALID_TYPE" });
      }
      if (!VALID_TX_STATUSES.has(status)) {
        return res.status(400).json({ error: "status deve ser pending, paid ou cancelled.", code: "INVALID_STATUS" });
      }
      if (!VALID_TX_METHODS.has(method)) {
        return res.status(400).json({ error: "Método de pagamento inválido.", code: "INVALID_METHOD" });
      }
      if (!description) {
        return res.status(400).json({ error: "Informe a descrição do lançamento.", code: "MISSING_DESCRIPTION" });
      }
      if (!Number.isFinite(amountCents) || amountCents <= 0) {
        return res.status(400).json({ error: "Informe um valor maior que zero em centavos.", code: "INVALID_AMOUNT" });
      }

      const patientId = body.patientId ? String(body.patientId).trim() : null;
      const professionalId = body.professionalId ? String(body.professionalId).trim() : null;
      const appointmentId = body.appointmentId ? String(body.appointmentId).trim() : null;
      const proposalId = body.proposalId ? String(body.proposalId).trim() : null;

      let pixTxid = "";
      let pixPayload = "";
      let pixQrDataUrl = null;

      if (type === "income" && method === "pix" && clinic.pix_key && clinic.pix_key.trim()) {
        const pix = await generatePixQr({
          key: clinic.pix_key,
          keyType: clinic.pix_key_type,
          merchantName: clinic.pix_merchant_name || clinic.name,
          merchantCity: clinic.pix_merchant_city || clinic.city || "SAO PAULO",
          amountCents,
          txid: makePixTxid("TX"),
          description: description.slice(0, 36),
        });
        pixTxid = pix.txid;
        pixPayload = pix.payload;
        pixQrDataUrl = pix.qrDataUrl;
      }

      const id = makeId("tx");
      const nowIso = new Date().toISOString();
      const paidAt = status === "paid" ? String(body.paidAt || nowIso) : null;

      db.prepare(`
        INSERT INTO transactions (
          id, clinic_id, patient_id, appointment_id, proposal_id, professional_id,
          type, category, description, amount_cents, method, status,
          pix_txid, pix_payload, due_date, paid_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        clinic.id,
        patientId,
        appointmentId,
        proposalId,
        professionalId,
        type,
        category,
        description,
        amountCents,
        method,
        status,
        pixTxid,
        pixPayload,
        dueDate,
        paidAt,
        nowIso,
      );

      const created = db
        .prepare(`
          SELECT t.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS professional_name
          FROM transactions t
          LEFT JOIN patients p ON p.id = t.patient_id
          LEFT JOIN professionals pr ON pr.id = t.professional_id
          WHERE t.id = ? LIMIT 1
        `)
        .get(id);

      const formatted = formatTransactionRow(created);
      void dispatchWebhookEvent(
        db,
        clinic.id,
        status === "paid" ? "transaction.paid" : "transaction.created",
        formatted,
      );

      return res.status(201).json({
        transaction: formatted,
        pixQrDataUrl,
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Erro ao criar lançamento." });
    }
  });

  router.post("/finance/pix-charge", async (req, res) => {
    try {
      const result = await createStandalonePixCharge(db, req.clinic, req.body || {});
      if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.status(201).json({
        transaction: result.transaction,
        pix: result.pix,
        whatsappUrl: result.whatsappUrl,
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Erro ao gerar cobrança Pix." });
    }
  });

  router.post("/finance/transactions/:id/pay", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM transactions WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Lançamento não encontrado.", code: "NOT_FOUND" });
    }

    const body = req.body || {};
    const method = body.method && VALID_TX_METHODS.has(txMethod(body.method)) ? txMethod(body.method) : existing.method;
    const nowIso = new Date().toISOString();
    const paidAt = existing.paid_at || nowIso;

    db.prepare(`
      UPDATE transactions
      SET status = 'paid', method = ?, paid_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(method, paidAt, existing.id, clinic.id);

    let appointmentSynced = false;
    if (existing.appointment_id && existing.type === "income" && existing.category === "sinal_pix") {
      const appt = db
        .prepare("SELECT id, status, patient_id FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
        .get(existing.appointment_id, clinic.id);
      if (appt) {
        db.prepare(`
          UPDATE appointments
          SET deposit_status = 'paid',
              deposit_paid_at = COALESCE(deposit_paid_at, ?),
              status = CASE WHEN status = 'scheduled' THEN 'confirmed' ELSE status END,
              confirmed_at = COALESCE(confirmed_at, ?),
              updated_at = ?
          WHERE id = ? AND clinic_id = ?
        `).run(paidAt, paidAt, nowIso, appt.id, clinic.id);
        appointmentSynced = true;

        if (appt.patient_id) {
          db.prepare(`
            UPDATE patients
            SET stage = CASE WHEN stage IN ('lead_site', 'agendado') THEN 'confirmado' ELSE stage END,
                updated_at = ?
            WHERE id = ? AND clinic_id = ?
          `).run(nowIso, appt.patient_id, clinic.id);
        }
      }
    }

    const updated = db
      .prepare(`
        SELECT t.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS professional_name
        FROM transactions t
        LEFT JOIN patients p ON p.id = t.patient_id
        LEFT JOIN professionals pr ON pr.id = t.professional_id
        WHERE t.id = ? LIMIT 1
      `)
      .get(existing.id);

    const formatted = formatTransactionRow(updated);
    const evt = method === "pix" ? "pix.paid" : "transaction.paid";
    void dispatchWebhookEvent(db, clinic.id, evt, {
      ...formatted,
      appointmentSynced,
    });

    return res.json({
      transaction: formatted,
      appointmentSynced,
    });
  });

  router.patch("/finance/transactions/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM transactions WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Lançamento não encontrado.", code: "NOT_FOUND" });
    }

    const body = req.body || {};
    const description = body.description != null ? String(body.description).trim().slice(0, 200) : existing.description;
    const category = body.category != null ? String(body.category).trim().slice(0, 60) : existing.category;
    const method = body.method != null && VALID_TX_METHODS.has(txMethod(body.method)) ? txMethod(body.method) : existing.method;
    const status = body.status != null && VALID_TX_STATUSES.has(String(body.status)) ? String(body.status) : existing.status;
    const amountCents =
      body.amountCents != null ? Math.max(1, Math.round(Number(body.amountCents))) : existing.amount_cents;
    const dueDate = body.dueDate != null ? String(body.dueDate).slice(0, 10) : existing.due_date;
    const professionalId =
      body.professionalId !== undefined ? (body.professionalId ? String(body.professionalId) : null) : existing.professional_id;
    const paidAt =
      status === "paid" ? existing.paid_at || new Date().toISOString() : status === "pending" ? null : existing.paid_at;

    db.prepare(`
      UPDATE transactions
      SET description = ?, category = ?, method = ?, status = ?, amount_cents = ?,
          due_date = ?, professional_id = ?, paid_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(description, category, method, status, amountCents, dueDate, professionalId, paidAt, existing.id, clinic.id);

    const updated = db
      .prepare(`
        SELECT t.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS professional_name
        FROM transactions t
        LEFT JOIN patients p ON p.id = t.patient_id
        LEFT JOIN professionals pr ON pr.id = t.professional_id
        WHERE t.id = ? LIMIT 1
      `)
      .get(existing.id);

    return res.json({ transaction: formatTransactionRow(updated) });
  });

  router.delete("/finance/transactions/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id FROM transactions WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Lançamento não encontrado.", code: "NOT_FOUND" });
    }
    db.prepare("DELETE FROM transactions WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
    return res.json({ ok: true, deletedId: existing.id });
  });

  // =========================================================================
  // 3. ESTÚDIO DO SITE (Clínica, Horários, Serviços, Equipe, Depoimentos, FAQs)
  // =========================================================================

  router.get("/studio", (req, res) => {
    const clinic = req.clinic;
    const professionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? ORDER BY active DESC, created_at ASC")
      .all(clinic.id)
      .map(formatProfessionalRow);
    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? ORDER BY active DESC, sort_order ASC, created_at ASC")
      .all(clinic.id)
      .map(formatServiceRow);

    return res.json({
      clinic: formatClinicFull(clinic, getBaseOrigin(req)),
      professionals,
      services,
      palettes: PALETTE_PRESETS,
      mediaAssets: listLocalClinicaMedia(),
    });
  });

  function handleUpdateStudioClinic(req, res) {
    const clinic = req.clinic;
    const body = req.body || {};
    const nextCnes = body.cnes != null ? String(body.cnes).replace(/\D/g, "") : (clinic.cnes || "");
    const nextCnpj = body.cnpj != null ? normalizeClinicCnpj(body.cnpj) : (clinic.cnpj || "");
    if (nextCnes && nextCnes.length !== 7) {
      return res.status(400).json({ error: "O CNES deve conter 7 d\u00edgitos ou ficar vazio.", code: "INVALID_CNES" });
    }
    if (nextCnpj === null) {
      return res.status(400).json({ error: "Informe um CNPJ v\u00e1lido ou deixe o campo vazio.", code: "INVALID_CNPJ" });
    }

    let nextSlug = clinic.slug;
    if (body.slug != null && String(body.slug).trim() !== "") {
      const cleaned = slugify(body.slug);
      if (cleaned.length < 3) {
        return res.status(400).json({ error: "O slug deve ter pelo menos 3 caracteres.", code: "INVALID_SLUG" });
      }
      const conflict = db
        .prepare("SELECT id FROM clinics WHERE slug = ? AND id != ? LIMIT 1")
        .get(cleaned, clinic.id);
      if (conflict) {
        return res.status(409).json({ error: "Este endereço (slug) já está em uso por outra clínica.", code: "SLUG_IN_USE" });
      }
      nextSlug = cleaned;
    }

    const nextPalette = body.palette != null ? String(body.palette).trim().toLowerCase() : clinic.palette;
    const preset = PALETTE_PRESETS.find((p) => p.key === nextPalette);
    let nextPrimaryColor =
      body.primaryColor != null
        ? String(body.primaryColor).trim()
        : preset && body.palette != null
          ? preset.primaryColor
          : clinic.primary_color;
    if (!/^#[0-9a-fA-F]{6}$/.test(nextPrimaryColor)) {
      nextPrimaryColor = preset?.primaryColor || clinic.primary_color || "#1a5cff";
    }

    const nextPixKey = body.pixKey != null ? String(body.pixKey).trim().slice(0, 140) : clinic.pix_key;
    const nextPixKeyType =
      body.pixKeyType != null && String(body.pixKeyType).trim()
        ? String(body.pixKeyType).trim()
        : body.pixKey != null
          ? detectPixKeyType(nextPixKey)
          : clinic.pix_key_type;

    const nextOpeningHours =
      body.openingHours != null
        ? JSON.stringify(sanitizeOpeningHours(body.openingHours, safeJsonParse(clinic.opening_hours_json, DEFAULT_OPENING_HOURS)))
        : clinic.opening_hours_json;
    const nextGallery =
      body.gallery != null ? JSON.stringify(sanitizeGallery(body.gallery)) : clinic.gallery_json;
    const nextTestimonials =
      body.testimonials != null
        ? JSON.stringify(sanitizeTestimonials(body.testimonials))
        : clinic.testimonials_json;
    const nextFaqs = body.faqs != null ? JSON.stringify(sanitizeFaqs(body.faqs)) : clinic.faqs_json;

    const nowIso = new Date().toISOString();

    db.prepare(`
      UPDATE clinics SET
        slug = ?,
        name = ?,
        cnes = ?,
        cnpj = ?,
        specialty = ?,
        tagline = ?,
        hero_headline = ?,
        hero_subheadline = ?,
        palette = ?,
        primary_color = ?,
        phone = ?,
        whatsapp = ?,
        email = ?,
        address = ?,
        city = ?,
        state = ?,
        maps_url = ?,
        google_rating = ?,
        google_reviews_count = ?,
        pix_key = ?,
        pix_key_type = ?,
        pix_merchant_name = ?,
        pix_merchant_city = ?,
        deposit_policy = ?,
        deposit_required = ?,
        avg_ticket_cents = ?,
        opening_hours_json = ?,
        opening_hours_label = ?,
        hero_image = ?,
        gallery_json = ?,
        testimonials_json = ?,
        faqs_json = ?,
        tv_notice = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      nextSlug,
      body.name != null ? String(body.name).trim().slice(0, 140) || clinic.name : clinic.name,
      nextCnes,
      nextCnpj,
      body.specialty != null ? String(body.specialty).trim().slice(0, 160) : clinic.specialty,
      body.tagline != null ? String(body.tagline).trim().slice(0, 240) : clinic.tagline,
      body.heroHeadline != null ? String(body.heroHeadline).trim().slice(0, 240) : clinic.hero_headline,
      body.heroSubheadline != null ? String(body.heroSubheadline).trim().slice(0, 420) : clinic.hero_subheadline,
      nextPalette || "azul",
      nextPrimaryColor,
      body.phone != null ? String(body.phone).trim().slice(0, 40) : clinic.phone,
      body.whatsapp != null ? normalizePhoneDigits(body.whatsapp) || String(body.whatsapp).trim().slice(0, 40) : clinic.whatsapp,
      body.email != null ? String(body.email).trim().slice(0, 120) : clinic.email,
      body.address != null ? String(body.address).trim().slice(0, 240) : clinic.address,
      body.city != null ? String(body.city).trim().slice(0, 80) : clinic.city,
      body.state != null ? String(body.state).trim().toUpperCase().slice(0, 2) : clinic.state,
      body.mapsUrl != null ? String(body.mapsUrl).trim().slice(0, 400) : clinic.maps_url,
      body.googleRating != null ? Math.min(5, Math.max(1, Number(body.googleRating) || 4.9)) : clinic.google_rating,
      body.googleReviewsCount != null ? Math.max(0, Math.round(Number(body.googleReviewsCount) || 0)) : clinic.google_reviews_count,
      nextPixKey,
      nextPixKeyType,
      body.pixMerchantName != null ? String(body.pixMerchantName).trim().slice(0, 40) : clinic.pix_merchant_name,
      body.pixMerchantCity != null ? String(body.pixMerchantCity).trim().slice(0, 40) : clinic.pix_merchant_city,
      body.depositPolicy != null ? String(body.depositPolicy).trim().slice(0, 320) : clinic.deposit_policy,
      body.depositRequired != null ? (body.depositRequired ? 1 : 0) : clinic.deposit_required,
      body.avgTicketCents != null ? Math.max(0, Math.round(Number(body.avgTicketCents) || 0)) : clinic.avg_ticket_cents,
      nextOpeningHours,
      body.openingHoursLabel != null ? String(body.openingHoursLabel).trim().slice(0, 140) : clinic.opening_hours_label,
      body.heroImage != null ? String(body.heroImage).trim().slice(0, 300) : clinic.hero_image,
      nextGallery,
      nextTestimonials,
      nextFaqs,
      body.tvNotice != null ? String(body.tvNotice).trim().slice(0, 300) : clinic.tv_notice,
      nowIso,
      clinic.id,
    );

    if (body.payAtClinic != null) {
      db.prepare("UPDATE clinics SET pay_at_clinic = ? WHERE id = ?").run(body.payAtClinic ? 1 : 0, clinic.id);
    }
    const updated = db.prepare("SELECT * FROM clinics WHERE id = ? LIMIT 1").get(clinic.id);
    return res.json({ clinic: formatClinicFull(updated, getBaseOrigin(req)) });
  }

  router.put("/studio/clinic", handleUpdateStudioClinic);
  router.patch("/studio/clinic", handleUpdateStudioClinic);

  router.put("/studio/hours", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const sanitized = sanitizeOpeningHours(
      body.openingHours || body.hours || body,
      safeJsonParse(clinic.opening_hours_json, DEFAULT_OPENING_HOURS),
    );
    const label =
      body.openingHoursLabel != null ? String(body.openingHoursLabel).trim().slice(0, 140) : clinic.opening_hours_label;
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE clinics SET opening_hours_json = ?, opening_hours_label = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(sanitized),
      label,
      nowIso,
      clinic.id,
    );
    return res.json({ openingHours: sanitized, openingHoursLabel: label });
  });

  router.put("/studio/testimonials", (req, res) => {
    const clinic = req.clinic;
    const items = sanitizeTestimonials(req.body?.testimonials ?? req.body);
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE clinics SET testimonials_json = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(items),
      nowIso,
      clinic.id,
    );
    return res.json({ testimonials: items });
  });

  router.put("/studio/faqs", (req, res) => {
    const clinic = req.clinic;
    const items = sanitizeFaqs(req.body?.faqs ?? req.body);
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE clinics SET faqs_json = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(items),
      nowIso,
      clinic.id,
    );
    return res.json({ faqs: items });
  });

  // --- CRUD Serviços ---
  router.get("/studio/services", (req, res) => {
    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? ORDER BY active DESC, sort_order ASC, created_at ASC")
      .all(req.clinic.id)
      .map(formatServiceRow);
    return res.json({ services });
  });

  router.post("/studio/services", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 120);
    if (!name) {
      return res.status(400).json({ error: "Informe o nome do serviço.", code: "MISSING_NAME" });
    }
    let sigtap;
    try {
      sigtap = cleanSigtap(body);
    } catch (err) {
      return res.status(400).json({ error: err.message, code: err.code });
    }
    const id = makeId("srv");
    const nowIso = new Date().toISOString();
    const maxOrder =
      db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM services WHERE clinic_id = ?").get(clinic.id)?.m || 0;

    db.prepare(`
      INSERT INTO services (
        id, clinic_id, name, category, description, duration_min,
        price_cents, deposit_cents, return_cycle_days, featured, active, sort_order, created_at,
        sigtap_code, sigtap_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      clinic.id,
      name,
      String(body.category || "Consulta").trim().slice(0, 60) || "Consulta",
      String(body.description || "").trim().slice(0, 400),
      Math.max(10, Math.min(360, Math.round(Number(body.durationMin || 45)))),
      Math.max(0, Math.round(Number(body.priceCents || 0))),
      Math.max(0, Math.round(Number(body.depositCents || 0))),
      Math.max(7, Math.min(730, Math.round(Number(body.returnCycleDays || 180)))),
      body.featured === false ? 0 : 1,
      body.active === false ? 0 : 1,
      body.sortOrder != null ? Math.round(Number(body.sortOrder)) : maxOrder + 1,
      nowIso,
      sigtap[0],
      sigtap[1],
    );

    const created = db.prepare("SELECT * FROM services WHERE id = ? LIMIT 1").get(id);
    return res.status(201).json({ service: formatServiceRow(created) });
  });

  function handleUpdateService(req, res) {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM services WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Serviço não encontrado.", code: "NOT_FOUND" });
    }
    const body = req.body || {};
    let sigtap;
    try {
      sigtap = cleanSigtap(body, existing);
    } catch (err) {
      return res.status(400).json({ error: err.message, code: err.code });
    }
    db.prepare(`
      UPDATE services SET
        name = ?, category = ?, description = ?, duration_min = ?,
        price_cents = ?, deposit_cents = ?, return_cycle_days = ?,
        featured = ?, active = ?, sort_order = ?, sigtap_code = ?, sigtap_name = ?
      WHERE id = ? AND clinic_id = ?
    `).run(
      body.name != null ? String(body.name).trim().slice(0, 120) || existing.name : existing.name,
      body.category != null ? String(body.category).trim().slice(0, 60) : existing.category,
      body.description != null ? String(body.description).trim().slice(0, 400) : existing.description,
      body.durationMin != null ? Math.max(10, Math.min(360, Math.round(Number(body.durationMin)))) : existing.duration_min,
      body.priceCents != null ? Math.max(0, Math.round(Number(body.priceCents))) : existing.price_cents,
      body.depositCents != null ? Math.max(0, Math.round(Number(body.depositCents))) : existing.deposit_cents,
      body.returnCycleDays != null ? Math.max(7, Math.min(730, Math.round(Number(body.returnCycleDays)))) : existing.return_cycle_days,
      body.featured != null ? (body.featured ? 1 : 0) : existing.featured,
      body.active != null ? (body.active ? 1 : 0) : existing.active,
      body.sortOrder != null ? Math.round(Number(body.sortOrder)) : existing.sort_order,
      sigtap[0],
      sigtap[1],
      existing.id,
      clinic.id,
    );
    const updated = db.prepare("SELECT * FROM services WHERE id = ? LIMIT 1").get(existing.id);
    return res.json({ service: formatServiceRow(updated) });
  }

  router.put("/studio/services/:id", handleUpdateService);
  router.patch("/studio/services/:id", handleUpdateService);

  router.delete("/studio/services/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id FROM services WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Serviço não encontrado.", code: "NOT_FOUND" });
    }
    // Já foi usado na agenda: só desativa, para o histórico continuar dizendo o que foi feito.
    const used = db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE service_id = ?").get(existing.id)?.n || 0;
    if (used > 0) {
      db.prepare("UPDATE services SET active = 0 WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
      return res.json({ ok: true, archived: true, id: existing.id, message: "Serviço desativado (já tem consultas na agenda)." });
    }
    db.prepare("DELETE FROM services WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
    return res.json({ ok: true, deletedId: existing.id, archived: false });
  });

  // Serviços ativos da clínica, para o prontuário sugerir o procedimento SUS de cada um.
  router.get("/clinic-services", (req, res) => {
    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 ORDER BY sort_order ASC, name ASC")
      .all(req.clinic.id)
      .map((s) => ({ id: s.id, name: s.name, category: s.category, durationMin: s.duration_min, sigtapCode: s.sigtap_code || "", sigtapName: s.sigtap_name || "" }));
    return res.json({ services });
  });

  // --- CRUD Profissionais ---
  router.get("/studio/professionals", (req, res) => {
    const professionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? ORDER BY active DESC, created_at ASC")
      .all(req.clinic.id)
      .map(formatProfessionalRow);
    return res.json({ professionals });
  });

  router.post("/studio/professionals", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 120);
    const role = String(body.role || "Especialista").trim().slice(0, 120);
    if (!name) {
      return res.status(400).json({ error: "Informe o nome do profissional.", code: "MISSING_NAME" });
    }
    if (!isAllowedCbo(body.cboCode)) return res.status(400).json({ error: CBO_FORA_DA_LISTA, code: "CBO_REQUIRED" });
    const id = makeId("prof");
    const nowIso = new Date().toISOString();
    const scheduleJson =
      body.schedule && typeof body.schedule === "object" && Object.keys(body.schedule).length > 0
        ? JSON.stringify(sanitizeOpeningHours(body.schedule, safeJsonParse(clinic.opening_hours_json, DEFAULT_OPENING_HOURS)))
        : "{}";

    db.prepare(`
      INSERT INTO professionals (
        id, clinic_id, name, role, cbo_code, specialty_key, registry, bio, avatar_url, room_name,
        commission_pct, slot_interval_min, schedule_json, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      clinic.id,
      name,
      role,
      formatCbo(body.cboCode),
      specialtyFromCbo(body.cboCode),
      String(body.registry || "").trim().slice(0, 80),
      String(body.bio || "").trim().slice(0, 500),
      String(body.avatarUrl || "/clinica/medico-1.webp").trim().slice(0, 300),
      String(body.roomName || "Consultório 01").trim().slice(0, 80),
      Math.max(0, Math.min(100, Number(body.commissionPct ?? 45))),
      Math.max(10, Math.min(120, Math.round(Number(body.slotIntervalMin || 30)))),
      scheduleJson,
      body.active === false ? 0 : 1,
      nowIso,
    );

    const created = db.prepare("SELECT * FROM professionals WHERE id = ? LIMIT 1").get(id);
    return res.status(201).json({ professional: formatProfessionalRow(created) });
  });

  function handleUpdateProfessional(req, res) {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Profissional não encontrado.", code: "NOT_FOUND" });
    }
    const body = req.body || {};
    const cboCode = body.cboCode !== undefined ? body.cboCode : existing.cbo_code;
    // Trocar o CBO só para um da lista liberada; o que já estava no cadastro continua valendo.
    const cboMudou = normalizeCbo(cboCode) !== normalizeCbo(existing.cbo_code);
    if (cboMudou ? !isAllowedCbo(cboCode) : !isOfficialCbo(cboCode)) return res.status(400).json({ error: CBO_FORA_DA_LISTA, code: "CBO_REQUIRED" });
    let scheduleJson = existing.schedule_json;
    if (body.schedule !== undefined) {
      scheduleJson =
        body.schedule && typeof body.schedule === "object" && Object.keys(body.schedule).length > 0
          ? JSON.stringify(sanitizeOpeningHours(body.schedule, safeJsonParse(clinic.opening_hours_json, DEFAULT_OPENING_HOURS)))
          : "{}";
    }

    db.prepare(`
      UPDATE professionals SET
        name = ?, role = ?, cbo_code = ?, registry = ?, bio = ?, avatar_url = ?,
        room_name = ?, commission_pct = ?, slot_interval_min = ?, schedule_json = ?, active = ?
      WHERE id = ? AND clinic_id = ?
    `).run(
      body.name != null ? String(body.name).trim().slice(0, 120) || existing.name : existing.name,
      body.role != null ? String(body.role).trim().slice(0, 120) : existing.role,
      formatCbo(cboCode),
      body.registry != null ? String(body.registry).trim().slice(0, 80) : existing.registry,
      body.bio != null ? String(body.bio).trim().slice(0, 500) : existing.bio,
      body.avatarUrl != null ? String(body.avatarUrl).trim().slice(0, 300) : existing.avatar_url,
      body.roomName != null ? String(body.roomName).trim().slice(0, 80) : existing.room_name,
      body.commissionPct != null ? Math.max(0, Math.min(100, Number(body.commissionPct))) : existing.commission_pct,
      body.slotIntervalMin != null ? Math.max(10, Math.min(120, Math.round(Number(body.slotIntervalMin)))) : existing.slot_interval_min,
      scheduleJson,
      body.active != null ? (body.active ? 1 : 0) : existing.active,
      existing.id,
      clinic.id,
    );
    if (cboMudou) {
      db.prepare("UPDATE professionals SET specialty_key = ? WHERE id = ? AND clinic_id = ?").run(specialtyFromCbo(cboCode), existing.id, clinic.id);
    }

    const updated = db.prepare("SELECT * FROM professionals WHERE id = ? LIMIT 1").get(existing.id);
    return res.json({ professional: formatProfessionalRow(updated) });
  }

  router.put("/studio/professionals/:id", handleUpdateProfessional);
  router.patch("/studio/professionals/:id", handleUpdateProfessional);

  router.delete("/studio/professionals/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id FROM professionals WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Profissional não encontrado.", code: "NOT_FOUND" });
    }
    const apptsCount =
      db.prepare("SELECT COUNT(*) AS total FROM appointments WHERE professional_id = ?").get(existing.id)?.total || 0;
    if (apptsCount > 0) {
      db.prepare("UPDATE professionals SET active = 0 WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
      return res.json({
        ok: true,
        archived: true,
        id: existing.id,
        message: "Profissional desativado (histórico de consultas preservado na agenda).",
      });
    }
    db.prepare("DELETE FROM professionals WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
    return res.json({ ok: true, deletedId: existing.id, archived: false });
  });

  // =========================================================================
  // 4. MODO AGÊNCIA (Multi-Clínica + Clonador de Clínica-Demo Instantânea)
  // =========================================================================

  router.get("/agency/clinics", (req, res) => {
    const baseOrigin = getBaseOrigin(req);
    const start30dDate = addDaysToDateStr(getSaoPauloTodayDateStr(), -29);
    const rows = db
      .prepare(`
        SELECT c.* FROM clinics c
        JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
        ORDER BY c.is_demo ASC, c.created_at ASC
      `)
      .all(req.user.id);

    const clinics = rows.map((c) => {
      const patientsCount =
        db.prepare("SELECT COUNT(*) AS n FROM patients WHERE clinic_id = ?").get(c.id)?.n || 0;
      const appointments30dCount =
        db
          .prepare("SELECT COUNT(*) AS n FROM appointments WHERE clinic_id = ? AND kind != 'block' AND starts_at >= ?")
          .get(c.id, `${start30dDate}T00:00:00`)?.n || 0;
      const revenue30dCents =
        db
          .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM transactions WHERE clinic_id = ? AND type = 'income' AND status = 'paid' AND due_date >= ?")
          .get(c.id, start30dDate)?.s || 0;
      const servicesCount =
        db.prepare("SELECT COUNT(*) AS n FROM services WHERE clinic_id = ? AND active = 1").get(c.id)?.n || 0;
      const professionalsCount =
        db.prepare("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ? AND active = 1").get(c.id)?.n || 0;

      return {
        ...formatClinicFull(c, baseOrigin),
        metrics: {
          patientsCount,
          appointments30dCount,
          revenue30dCents,
          servicesCount,
          professionalsCount,
        },
      };
    });

    return res.json({
      total: clinics.length,
      clinics,
    });
  });

  router.post("/agency/clinics", (req, res) => {
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 140);
    if (!name) {
      return res.status(400).json({ error: "Informe o nome da clínica.", code: "MISSING_NAME" });
    }
    const slug = ensureUniqueSlug(db, body.slug || name);
    const specialty = String(body.specialty || "Clínica Médica & Especialidades").trim().slice(0, 160);
    const palette = String(body.palette || "azul").trim().toLowerCase();
    const preset = PALETTE_PRESETS.find((p) => p.key === palette) || PALETTE_PRESETS[0];
    const primaryColor =
      body.primaryColor && /^#[0-9a-fA-F]{6}$/.test(String(body.primaryColor))
        ? String(body.primaryColor)
        : preset.primaryColor;

    const id = makeId("cli");
    const nowIso = new Date().toISOString();
    const pixKey = String(body.pixKey || "").trim();
    const pixKeyType = body.pixKeyType ? String(body.pixKeyType) : detectPixKeyType(pixKey);
    const city = String(body.city || "São Paulo").trim().slice(0, 80);
    const state = String(body.state || "SP").trim().toUpperCase().slice(0, 2);

    db.prepare(`
      INSERT INTO clinics (
        id, slug, name, specialty, tagline, hero_headline, hero_subheadline,
        palette, primary_color, phone, whatsapp, email, address, city, state, maps_url,
        google_rating, google_reviews_count, pix_key, pix_key_type, pix_merchant_name, pix_merchant_city,
        deposit_policy, deposit_required, avg_ticket_cents, opening_hours_json, opening_hours_label,
        hero_image, gallery_json, testimonials_json, faqs_json, tv_notice, is_demo, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?, ?, ?, ?, 1, ?, ?, 'Segunda a sexta, 8h às 19h', '/clinica/medico-1.webp', '[]', '[]', '[]', ?, ?, ?, ?)
    `).run(
      id,
      slug,
      name,
      specialty,
      String(body.tagline || "Atendimento pontual com agendamento online e sinal no Pix.").slice(0, 240),
      String(body.heroHeadline || `${name}: agende seu horário online sem fila de espera.`).slice(0, 240),
      String(body.heroSubheadline || "Escolha o especialista, garanta a vaga com sinal abatido na consulta e chegue com a pré-triagem pronta.").slice(0, 420),
      preset.key,
      primaryColor,
      String(body.phone || "").trim().slice(0, 40),
      normalizePhoneDigits(body.whatsapp || body.phone || ""),
      String(body.email || "").trim().slice(0, 120),
      String(body.address || "").trim().slice(0, 240),
      city,
      state,
      pixKey,
      pixKeyType,
      String(body.pixMerchantName || name).slice(0, 25),
      String(body.pixMerchantCity || city).slice(0, 15),
      String(body.depositPolicy || "Sinal abatido integralmente na consulta. Reagendamento gratuito com até 12h de antecedência."),
      Math.max(0, Math.round(Number(body.avgTicketCents || 38000))),
      JSON.stringify(DEFAULT_OPENING_HOURS),
      "Bem-vindo! Acompanhe sua chamada no painel da recepção.",
      body.isDemo ? 1 : 0,
      nowIso,
      nowIso,
    );

    addClinicMember(db, req.user.id, id, "owner");
    audit(db, req, "clinic.create", { clinicId: id, status: 201 });
    const created = db.prepare("SELECT * FROM clinics WHERE id = ? LIMIT 1").get(id);
    return res.status(201).json({ clinic: formatClinicFull(created, getBaseOrigin(req)) });
  });

  router.post("/agency/clinics/clone", (req, res) => {
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 140);
    if (!name) {
      return res.status(400).json({
        error: "Informe o nome da clínica prospect para gerar a demonstração instantânea.",
        code: "MISSING_NAME",
      });
    }

    const sourceId = String(body.sourceClinicId || req.clinic.id || "cli_helena").trim();
    // So da para clonar uma clinica da qual voce e membro.
    const source =
      db
        .prepare(`
          SELECT c.* FROM clinics c
          JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
          WHERE c.id = ? OR c.slug = ? LIMIT 1
        `)
        .get(req.user.id, sourceId, sourceId) || req.clinic;

    const slug = ensureUniqueSlug(db, body.slug || name);
    const specialty = String(body.specialty || source.specialty).trim().slice(0, 160);
    const palette = String(body.palette || source.palette || "azul").trim().toLowerCase();
    const preset = PALETTE_PRESETS.find((p) => p.key === palette);
    const primaryColor =
      body.primaryColor && /^#[0-9a-fA-F]{6}$/.test(String(body.primaryColor))
        ? String(body.primaryColor)
        : preset && body.palette
          ? preset.primaryColor
          : source.primary_color;

    const city = String(body.city || source.city).trim().slice(0, 80);
    const state = String(body.state || source.state).trim().toUpperCase().slice(0, 2);
    const phone = body.phone != null && String(body.phone).trim() ? String(body.phone).trim() : source.phone;
    const whatsapp =
      body.whatsapp != null && String(body.whatsapp).trim()
        ? normalizePhoneDigits(body.whatsapp)
        : body.phone
          ? normalizePhoneDigits(body.phone)
          : source.whatsapp;
    const pixKey = body.pixKey != null && String(body.pixKey).trim() ? String(body.pixKey).trim() : source.pix_key;
    const pixKeyType = body.pixKey ? detectPixKeyType(pixKey) : source.pix_key_type;
    const doctorName = String(body.doctorName || "").trim().slice(0, 120);
    const cloneSampleData = body.cloneSampleData !== false;

    const newClinicId = makeId("cli");
    const nowIso = new Date().toISOString();

    const sourceProfessionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at ASC")
      .all(source.id);
    const sourceServices = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 ORDER BY sort_order ASC, created_at ASC")
      .all(source.id);

    const profIdMap = new Map();
    const srvIdMap = new Map();

    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO clinics (
          id, slug, name, specialty, tagline, hero_headline, hero_subheadline,
          palette, primary_color, phone, whatsapp, email, address, city, state, maps_url,
          google_rating, google_reviews_count, pix_key, pix_key_type, pix_merchant_name, pix_merchant_city,
          deposit_policy, deposit_required, avg_ticket_cents, opening_hours_json, opening_hours_label,
          hero_image, gallery_json, testimonials_json, faqs_json, tv_notice, is_demo, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        newClinicId,
        slug,
        name,
        specialty,
        body.tagline ? String(body.tagline).trim().slice(0, 240) : source.tagline,
        body.heroHeadline ? String(body.heroHeadline).trim().slice(0, 240) : source.hero_headline,
        body.heroSubheadline ? String(body.heroSubheadline).trim().slice(0, 420) : source.hero_subheadline,
        palette,
        primaryColor,
        phone,
        whatsapp,
        body.email ? String(body.email).trim().slice(0, 120) : `contato@${slug.replace(/-/g, "")}.com.br`,
        body.address ? String(body.address).trim().slice(0, 240) : source.address,
        city,
        state,
        source.maps_url,
        source.google_rating,
        source.google_reviews_count,
        pixKey,
        pixKeyType,
        String(body.pixMerchantName || name).slice(0, 25),
        String(city || "SAO PAULO").slice(0, 15),
        source.deposit_policy,
        source.deposit_required,
        source.avg_ticket_cents,
        source.opening_hours_json,
        source.opening_hours_label,
        source.hero_image,
        source.gallery_json,
        source.testimonials_json,
        source.faqs_json,
        `Bem-vindo à ${name}! Acompanhe sua chamada no painel ou confirme pelo celular.`,
        nowIso,
        nowIso,
      );

      for (let i = 0; i < sourceProfessionals.length; i += 1) {
        const sp = sourceProfessionals[i];
        const newProfId = makeId("prof");
        profIdMap.set(sp.id, newProfId);
        const clonedName = i === 0 && doctorName ? doctorName : sp.name;
        db.prepare(`
          INSERT INTO professionals (
            id, clinic_id, name, role, cbo_code, registry, bio, avatar_url, room_name,
            commission_pct, slot_interval_min, schedule_json, active, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          newProfId,
          newClinicId,
          clonedName,
          sp.role,
          sp.cbo_code,
          sp.registry,
          sp.bio,
          sp.avatar_url,
          sp.room_name,
          sp.commission_pct,
          sp.slot_interval_min,
          sp.schedule_json,
          nowIso,
        );
      }

      for (const ss of sourceServices) {
        const newSrvId = makeId("srv");
        srvIdMap.set(ss.id, newSrvId);
        db.prepare(`
          INSERT INTO services (
            id, clinic_id, name, category, description, duration_min,
            price_cents, deposit_cents, return_cycle_days, featured, active, sort_order, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(
          newSrvId,
          newClinicId,
          ss.name,
          ss.category,
          ss.description,
          ss.duration_min,
          ss.price_cents,
          ss.deposit_cents,
          ss.return_cycle_days,
          ss.featured,
          ss.sort_order,
          nowIso,
        );
      }

      const firstProfId = Array.from(profIdMap.values())[0] || null;
      const firstSrv = sourceServices[0] || null;
      const firstSrvId = firstSrv ? srvIdMap.get(firstSrv.id) : null;

      if (cloneSampleData && firstProfId && firstSrv && firstSrvId) {
        const todayStr = getSaoPauloTodayDateStr();
        const tomorrowStr = addDaysToDateStr(todayStr, 1);
        const oldVisitDate = `${addDaysToDateStr(todayStr, -195)}T10:00:00-03:00`;

        const demoPatients = [
          { id: makeId("pat"), name: "Carolina Mendes (Demo)", phone: "5511991112201", stage: "confirmado", lastVisit: null },
          { id: makeId("pat"), name: "Eduardo Nogueira (Demo)", phone: "5511991112202", stage: "agendado", lastVisit: null },
          { id: makeId("pat"), name: "Fernanda Braga (Demo)", phone: "5511991112203", stage: "avaliado", lastVisit: `${addDaysToDateStr(todayStr, -5)}T14:00:00-03:00` },
          { id: makeId("pat"), name: "Roberto Lemos (Demo)", phone: "5511991112204", stage: "retorno_vip", lastVisit: oldVisitDate },
        ];

        for (const dp of demoPatients) {
          db.prepare(`
            INSERT INTO patients (
              id, clinic_id, name, phone, stage, estimated_value_cents, source, last_visit_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'site', ?, ?, ?)
          `).run(dp.id, newClinicId, dp.name, dp.phone, dp.stage, firstSrv.price_cents, dp.lastVisit, nowIso, nowIso);
        }

        const pixDemo = pixKey
          ? generatePixPayload({
              key: pixKey,
              keyType: pixKeyType,
              merchantName: String(body.pixMerchantName || name).slice(0, 25),
              merchantCity: String(city || "SAO PAULO").slice(0, 15),
              amountCents: firstSrv.deposit_cents || 10000,
              txid: makePixTxid("DEM"),
              description: "Sinal Consulta Demo",
            })
          : { txid: "", payload: "" };

        const apt1 = makeId("apt");
        db.prepare(`
          INSERT INTO appointments (
            id, clinic_id, patient_id, professional_id, service_id, kind, title,
            starts_at, ends_at, duration_min, status, price_cents, deposit_cents,
            deposit_status, deposit_paid_at, pix_txid, pix_payload,
            confirm_token, triage_token, confirmed_at, checked_in_at, channel, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'consultation', ?, ?, ?, ?, 'waiting', ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, 'site', ?, ?)
        `).run(
          apt1,
          newClinicId,
          demoPatients[0].id,
          firstProfId,
          firstSrvId,
          firstSrv.name,
          `${todayStr}T10:30:00-03:00`,
          `${todayStr}T11:15:00-03:00`,
          firstSrv.duration_min,
          firstSrv.price_cents,
          firstSrv.deposit_cents,
          nowIso,
          pixDemo.txid,
          pixDemo.payload,
          makeToken(12),
          makeToken(12),
          nowIso,
          nowIso,
          nowIso,
          nowIso,
        );

        const apt2 = makeId("apt");
        db.prepare(`
          INSERT INTO appointments (
            id, clinic_id, patient_id, professional_id, service_id, kind, title,
            starts_at, ends_at, duration_min, status, price_cents, deposit_cents,
            deposit_status, pix_txid, pix_payload, confirm_token, triage_token, channel, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'consultation', ?, ?, ?, ?, 'scheduled', ?, ?, 'pending', ?, ?, ?, ?, 'site', ?, ?)
        `).run(
          apt2,
          newClinicId,
          demoPatients[1].id,
          firstProfId,
          firstSrvId,
          firstSrv.name,
          `${tomorrowStr}T09:30:00-03:00`,
          `${tomorrowStr}T10:15:00-03:00`,
          firstSrv.duration_min,
          firstSrv.price_cents,
          firstSrv.deposit_cents,
          pixDemo.txid,
          pixDemo.payload,
          makeToken(12),
          makeToken(12),
          nowIso,
          nowIso,
        );

        const sent5dAgo = `${addDaysToDateStr(todayStr, -5)}T15:00:00-03:00`;
        db.prepare(`
          INSERT INTO proposals (
            id, clinic_id, patient_id, professional_id, token, title, summary, items_json,
            total_cents, discount_cents, final_cents, deposit_cents, status,
            pix_txid, pix_payload, sent_at, viewed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'viewed', ?, ?, ?, ?, ?, ?)
        `).run(
          makeId("prop"),
          newClinicId,
          demoPatients[2].id,
          firstProfId,
          makeToken(12),
          `Protocolo Completo · ${firstSrv.name}`,
          "Plano demonstrativo com acompanhamento de retorno e garantia de revisão.",
          JSON.stringify([{ name: firstSrv.name, qty: 1, unit_cents: firstSrv.price_cents * 3 }]),
          firstSrv.price_cents * 3,
          firstSrv.price_cents * 3,
          firstSrv.deposit_cents || 15000,
          pixDemo.txid,
          pixDemo.payload,
          sent5dAgo,
          sent5dAgo,
          sent5dAgo,
          nowIso,
        );

        db.prepare(`
          INSERT INTO transactions (
            id, clinic_id, patient_id, appointment_id, professional_id,
            type, category, description, amount_cents, method, status,
            pix_txid, pix_payload, due_date, paid_at, created_at
          ) VALUES (?, ?, ?, ?, ?, 'income', 'sinal_pix', ?, ?, 'pix', 'paid', ?, ?, ?, ?, ?)
        `).run(
          makeId("tx"),
          newClinicId,
          demoPatients[0].id,
          apt1,
          firstProfId,
          `Sinal Pix · ${firstSrv.name} (${demoPatients[0].name})`,
          firstSrv.deposit_cents || 10000,
          pixDemo.txid,
          pixDemo.payload,
          todayStr,
          nowIso,
          nowIso,
        );
      }

      addClinicMember(db, req.user.id, newClinicId, "owner");
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(500).json({ error: err?.message || "Erro ao clonar clínica demonstrativa." });
    }
    // Cópia de uma clínica pronta: já nasce configurada, sem o assistente de primeiro acesso.
    db.prepare("UPDATE clinics SET onboarding_done_at = ? WHERE id = ?").run(new Date().toISOString(), newClinicId);
    audit(db, req, "clinic.clone", { clinicId: newClinicId, status: 201, meta: { from: source.id } });

    const baseOrigin = getBaseOrigin(req);
    const created = db.prepare("SELECT * FROM clinics WHERE id = ? LIMIT 1").get(newClinicId);
    const formatted = formatClinicFull(created, baseOrigin);
    const pitchMsg =
      `Olá! Montei uma demonstração ao vivo exclusiva para a ${formatted.name} com site de agendamento 24h, sinal no Pix e painel da recepção funcionando:\n\n` +
      `Site: ${formatted.urls.landingUrl}\nAgendamento: ${formatted.urls.bookingUrl}\nTV Recepção: ${formatted.urls.tvUrl}`;

    return res.status(201).json({
      clinic: formatted,
      clonedFrom: source.id,
      clonedCounts: {
        professionals: profIdMap.size,
        services: srvIdMap.size,
        sampleData: cloneSampleData,
      },
      pitch: {
        landingUrl: formatted.urls.landingUrl,
        bookingUrl: formatted.urls.bookingUrl,
        tvUrl: formatted.urls.tvUrl,
        whatsappPitchUrl: formatted.whatsapp ? buildWhatsAppUrl(formatted.whatsapp, pitchMsg) : "",
        pitchMessage: pitchMsg,
      },
    });
  });

  router.delete("/agency/clinics/:id", (req, res) => {
    const targetId = String(req.params.id || "").trim();
    // Apagar exige ser DONO daquela clinica (antes qualquer usuario logado apagava qualquer uma).
    if (getMembershipRole(db, req.user.id, targetId) !== "owner") {
      audit(db, req, "clinic.delete_denied", { clinicId: targetId, status: 403 });
      return res.status(403).json({ error: "Apenas o dono pode remover esta clínica.", code: "CLINIC_FORBIDDEN" });
    }
    const totalClinics =
      db.prepare("SELECT COUNT(*) AS n FROM clinic_members WHERE user_id = ?").get(req.user.id)?.n || 0;
    if (totalClinics <= 1) {
      return res.status(400).json({
        error: "Não é possível remover a única clínica ativa da instalação.",
        code: "LAST_CLINIC",
      });
    }

    const existing = db.prepare("SELECT id, name FROM clinics WHERE id = ? LIMIT 1").get(targetId);
    if (!existing) {
      return res.status(404).json({ error: "Clínica não encontrada.", code: "NOT_FOUND" });
    }

    const fallback = db
      .prepare(`
        SELECT c.id FROM clinics c
        JOIN clinic_members m ON m.clinic_id = c.id AND m.user_id = ?
        WHERE c.id != ? ORDER BY c.is_demo ASC, c.created_at ASC LIMIT 1
      `)
      .get(req.user.id, targetId);
    db.prepare("UPDATE users SET default_clinic_id = NULL WHERE default_clinic_id = ?").run(targetId);
    db.prepare("DELETE FROM clinics WHERE id = ?").run(targetId);
    audit(db, req, "clinic.delete", { clinicId: targetId, status: 200, meta: { name: existing.name } });

    return res.json({
      ok: true,
      deletedId: targetId,
      fallbackClinicId: fallback?.id || null,
    });
  });

  // =========================================================================
  // 5. CHAVES API v1 (pls_...)
  // =========================================================================

  router.get("/api-keys", (req, res) => {
    const rows = db
      .prepare(`
        SELECT id, clinic_id, name, key_prefix, scopes_json, last_used_at, active, created_at
        FROM api_keys
        WHERE clinic_id = ?
        ORDER BY created_at DESC
      `)
      .all(req.clinic.id);

    return res.json({
      apiKeys: rows.map((r) => ({
        id: r.id,
        clinicId: r.clinic_id,
        name: r.name,
        keyPrefix: r.key_prefix,
        scopes: safeJsonParse(r.scopes_json, ["read", "write"]),
        lastUsedAt: r.last_used_at || null,
        active: Boolean(r.active),
        createdAt: r.created_at,
      })),
    });
  });

  router.post("/api-keys", (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 100);
    if (!name) {
      return res.status(400).json({ error: "Informe um nome para a chave API (ex.: Integração ZapFlow).", code: "MISSING_NAME" });
    }

    // Padrão só leitura: escrita precisa ser pedida de propósito (a leitura já devolve CPF).
    const rawScopes = Array.isArray(body.scopes) ? body.scopes : ["read"];
    const allowedScopes = new Set(["read", "write", "*"]);
    const scopes = rawScopes.map((s) => String(s).trim()).filter((s) => allowedScopes.has(s));
    const finalScopes = scopes.length > 0 ? Array.from(new Set(scopes)) : ["read"];

    const rawKey = `pls_live_${crypto.randomBytes(20).toString("hex")}`;
    const keyPrefix = rawKey.slice(0, 15);
    const keyHash = hashSecret(rawKey);
    const id = makeId("key");
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO api_keys (id, clinic_id, name, key_prefix, key_hash, scopes_json, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(id, clinic.id, name, keyPrefix, keyHash, JSON.stringify(finalScopes), nowIso);

    return res.status(201).json({
      apiKey: rawKey,
      record: {
        id,
        clinicId: clinic.id,
        name,
        keyPrefix,
        scopes: finalScopes,
        lastUsedAt: null,
        active: true,
        createdAt: nowIso,
      },
      notice: "Copie esta chave agora. Por segurança, o valor completo não é exibido novamente.",
    });
  });

  router.patch("/api-keys/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM api_keys WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Chave API não encontrada.", code: "NOT_FOUND" });
    }
    const body = req.body || {};
    const name = body.name != null ? String(body.name).trim().slice(0, 100) || existing.name : existing.name;
    const active = body.active != null ? (body.active ? 1 : 0) : existing.active;

    db.prepare("UPDATE api_keys SET name = ?, active = ? WHERE id = ? AND clinic_id = ?").run(
      name,
      active,
      existing.id,
      clinic.id,
    );

    return res.json({
      record: {
        id: existing.id,
        clinicId: existing.clinic_id,
        name,
        keyPrefix: existing.key_prefix,
        scopes: safeJsonParse(existing.scopes_json, ["read", "write"]),
        lastUsedAt: existing.last_used_at || null,
        active: Boolean(active),
        createdAt: existing.created_at,
      },
    });
  });

  router.delete("/api-keys/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id FROM api_keys WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Chave API não encontrada.", code: "NOT_FOUND" });
    }
    db.prepare("DELETE FROM api_keys WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
    return res.json({ ok: true, deletedId: existing.id });
  });

  // =========================================================================
  // 6. WEBHOOKS (CRUD + Disparo Real + Teste + Histórico de Logs)
  // =========================================================================

  router.get("/webhooks", (req, res) => {
    const clinic = req.clinic;
    const rows = db
      .prepare("SELECT * FROM webhooks WHERE clinic_id = ? ORDER BY created_at DESC")
      .all(clinic.id);

    const webhooks = rows.map((h) => {
      const stats = db
        .prepare(`
          SELECT
            COUNT(*) AS total,
            COALESCE(SUM(ok), 0) AS ok_count,
            MAX(created_at) AS last_delivery_at
          FROM webhook_logs
          WHERE webhook_id = ?
        `)
        .get(h.id);
      const lastLog = db
        .prepare("SELECT status_code, ok, duration_ms, event, error_message, created_at FROM webhook_logs WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(h.id);

      return {
        id: h.id,
        clinicId: h.clinic_id,
        name: h.name,
        url: h.url,
        hasSecret: Boolean(h.secret),
        secretMasked: maskSecret(h.secret),
        events: safeJsonParse(h.events_json, ["*"]),
        active: Boolean(h.active),
        createdAt: h.created_at,
        stats: {
          totalDeliveries: stats?.total || 0,
          okDeliveries: stats?.ok_count || 0,
          lastDeliveryAt: stats?.last_delivery_at || null,
          lastStatusCode: lastLog?.status_code ?? null,
          lastOk: lastLog ? Boolean(lastLog.ok) : null,
          lastError: lastLog?.error_message || "",
        },
      };
    });

    return res.json({
      webhooks,
      eventsCatalog: WEBHOOK_EVENTS,
    });
  });

  router.post("/webhooks", async (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 120);
    if (!name) {
      return res.status(400).json({ error: "Informe um nome para o webhook.", code: "MISSING_NAME" });
    }
    const urlCheck = validateWebhookUrl(body.url);
    if (!urlCheck.ok) {
      return res.status(400).json({ error: urlCheck.error, code: "INVALID_URL" });
    }
    try {
      await conferirUrlDeWebhook(urlCheck.url);
    } catch (err) {
      return res.status(400).json({ error: err?.message || "Endereço não permitido.", code: "URL_NOT_PUBLIC" });
    }

    const events =
      Array.isArray(body.events) && body.events.length > 0
        ? Array.from(new Set(body.events.map((e) => String(e).trim()).filter(Boolean)))
        : ["*"];
    const secret =
      body.secret != null && String(body.secret).trim()
        ? String(body.secret).trim().slice(0, 160)
        : `whsec_${crypto.randomBytes(18).toString("hex")}`;
    const active = body.active === false ? 0 : 1;
    const id = makeId("whk");
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO webhooks (id, clinic_id, name, url, secret, events_json, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, clinic.id, name, urlCheck.url, secret, JSON.stringify(events), active, nowIso);

    return res.status(201).json({
      webhook: {
        id,
        clinicId: clinic.id,
        name,
        url: urlCheck.url,
        secret,
        secretMasked: maskSecret(secret),
        hasSecret: true,
        events,
        active: Boolean(active),
        createdAt: nowIso,
      },
    });
  });

  async function handleUpdateWebhook(req, res) {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT * FROM webhooks WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Webhook não encontrado.", code: "NOT_FOUND" });
    }

    const body = req.body || {};
    let nextUrl = existing.url;
    if (body.url != null) {
      const urlCheck = validateWebhookUrl(body.url);
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.error, code: "INVALID_URL" });
      }
      try {
        await conferirUrlDeWebhook(urlCheck.url);
      } catch (err) {
        return res.status(400).json({ error: err?.message || "Endereço não permitido.", code: "URL_NOT_PUBLIC" });
      }
      nextUrl = urlCheck.url;
    }

    const nextName = body.name != null ? String(body.name).trim().slice(0, 120) || existing.name : existing.name;
    const nextEvents =
      Array.isArray(body.events) && body.events.length > 0
        ? JSON.stringify(Array.from(new Set(body.events.map((e) => String(e).trim()).filter(Boolean))))
        : existing.events_json;
    const nextActive = body.active != null ? (body.active ? 1 : 0) : existing.active;
    let nextSecret = existing.secret;
    let rotatedSecret = null;
    if (body.rotateSecret) {
      nextSecret = `whsec_${crypto.randomBytes(18).toString("hex")}`;
      rotatedSecret = nextSecret;
    } else if (body.secret != null && String(body.secret).trim()) {
      nextSecret = String(body.secret).trim().slice(0, 160);
    }

    db.prepare(`
      UPDATE webhooks SET name = ?, url = ?, secret = ?, events_json = ?, active = ?
      WHERE id = ? AND clinic_id = ?
    `).run(nextName, nextUrl, nextSecret, nextEvents, nextActive, existing.id, clinic.id);

    return res.json({
      webhook: {
        id: existing.id,
        clinicId: clinic.id,
        name: nextName,
        url: nextUrl,
        secretMasked: maskSecret(nextSecret),
        hasSecret: Boolean(nextSecret),
        ...(rotatedSecret ? { secret: rotatedSecret } : {}),
        events: safeJsonParse(nextEvents, ["*"]),
        active: Boolean(nextActive),
        createdAt: existing.created_at,
      },
    });
  }

  router.put("/webhooks/:id", handleUpdateWebhook);
  router.patch("/webhooks/:id", handleUpdateWebhook);

  router.delete("/webhooks/:id", (req, res) => {
    const clinic = req.clinic;
    const existing = db
      .prepare("SELECT id FROM webhooks WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!existing) {
      return res.status(404).json({ error: "Webhook não encontrado.", code: "NOT_FOUND" });
    }
    db.prepare("DELETE FROM webhooks WHERE id = ? AND clinic_id = ?").run(existing.id, clinic.id);
    return res.json({ ok: true, deletedId: existing.id });
  });

  router.post("/webhooks/:id/test", async (req, res) => {
    const clinic = req.clinic;
    const hook = db
      .prepare("SELECT * FROM webhooks WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!hook) {
      return res.status(404).json({ error: "Webhook não encontrado.", code: "NOT_FOUND" });
    }

    const eventName = String(req.body?.event || "webhook.test").trim() || "webhook.test";
    const samplePayload = {
      test: true,
      clinicId: clinic.id,
      clinicSlug: clinic.slug,
      clinicName: clinic.name,
      message: "Teste real assinado HMAC-SHA256 disparado pela Attria.",
      triggeredBy: req.user?.email || "admin",
    };

    const delivery = await deliverWebhook(db, hook, eventName, samplePayload, { timeoutMs: 6000 });
    return res.json({ delivery });
  });

  router.get("/webhooks/logs", (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 40)));
    const rows = db
      .prepare(`
        SELECT l.*, w.name AS webhook_name, w.url AS webhook_url
        FROM webhook_logs l
        LEFT JOIN webhooks w ON w.id = l.webhook_id
        WHERE l.clinic_id = ?
        ORDER BY l.created_at DESC
        LIMIT ?
      `)
      .all(req.clinic.id, limit);

    return res.json({
      logs: rows.map((r) => ({
        id: r.id,
        webhookId: r.webhook_id,
        webhookName: r.webhook_name || "",
        webhookUrl: r.webhook_url || "",
        event: r.event,
        statusCode: r.status_code,
        ok: Boolean(r.ok),
        durationMs: r.duration_ms,
        requestBody: r.request_body,
        responseBody: r.response_body,
        errorMessage: r.error_message,
        createdAt: r.created_at,
      })),
    });
  });

  router.get("/webhooks/:id/logs", (req, res) => {
    const clinic = req.clinic;
    const hook = db
      .prepare("SELECT id FROM webhooks WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!hook) {
      return res.status(404).json({ error: "Webhook não encontrado.", code: "NOT_FOUND" });
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 30)));
    const rows = db
      .prepare("SELECT * FROM webhook_logs WHERE webhook_id = ? AND clinic_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(hook.id, clinic.id, limit);

    return res.json({
      logs: rows.map((r) => ({
        id: r.id,
        webhookId: r.webhook_id,
        event: r.event,
        statusCode: r.status_code,
        ok: Boolean(r.ok),
        durationMs: r.duration_ms,
        requestBody: r.request_body,
        responseBody: r.response_body,
        errorMessage: r.error_message,
        createdAt: r.created_at,
      })),
    });
  });

  return router;
}

/**
 * Router Público de Integração /api/v1/* (autenticado por API Key pls_...).
 * Ideal para ZapFlow, n8n, Make e integrações externas de clínicas e agências.
 */
export function createPublicApiV1Router(db) {
  const router = express.Router();
  const requireRead = createRequireApiKey(db, "read");
  const requireWrite = createRequireApiKey(db, "write");

  function attachClinic(req, res, next) {
    const clinic = db
      .prepare("SELECT * FROM clinics WHERE id = ? LIMIT 1")
      .get(req.apiKey.clinicId);
    if (!clinic) {
      return res.status(404).json({ error: "Clínica da chave API não encontrada.", code: "CLINIC_NOT_FOUND" });
    }
    req.clinic = clinic;
    return next();
  }

  router.get("/clinic", requireRead, attachClinic, (req, res) => {
    const clinic = req.clinic;
    const services = db
      .prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 ORDER BY sort_order ASC")
      .all(clinic.id)
      .map(formatServiceRow);
    const professionals = db
      .prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at ASC")
      .all(clinic.id)
      .map(formatProfessionalRow);

    return res.json({
      clinic: formatClinicFull(clinic, getBaseOrigin(req)),
      services,
      professionals,
    });
  });

  router.get("/patients", requireRead, attachClinic, (req, res) => {
    const clinic = req.clinic;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
    const conditions = ["clinic_id = ?", "archived_at IS NULL"];
    const params = [clinic.id];

    if (req.query.stage) {
      conditions.push("stage = ?");
      params.push(String(req.query.stage));
    }
    if (req.query.phone) {
      conditions.push("phone LIKE ?");
      params.push(`%${normalizePhoneDigits(req.query.phone)}%`);
    }
    if (req.query.search) {
      const q = `%${String(req.query.search).trim().toLowerCase()}%`;
      conditions.push("(LOWER(name) LIKE ? OR LOWER(email) LIKE ? OR phone LIKE ?)");
      params.push(q, q, q);
    }

    const rows = db
      .prepare(`
        SELECT id, name, phone, email, cpf, stage, estimated_value_cents, source, notes, last_visit_at, created_at, updated_at
        FROM patients
        WHERE ${conditions.join(" AND ")}
        ORDER BY updated_at DESC
        LIMIT ?
      `)
      .all(...params, limit);

    return res.json({
      total: rows.length,
      patients: rows.map((p) => ({
        id: p.id,
        name: p.name,
        phone: p.phone,
        email: p.email,
        cpf: p.cpf,
        stage: p.stage,
        estimatedValueCents: p.estimated_value_cents,
        source: p.source,
        notes: p.notes,
        lastVisitAt: p.last_visit_at,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      })),
    });
  });

  router.post("/patients", requireWrite, attachClinic, (req, res) => {
    const clinic = req.clinic;
    const body = req.body || {};
    const name = String(body.name || "").trim().slice(0, 140);
    const phone = normalizePhoneDigits(body.phone || "");
    if (!name || !phone) {
      return res.status(400).json({ error: "name e phone são obrigatórios.", code: "INVALID_PAYLOAD" });
    }

    const nowIso = new Date().toISOString();
    const existing = db
      .prepare("SELECT * FROM patients WHERE clinic_id = ? AND phone = ? LIMIT 1")
      .get(clinic.id, phone);

    if (existing) {
      db.prepare(`
        UPDATE patients
        SET name = ?, email = COALESCE(NULLIF(?, ''), email), notes = COALESCE(NULLIF(?, ''), notes), updated_at = ?
        WHERE id = ?
      `).run(name, String(body.email || "").trim(), String(body.notes || "").trim(), nowIso, existing.id);
      const updated = db.prepare("SELECT * FROM patients WHERE id = ? LIMIT 1").get(existing.id);
      return res.json({
        created: false,
        patient: {
          id: updated.id,
          name: updated.name,
          phone: updated.phone,
          email: updated.email,
          stage: updated.stage,
          source: updated.source,
        },
      });
    }

    const id = makeId("pat");
    db.prepare(`
      INSERT INTO patients (
        id, clinic_id, name, phone, email, cpf, stage, estimated_value_cents,
        source, utm_source, utm_campaign, notes, stage_history_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'lead_site', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      clinic.id,
      name,
      phone,
      String(body.email || "").trim().slice(0, 140),
      String(body.cpf || "").trim().slice(0, 20),
      Math.max(0, Math.round(Number(body.estimatedValueCents || clinic.avg_ticket_cents || 0))),
      String(body.source || "api_v1").trim().slice(0, 60),
      String(body.utmSource || "").trim().slice(0, 80),
      String(body.utmCampaign || "").trim().slice(0, 80),
      String(body.notes || "").trim().slice(0, 600),
      JSON.stringify([{ from: null, stage: "lead_site", at: nowIso, note: "Criado via API v1", by: req.apiKey.name }]),
      nowIso,
      nowIso,
    );

    const patient = { id, name, phone, email: String(body.email || "").trim(), stage: "lead_site", source: String(body.source || "api_v1") };
    void dispatchWebhookEvent(db, clinic.id, "patient.created", patient);

    return res.status(201).json({ created: true, patient });
  });

  router.get("/appointments", requireRead, attachClinic, (req, res) => {
    const clinic = req.clinic;
    const todayStr = getSaoPauloTodayDateStr();
    const from = String(req.query.from || todayStr).slice(0, 10);
    const to = String(req.query.to || addDaysToDateStr(todayStr, 14)).slice(0, 10);
    const conditions = ["a.clinic_id = ?", "a.starts_at >= ?", "a.starts_at <= ?"];
    const params = [clinic.id, `${from}T00:00:00`, `${to}T23:59:59`];

    if (req.query.status) {
      conditions.push("a.status = ?");
      params.push(String(req.query.status));
    }
    if (req.query.professionalId) {
      conditions.push("a.professional_id = ?");
      params.push(String(req.query.professionalId));
    }

    const rows = db
      .prepare(`
        SELECT a.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS professional_name, s.name AS service_name
        FROM appointments a
        LEFT JOIN patients p ON p.id = a.patient_id
        LEFT JOIN professionals pr ON pr.id = a.professional_id
        LEFT JOIN services s ON s.id = a.service_id
        WHERE ${conditions.join(" AND ")}
        ORDER BY a.starts_at ASC
      `)
      .all(...params);

    const baseOrigin = getBaseOrigin(req);
    return res.json({
      period: { from, to },
      total: rows.length,
      appointments: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        durationMin: r.duration_min,
        status: r.status,
        priceCents: r.price_cents,
        depositCents: r.deposit_cents,
        depositStatus: r.deposit_status,
        patientId: r.patient_id,
        patientName: r.patient_name || "",
        patientPhone: r.patient_phone || "",
        professionalId: r.professional_id,
        professionalName: r.professional_name || "",
        serviceId: r.service_id,
        serviceName: r.service_name || "",
        confirmUrl: r.confirm_token ? `${baseOrigin}/confirmar/${r.confirm_token}` : null,
        triageUrl: r.triage_token ? `${baseOrigin}/triagem/${r.triage_token}` : null,
      })),
    });
  });

  router.post("/appointments", requireWrite, attachClinic, async (req, res) => {
    try {
      const clinic = req.clinic;
      const body = req.body || {};
      const startsAt = toSaoPauloIso(body.startsAt);
      if (!startsAt) {
        return res.status(400).json({ error: "startsAt inválido (use ISO-8601).", code: "INVALID_DATE" });
      }

      const professional = body.professionalId
        ? db
            .prepare("SELECT * FROM professionals WHERE id = ? AND clinic_id = ? AND active = 1 LIMIT 1")
            .get(String(body.professionalId), clinic.id)
        : db
            .prepare("SELECT * FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY created_at ASC LIMIT 1")
            .get(clinic.id);

      if (!professional) {
        return res.status(404).json({ error: "Profissional não encontrado.", code: "PROFESSIONAL_NOT_FOUND" });
      }

      const service = body.serviceId
        ? db
            .prepare("SELECT * FROM services WHERE id = ? AND clinic_id = ? LIMIT 1")
            .get(String(body.serviceId), clinic.id)
        : db
            .prepare("SELECT * FROM services WHERE clinic_id = ? AND active = 1 ORDER BY sort_order ASC LIMIT 1")
            .get(clinic.id);

      const durationMin = Math.max(10, Math.round(Number(body.durationMin || service?.duration_min || 45)));
      const endMs = new Date(startsAt).getTime() + durationMin * 60_000;
      const endsAt = toSaoPauloIso(new Date(endMs).toISOString());

      if (!body.allowOverlap) {
        const slotCheck = isProfessionalSlotFree(db, clinic, professional, startsAt, durationMin);
        if (!slotCheck.ok) {
          return res.status(409).json({
            error: slotCheck.reason || "Horário já ocupado para este profissional.",
            code: "SLOT_CONFLICT",
          });
        }
      }

      const nowIso = new Date().toISOString();
      let patientId = body.patientId ? String(body.patientId) : null;
      if (patientId) {
        const found = db
          .prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ? LIMIT 1")
          .get(patientId, clinic.id);
        if (!found) {
          return res.status(404).json({ error: "patientId não encontrado.", code: "PATIENT_NOT_FOUND" });
        }
      } else {
        const name = String(body.patientName || body.patient?.name || "").trim();
        const phone = normalizePhoneDigits(body.patientPhone || body.patient?.phone || "");
        if (!name || !phone) {
          return res.status(400).json({
            error: "Informe patientId ou patientName + patientPhone.",
            code: "MISSING_PATIENT",
          });
        }
        const existingPat = db
          .prepare("SELECT id FROM patients WHERE clinic_id = ? AND phone = ? LIMIT 1")
          .get(clinic.id, phone);
        if (existingPat) {
          patientId = existingPat.id;
        } else {
          patientId = makeId("pat");
          db.prepare(`
            INSERT INTO patients (id, clinic_id, name, phone, email, stage, estimated_value_cents, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'agendado', ?, 'api_v1', ?, ?)
          `).run(
            patientId,
            clinic.id,
            name,
            phone,
            String(body.patientEmail || body.patient?.email || "").trim(),
            Number(service?.price_cents || clinic.avg_ticket_cents || 0),
            nowIso,
            nowIso,
          );
        }
      }

      const priceCents = Math.max(0, Math.round(Number(body.priceCents ?? service?.price_cents ?? 0)));
      const depositCents = Math.max(0, Math.round(Number(body.depositCents ?? (clinic.deposit_required ? service?.deposit_cents || 0 : 0))));
      let pixTxid = "";
      let pixPayload = "";
      let pixQrDataUrl = null;
      if (depositCents > 0 && clinic.pix_key) {
        const pix = await generatePixQr({
          key: clinic.pix_key,
          keyType: clinic.pix_key_type,
          merchantName: clinic.pix_merchant_name || clinic.name,
          merchantCity: clinic.pix_merchant_city || clinic.city || "SAO PAULO",
          amountCents: depositCents,
          txid: makePixTxid("API"),
          description: (service?.name || "Sinal Consulta").slice(0, 32),
        });
        pixTxid = pix.txid;
        pixPayload = pix.payload;
        pixQrDataUrl = pix.qrDataUrl;
      }

      const id = makeId("apt");
      const confirmToken = makeToken(14);
      const triageToken = makeToken(14);
      const title = String(body.title || service?.name || "Consulta").trim().slice(0, 140);

      db.prepare(`
        INSERT INTO appointments (
          id, clinic_id, patient_id, professional_id, service_id, kind, title,
          starts_at, ends_at, duration_min, status, price_cents, deposit_cents,
          deposit_status, pix_txid, pix_payload, confirm_token, triage_token,
          chief_complaint, channel, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'consultation', ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, 'api_v1', ?, ?, ?)
      `).run(
        id,
        clinic.id,
        patientId,
        professional.id,
        service?.id || null,
        title,
        startsAt,
        endsAt,
        durationMin,
        priceCents,
        depositCents,
        depositCents > 0 ? "pending" : "none",
        pixTxid,
        pixPayload,
        confirmToken,
        triageToken,
        String(body.chiefComplaint || "").trim().slice(0, 300),
        String(body.notes || "").trim().slice(0, 500),
        nowIso,
        nowIso,
      );

      if (depositCents > 0) {
        db.prepare(`
          INSERT INTO transactions (
            id, clinic_id, patient_id, appointment_id, professional_id,
            type, category, description, amount_cents, method, status,
            pix_txid, pix_payload, due_date, created_at
          ) VALUES (?, ?, ?, ?, ?, 'income', 'sinal_pix', ?, ?, 'pix', 'pending', ?, ?, ?, ?)
        `).run(
          makeId("tx"),
          clinic.id,
          patientId,
          id,
          professional.id,
          `Sinal Pix · ${title}`,
          depositCents,
          pixTxid,
          pixPayload,
          formatDateFromIso(startsAt),
          nowIso,
        );
      }

      const baseOrigin = getBaseOrigin(req);
      const payload = {
        id,
        clinicId: clinic.id,
        patientId,
        professionalId: professional.id,
        serviceId: service?.id || null,
        title,
        startsAt,
        endsAt,
        status: "scheduled",
        priceCents,
        depositCents,
        depositStatus: depositCents > 0 ? "pending" : "none",
        confirmUrl: `${baseOrigin}/confirmar/${confirmToken}`,
        triageUrl: `${baseOrigin}/triagem/${triageToken}`,
        pix: depositCents > 0 ? { txid: pixTxid, payload: pixPayload, qrDataUrl: pixQrDataUrl } : null,
      };

      void dispatchWebhookEvent(db, clinic.id, "appointment.created", payload);
      return res.status(201).json({ appointment: payload });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Erro ao agendar via API v1." });
    }
  });

  router.post("/appointments/:id/confirm", requireWrite, attachClinic, (req, res) => {
    const clinic = req.clinic;
    const appt = db
      .prepare("SELECT * FROM appointments WHERE id = ? AND clinic_id = ? LIMIT 1")
      .get(req.params.id, clinic.id);
    if (!appt) {
      return res.status(404).json({ error: "Consulta não encontrada.", code: "NOT_FOUND" });
    }
    const nowIso = new Date().toISOString();
    const markDepositPaid = Boolean(req.body?.depositPaid);

    db.prepare(`
      UPDATE appointments
      SET status = CASE WHEN status = 'scheduled' THEN 'confirmed' ELSE status END,
          confirmed_at = COALESCE(confirmed_at, ?),
          deposit_status = CASE WHEN ? = 1 THEN 'paid' ELSE deposit_status END,
          deposit_paid_at = CASE WHEN ? = 1 THEN COALESCE(deposit_paid_at, ?) ELSE deposit_paid_at END,
          updated_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(nowIso, markDepositPaid ? 1 : 0, markDepositPaid ? 1 : 0, nowIso, nowIso, appt.id, clinic.id);

    if (markDepositPaid) {
      db.prepare(`
        UPDATE transactions SET status = 'paid', paid_at = COALESCE(paid_at, ?)
        WHERE appointment_id = ? AND clinic_id = ? AND category = 'sinal_pix' AND status = 'pending'
      `).run(nowIso, appt.id, clinic.id);
    }

    const updated = db.prepare("SELECT id, status, confirmed_at, deposit_status, deposit_paid_at FROM appointments WHERE id = ?").get(appt.id);
    void dispatchWebhookEvent(db, clinic.id, "appointment.confirmed", {
      appointmentId: appt.id,
      status: updated.status,
      depositStatus: updated.deposit_status,
      source: "api_v1",
    });

    return res.json({
      appointment: {
        id: updated.id,
        status: updated.status,
        confirmedAt: updated.confirmed_at,
        depositStatus: updated.deposit_status,
        depositPaidAt: updated.deposit_paid_at,
      },
    });
  });

  router.get("/recovery", requireRead, attachClinic, (req, res) => {
    const report = buildRecoveryReport(db, req.clinic, {
      baseOrigin: getBaseOrigin(req),
      stalledDays: req.query.stalledDays != null ? Number(req.query.stalledDays) : 3,
      noshowHours: req.query.noshowHours != null ? Number(req.query.noshowHours) : 48,
      returnDays: req.query.returnDays != null ? Number(req.query.returnDays) : 150,
    });
    return res.json(report);
  });

  router.get("/finance/summary", requireRead, attachClinic, (req, res) => {
    const data = buildFinanceSummary(db, req.clinic, req.query || {});
    return res.json(data);
  });

  router.post("/pix/charge", requireWrite, attachClinic, async (req, res) => {
    try {
      const result = await createStandalonePixCharge(db, req.clinic, req.body || {});
      if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.status(201).json({
        transaction: result.transaction,
        pix: result.pix,
        whatsappUrl: result.whatsappUrl,
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Erro ao gerar cobrança Pix via API v1." });
    }
  });

  return router;
}
