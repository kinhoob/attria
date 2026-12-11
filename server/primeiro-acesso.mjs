/**
 * Primeiro acesso: o dono entra e a Attria guia até a clínica dele estar pronta para atender.
 *
 * Dois modos:
 *  - "criar": a pessoa só tem a clínica de exemplo (instalação nova). O assistente cria a clínica dela.
 *  - "completar": a clínica é de verdade e ainda não terminou o primeiro acesso.
 * A clínica de exemplo, as contas da demo e quem não é da gestão nunca veem o assistente.
 */
import express from "express";
import { CBO_FORA_DA_LISTA, formatCbo, isAllowedCbo, specialtyFromCbo } from "./cbo.mjs";
import { createActiveClinicMiddleware, createRequireAuth, hasAccess } from "./auth.mjs";
import { makeId } from "./db.mjs";
import { DEMO_EMAIL } from "./security.mjs";

/** Colunas novas. Clínicas que já existiam antes do assistente ficam como "já feito". */
export function ensurePrimeiroAcessoSchema(db) {
  const cols = db.prepare("PRAGMA table_info(clinics)").all().map((c) => c.name);
  if (!cols.includes("exemplo")) {
    db.exec("ALTER TABLE clinics ADD COLUMN exemplo INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE clinics SET exemplo = 1 WHERE id IN ('cli_helena', 'cli_odontoprime')");
  }
  if (!cols.includes("onboarding_done_at")) {
    db.exec("ALTER TABLE clinics ADD COLUMN onboarding_done_at TEXT DEFAULT NULL");
    db.exec("UPDATE clinics SET onboarding_done_at = COALESCE(created_at, datetime('now'))");
  }
}

const ehContaDemo = (user) => {
  const email = String(user?.email || "").toLowerCase();
  return email === DEMO_EMAIL || email.endsWith("@demo.pulso.clinic");
};

export function statusPrimeiroAcesso(db, req) {
  const user = req.user;
  const clinic = req.clinic;
  const nada = { mostrar: false, modo: null };
  if (!user || !clinic || ehContaDemo(user) || !hasAccess(req, "gestao")) return nada;
  // Gestão de verdade (não só "tem acesso a tudo"): dono ou admin.
  if (!req.clinicAccesses?.has("gestao")) return nada;

  const minhas = db
    .prepare("SELECT c.id, c.exemplo, c.onboarding_done_at FROM clinics c JOIN clinic_members m ON m.clinic_id = c.id WHERE m.user_id = ?")
    .all(user.id);
  const soExemplo = minhas.length > 0 && minhas.every((c) => c.exemplo === 1);
  const row = db.prepare("SELECT * FROM clinics WHERE id = ?").get(clinic.id);
  const membro = db.prepare("SELECT professional_id FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(user.id, clinic.id);
  const conta = (sql) => db.prepare(sql).get(clinic.id)?.n || 0;

  let modo = null;
  if (soExemplo) modo = "criar";
  else if (!row.exemplo && !row.onboarding_done_at) modo = "completar";

  return {
    mostrar: Boolean(modo),
    modo,
    usuario: { nome: user.name || "" },
    clinica: modo === "completar"
      ? {
          id: row.id,
          nome: row.name,
          especialidade: row.specialty || "",
          whatsapp: row.whatsapp || "",
          cidade: row.city || "",
          uf: row.state || "",
          endereco: row.address || "",
          slug: row.slug,
          cnes: row.cnes || "",
        }
      : null,
    feito: {
      profissionais: conta("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ? AND active = 1"),
      servicos: conta("SELECT COUNT(*) AS n FROM services WHERE clinic_id = ? AND active = 1"),
      pix: Boolean(String(row.pix_key || "").trim()),
      euAtendo: Boolean(membro?.professional_id),
    },
  };
}

export function createPrimeiroAcessoRouter(db) {
  const router = express.Router();
  router.use(createRequireAuth(db));
  router.use(createActiveClinicMiddleware(db));

  const soGestao = (req, res) => {
    if (req.clinicAccesses?.has("gestao")) return true;
    res.status(403).json({ error: "Só a gestão da clínica faz o primeiro acesso.", code: "ROLE_FORBIDDEN" });
    return false;
  };
  const naoNoExemplo = (req, res) => {
    const c = db.prepare("SELECT exemplo FROM clinics WHERE id = ?").get(req.clinic.id);
    if (!c?.exemplo) return true;
    res.status(409).json({ error: "Esta é a clínica de exemplo. Crie a sua primeiro.", code: "CLINICA_EXEMPLO" });
    return false;
  };

  router.get("/", (req, res) => res.json(statusPrimeiroAcesso(db, req)));

  /**
   * "Eu também atendo": cria o cadastro de profissional com o nome da pessoa e liga ao login dela,
   * para ela abrir o prontuário e aparecer na agenda. Gestão continua.
   */
  router.post("/eu-atendo", (req, res) => {
    if (!soGestao(req, res) || !naoNoExemplo(req, res)) return;
    const membro = db.prepare("SELECT * FROM clinic_members WHERE user_id = ? AND clinic_id = ?").get(req.user.id, req.clinic.id);
    if (!membro) return res.status(404).json({ error: "Você não é desta clínica.", code: "NOT_FOUND" });
    const funcao = String(req.body?.funcao || "Médico(a)").trim().slice(0, 120) || "Médico(a)";
    const registro = String(req.body?.registro || "").trim().slice(0, 80);
    if (!isAllowedCbo(req.body?.cboCode)) return res.status(400).json({ error: CBO_FORA_DA_LISTA, code: "CBO_REQUIRED" });
    let profId = membro.professional_id;
    if (profId && db.prepare("SELECT 1 FROM professionals WHERE id = ? AND clinic_id = ?").get(profId, req.clinic.id)) {
      db.prepare("UPDATE professionals SET role = ?, registry = ?, cbo_code = ?, specialty_key = ?, active = 1 WHERE id = ?").run(funcao, registro, formatCbo(req.body.cboCode), specialtyFromCbo(req.body.cboCode), profId);
    } else {
      profId = makeId("prof");
      db.prepare(`
        INSERT INTO professionals (id, clinic_id, name, role, cbo_code, specialty_key, registry, bio, avatar_url, room_name, commission_pct, slot_interval_min, schedule_json, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, 'Consultorio 01', 0, 30, '{}', 1, ?)
      `).run(profId, req.clinic.id, String(req.user.name || 'Profissional').slice(0, 120), funcao, formatCbo(req.body.cboCode), specialtyFromCbo(req.body.cboCode), registro, String(req.user.avatarUrl || req.user.avatar_url || ''), new Date().toISOString());
    }
    const acessos = new Set(String(membro.accesses || "").split(",").map((s) => s.trim()).filter(Boolean));
    if (membro.role === "owner" || membro.role === "admin") acessos.add("gestao");
    acessos.add("profissional");
    db.prepare("UPDATE clinic_members SET professional_id = ?, accesses = ? WHERE user_id = ? AND clinic_id = ?").run(
      profId,
      [...acessos].join(","),
      req.user.id,
      req.clinic.id,
    );
    res.json({ ok: true, professionalId: profId });
  });

  router.post("/concluir", (req, res) => {
    if (!soGestao(req, res) || !naoNoExemplo(req, res)) return;
    db.prepare("UPDATE clinics SET onboarding_done_at = ? WHERE id = ? AND onboarding_done_at IS NULL").run(new Date().toISOString(), req.clinic.id);
    res.json({ ok: true });
  });

  return router;
}
