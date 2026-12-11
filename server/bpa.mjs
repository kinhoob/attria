/**
 * BPA automático: a produção SUS do mês sai sozinha dos atendimentos.
 *
 * Cada evolução finalizada com código SIGTAP vira uma linha do BPA-I. As
 * regras de cada campo seguem o bpa_automatico (o projeto que já importa no
 * BPA Magnético): normalização igual à de production-import.ts e arquivo
 * gerado por bpa-serializer.mjs. O que não passa vira pendência com o motivo,
 * e o dono corrige ou tira do lote. O validador anti-glosa da base SIGTAP só
 * avisa (não bloqueia), porque quem decide o que mandar é a clínica.
 */
import crypto from "node:crypto";
import {
  BpaSerializationError,
  calculateAge,
  parseNormalizedDate,
  serializeBpaIRecord,
  serializeMultipleProfessionalFile,
} from "./bpa-serializer.mjs";
import { normalizeCbo } from "./cbo.mjs";
import { aplicarMapeamento, auditarContrato, ensurePrefeiturasSchema, listarPrefeituras } from "./prefeituras.mjs";
import { formatSigtapCode, openSusDatabase, servicosDoProcedimento, validateAntiGlosa } from "./datasus.mjs";

export const CARATER_ATENDIMENTO = [
  ["01", "Eletivo"],
  ["02", "Urgência"],
  ["03", "Acidente no local de trabalho ou a serviço da empresa"],
  ["04", "Acidente no trajeto para o trabalho"],
  ["05", "Outros tipos de acidente de trânsito"],
  ["06", "Outros tipos de lesões e envenenamentos por agentes químicos ou físicos"],
];

