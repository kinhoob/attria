import express from "express";
import { createActiveClinicMiddleware, createRequireAuth } from "./auth.mjs";
import { conversationScope } from "./atendimento.mjs";
import { recordRecoveryAction } from "./routes-growth.mjs";
import { generatePixPayload, makePixTxid } from "./pix.mjs";
import { audit, origemDoPainel } from "./security.mjs";

function sendError(res, err, fallback = "Erro no WhatsApp.") {
  const status = Number(err?.status) || 500;
  return res.status(status).json({ error: status >= 500 ? fallback : err.message, code: err?.code || "WHATSAPP_ERROR" });
}

function formatContact(c) {
  return {
    id: c.id,
    phone: c.phone,
    name: c.name,
    patientId: c.patient_id || null,
    patientName: c.patient_name || null,
    unreadCount: Number(c.unread_count || 0),
    aiPausedUntil: c.ai_paused_until && Date.parse(c.ai_paused_until) > Date.now() ? c.ai_paused_until : null,
    needsHuman: Boolean(c.needs_human),
    aiError: c.ai_error || null,
    status: c.conv_status === "resolved" ? "resolved" : "open",
    resolvedAt: c.resolved_at || null,
    assignedUserId: c.assigned_user_id || null,
    assignedName: c.assigned_name || null,
    departmentId: c.department_id || null,
    departmentName: c.department_name || null,
    departmentColor: c.department_color || null,
    assignedAgentId: c.assigned_agent_id || null,
    assignedAgentName: c.agent_name || null,
    // De quem e a vez: 'clinic' = paciente esperando resposta; 'patient' = clinica ja respondeu.
    turn: c.last_direction === "in" ? "clinic" : c.last_direction === "out" ? "patient" : null,
    waitingSince: c.last_direction === "in" ? c.waiting_since || null : null,
    lastMessageAt: c.last_message_at,
    lastPreview: c.last_preview || "",
    createdAt: c.created_at,
  };
}

function formatMessage(m) {
  let meta = {};
  try {
    meta = JSON.parse(m.meta_json || "{}");
  } catch {}
  const media = meta.media
    ? {
        kind: meta.media.kind,
        url: `/api/admin/whatsapp/media/${encodeURIComponent(meta.media.file)}`,
        mimetype: meta.media.mimetype || "",
        caption: meta.media.caption || "",
        fileName: meta.media.fileName || "",
      }
    : null;
  return {
    id: m.id,
    direction: m.direction,
    author: m.author || "",
    body: m.body,
    status: m.status,
    error: m.error || null,
    createdAt: m.created_at,
    media,
    pix: meta.pix || null,
    fromPhone: Boolean(meta.fromPhone),
    ai: Boolean(meta.ai),
    rule: meta.rule || null,
    eventKind: meta.kind || null,
    agentName: meta.agentName || null,
  };
}

const baseOrigin = (req) => origemDoPainel(req);

/** /api/admin/whatsapp — Conversas e Conexoes da clinica ativa. */
const CONTACT_SELECT = `
  SELECT c.*, p.name AS patient_name, u.name AS assigned_name, d.name AS department_name, d.color AS department_color, ag.name AS agent_name,
    (SELECT m.direction FROM wa_messages m WHERE m.contact_id = c.id AND m.direction IN ('in', 'out')
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_direction,
    (SELECT MIN(m.created_at) FROM wa_messages m WHERE m.contact_id = c.id AND m.direction = 'in'
      AND m.created_at > COALESCE((SELECT MAX(o.created_at) FROM wa_messages o WHERE o.contact_id = c.id AND o.direction = 'out'), '')
    ) AS waiting_since
  FROM wa_contacts c
  LEFT JOIN patients p ON p.id = c.patient_id AND p.clinic_id = c.clinic_id
  LEFT JOIN users u ON u.id = c.assigned_user_id
  LEFT JOIN wa_departments d ON d.id = c.department_id AND d.clinic_id = c.clinic_id
  LEFT JOIN wa_ai_agents ag ON ag.id = c.assigned_agent_id AND ag.clinic_id = c.clinic_id`;