export function ensureBpaSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bpa_regras (
      clinic_id TEXT NOT NULL,
      sigtap_code TEXT NOT NULL,
      carater TEXT NOT NULL DEFAULT '',
      servico TEXT NOT NULL DEFAULT '',
      classificacao TEXT NOT NULL DEFAULT '',
      quantidade TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (clinic_id, sigtap_code)
    );
    CREATE TABLE IF NOT EXISTS bpa_fora (
      clinic_id TEXT NOT NULL,
      note_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      user_id TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (clinic_id, note_id)
    );
    CREATE TABLE IF NOT EXISTS bpa_remessas (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL,
      competencia TEXT NOT NULL,
      versao INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      content BLOB NOT NULL,
      sha256 TEXT NOT NULL,
      record_count INTEGER NOT NULL,
      sheet_count INTEGER NOT NULL,
      control TEXT NOT NULL,
      value_cents INTEGER NOT NULL DEFAULT 0,
      note_ids_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      sent_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_bpa_remessas_comp ON bpa_remessas (clinic_id, competencia, versao);
  `);
}

/* ---------- normalização (igual a production-import.ts do bpa_automatico) ---------- */

const onlyText = (v) => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t || null;
};
const upperNoAccent = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toUpperCase();

function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function normalizeDate(value) {
  const text = String(value ?? "").trim();
  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (m) return validDate(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
  if (m) return validDate(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(text);
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}

function normalizeNumericIdentifier(value, lengths, allowedFormat = /^[\d\s.\-/]+$/) {
  const text = String(value ?? "").trim();
  if (!text || !allowedFormat.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  if (!digits || (lengths && !lengths.includes(digits.length))) return null;
  return digits;
}

export function validCpf(value) {
  if (!/^\d{11}$/.test(value) || /^(\d)\1{10}$/.test(value)) return false;
  const digit = (length) => {
    const sum = [...value.slice(0, length)].reduce((total, item, index) => total + Number(item) * (length + 1 - index), 0);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return digit(9) === Number(value[9]) && digit(10) === Number(value[10]);
}

export function validCns(value) {
  return /^\d{15}$/.test(value) && !/^(\d)\1{14}$/.test(value)
    && [...value].reduce((sum, digit, index) => sum + Number(digit) * (15 - index), 0) % 11 === 0;
}

function normalizeDocument(value) {
  const digits = normalizeNumericIdentifier(value, [11, 15], /^[\d.\-/\s]+$/);
  if (!digits) return null;
  if (digits.length === 11 && validCpf(digits)) return { field: "cpf", value: digits };
  if (digits.length === 15 && validCns(digits)) return { field: "cns", value: digits };
  return null;
}

export function normalizeProcedureCode(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d{1,10}$/.test(text)) return text.padStart(10, "0");
  if (/^[\d.\-\s]+$/.test(text)) {
    const digits = text.replace(/\D/g, "");
    return digits.length === 10 ? digits : null;
  }
  return null;
}

const digitSum = (v) => Math.floor(v / 10) + (v % 10);
function normalizeIbgeMunicipality(value) {
  const digits = normalizeNumericIdentifier(value, [6, 7], /^\d+$/);
  if (!digits) return null;
  if (digits.length === 6) return digits;
  const base = digits.slice(0, 6);
  const sum = [...base].reduce((total, digit, index) => total + (index % 2 === 0 ? Number(digit) : digitSum(Number(digit) * 2)), 0);
  return (10 - (sum % 10)) % 10 === Number(digits[6]) ? base : null;
}

const normalizeCep = (v) => normalizeNumericIdentifier(v, [8], /^[\d.\-\s]+$/);

function normalizeSex(value) {
  const n = upperNoAccent(value);
  if (n === "F" || n === "FEMININO") return "F";
  if (n === "M" || n === "MASCULINO") return "M";
  return null;
}

function normalizeRace(value) {
  const text = String(value ?? "").trim();
  if (/^\d{1,2}$/.test(text)) return text;
  return { BRANCA: "01", PRETA: "02", PARDA: "03" }[upperNoAccent(text)] ?? null;
}

/** Telefone da Attria vem do WhatsApp (55 + DDD + número): o BPA quer só DDD + número. */
function normalizePhone(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^[0-9\s\p{P}\p{Z}+]+$/u.test(text)) return null;
  let digits = text.replace(/\D/g, "");
  if (/^55\d{10,11}$/.test(digits)) digits = digits.slice(2);
  return digits.length > 0 && digits.length <= 11 ? digits : null;
}

/* ---------- validação do conteúdo (validateBpaRecordContent) ---------- */

const NUMERIC_FIELDS = [
  ["codigo_procedimento", 10, false], ["cns", 15, true], ["municipio_residencia", 6, true], ["quantidade", 6, false],
  ["carater_atendimento", 2, false], ["raca_cor", 2, false], ["etnia", 4, true], ["nacionalidade", 3, true],
  ["servico", 3, true], ["classificacao", 3, true], ["cnpj", 14, true], ["cep", 8, true],
  ["codigo_logradouro", 3, true], ["telefone", 11, false], ["cpf", 11, true],
];
const TEXT_FIELDS = [
  ["sexo", 1], ["cid", 4], ["numero_autorizacao", 13], ["complemento", 10], ["numero", 5],
  ["bairro", 30], ["email", 40], ["situacao_rua", 1],
];

/** Nome de cada campo para quem vai corrigir, e onde se corrige. */
const CAMPO = {
  data_atendimento: ["Data do atendimento", "evolucao"],
  data_nascimento: ["Data de nascimento", "paciente"],
  codigo_procedimento: ["Código do procedimento (SIGTAP)", "evolucao"],
  quantidade: ["Quantidade", "regra"],
  cns: ["CNS do paciente", "paciente"],
  cpf: ["CPF do paciente", "paciente"],
  documento: ["CNS ou CPF do paciente", "paciente"],
  municipio_residencia: ["Município (IBGE) do paciente", "paciente"],
  carater_atendimento: ["Caráter do atendimento", "regra"],
  raca_cor: ["Raça/cor", "paciente"],
  etnia: ["Etnia", "paciente"],
  nacionalidade: ["Nacionalidade", "paciente"],
  servico: ["Serviço", "regra"],
  classificacao: ["Classificação", "regra"],
  cnpj: ["CNPJ", "regra"],
  cep: ["CEP do paciente", "paciente"],
  codigo_logradouro: ["Tipo de logradouro", "paciente"],
  telefone: ["Telefone do paciente", "paciente"],
  sexo: ["Sexo do paciente", "paciente"],
  cid: ["CID", "evolucao"],
  numero_autorizacao: ["Nº de autorização", "regra"],
  complemento: ["Complemento do endereço", "paciente"],
  numero: ["Número do endereço", "paciente"],
  bairro: ["Bairro", "paciente"],
  email: ["E-mail do paciente", "paciente"],
  situacao_rua: ["Situação de rua", "paciente"],
  nome: ["Nome do paciente", "paciente"],
  endereco: ["Endereço do paciente", "paciente"],
};

/** Campo do arquivo (prd-...) -> campo da Attria, para traduzir erro do gerador. */
const PRD_CAMPO = {
  "prd-cnes": ["CNES da clínica", "clinica"],
  prd_cnsmed: ["CNS do profissional", "profissional"],
  prd_cbo: ["CBO do profissional", "profissional"],
  "prd-dtaten": CAMPO.data_atendimento, prd_dtaten: CAMPO.data_atendimento,
  "prd-pa": CAMPO.codigo_procedimento,
  "prd-cnspac": CAMPO.cns,
  "prd-sexo": CAMPO.sexo,
  "prd-ibge": CAMPO.municipio_residencia,
  "prd-cid": CAMPO.cid,
  "prd-ldade": CAMPO.data_nascimento,
  "prd-dtnasc": CAMPO.data_nascimento,
  "prd-qt": CAMPO.quantidade,
  "prd-caten": CAMPO.carater_atendimento,
  "prd-naut": CAMPO.numero_autorizacao,
  "prd-nmpac": CAMPO.nome,
  "prd-raca": CAMPO.raca_cor,
  "prd-etnia": CAMPO.etnia,
  "prd-nac": CAMPO.nacionalidade,
  prd_srv: CAMPO.servico,
  prd_clf: CAMPO.classificacao,
  prd_cnpj: CAMPO.cnpj,
  prd_cep_pcnte: CAMPO.cep,
  prd_lograd_pcnte: CAMPO.codigo_logradouro,
  prd_end_pcnte: CAMPO.endereco,
  prd_compl_pcnte: CAMPO.complemento,
  prd_num_pcnte: CAMPO.numero,
  prd_bairro_pcnte: CAMPO.bairro,
  prd_ddtel_pcnte: CAMPO.telefone,
  prd_email_pcnte: CAMPO.email,
  prd_cpf_pcnte: CAMPO.cpf,
  prd_situacao_rua: CAMPO.situacao_rua,
};

const issue = (key, message) => {
  const [label, fix] = CAMPO[key] || [key, "paciente"];
  return { field: key, label, message, fix };
};

const latin1Ok = (v) => [...v].every((c) => {
  const code = c.codePointAt(0) ?? 0;
  return code >= 32 && code <= 255;
});

function validateContent(values) {
  const issues = [];
  for (const key of ["data_atendimento", "codigo_procedimento", "quantidade"]) {
    if (!values[key]) issues.push(issue(key, `${CAMPO[key][0]} é obrigatório para o BPA-I`));
  }
  if (values.data_nascimento && values.data_atendimento) {
    let age = null;
    try { age = calculateAge(values.data_nascimento, values.data_atendimento); } catch { age = null; }
    if (age === null || age > 999) issues.push(issue("data_nascimento", "Idade inválida na data do atendimento (nascimento depois do atendimento?)"));
  }
  for (const [key, length, exact] of NUMERIC_FIELDS) {
    const value = values[key];
    if (!value) continue;
    if (!/^\d+$/.test(value) || value.length > length || (exact && value.length !== length)) {
      issues.push(issue(key, `${CAMPO[key][0]} deve conter somente números${exact ? ` e ter ${length} dígitos` : `, com no máximo ${length} dígitos`}`));
    }
  }
  for (const [key, length] of TEXT_FIELDS) {
    const value = values[key];
    if (!value) continue;
    if (value.length > length || !latin1Ok(value)) issues.push(issue(key, `${CAMPO[key][0]} deve ter no máximo ${length} caracteres (tem ${value.length})`));
  }
  for (const key of ["nome", "endereco"]) {
    if (values[key] && !latin1Ok(values[key])) issues.push(issue(key, `${CAMPO[key][0]} tem caractere que o BPA não aceita`));
  }
  return issues;
}

function translateSerializerError(err) {
  const msg = String(err?.message || err);
  const m = /^Campo (\S+?)(?: do registro da linha .*?\))? (.*)$/.exec(msg);
  if (m && PRD_CAMPO[m[1]]) {
    const [label, fix] = PRD_CAMPO[m[1]];
    return { field: m[1], label, message: `${label}: ${m[2].replace(/\.$/, "")}`, fix };
  }
  return { field: "arquivo", label: "Arquivo BPA", message: msg, fix: "evolucao" };
}

/* ---------- datas ---------- */

const spCalendar = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });
/** Dia local (America/Sao_Paulo) de um instante ISO. */
export function localDay(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? spCalendar.format(t) : null;
}

export function currentCompetencia() {
  return localDay(new Date().toISOString()).slice(0, 7).replace("-", "");
}

export function isCompetencia(value) {
  return /^\d{4}(0[1-9]|1[0-2])$/.test(String(value || ""));
}

/* ---------- configuração da remessa ---------- */

export function readRemessaSettings(db, clinicId, prefeitura = null) {
  const c = db.prepare(`
    SELECT bpa_responsible_name, bpa_responsible_acronym, bpa_responsible_document,
           bpa_destination_name, bpa_destination_indicator, bpa_system_version
      FROM clinics WHERE id = ?`).get(clinicId) || {};
  const settings = {
    responsibleName: String(c.bpa_responsible_name || "").trim(),
    responsibleAcronym: String(c.bpa_responsible_acronym || "").trim(),
    responsibleDocument: String(c.bpa_responsible_document || "").replace(/\D/g, ""),
    destinationName: String(prefeitura ? prefeitura.destinoNome : c.bpa_destination_name || "").trim(),
    destinationIndicator: String(prefeitura ? prefeitura.destinoIndicador : c.bpa_destination_indicator || "").trim().toUpperCase(),
    systemVersion: String(c.bpa_system_version || "").trim(),
  };
  const ok = Boolean(settings.responsibleName) && settings.responsibleName.length <= 30
    && Boolean(settings.responsibleAcronym) && settings.responsibleAcronym.length <= 6
    && [11, 14].includes(settings.responsibleDocument.length)
    && Boolean(settings.destinationName) && settings.destinationName.length <= 40
    && ["M", "E"].includes(settings.destinationIndicator)
    && Boolean(settings.systemVersion) && settings.systemVersion.length <= 10 && /^[A-Za-z0-9]+$/.test(settings.systemVersion);
  return { settings, ok };
}

/* ---------- produção do mês ---------- */

function safeJson(v, fallback) {
  try { return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}

function readRules(db, clinicId) {
  const map = new Map();
  for (const r of db.prepare("SELECT * FROM bpa_regras WHERE clinic_id = ?").all(clinicId)) map.set(r.sigtap_code, r);
  return map;
}

function antiGlosaFor(susDb, cache, input) {
  if (!susDb) return null;
  const key = JSON.stringify(input);
  if (cache.has(key)) return cache.get(key);
  let out = null;
  try {
    const r = validateAntiGlosa(susDb, input);
    const instrumentos = r.procedure?.instrumentos || [];
    const alerts = (r.checks || [])
      .filter((c) => c.status === "fail" || c.status === "warn")
      .map((c) => ({ code: c.code, title: c.title, message: c.message, severity: c.status === "fail" ? "glosa" : "atencao" }));
    if (instrumentos.length && !instrumentos.some((i) => i.code === "02")) {
      alerts.unshift({
        code: "NAO_E_BPA_I",
        title: "Instrumento de registro",
        message: `Na tabela SIGTAP este procedimento é registrado em ${instrumentos.map((i) => i.label).join(", ")}, não em BPA Individualizado.`,
        severity: "glosa",
      });
    }
    out = { valueCents: Number(r.estimatedValueCents || 0), name: r.procedure?.descricao || "", alerts };
  } catch {
    out = null;
  }
  cache.set(key, out);
  return out;
}

/**
 * Monta a produção SUS da competência AAAAMM a partir das evoluções.
 * Não grava nada.
 */
export function buildProducao(db, clinicId, competencia, { susDb, contractId, arquivoUnico = false } = {}) {
  ensureBpaSchema(db);
  ensurePrefeiturasSchema(db);
  // Com contrato de prefeitura cadastrado, o BPA sai por prefeitura (um arquivo
  // para cada). Sem nenhum, vale o modo antigo: tudo num arquivo só.
  // arquivoUnico: a exportação antiga (/export/bpa-i) junta tudo, sem separar prefeitura.
  const prefeituras = arquivoUnico ? [] : listarPrefeituras(db, clinicId);
  let prefeitura = null;
  const comp = isCompetencia(competencia) ? String(competencia) : currentCompetencia();
  const year = Number(comp.slice(0, 4));
  const month = Number(comp.slice(4));
  const monthStart = `${comp.slice(0, 4)}-${comp.slice(4)}-01`;

  const clinic = db.prepare("SELECT id, name, cnes FROM clinics WHERE id = ?").get(clinicId);
  if (!clinic) throw new Error("Clínica não encontrada.");
  const cnes = String(clinic.cnes || "").replace(/\D/g, "");
  const cnesOk = /^\d{7}$/.test(cnes);
  const rules = readRules(db, clinicId);
  const fora = new Map(db.prepare("SELECT note_id, reason, created_at FROM bpa_fora WHERE clinic_id = ?").all(clinicId).map((r) => [r.note_id, r]));

  let sus = susDb;
  if (sus === undefined) {
    try { sus = openSusDatabase(); } catch { sus = null; }
  }
  const glosaCache = new Map();

  const notes = db.prepare(`
    SELECT n.id, n.patient_id, n.professional_id, n.created_at, n.encounter_at, n.status,
           n.sigtap_code AS sigtap_original, n.cid_code AS cid_original,
           -- Retificação por adendo: o original fica intocado, o arquivo usa o adendo mais novo.
           COALESCE((SELECT x.sigtap_code FROM clinical_notes x
             WHERE x.parent_note_id = n.id AND x.clinic_id = n.clinic_id AND TRIM(COALESCE(x.sigtap_code, '')) <> ''
             ORDER BY x.created_at DESC, x.id DESC LIMIT 1), n.sigtap_code) AS sigtap_code,
           COALESCE((SELECT x.sigtap_label FROM clinical_notes x
             WHERE x.parent_note_id = n.id AND x.clinic_id = n.clinic_id AND TRIM(COALESCE(x.sigtap_label, '')) <> ''
             ORDER BY x.created_at DESC, x.id DESC LIMIT 1), n.sigtap_label) AS sigtap_label,
           COALESCE((SELECT x.cid_code FROM clinical_notes x
             WHERE x.parent_note_id = n.id AND x.clinic_id = n.clinic_id AND TRIM(COALESCE(x.cid_code, '')) <> ''
             ORDER BY x.created_at DESC, x.id DESC LIMIT 1), n.cid_code) AS cid_code,
           p.name AS p_name, p.cns AS p_cns, p.cpf AS p_cpf, p.sex AS p_sex, p.birth_date AS p_birth,
           p.phone AS p_phone, p.email AS p_email, p.race_color AS p_race, p.nationality AS p_nat,
           p.address_json AS p_addr,
           pr.name AS prof_name, pr.cbo_code AS prof_cbo, pr.cns AS prof_cns, pr.ine AS prof_ine,
           a.id AS a_id, a.contract_id AS a_contract, a.sus_autorizacao AS a_autorizacao, p.contract_id AS p_contract
      FROM clinical_notes n
      JOIN patients p ON p.id = n.patient_id AND p.clinic_id = n.clinic_id
      LEFT JOIN appointments a ON a.id = n.appointment_id AND a.clinic_id = n.clinic_id
      LEFT JOIN professionals pr ON pr.id = n.professional_id AND pr.clinic_id = n.clinic_id
     WHERE n.clinic_id = ?
       AND n.parent_note_id IS NULL
       AND COALESCE(NULLIF(n.encounter_at, ''), n.created_at) >= date(?, '-1 day')
       AND COALESCE(NULLIF(n.encounter_at, ''), n.created_at) < date(?, '+1 month', '+1 day')
     ORDER BY COALESCE(NULLIF(n.encounter_at, ''), n.created_at), n.id
  `).all(clinicId, monthStart, monthStart);

  // De quem é: o "Pago por" da consulta; sem consulta, a prefeitura padrão do paciente.
  const porContrato = {};
  const doMes = [];
  for (const n of notes) {
    if (!String(n.sigtap_code || "").trim()) continue;
    const encounterDay = n.encounter_at ? localDay(n.encounter_at) : null;
    const day = encounterDay || localDay(n.created_at);
    if (!day || day.slice(0, 7).replace("-", "") !== comp) continue;
    const contrato = (n.a_id ? n.a_contract : n.p_contract) || "";
    porContrato[contrato || "_"] = (porContrato[contrato || "_"] || 0) + 1;
    doMes.push({ n, day, encounterDay, contrato });
  }
  if (prefeituras.length) {
    // Sem escolha, abre a prefeitura com mais atendimentos no mês.
    const ativas = prefeituras.filter((p) => p.status === "ativo");
    const maisUsada = [...(ativas.length ? ativas : prefeituras)].sort((a, b) => (porContrato[b.id] || 0) - (porContrato[a.id] || 0))[0];
    prefeitura = prefeituras.find((p) => p.id === contractId) || maisUsada;
  }
  const remessa = readRemessaSettings(db, clinicId, prefeitura);

  const rows = [];
  for (const { n, day, encounterDay, contrato } of doMes) {
    if (prefeitura && contrato !== prefeitura.id) continue;

    const procedure = normalizeProcedureCode(n.sigtap_code);
    const rule = procedure ? rules.get(procedure) : null;
    const issues = [];
    const addr = safeJson(n.p_addr, {}) || {};

    const values = {
      data_atendimento: day,
      codigo_procedimento: procedure,
      quantidade: onlyText(rule?.quantidade) || "1",
      carater_atendimento: onlyText(rule?.carater),
      servico: onlyText(rule?.servico),
      classificacao: onlyText(rule?.classificacao),
      cid: onlyText(String(n.cid_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")),
      nome: onlyText(n.p_name),
      nacionalidade: onlyText(n.p_nat),
      endereco: onlyText(addr.street),
      numero: onlyText(addr.number),
      complemento: onlyText(addr.complement),
      bairro: onlyText(addr.neighborhood),
      email: onlyText(n.p_email),
      numero_autorizacao: onlyText(n.a_autorizacao),
      cns: null,
      cpf: null,
    };
    if (!procedure) issues.push(issue("codigo_procedimento", "Procedimento inválido: o código SIGTAP precisa ter 10 dígitos"));

    for (const candidate of [n.p_cns, n.p_cpf].filter((v, i, all) => onlyText(v) && all.findIndex((x) => onlyText(x) === onlyText(v)) === i)) {
      const doc = normalizeDocument(candidate);
      if (doc) values[doc.field] = doc.value;
      else issues.push(issue("documento", `Documento inválido: ${String(candidate).trim()} não é CNS nem CPF válido`));
    }
    const optional = (key, raw, fn, message) => {
      if (!onlyText(raw)) { values[key] = null; return; }
      const v = fn(raw);
      values[key] = v;
      if (!v) issues.push(issue(key, `${message}: ${String(raw).trim()}`));
    };
    optional("data_nascimento", n.p_birth, normalizeDate, "Data de nascimento inválida");
    optional("cep", addr.cep, normalizeCep, "CEP inválido");
    optional("municipio_residencia", addr.cityIbge, normalizeIbgeMunicipality, "Município/IBGE inválido");
    optional("sexo", n.p_sex, normalizeSex, "Sexo inválido (o BPA aceita M ou F)");
    optional("raca_cor", n.p_race, normalizeRace, "Raça/cor inválida");
    optional("telefone", n.p_phone, normalizePhone, "Telefone inválido");

    let contratoAlerts = [];
    if (prefeitura) {
      // Mapeamento da prefeitura (como as regras por campo do bpa_automatico).
      const decididos = aplicarMapeamento(values, prefeitura.mapeamento);
      for (let i = issues.length - 1; i >= 0; i -= 1) if (decididos.has(issues[i].field)) issues.splice(i, 1);
      const auditoria = auditarContrato(prefeitura, { day, procedure });
      issues.push(...auditoria.issues);
      contratoAlerts = auditoria.alerts;
    }

    issues.push(...validateContent(values));

    const profCns = String(n.prof_cns || "").replace(/\D/g, "");
    const profCbo = normalizeCbo(n.prof_cbo);
    const profIne = String(n.prof_ine || "").replace(/\D/g, "");
    if (!n.professional_id || !n.prof_name) issues.push({ field: "profissional", label: "Profissional", message: "Evolução sem profissional da agenda vinculado", fix: "evolucao" });
    else {
      if (!/^\d{15}$/.test(profCns) || /^0+$/.test(profCns)) issues.push({ field: "prd_cnsmed", label: "CNS do profissional", message: "CNS do profissional (15 dígitos) não cadastrado", fix: "profissional" });
      if (!profCbo) issues.push({ field: "prd_cbo", label: "CBO do profissional", message: "CBO do profissional não cadastrado", fix: "profissional" });
      if (profIne && profIne.length !== 10) issues.push({ field: "prd_ine", label: "INE da equipe", message: "INE da equipe do profissional deve ter 10 números", fix: "profissional" });
    }
    if (!cnesOk) issues.push({ field: "prd-cnes", label: "CNES da clínica", message: "CNES da clínica (7 dígitos) não cadastrado", fix: "clinica" });
    if (n.status === "draft") issues.push({ field: "status", label: "Evolução", message: "Evolução ainda não finalizada pelo profissional", fix: "evolucao" });

    // A última palavra é do gerador do arquivo: se ele recusar, é pendência.
    if (!issues.length) {
      try {
        serializeBpaIRecord(
          { cnes, competenceYear: year, competenceMonth: month, cnsProfessional: profCns, cbo: profCbo, team: profIne || null },
          { id: n.id, sourceRow: 1, sheetNumber: 1, sequence: 1, values },
        );
      } catch (err) {
        if (!(err instanceof BpaSerializationError)) throw err;
        issues.push(translateSerializerError(err));
      }
    }

    let age = null;
    if (values.data_nascimento) {
      try { age = calculateAge(values.data_nascimento, day); } catch { age = null; }
    }
    const glosa = procedure
      ? antiGlosaFor(sus, glosaCache, {
        codigo: procedure,
        competencia: comp,
        cbo: profCbo,
        cid: values.cid || "",
        idade: age ?? "",
        sexo: values.sexo || "",
        quantidade: Number(values.quantidade) || 1,
        // No BPA-I o CPF só vai quando não há CNS, e o SIA aceita um ou outro.
        cnsInformado: Boolean(values.cns || values.cpf),
        cpfInformado: Boolean(values.cns || values.cpf),
        autorizacaoInformada: Boolean(values.numero_autorizacao),
        servico: values.servico || "",
        classificacao: values.classificacao || "",
      })
      : null;

    const glosaSeparada = separarGlosa([...(glosa?.alerts || []), ...contratoAlerts]);
    issues.push(...glosaSeparada.issues);
    const excluded = fora.get(n.id);
    rows.push({
      noteId: n.id,
      patientId: n.patient_id,
      patientName: n.p_name || "",
      professionalId: n.professional_id || null,
      professionalName: n.prof_name || "",
      date: day,
      dateFromRecord: !encounterDay,
      sigtap: procedure || String(n.sigtap_code || ""),
      sigtapFormatted: procedure ? formatSigtapCode(procedure) : String(n.sigtap_code || ""),
      sigtapName: n.sigtap_label || glosa?.name || "",
      retificado: (n.sigtap_code || "") !== (n.sigtap_original || "") || (n.cid_code || "") !== (n.cid_original || ""),
      quantity: Number(values.quantidade) || 1,
      valueCents: glosa?.valueCents || 0,
      status: excluded ? "fora" : issues.length ? "pendente" : "pronto",
      issues: dedupeIssues(issues),
      alerts: glosaSeparada.avisos,
      excludedReason: excluded?.reason || "",
      // só para gerar o arquivo; não sai na API
      _values: values,
      _prof: { key: n.professional_id || "", cns: profCns, cbo: profCbo, cnes, team: profIne || null },
    });
  }

  marcarRepetidos(rows);

  const producao = {
    competencia: comp, year, month, clinic: { id: clinic.id, name: clinic.name, cnes, cnesOk }, remessa, rows, susAvailable: Boolean(sus),
    prefeitura, prefeituras, porContrato,
  };
  // Base SUS para o resumo (escondida: não vai para JSON).
  Object.defineProperty(producao, "_sus", { value: sus, enumerable: false });
  return producao;
}

/**
 * Aviso que a tabela SIGTAP (ou o contrato) diz que VAI ser recusado segura o atendimento:
 * mandar no arquivo só gera glosa. Cada um aponta onde corrigir.
 */
const GLOSA_CORRIGE = {
  CBO_INCOMPATIVEL: "evolucao",
  CBO_OBRIGATORIO: "profissional",
  SEXO_INCOMPATIVEL: "paciente",
  IDADE_FORA_FAIXA: "paciente",
  QTD_EXCEDIDA: "regra",
  PROC_REVOGADO: "evolucao",
  PROC_INEXISTENTE: "evolucao",
  NAO_E_BPA_I: "evolucao",
  CID_OBRIGATORIO: "evolucao",
  CID_INEXISTENTE: "evolucao",
  CID_INCOMPATIVEL: "evolucao",
  CID_SEXO_INCOMPATIVEL: "paciente",
  EXIGE_CPF: "paciente",
  SERVICO_OBRIGATORIO: "regra",
  SERVICO_INCOMPATIVEL: "regra",
  FORA_DO_CONTRATO: "contrato",
};

function separarGlosa(alertas) {
  const issues = [];
  const avisos = [];
  for (const a of alertas) {
    if (a.severity === "glosa") {
      issues.push({ field: `sus_${a.code}`, label: a.title, message: a.message, fix: GLOSA_CORRIGE[a.code] || "evolucao", glosa: true });
    } else avisos.push(a);
  }
  return { issues, avisos };
}

/** Mesmo paciente, procedimento, profissional e dia em duas evoluções: o SIA recusa a repetida. */
function marcarRepetidos(rows) {
  const vistos = new Set();
  for (const r of rows) {
    if (r.status === "fora") continue;
    const chave = `${r.patientId}|${r.sigtap}|${r.professionalId}|${r.date}`;
    if (!vistos.has(chave)) { vistos.add(chave); continue; }
    r.issues.push({
      field: "repetido",
      label: "Atendimento repetido",
      message: "Mesmo paciente, procedimento, profissional e dia de outra evolução. Tire uma do lote ou aumente a quantidade na regra.",
      fix: "evolucao",
    });
    r.status = "pendente";
  }
}

function dedupeIssues(list) {
  const seen = new Set();
  return list.filter((i) => {
    const k = `${i.field}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Gera o arquivo com as linhas prontas (sem gravar). */
export function gerarArquivo(producao) {
  const ready = producao.rows.filter((r) => r.status === "pronto");
  if (!producao.remessa.ok) throw new BpaSerializationError("Preencha os dados da remessa (órgão de destino) antes de gerar o arquivo.");
  if (!ready.length) throw new BpaSerializationError("Não existem registros válidos para gerar o arquivo BPA.");
  const file = serializeMultipleProfessionalFile({
    competenceYear: producao.year,
    competenceMonth: producao.month,
    settings: producao.remessa.settings,
    items: ready.map((r) => ({ professional: r._prof, record: { id: r.noteId, sourceRow: 1, values: r._values } })),
  });
  return { ...file, noteIds: ready.map((r) => r.noteId), valueCents: ready.reduce((s, r) => s + r.valueCents, 0) };
}

/** Grava a remessa (nova versão da competência) e devolve o resumo. */
export function salvarRemessa(db, clinicId, producao, userId) {
  const file = gerarArquivo(producao);
  const contractId = producao.prefeitura?.id || null;
  const last = db.prepare("SELECT MAX(versao) AS v FROM bpa_remessas WHERE clinic_id = ? AND competencia = ? AND contract_id IS ?").get(clinicId, producao.competencia, contractId);
  const versao = Number(last?.v || 0) + 1;
  const id = `bpa_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO bpa_remessas (id, clinic_id, competencia, versao, file_name, content, sha256, record_count, sheet_count, control, value_cents, note_ids_json, created_by, created_at, contract_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, clinicId, producao.competencia, versao, nomeArquivo(file.fileName, producao.prefeitura), file.bytes,
    crypto.createHash("sha256").update(file.bytes).digest("hex"),
    file.recordCount, file.sheetCount, file.control, file.valueCents, JSON.stringify(file.noteIds), userId || null, now, contractId);
  return remessaPorId(db, clinicId, id);
}

/** Um arquivo por prefeitura: o nome leva a prefeitura para não confundir na hora de importar. */
function nomeArquivo(base, prefeitura) {
  if (!prefeitura) return base;
  const slug = String(prefeitura.nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/^prefeitura (municipal )?(de |do |da )?/i, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toUpperCase().slice(0, 30);
  return slug ? base.replace(/\.txt$/i, `-${slug}.txt`) : base;
}

function formatRemessa(r, users) {
  return {
    id: r.id,
    competencia: r.competencia,
    versao: r.versao,
    fileName: r.file_name,
    sha256: r.sha256,
    recordCount: r.record_count,
    sheetCount: r.sheet_count,
    control: r.control,
    valueCents: r.value_cents,
    noteIds: safeJson(r.note_ids_json, []),
    createdAt: r.created_at,
    createdBy: users?.get(r.created_by) || "",
    sentAt: r.sent_at || null,
    sentBy: users?.get(r.sent_by) || "",
  };
}

export function remessaPorId(db, clinicId, id) {
  ensureBpaSchema(db);
  const r = db.prepare("SELECT id, clinic_id, competencia, versao, file_name, sha256, record_count, sheet_count, control, value_cents, note_ids_json, created_by, created_at, sent_at, sent_by FROM bpa_remessas WHERE clinic_id = ? AND id = ?").get(clinicId, id);
  return r ? formatRemessa(r) : null;
}

export function listarRemessas(db, clinicId, competencia, contractId = null) {
  ensureBpaSchema(db);
  ensurePrefeiturasSchema(db);
  const rows = db.prepare(`
    SELECT r.id, r.competencia, r.versao, r.file_name, r.sha256, r.record_count, r.sheet_count, r.control, r.value_cents,
           r.note_ids_json, r.created_by, r.created_at, r.sent_at, r.sent_by
      FROM bpa_remessas r
     WHERE r.clinic_id = ? AND (? IS NULL OR r.competencia = ?) AND r.contract_id IS ?
     ORDER BY r.competencia DESC, r.versao DESC
     LIMIT 60
  `).all(clinicId, competencia || null, competencia || null, contractId || null);
  const ids = [...new Set(rows.flatMap((r) => [r.created_by, r.sent_by]).filter(Boolean))];
  const users = new Map(ids.length
    ? db.prepare(`SELECT id, name FROM users WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids).map((u) => [u.id, u.name])
    : []);
  return rows.map((r) => formatRemessa(r, users));
}

export function arquivoDaRemessa(db, clinicId, id) {
  ensureBpaSchema(db);
  return db.prepare("SELECT file_name, content, competencia, versao FROM bpa_remessas WHERE clinic_id = ? AND id = ?").get(clinicId, id) || null;
}

/** Visão para a tela: resumo, por profissional, por procedimento, pendências. */
function servicosSus(sus, codigo, competencia) {
  if (!sus) return [];
  try { return servicosDoProcedimento(sus, codigo, competencia); } catch { return []; }
}

export function resumoProducao(db, producao) {
  const rows = producao.rows;
  const ready = rows.filter((r) => r.status === "pronto");
  const pend = rows.filter((r) => r.status === "pendente");
  const out = rows.filter((r) => r.status === "fora");

  const byProf = new Map();
  for (const r of rows) {
    const k = r.professionalId || "_";
    const p = byProf.get(k) || { professionalId: r.professionalId, name: r.professionalName || "Sem profissional", cns: r._prof.cns, cbo: r._prof.cbo, ready: 0, pending: 0, out: 0, valueCents: 0 };
    if (r.status === "pronto") { p.ready += 1; p.valueCents += r.valueCents; }
    else if (r.status === "pendente") p.pending += 1;
    else p.out += 1;
    byProf.set(k, p);
  }
  const professionals = [...byProf.values()]
    .map((p) => ({ ...p, sheets: Math.ceil(p.ready / 99) }))
    .sort((a, b) => b.ready - a.ready || a.name.localeCompare(b.name));

  const rules = readRules(db, producao.clinic.id);
  const byProc = new Map();
  for (const r of rows) {
    const p = byProc.get(r.sigtap) || { sigtap: r.sigtap, sigtapFormatted: r.sigtapFormatted, name: r.sigtapName, count: 0, ready: 0, valueCents: 0 };
    p.count += 1;
    if (r.status === "pronto") { p.ready += 1; p.valueCents += r.valueCents; }
    if (!p.name && r.sigtapName) p.name = r.sigtapName;
    byProc.set(r.sigtap, p);
  }
  // Serviços da clínica com código SUS também aparecem, para já deixar a regra pronta.
  for (const s of db.prepare("SELECT sigtap_code, sigtap_name, name FROM services WHERE clinic_id = ? AND active = 1 AND TRIM(COALESCE(sigtap_code, '')) <> ''").all(producao.clinic.id)) {
    const code = normalizeProcedureCode(s.sigtap_code);
    if (!code || byProc.has(code)) continue;
    byProc.set(code, { sigtap: code, sigtapFormatted: formatSigtapCode(code), name: s.sigtap_name || s.name, count: 0, ready: 0, valueCents: 0 });
  }
  const procedures = [...byProc.values()]
    .map((p) => {
      const rule = rules.get(p.sigtap);
      return {
        ...p,
        rule: {
          carater: rule?.carater || "",
          servico: rule?.servico || "",
          classificacao: rule?.classificacao || "",
          quantidade: rule?.quantidade || "",
        },
        // Pares serviço/classificação que a tabela SIGTAP aceita (vazio = procedimento não exige).
        servicos: servicosSus(producao._sus, p.sigtap, producao.competencia),
      };
    })
    .sort((a, b) => b.count - a.count || a.sigtap.localeCompare(b.sigtap));

  const remessas = listarRemessas(db, producao.clinic.id, producao.competencia, producao.prefeitura?.id || null);
  const lastSent = remessas.find((r) => r.sentAt);
  const latest = remessas[0];
  const inLatest = new Set(latest?.noteIds || []);
  const newSinceLatest = latest ? ready.filter((r) => !inLatest.has(r.noteId)).length : 0;
  const leftLatest = latest ? latest.noteIds.filter((id) => !ready.some((r) => r.noteId === id)).length : 0;

  const clean = (r) => {
    const { _values, _prof, ...rest } = r;
    return rest;
  };

  return {
    competencia: producao.competencia,
    clinic: producao.clinic,
    remessa: producao.remessa,
    susAvailable: producao.susAvailable,
    summary: {
      total: rows.length,
      ready: ready.length,
      pending: pend.length,
      out: out.length,
      readyValueCents: ready.reduce((s, r) => s + r.valueCents, 0),
      pendingValueCents: pend.reduce((s, r) => s + r.valueCents, 0),
      sheets: professionals.reduce((s, p) => s + p.sheets, 0),
      professionals: professionals.filter((p) => p.ready > 0).length,
      // Segurados porque a tabela SIGTAP/contrato recusaria (não entram no arquivo).
      glosaAlerts: producao.rows.filter((r) => r.status !== "fora" && r.issues.some((i) => i.glosa)).length,
      dateFromRecord: ready.filter((r) => r.dateFromRecord).length,
      tetoCents: producao.prefeitura?.tetoMensalCents || 0,
    },
    // Por prefeitura: qual está aberta, as outras e quantos atendimentos do mês cada uma tem.
    prefeitura: producao.prefeitura,
    prefeituras: (producao.prefeituras || []).map((p) => ({ id: p.id, nome: p.nome, numero: p.numero, status: p.status, atendimentos: producao.porContrato?.[p.id] || 0 })),
    semPrefeitura: producao.prefeituras?.length ? producao.porContrato?._ || 0 : 0,
    professionals,
    procedures,
    rows: rows.map(clean),
    remessas,
    status: {
      sent: Boolean(lastSent),
      sentAt: lastSent?.sentAt || null,
      latestVersion: latest?.versao || 0,
      newSinceLatest,
      leftLatest,
    },
    carater: CARATER_ATENDIMENTO,
  };
}