export function createWhatsAppAdminRouter(db, wa, ai, team) {
  const router = express.Router();
  router.use(createRequireAuth(db));
  router.use(createActiveClinicMiddleware(db));

  // Conversa da clinica ativa que esta pessoa pode ver (setor). Fora do alcance = "nao existe".
  const getContact = (req, id = req.params.id) => {
    const scope = conversationScope(req);
    return db
      .prepare(`SELECT * FROM wa_contacts c WHERE c.id = ? AND c.clinic_id = ? AND ${scope.sql}`)
      .get(id, req.clinic.id, ...scope.params);
  };
  const notFound = (res) => res.status(404).json({ error: "Conversa não encontrada.", code: "NOT_FOUND" });
  const seesAll = (req) => Boolean(req.clinicAccesses?.has("gestao"));
  // Equipe + o que esta pessoa alcanca (a tela usa para montar a barra de setores).
  const teamFor = (req) => {
    const t = team.getTeam(req.clinic.id, req.user.id);
    const all = seesAll(req);
    const visibleDepartmentIds = t.departments
      .filter((d) => all || !d.memberIds.length || d.memberIds.includes(req.user.id))
      .map((d) => d.id);
    return {
      ...t,
      canManage: !req.verComo && (all || t.canManage),
      seesAll: all,
      me: { ...t.me, departmentIds: t.departments.filter((d) => d.memberIds.includes(req.user.id)).map((d) => d.id) },
      visibleDepartmentIds,
    };
  };
  const fullContact = (id) => db.prepare(`${CONTACT_SELECT} WHERE c.id = ?`).get(id);
  // Configuração da clínica: dono, administrador ou quem é da equipe Gestão.
  const requireManager = (req, res) => {
    if (!req.verComo && (req.clinicAccesses?.has("gestao") || team.getTeam(req.clinic.id, req.user.id).canManage)) return true;
    res.status(403).json({ error: "Só o dono ou um administrador da clínica pode mudar isso.", code: "FORBIDDEN" });
    return false;
  };

  // ---------------- Equipe (multiatendimento) ----------------

  router.get("/team", (req, res) => res.json(teamFor(req)));

  router.put("/team/me", (req, res) => {
    team.setAvailable(req.clinic.id, req.user.id, Boolean(req.body?.available));
    res.json(teamFor(req));
  });

  router.put("/team/settings", (req, res) => {
    if (!requireManager(req, res)) return;
    const out = team.saveSettings(req.clinic.id, req.body || {});
    audit(db, req, "team.settings_saved", { meta: { autoAssign: out.autoAssign, signature: out.signature } });
    res.json(out);
  });

  router.post("/team/members", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const role = req.body?.role === "admin" ? "admin" : "atendente";
      // Mesma regra da tela de equipe: só o dono dá (ou tira) acesso de gestão.
      if (role === "admin" && req.clinicRole !== "owner") {
        return res.status(403).json({ error: "Só o dono da clínica cria alguém da gestão.", code: "OWNER_ONLY" });
      }
      const user = team.addMember(req.clinic.id, { ...(req.body || {}), role });
      audit(db, req, "team.member_added", { meta: { userId: user.id, role } });
      res.status(201).json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível adicionar.");
    }
  });

  router.delete("/team/members/:userId", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const alvo = db.prepare("SELECT role FROM clinic_members WHERE clinic_id = ? AND user_id = ?").get(req.clinic.id, String(req.params.userId));
      if (alvo?.role === "admin" && req.clinicRole !== "owner") {
        return res.status(403).json({ error: "Só o dono da clínica tira alguém da gestão.", code: "OWNER_ONLY" });
      }
      team.removeMember(req.clinic.id, String(req.params.userId), req.user.id);
      audit(db, req, "team.member_removed", { meta: { userId: req.params.userId } });
      res.json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível remover.");
    }
  });

  router.post("/departments", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      team.saveDepartment(req.clinic.id, { ...(req.body || {}), id: undefined });
      res.status(201).json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível salvar o setor.");
    }
  });

  router.put("/departments/:depId", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      team.saveDepartment(req.clinic.id, { ...(req.body || {}), id: String(req.params.depId) });
      res.json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível salvar o setor.");
    }
  });

  router.delete("/departments/:depId", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      team.deleteDepartment(req.clinic.id, String(req.params.depId));
      res.json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível excluir o setor.");
    }
  });

  // ---------------- Agentes de IA ----------------

  router.post("/agents", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const agent = ai.saveAgent(req.clinic.id, { ...(req.body || {}), id: undefined });
      audit(db, req, "ai.agent_created", { meta: { agentId: agent.id } });
      res.status(201).json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível salvar o agente.");
    }
  });

  router.put("/agents/:agentId", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      ai.saveAgent(req.clinic.id, { ...(req.body || {}), id: String(req.params.agentId) });
      audit(db, req, "ai.agent_saved", { meta: { agentId: req.params.agentId } });
      res.json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível salvar o agente.");
    }
  });

  router.delete("/agents/:agentId", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      ai.deleteAgent(req.clinic.id, String(req.params.agentId));
      audit(db, req, "ai.agent_deleted", { meta: { agentId: req.params.agentId } });
      res.json(teamFor(req));
    } catch (err) {
      sendError(res, err, "Não foi possível excluir o agente.");
    }
  });

  // ---------------- Conexoes ----------------

  router.get("/status", (req, res) => res.json(wa.getStatus(req.clinic.id)));

  // ---------------- IA ----------------

  router.get("/ai", (req, res) => {
    if (!requireManager(req, res)) return;
    ai.rememberPublicBaseUrl(req.clinic.id, baseOrigin(req));
    res.json({
      provider: ai.getPublicProviderConfig(req.clinic.id),
      settings: ai.getSettings(req.clinic.id),
      repliesToday: ai.repliesToday(req.clinic.id),
      agents: ai.listAgents(req.clinic.id),
      gastos: ai.gastos(req.clinic.id),
      modeloPadrao: ai.getProviderModel(req.clinic.id),
      catalogo: ai.catalogo(req.clinic.id),
    });
  });

  /** Gasto com IA (Financeiro). */
  router.get("/ai/gastos", (req, res) => {
    if (!requireManager(req, res)) return;
    res.json(ai.gastos(req.clinic.id));
  });

  router.put("/ai/provider", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const out = ai.saveProviderConfig(req.clinic.id, req.body || {});
      audit(db, req, "ai.provider_saved", { meta: { provider: out.provider } });
      res.json(out);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.put("/ai/settings", (req, res) => {
    if (!requireManager(req, res)) return;
    const out = ai.saveSettings(req.clinic.id, { ...(req.body || {}), publicBaseUrl: baseOrigin(req) });
    audit(db, req, "ai.settings_saved", { meta: { autoReply: out.autoReply } });
    res.json(out);
  });

  router.post("/ai/test", async (req, res) => {
    if (!requireManager(req, res)) return;
    res.json(await ai.testConnection(req.clinic.id));
  });

  router.get("/config", (req, res) => {
    if (!requireManager(req, res)) return;
    const conn = wa.getConnection(req.clinic.id);
    res.json({
      ...wa.getPublicConfig(req.clinic.id),
      webhook: {
        url: `${baseOrigin(req)}/api/public/whatsapp/${encodeURIComponent(req.clinic.id)}/webhook?token=${conn.webhook_token}`,
        metaUrl: `${baseOrigin(req)}/api/public/whatsapp/${encodeURIComponent(req.clinic.id)}/webhook`,
      },
    });
  });

  router.put("/config", (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const provider = String(req.body?.provider || "");
      const out = wa.saveConfig(req.clinic.id, provider, req.body?.fields || {});
      audit(db, req, "whatsapp.config_saved", { meta: { provider } });
      res.json(out);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/provider", async (req, res) => {
    if (!requireManager(req, res)) return;
    try {
      const provider = String(req.body?.provider || "");
      if (provider !== "baileys") await wa.disconnect(req.clinic.id);
      wa.setActiveProvider(req.clinic.id, provider);
      audit(db, req, "whatsapp.provider_changed", { meta: { provider } });
      res.json(wa.getStatus(req.clinic.id));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/connect", async (req, res) => {
    if (!requireManager(req, res)) return;
    wa.setActiveProvider(req.clinic.id, "baileys");
    await wa.connect(req.clinic.id);
    audit(db, req, "whatsapp.connect");
    res.json(wa.getStatus(req.clinic.id));
  });

  router.post("/disconnect", async (req, res) => {
    if (!requireManager(req, res)) return;
    const wipe = Boolean(req.body?.wipe);
    await wa.disconnect(req.clinic.id, { wipe });
    audit(db, req, "whatsapp.disconnect", { meta: { wipe } });
    res.json(wa.getStatus(req.clinic.id));
  });

  router.post("/webhook-token/rotate", (req, res) => {
    if (!requireManager(req, res)) return;
    wa.rotateWebhookToken(req.clinic.id);
    audit(db, req, "whatsapp.webhook_token_rotated");
    res.json({ ok: true });
  });

  // ---------------- Conversas ----------------

  router.get("/conversations", (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase().slice(0, 80);
    const like = `%${q.replace(/[%_]/g, "")}%`;
    const digits = q.replace(/\D/g, "");
    const scope = conversationScope(req);
    const rows = db
      .prepare(`
        ${CONTACT_SELECT}
        WHERE c.clinic_id = ? AND ${scope.sql}
          AND (? = '' OR lower(c.name) LIKE ? OR lower(COALESCE(p.name, '')) LIKE ? OR (? != '' AND c.phone LIKE ?))
        ORDER BY COALESCE(c.last_message_at, c.created_at) DESC
        LIMIT 300
      `)
      .all(req.clinic.id, ...scope.params, q, like, like, digits, `%${digits}%`);
    const unreadTotal =
      db
        .prepare(`SELECT COALESCE(SUM(c.unread_count), 0) AS n FROM wa_contacts c WHERE c.clinic_id = ? AND ${scope.sql}`)
        .get(req.clinic.id, ...scope.params)?.n || 0;
    res.json({ conversations: rows.map(formatContact), unreadTotal: Number(unreadTotal) });
  });

  router.post("/conversations", (req, res) => {
    try {
      let phone = String(req.body?.phone || "");
      let name = String(req.body?.name || "");
      const patientId = req.body?.patientId ? String(req.body.patientId) : null;
      if (patientId) {
        const patient = db
          .prepare("SELECT id, name, phone FROM patients WHERE id = ? AND clinic_id = ?")
          .get(patientId, req.clinic.id);
        if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
        phone = phone || patient.phone;
        name = name || patient.name;
      }
      const digits = phone.replace(/\D/g, "");
      if (digits.length < 10 || digits.length > 15) {
        return res.status(400).json({ error: "Informe o telefone com DDD.", code: "INVALID_PHONE" });
      }
      const normalized = digits.length <= 11 ? `55${digits}` : digits;
      const contact = wa.upsertContact(req.clinic.id, { phone: normalized, name });
      if (patientId) db.prepare("UPDATE wa_contacts SET patient_id = ? WHERE id = ?").run(patientId, contact.id);
      res.status(201).json({ conversation: formatContact(fullContact(contact.id)) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // Testar atendimento: a equipe escreve como se fosse o paciente e vê, sem
  // WhatsApp conectado, a IA responder sozinha, mandar para o setor certo e
  // chamar uma pessoa quando precisa. Nada sai para fora: é uma conversa de teste.
  // ---------------------------------------------------------------------------
  const TESTE_FONE = "5500000000000";
  const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const INTENCOES = [
    { chave: "humano", re: /\b(atendente|humano|pessoa|alguem|falar com (a|o|uma|um)|reclama)/, setor: null },
    { chave: "pos", re: /\b(dor|doendo|inchad|sangr|febre|remedio|receita|resultado|exame|pos[- ]?consulta|curativo|ponto)/, setor: "pos" },
    { chave: "financeiro", re: /\b(pix|pagar|pagamento|boleto|valor|preco|quanto (custa|fica|e)|parcel|cartao|nota fiscal|recibo|reembolso)/, setor: "finan" },
    { chave: "agendamento", re: /\b(marcar|agendar|agenda|horario|consulta|remarcar|desmarcar|cancelar|vaga|amanha|semana)/, setor: "agend" },
  ];
  const acharSetor = (clinicId, pedaco) =>
    pedaco ? team.listDepartments(clinicId).find((d) => semAcento(d.name).includes(pedaco)) || null : null;

  function respostaDeTeste(clinicId, intencao) {
    const clinica = db.prepare("SELECT name FROM clinics WHERE id = ?").get(clinicId)?.name || "clínica";
    const prof = db.prepare("SELECT name FROM professionals WHERE clinic_id = ? AND active = 1 ORDER BY name LIMIT 1").get(clinicId)?.name || "nossa equipe";
    if (intencao === "humano") return "Claro! Já chamei uma pessoa da equipe. Ela te responde aqui mesmo em instantes.";
    if (intencao === "pos")
      return "Sinto muito que esteja assim. Já avisei a equipe do pós-consulta e alguém vai te responder agora. Se a dor for muito forte, tiver falta de ar ou sangramento, vá ao pronto-socorro ou ligue 192.";
    if (intencao === "financeiro")
      return "Posso te ajudar com isso! Te passo o valor certinho e, se quiser, já mando o Pix copia e cola por aqui. É para consulta ou para um pacote de sessões?";
    if (intencao === "agendamento")
      return `Claro! Tenho horário amanhã às 9h e às 14h30 com ${prof}. Qual fica melhor para você?`;
    return `Oi! Aqui é da ${clinica}. Posso marcar sua consulta, te passar valores e formas de pagamento ou tirar dúvidas do seu atendimento. Me conta o que você precisa.`;
  }

  router.post("/simulador", async (req, res) => {
    try {
      const clinicId = req.clinic.id;
      const texto = String(req.body?.text || "").trim().slice(0, 1000);
      let contact = wa.upsertContact(clinicId, { phone: TESTE_FONE, name: "Paciente de teste" });
      if (req.body?.reset) {
        db.prepare("DELETE FROM wa_messages WHERE contact_id = ? AND clinic_id = ?").run(contact.id, clinicId);
        db.prepare(
          "UPDATE wa_contacts SET department_id = NULL, assigned_user_id = NULL, assigned_agent_id = NULL, needs_human = 0, ai_error = NULL, ai_paused_until = NULL, conv_status = 'open', resolved_at = NULL, unread_count = 0, last_preview = '' WHERE id = ?",
        ).run(contact.id);
        if (!texto) return res.json({ conversation: formatContact(fullContact(contact.id)), passos: [] });
      }
      if (!texto) return res.status(400).json({ error: "Escreva a mensagem do paciente.", code: "EMPTY" });
      const passos = [];
      wa.insertMessage(clinicId, contact.id, { direction: "in", body: texto, meta: { simulado: true }, status: "received" });
      passos.push({ tipo: "entrou", texto: "Mensagem do paciente chegou" });

      const t = semAcento(texto);
      const achou = INTENCOES.find((i) => i.re.test(t));
      const intencao = achou?.chave || "geral";
      contact = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contact.id);

      // 1) A IA lê e decide o setor.
      let setor = achou?.setor ? acharSetor(clinicId, achou.setor) : null;
      if (!setor && !contact.department_id) setor = acharSetor(clinicId, "recep");
      if (setor && setor.id !== contact.department_id) {
        team.assign(clinicId, contact.id, { departmentId: setor.id, by: { id: null, name: "IA" } });
        passos.push({ tipo: "setor", texto: `IA mandou para o setor ${setor.name}` });
      }

      // 2) A IA responde sozinha (com a IA da clínica, se estiver ligada; senão, a resposta de exemplo).
      const cfg = ai.getPublicProviderConfig(clinicId);
      let resposta = "";
      let fonte = "exemplo";
      if (cfg?.configured) {
        const d = await ai.draftReply(clinicId, contact.id);
        if (d.ok) {
          resposta = d.text;
          fonte = "ia";
        }
      }
      if (!resposta) resposta = respostaDeTeste(clinicId, intencao);
      wa.insertMessage(clinicId, contact.id, { direction: "out", author: "IA", body: resposta, meta: { ai: true, simulado: true }, status: "sent" });
      passos.push({ tipo: "ia", texto: fonte === "ia" ? "IA da clínica respondeu sozinha" : "IA respondeu sozinha (resposta de exemplo: a IA da clínica não está ligada)" });

      // 3) Assunto de saúde ou pedido de pessoa: passa para a equipe e a IA sai de cena.
      if (intencao === "humano" || intencao === "pos") {
        db.prepare("UPDATE wa_contacts SET needs_human = 1, assigned_agent_id = NULL WHERE id = ?").run(contact.id);
        const dep = db.prepare("SELECT d.name FROM wa_contacts c LEFT JOIN wa_departments d ON d.id = c.department_id WHERE c.id = ?").get(contact.id)?.name;
        team.event(clinicId, contact.id, `IA passou para a equipe${dep ? ` do setor ${dep}` : ""}`, { kind: "assign" });
        passos.push({ tipo: "equipe", texto: `Passou para uma pessoa${dep ? ` do setor ${dep}` : ""}. A IA para de responder até a equipe devolver.` });
      }
      return res.json({ conversation: formatContact(fullContact(contact.id)), passos });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/conversations/:id/messages", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    const rows = db
      .prepare(`
        SELECT * FROM (
          SELECT * FROM wa_messages WHERE contact_id = ? AND clinic_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 500
        ) ORDER BY created_at ASC
      `)
      .all(contact.id, req.clinic.id);
    if (contact.unread_count > 0) db.prepare("UPDATE wa_contacts SET unread_count = 0 WHERE id = ?").run(contact.id);
    team.touchViewer(contact.id, req.user);
    res.json({
      messages: rows.map(formatMessage),
      conversation: formatContact(fullContact(contact.id)),
      viewers: team.otherViewers(contact.id, req.user.id),
    });
  });

  router.post("/conversations/:id/messages", async (req, res) => {
    if (!getContact(req)) return notFound(res);
    try {
      const text = String(req.body?.text || "").trim();
      const msg = await wa.sendText(req.clinic.id, req.params.id, text ? team.sign(req.clinic.id, req.user, text) : "", {
        author: req.user.name,
        userId: req.user.id,
      });
      res.status(201).json({ message: formatMessage(msg) });
    } catch (err) {
      sendError(res, err, "Não foi possível enviar.");
    }
  });

  router.post("/conversations/:id/assign", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    try {
      const body = req.body || {};
      const opts = { by: req.user };
      if ("userId" in body) opts.userId = body.userId ? String(body.userId) : null;
      if ("departmentId" in body) opts.departmentId = body.departmentId ? String(body.departmentId) : null;
      if (body.agentId) opts.agentId = String(body.agentId);
      team.assign(req.clinic.id, contact.id, opts);
      // Uma pessoa assumiu: a IA sai de cena nesta conversa.
      if (opts.userId) team.pauseAi(req.clinic.id, contact.id);
      if (body.note) team.addNote(req.clinic.id, contact.id, req.user, String(body.note));
      audit(db, req, "conversation.assigned", { meta: { contactId: contact.id, userId: opts.userId, departmentId: opts.departmentId, agentId: opts.agentId } });
      // Mandou para um setor que nao e o seu: a conversa sai da sua lista.
      res.json({ conversation: formatContact(fullContact(contact.id)), visible: Boolean(getContact(req, contact.id)) });
    } catch (err) {
      sendError(res, err, "Não foi possível transferir.");
    }
  });

  router.post("/conversations/:id/resolve", async (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    try {
      await team.resolve(req.clinic.id, contact.id, { by: req.user, sendClosing: Boolean(req.body?.sendClosing) });
      res.json({ conversation: formatContact(fullContact(contact.id)) });
    } catch (err) {
      sendError(res, err, "Não foi possível finalizar.");
    }
  });

  router.post("/conversations/:id/reopen", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    team.reopen(req.clinic.id, contact.id, { by: req.user });
    res.json({ conversation: formatContact(fullContact(contact.id)) });
  });

  router.post("/conversations/:id/notes", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    try {
      const note = team.addNote(req.clinic.id, contact.id, req.user, req.body?.text);
      res.status(201).json({ message: formatMessage(note) });
    } catch (err) {
      sendError(res, err, "Não foi possível salvar a nota.");
    }
  });

  router.post("/conversations/:id/ai-draft", async (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    ai.rememberPublicBaseUrl(req.clinic.id, baseOrigin(req));
    const out = await ai.draftReply(req.clinic.id, contact.id);
    if (!out.ok) {
      return res.status(out.noKey ? 400 : 502).json({
        error: out.noKey ? "Configure a IA em Conexões → Inteligência artificial." : out.error,
        code: out.noKey ? "AI_NOT_CONFIGURED" : "AI_ERROR",
      });
    }
    res.json({ text: out.text, handoff: out.handoff });
  });

  router.post("/conversations/:id/ai", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    if (req.body?.paused) {
      ai.pause(req.clinic.id, contact.id, 24 * 365);
    } else {
      ai.resume(req.clinic.id, contact.id);
    }
    audit(db, req, req.body?.paused ? "ai.paused" : "ai.resumed");
    res.json({ conversation: formatContact(fullContact(contact.id)) });
  });

  router.post("/conversations/:id/link-patient", (req, res) => {
    const contact = getContact(req);
    if (!contact) return notFound(res);
    const patientId = req.body?.patientId ? String(req.body.patientId) : null;
    if (patientId && !db.prepare("SELECT 1 FROM patients WHERE id = ? AND clinic_id = ?").get(patientId, req.clinic.id)) {
      return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    }
    db.prepare("UPDATE wa_contacts SET patient_id = ? WHERE id = ?").run(patientId, contact.id);
    res.json({ ok: true, patientId });
  });

  // Radar de Recuperação: manda a mensagem pela conversa da Attria (fica registrada) e anota o contato.
  router.post("/recovery-send", async (req, res) => {
    if (!seesAll(req) || req.verComo) {
      return res.status(403).json({ error: "Só a gestão usa o Radar de Recuperação.", code: "FORBIDDEN" });
    }
    const body = req.body || {};
    const text = String(body.text || "").trim();
    if (!text) return res.status(400).json({ error: "Escreva a mensagem.", code: "EMPTY" });
    if (!["anti_noshow", "stalled_proposal", "overdue_return"].includes(String(body.queueType || ""))) {
      return res.status(400).json({ error: "Fila do Radar inválida.", code: "INVALID_QUEUE_TYPE" });
    }
    const patient = db
      .prepare("SELECT id, name, phone FROM patients WHERE id = ? AND clinic_id = ?")
      .get(String(body.patientId || ""), req.clinic.id);
    if (!patient) return res.status(404).json({ error: "Paciente não encontrado.", code: "NOT_FOUND" });
    const digits = String(patient.phone || "").replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      return res.status(400).json({ error: "Esse paciente está sem telefone válido na ficha.", code: "INVALID_PHONE" });
    }
    try {
      const contact = wa.upsertContact(req.clinic.id, { phone: digits.length <= 11 ? `55${digits}` : digits, name: patient.name });
      if (!contact.patient_id) db.prepare("UPDATE wa_contacts SET patient_id = ? WHERE id = ?").run(patient.id, contact.id);
      const msg = await wa.sendText(req.clinic.id, contact.id, team.sign(req.clinic.id, req.user, text), {
        author: req.user.name,
        userId: req.user.id,
        meta: { recovery: String(body.queueType || "") },
      });
      const sent = msg.status !== "failed";
      // So conta como "contatado" se a mensagem saiu; se falhou, fica na conversa para tentar de novo.
      const action = sent
        ? recordRecoveryAction(db, req.clinic, {
            patientId: patient.id,
            queueType: body.queueType,
            appointmentId: body.appointmentId,
            proposalId: body.proposalId,
            potentialCents: body.potentialCents,
            status: "contacted",
            channel: "whatsapp",
            scriptUsed: body.scriptTitle,
            notes: "Enviado pela conversa da Attria",
          })
        : null;
      audit(db, req, "recovery.sent", { meta: { patientId: patient.id, queueType: body.queueType, sent } });
      res.status(sent ? 201 : 502).json({
        conversationId: contact.id,
        message: formatMessage(msg),
        action,
        ...(sent ? {} : { error: msg.error || "Não foi possível enviar agora.", code: "NOT_SENT", details: { conversationId: contact.id } }),
      });
    } catch (err) {
      sendError(res, err, "Não foi possível enviar.");
    }
  });

  router.post("/conversations/:id/pix", async (req, res) => {
    if (!getContact(req)) return notFound(res);
    try {
      const clinic = req.clinic;
      if (!clinic.pix_key) {
        return res.status(400).json({ error: "Cadastre a chave Pix da clínica no Financeiro.", code: "NO_PIX_KEY" });
      }
      const amountCents = Math.round(Number(req.body?.amountCents) || 0);
      if (amountCents < 100 || amountCents > 10_000_000) {
        return res.status(400).json({ error: "Valor inválido.", code: "INVALID_AMOUNT" });
      }
      const description = String(req.body?.description || "Pagamento").trim().slice(0, 60);
      const pix = generatePixPayload({
        key: clinic.pix_key,
        keyType: clinic.pix_key_type,
        merchantName: clinic.pix_merchant_name || clinic.name,
        merchantCity: clinic.pix_merchant_city || clinic.city,
        amountCents,
        txid: makePixTxid("WA"),
        description,
      });
      const valor = (amountCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      const text = `${description}: ${valor}\n\nPix copia e cola:\n${pix.payload}`;
      const msg = await wa.sendText(clinic.id, req.params.id, text, {
        author: req.user.name,
        meta: { pix: { amountCents, txid: pix.txid, payload: pix.payload, description } },
      });
      audit(db, req, "whatsapp.pix_sent", { meta: { amountCents } });
      res.status(201).json({ message: formatMessage(msg) });
    } catch (err) {
      sendError(res, err, "Não foi possível gerar o Pix.");
    }
  });

  router.get("/media/:file", (req, res) => {
    const full = wa.mediaFilePath(req.clinic.id, req.params.file);
    if (!full) return res.status(404).json({ error: "Arquivo não encontrado.", code: "NOT_FOUND" });
    if (!seesAll(req)) {
      // Arquivo de conversa de outro setor: nao existe para quem nao ve a conversa.
      const scope = conversationScope(req);
      const ok = db
        .prepare(`
          SELECT 1 FROM wa_messages m JOIN wa_contacts c ON c.id = m.contact_id
          WHERE m.clinic_id = ? AND json_extract(m.meta_json, '$.media.file') = ? AND ${scope.sql} LIMIT 1
        `)
        .get(req.clinic.id, String(req.params.file), ...scope.params);
      if (!ok) return res.status(404).json({ error: "Arquivo não encontrado.", code: "NOT_FOUND" });
    }
    const inline = /\.(ogg|mp3|m4a|jpg|png|webp)$/.test(full);
    res.setHeader("Content-Disposition", inline ? "inline" : "attachment");
    res.setHeader("Cache-Control", "private, no-store");
    res.sendFile(full);
  });

  return router;
}

/** /api/public/whatsapp/:clinicId/webhook — entrada da API oficial e dos gateways. */
export function createWhatsAppWebhookRouter(db, wa) {
  const router = express.Router();

  router.get("/:clinicId/webhook", (req, res) => {
    const challenge = wa.verifyMetaChallenge(req.params.clinicId, req.query || {});
    if (challenge == null) return res.status(403).json({ error: "Verify token inválido." });
    return res.status(200).type("text/plain").send(challenge);
  });

  router.post("/:clinicId/webhook", (req, res) => {
    const clinicId = String(req.params.clinicId || "");
    const { ok } = wa.checkWebhookAuth(clinicId, req);
    if (!ok) {
      return res.status(401).json({ error: "Webhook sem token válido. Use a URL mostrada em Conexões." });
    }
    try {
      const received = wa.ingestWebhook(clinicId, req.body || {});
      return res.json({ ok: true, received });
    } catch (err) {
      return res.status(500).json({ error: "Erro ao processar webhook." });
    }
  });

  return router;
}