/** Regras fixas por procedimento (como os valores fixos do tipo de produção). */
export function salvarRegra(db, clinicId, sigtap, body) {
  ensureBpaSchema(db);
  const code = normalizeProcedureCode(sigtap);
  if (!code) return { error: "Código SIGTAP inválido (10 dígitos)." };
  const clean = (v) => String(v ?? "").replace(/\D/g, "");
  const carater = clean(body?.carater);
  const servico = clean(body?.servico);
  const classificacao = clean(body?.classificacao);
  const quantidade = clean(body?.quantidade);
  if (carater && !CARATER_ATENDIMENTO.some(([c]) => c === carater.padStart(2, "0"))) return { error: "Caráter do atendimento inválido." };
  if (servico && servico.length !== 3) return { error: "Serviço tem 3 dígitos." };
  if (classificacao && classificacao.length !== 3) return { error: "Classificação tem 3 dígitos." };
  if ((servico && !classificacao) || (!servico && classificacao)) return { error: "Serviço e classificação andam juntos: preencha os dois ou nenhum." };
  if (quantidade && (quantidade.length > 6 || Number(quantidade) < 1)) return { error: "Quantidade de 1 a 999999." };
  const row = { carater: carater ? carater.padStart(2, "0") : "", servico, classificacao, quantidade: quantidade ? String(Number(quantidade)) : "" };
  if (!row.carater && !row.servico && !row.quantidade) {
    db.prepare("DELETE FROM bpa_regras WHERE clinic_id = ? AND sigtap_code = ?").run(clinicId, code);
    return { rule: row };
  }
  db.prepare(`
    INSERT INTO bpa_regras (clinic_id, sigtap_code, carater, servico, classificacao, quantidade, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (clinic_id, sigtap_code) DO UPDATE SET carater = excluded.carater, servico = excluded.servico,
      classificacao = excluded.classificacao, quantidade = excluded.quantidade, updated_at = excluded.updated_at
  `).run(clinicId, code, row.carater, row.servico, row.classificacao, row.quantidade, new Date().toISOString());
  return { rule: row };
}

export function marcarFora(db, clinicId, noteId, reason, userId) {
  ensureBpaSchema(db);
  const note = db.prepare("SELECT id FROM clinical_notes WHERE clinic_id = ? AND id = ?").get(clinicId, noteId);
  if (!note) return false;
  db.prepare(`
    INSERT INTO bpa_fora (clinic_id, note_id, reason, user_id, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (clinic_id, note_id) DO UPDATE SET reason = excluded.reason, user_id = excluded.user_id, created_at = excluded.created_at
  `).run(clinicId, noteId, String(reason || "").trim().slice(0, 200), userId || null, new Date().toISOString());
  return true;
}

export function voltarAoLote(db, clinicId, noteId) {
  ensureBpaSchema(db);
  return db.prepare("DELETE FROM bpa_fora WHERE clinic_id = ? AND note_id = ?").run(clinicId, noteId).changes > 0;
}

export function marcarEnviada(db, clinicId, id, userId) {
  ensureBpaSchema(db);
  return db.prepare("UPDATE bpa_remessas SET sent_at = ?, sent_by = ? WHERE clinic_id = ? AND id = ? AND sent_at IS NULL")
    .run(new Date().toISOString(), userId || null, clinicId, id).changes > 0;
}

export { parseNormalizedDate };
