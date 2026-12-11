import { parseAccesses } from "./auth.mjs";
/**
 * Multiatendimento das Conversas: varios atendentes no mesmo WhatsApp da clinica.
 *
 * - Fila (conversa aberta sem dono), "Assumir", transferir para pessoa ou setor, finalizar e reabrir.
 * - Setores (Recepcao, Financeiro...) com seus atendentes.
 * - Distribuicao automatica opcional: entrega para quem esta disponivel e com menos conversas abertas.
 * - Nota interna (a equipe ve, o paciente nao) e eventos na linha do tempo (quem assumiu, transferiu...).
 * - Quem mais esta com a conversa aberta agora, para dois atendentes nao responderem ao mesmo tempo.
 *
 * Notas e eventos ficam em wa_messages com direction 'note' / 'event' e nunca vao para o paciente
 * nem para a IA (o historico da IA so le 'in' e 'out').
 */
import crypto from "node:crypto";
import { hashPassword } from "./db.mjs";
import { addClinicMember } from "./auth.mjs";

export const TEAM_DEFAULTS = {
  autoAssign: "off", // off | balanced
  signature: false, // "*Ana:*" antes da mensagem do atendente
  reopenKeepsAttendant: true, // paciente voltou a escrever: volta para quem atendia (senao, fila)
  closingMessage: "Atendimento finalizado. Se precisar de algo, é só chamar por aqui. 💙",
};

export const MANAGER_ROLES = new Set(["owner", "admin"]);
export const MEMBER_ROLES = new Set(["owner", "admin", "atendente"]);

/** Cores dos setores (tons pasteis do design system). */
export const DEPARTMENT_COLORS = ["menta", "azul", "coral", "sol", "mineral"];

const newId = (p) => `${p}_${crypto.randomBytes(8).toString("hex")}`;
const nowIso = () => new Date().toISOString();
const normalizeEmail = (e) => String(e || "").trim().toLowerCase().slice(0, 200);
const firstName = (n) => String(n || "").trim().split(/\s+/)[0] || "";

/**
 * Quem ve qual conversa (setores com acesso, no espirito do multiatendimento):
 * - gestao ve todas;
 * - os outros veem as que estao com eles, as dos seus setores, as sem setor (triagem)
 *   e as de setor sem ninguem fixo (o setor diz "qualquer pessoa disponivel").
 * Devolve um trecho de SQL sobre o alias da tabela wa_contacts.
 */
export function conversationScope(req, alias = "c") {
  if (req.clinicAccesses?.has("gestao")) return { sql: "1 = 1", params: [] };
  const a = alias;
  const activeMember = `
    JOIN clinic_members cm ON cm.user_id = dm.user_id AND cm.clinic_id = ${a}.clinic_id
    JOIN users u ON u.id = dm.user_id AND COALESCE(u.active, 1) = 1`;
  return {
    sql: `(${a}.assigned_user_id = ? OR ${a}.department_id IS NULL
      OR NOT EXISTS (SELECT 1 FROM wa_department_members dm ${activeMember} WHERE dm.department_id = ${a}.department_id)
      OR EXISTS (SELECT 1 FROM wa_department_members dm WHERE dm.department_id = ${a}.department_id AND dm.user_id = ?))`,
    params: [req.user.id, req.user.id],
  };
}

export function createAtendimentoService(db, wa, { ai = null } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_departments (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wa_department_members (
      department_id TEXT NOT NULL REFERENCES wa_departments(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (department_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS wa_agent_status (
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      available INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (clinic_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS wa_team_settings (
      clinic_id TEXT PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
      settings_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wa_contacts_assigned ON wa_contacts (clinic_id, conv_status, assigned_user_id);
  `);

  /** contactId -> Map(userId -> { name, at }) : quem esta com a conversa aberta. */
  const viewers = new Map();

  // ---------------------------------------------------------------------------
  // Equipe e configuracao
  // ---------------------------------------------------------------------------

  function getSettings(clinicId) {
    const row = db.prepare("SELECT settings_json FROM wa_team_settings WHERE clinic_id = ?").get(clinicId);
    let cur = {};
    try {
      cur = JSON.parse(row?.settings_json || "{}");
    } catch {}
    return { ...TEAM_DEFAULTS, ...cur };
  }

  function saveSettings(clinicId, input = {}) {
    const base = getSettings(clinicId);
    const next = {
      autoAssign: input.autoAssign === "balanced" ? "balanced" : input.autoAssign === "off" ? "off" : base.autoAssign,
      signature: typeof input.signature === "boolean" ? input.signature : base.signature,
      reopenKeepsAttendant:
        typeof input.reopenKeepsAttendant === "boolean" ? input.reopenKeepsAttendant : base.reopenKeepsAttendant,
      closingMessage: String(input.closingMessage ?? base.closingMessage).slice(0, 1000),
    };
    db.prepare(`
      INSERT INTO wa_team_settings (clinic_id, settings_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(clinic_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
    `).run(clinicId, JSON.stringify(next), nowIso());
    return next;
  }

  function memberRole(clinicId, userId) {
    return db.prepare("SELECT role FROM clinic_members WHERE clinic_id = ? AND user_id = ?").get(clinicId, userId)?.role || null;
  }

  function isAvailable(clinicId, userId) {
    const row = db.prepare("SELECT available FROM wa_agent_status WHERE clinic_id = ? AND user_id = ?").get(clinicId, userId);
    return row ? Boolean(row.available) : true;
  }

  function setAvailable(clinicId, userId, available) {
    db.prepare(`
      INSERT INTO wa_agent_status (clinic_id, user_id, available, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(clinic_id, user_id) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at
    `).run(clinicId, userId, available ? 1 : 0, nowIso());
  }

  function listDepartments(clinicId) {
    const deps = db
      .prepare("SELECT * FROM wa_departments WHERE clinic_id = ? ORDER BY sort_order, name")
      .all(clinicId);
    const members = db
      .prepare(`
        SELECT dm.department_id, dm.user_id FROM wa_department_members dm
        JOIN wa_departments d ON d.id = dm.department_id WHERE d.clinic_id = ?
      `)
      .all(clinicId);
    return deps.map((d) => ({
      id: d.id,
      name: d.name,
      color: d.color,
      memberIds: members.filter((m) => m.department_id === d.id).map((m) => m.user_id),
    }));
  }

  function listMembers(clinicId) {
    const rows = db
      .prepare(`
        SELECT u.id, u.name, u.email, cm.role, cm.accesses, cm.professional_id,
          (SELECT COUNT(*) FROM wa_contacts c WHERE c.clinic_id = cm.clinic_id AND c.assigned_user_id = u.id AND c.conv_status = 'open') AS open_count
        FROM clinic_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.clinic_id = ? AND COALESCE(u.active, 1) = 1
        ORDER BY u.name
      `)
      .all(clinicId);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      role: r.role,
      accesses: [...parseAccesses(r.accesses, r.role, r.professional_id)],
      available: isAvailable(clinicId, r.id),
      openCount: Number(r.open_count || 0),
    }));
  }

  function getTeam(clinicId, userId) {
    const role = memberRole(clinicId, userId);
    return {
      me: { id: userId, role, available: isAvailable(clinicId, userId) },
      canManage: MANAGER_ROLES.has(role),
      members: listMembers(clinicId),
      departments: listDepartments(clinicId),
      agents: ai?.listAgents ? ai.listAgents(clinicId) : [],
      settings: getSettings(clinicId),
    };
  }

  function fail(status, message, code) {
    return Object.assign(new Error(message), { status, code });
  }

  /** Cria o login de um atendente (ou liga um usuario que ja existe) nesta clinica. */
  function addMember(clinicId, { name, email, password, role = "atendente" }) {
    const cleanEmail = normalizeEmail(email);
    const cleanName = String(name || "").trim().slice(0, 120);
    if (!MEMBER_ROLES.has(role) || role === "owner") throw fail(400, "Papel inválido.", "INVALID_ROLE");
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw fail(400, "E-mail inválido.", "INVALID_EMAIL");
    let user = db.prepare("SELECT id, name FROM users WHERE email = ?").get(cleanEmail);
    if (!user) {
      if (!cleanName) throw fail(400, "Informe o nome.", "INVALID_NAME");
      if (String(password || "").length < 10) {
        throw fail(400, "A senha inicial precisa de pelo menos 10 caracteres.", "WEAK_PASSWORD");
      }
      const id = newId("usr");
      const clinic = db.prepare("SELECT id FROM clinics WHERE id = ?").get(clinicId);
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, default_clinic_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, cleanName, cleanEmail, hashPassword(String(password)), role, clinic?.id || null, nowIso());
      user = { id, name: cleanName };
    } else if (memberRole(clinicId, user.id)) {
      throw fail(409, "Essa pessoa já faz parte da equipe.", "ALREADY_MEMBER");
    }
    addClinicMember(db, user.id, clinicId, role);
    return user;
  }

  function removeMember(clinicId, userId, byUserId) {
    const role = memberRole(clinicId, userId);
    if (!role) throw fail(404, "Pessoa não encontrada na equipe.", "NOT_FOUND");
    if (role === "owner") throw fail(400, "O dono da clínica não pode ser removido.", "OWNER");
    if (userId === byUserId) throw fail(400, "Você não pode remover a si mesmo.", "SELF");
    db.prepare("DELETE FROM clinic_members WHERE clinic_id = ? AND user_id = ?").run(clinicId, userId);
    db.prepare(`
      DELETE FROM wa_department_members WHERE user_id = ?
        AND department_id IN (SELECT id FROM wa_departments WHERE clinic_id = ?)
    `).run(userId, clinicId);
    // Conversas dela voltam para a fila.
    db.prepare("UPDATE wa_contacts SET assigned_user_id = NULL WHERE clinic_id = ? AND assigned_user_id = ?").run(clinicId, userId);
  }

  function saveDepartment(clinicId, { id, name, color, memberIds }) {
    const cleanName = String(name || "").trim().slice(0, 60);
    const validColor = DEPARTMENT_COLORS.includes(color) ? color : null;
    if (!cleanName) throw fail(400, "Dê um nome ao setor.", "INVALID_NAME");
    let depId = id;
    if (depId) {
      const cur = db.prepare("SELECT id, color FROM wa_departments WHERE id = ? AND clinic_id = ?").get(depId, clinicId);
      if (!cur) throw fail(404, "Setor não encontrado.", "NOT_FOUND");
      db.prepare("UPDATE wa_departments SET name = ?, color = ? WHERE id = ?").run(cleanName, validColor || cur.color, depId);
    } else {
      depId = newId("dep");
      const count = db.prepare("SELECT COUNT(*) AS n FROM wa_departments WHERE clinic_id = ?").get(clinicId).n;
      const color = validColor || DEPARTMENT_COLORS[count % DEPARTMENT_COLORS.length];
      const order = db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM wa_departments WHERE clinic_id = ?").get(clinicId).n;
      db.prepare("INSERT INTO wa_departments (id, clinic_id, name, color, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        depId,
        clinicId,
        cleanName,
        color,
        order,
        nowIso(),
      );
    }
    if (Array.isArray(memberIds)) {
      db.prepare("DELETE FROM wa_department_members WHERE department_id = ?").run(depId);
      const ins = db.prepare("INSERT OR IGNORE INTO wa_department_members (department_id, user_id) VALUES (?, ?)");
      for (const uid of memberIds.map(String)) if (handlesChat(clinicId, uid)) ins.run(depId, uid);
    }
    return listDepartments(clinicId).find((d) => d.id === depId);
  }

  function deleteDepartment(clinicId, depId) {
    const cur = db.prepare("SELECT id FROM wa_departments WHERE id = ? AND clinic_id = ?").get(depId, clinicId);
    if (!cur) throw fail(404, "Setor não encontrado.", "NOT_FOUND");
    db.prepare("UPDATE wa_contacts SET department_id = NULL WHERE clinic_id = ? AND department_id = ?").run(clinicId, depId);
    db.prepare("DELETE FROM wa_departments WHERE id = ?").run(depId);
  }

  // ---------------------------------------------------------------------------
  // Linha do tempo (nota interna e eventos)
  // ---------------------------------------------------------------------------

  function addTimeline(clinicId, contactId, direction, body, { author = "", meta = {} } = {}) {
    const id = newId("wam");
    db.prepare(`
      INSERT INTO wa_messages (id, clinic_id, contact_id, direction, author, body, meta_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?)
    `).run(id, clinicId, contactId, direction, author, String(body).slice(0, 4000), JSON.stringify(meta), nowIso());
    return db.prepare("SELECT * FROM wa_messages WHERE id = ?").get(id);
  }

  const event = (clinicId, contactId, text, meta = {}) => addTimeline(clinicId, contactId, "event", text, { meta });

  function addNote(clinicId, contactId, user, text) {
    const body = String(text || "").trim();
    if (!body) throw fail(400, "Escreva a nota.", "EMPTY");
    return addTimeline(clinicId, contactId, "note", body, { author: user.name, meta: { userId: user.id } });
  }

  // ---------------------------------------------------------------------------
  // Atribuicao
  // ---------------------------------------------------------------------------

  /** Quem atende WhatsApp: recepcao ou gestao (medico e enfermagem nao entram nas Conversas). */
  function handlesChat(clinicId, userId) {
    const row = db.prepare("SELECT role, accesses, professional_id FROM clinic_members WHERE clinic_id = ? AND user_id = ?").get(clinicId, userId);
    if (!row) return false;
    const a = parseAccesses(row.accesses, row.role, row.professional_id);
    return a.has("recepcao") || a.has("gestao");
  }

  function userName(userId) {
    return db.prepare("SELECT name FROM users WHERE id = ?").get(userId)?.name || "alguém";
  }

  function depName(depId) {
    return db.prepare("SELECT name FROM wa_departments WHERE id = ?").get(depId)?.name || "";
  }

  /** Disponivel e com menos conversas abertas (dentro do setor, se houver). */
  function pickAgent(clinicId, departmentId) {
    // So quem atende conversa (recepcao ou gestao); medico e enfermagem nao recebem WhatsApp.
    let candidates = listMembers(clinicId).filter((m) => m.available && (m.accesses.includes("recepcao") || m.accesses.includes("gestao")));
    if (departmentId) {
      const dep = listDepartments(clinicId).find((d) => d.id === departmentId);
      if (dep?.memberIds.length) candidates = candidates.filter((m) => dep.memberIds.includes(m.id));
    }
    candidates.sort((a, b) => a.openCount - b.openCount || a.name.localeCompare(b.name));
    return candidates[0] || null;
  }

  /**
   * Muda dono e/ou setor. `userId: null` devolve para a fila; `departmentId` move de setor.
   * `by` e quem fez (null = sistema).
   */
  function agentName(clinicId, agentId) {
    return ai?.getAgent?.(clinicId, agentId)?.name || "agente";
  }

  /** Agente de IA ativo para o setor (null = sem setor, a triagem). */
  function agentFor(clinicId, departmentId) {
    return ai?.agentForDepartment ? ai.agentForDepartment(clinicId, departmentId) : null;
  }

  /** Entrega a conversa a um agente de IA: sai da pessoa, a IA volta a responder. */
  function giveToAgent(clinicId, contactId, agent, text) {
    db.prepare(
      "UPDATE wa_contacts SET assigned_agent_id = ?, assigned_user_id = NULL, ai_paused_until = NULL, needs_human = 0, ai_error = NULL, conv_status = 'open', resolved_at = NULL WHERE id = ?",
    ).run(agent.id, contactId);
    event(clinicId, contactId, text, { kind: "assign", agentId: agent.id });
  }

  function assign(clinicId, contactId, { userId, departmentId, agentId, by = null, auto = false }) {
    const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ? AND clinic_id = ?").get(contactId, clinicId);
    if (!c) throw fail(404, "Conversa não encontrada.", "NOT_FOUND");
    // Transferir para um agente de IA (como se fosse um atendente).
    if (agentId) {
      const agent = ai?.getAgent?.(clinicId, agentId);
      if (!agent || !agent.active) throw fail(404, "Agente não encontrado ou desligado.", "NOT_FOUND");
      giveToAgent(clinicId, contactId, agent, `${by ? firstName(by.name) : "Sistema"} transferiu para o agente ${agent.name}`);
      return db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
    }
    let nextDep = c.department_id;
    if (departmentId !== undefined) {
      if (departmentId && !db.prepare("SELECT id FROM wa_departments WHERE id = ? AND clinic_id = ?").get(departmentId, clinicId)) {
        throw fail(404, "Setor não encontrado.", "NOT_FOUND");
      }
      nextDep = departmentId || null;
    }
    let nextUser = c.assigned_user_id;
    if (userId !== undefined) {
      if (userId && !memberRole(clinicId, userId)) throw fail(404, "Atendente não encontrado.", "NOT_FOUND");
      if (userId && !handlesChat(clinicId, userId)) {
        throw fail(400, "Essa pessoa não atende o WhatsApp (só Recepção ou Gestão).", "NOT_CHAT_MEMBER");
      }
      nextUser = userId || null;
    }
    // Transferiu so de setor: o agente de IA do setor atende primeiro; senao, com distribuicao automatica, alguem de la.
    let nextAgent = userId ? null : c.assigned_agent_id || null;
    if (departmentId !== undefined && userId === undefined) {
      nextUser = null;
      nextAgent = agentFor(clinicId, nextDep)?.id || null;
      if (!nextAgent && getSettings(clinicId).autoAssign === "balanced") nextUser = pickAgent(clinicId, nextDep)?.id || null;
    }
    if (userId === null && departmentId === undefined) nextAgent = null; // devolver para a fila tira o agente
    db.prepare(
      "UPDATE wa_contacts SET assigned_user_id = ?, department_id = ?, assigned_agent_id = ?, conv_status = 'open', resolved_at = NULL WHERE id = ?",
    ).run(nextUser, nextDep, nextAgent, contactId);
    if (nextAgent && nextAgent !== c.assigned_agent_id) {
      // A IA volta a responder nesta conversa com o agente novo.
      db.prepare("UPDATE wa_contacts SET ai_paused_until = NULL, needs_human = 0, ai_error = NULL WHERE id = ?").run(contactId);
    }

    const who = by ? firstName(by.name) : "";
    const parts = [];
    if (nextDep !== c.department_id) parts.push(nextDep ? `setor ${depName(nextDep)}` : "sem setor");
    if (nextAgent && nextAgent !== c.assigned_agent_id) parts.push(`agente ${agentName(clinicId, nextAgent)}`);
    else if (nextUser !== c.assigned_user_id) {
      if (!nextUser) parts.push("fila");
      else if (by && nextUser === by.id) parts.push("assumiu");
      else parts.push(userName(nextUser));
    }
    if (parts.length) {
      let text;
      if (auto) text = `Distribuída automaticamente para ${userName(nextUser)}`;
      else if (parts.length === 1 && parts[0] === "assumiu") text = `${who} assumiu o atendimento`;
      else if (!nextUser && departmentId === undefined) text = `${who || "Sistema"} devolveu para a fila`;
      else text = `${who || "Sistema"} transferiu para ${parts.filter((p) => p !== "assumiu").join(" · ") || who}`;
      event(clinicId, contactId, text, { kind: "assign", userId: nextUser, departmentId: nextDep });
    }
    return db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
  }

  async function resolve(clinicId, contactId, { by, sendClosing = false }) {
    const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ? AND clinic_id = ?").get(contactId, clinicId);
    if (!c) throw fail(404, "Conversa não encontrada.", "NOT_FOUND");
    const msg = getSettings(clinicId).closingMessage.trim();
    if (sendClosing && msg) {
      // Mensagem de encerramento nao conta como "atendente respondeu" para a atribuicao.
      await wa.sendText(clinicId, contactId, msg, { author: by.name, meta: { closing: true }, userId: null, silentHuman: true });
    }
    db.prepare("UPDATE wa_contacts SET conv_status = 'resolved', resolved_at = ?, unread_count = 0, needs_human = 0, ai_error = NULL WHERE id = ?").run(
      nowIso(),
      contactId,
    );
    event(clinicId, contactId, `${firstName(by.name)} finalizou o atendimento`, { kind: "resolve" });
    return db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
  }

  function reopen(clinicId, contactId, { by = null, reason = "" } = {}) {
    const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ? AND clinic_id = ?").get(contactId, clinicId);
    if (!c) throw fail(404, "Conversa não encontrada.", "NOT_FOUND");
    if (c.conv_status !== "resolved") return c;
    const keep = getSettings(clinicId).reopenKeepsAttendant;
    db.prepare("UPDATE wa_contacts SET conv_status = 'open', resolved_at = NULL, assigned_user_id = ? WHERE id = ?").run(
      keep ? c.assigned_user_id : null,
      contactId,
    );
    event(clinicId, contactId, by ? `${firstName(by.name)} reabriu a conversa` : reason || "Conversa reaberta", { kind: "reopen" });
    return db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
  }

  // ---------------------------------------------------------------------------
  // Ganchos do WhatsApp
  // ---------------------------------------------------------------------------

  function onInbound({ clinicId, contactId }) {
    const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
    if (!c) return;
    if (c.conv_status === "resolved") reopen(clinicId, contactId, { reason: "Paciente voltou a escrever: conversa reaberta" });
    const cur = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
    // Agente de IA do setor (ou da triagem) atende primeiro, se a conversa nao esta com ninguem
    // e se a equipe nao pediu para a IA ficar de fora (needs_human: o agente ja passou para a equipe).
    if (!cur.assigned_user_id && !cur.assigned_agent_id && !cur.needs_human && ai?.getSettings?.(clinicId).autoReply) {
      const agent = agentFor(clinicId, cur.department_id);
      if (agent) return giveToAgent(clinicId, contactId, agent, `Atendida pelo agente ${agent.name}`);
    }
    if (!cur.assigned_user_id && !cur.assigned_agent_id && getSettings(clinicId).autoAssign === "balanced") {
      const agent = pickAgent(clinicId, cur.department_id);
      if (agent) assign(clinicId, contactId, { userId: agent.id, auto: true });
    }
  }

  /** Atendente respondeu pela Attria: se estava na fila, a conversa fica com ele. */
  function onHumanReply({ clinicId, contactId, userId }) {
    const c = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
    if (!c) return;
    if (c.conv_status === "resolved") {
      db.prepare("UPDATE wa_contacts SET conv_status = 'open', resolved_at = NULL WHERE id = ?").run(contactId);
    }
    if (userId && !c.assigned_user_id && memberRole(clinicId, userId)) {
      db.prepare("UPDATE wa_contacts SET assigned_user_id = ?, assigned_agent_id = NULL WHERE id = ?").run(userId, contactId);
      event(clinicId, contactId, `${firstName(userName(userId))} assumiu ao responder`, { kind: "assign", userId });
    } else if (c.assigned_agent_id) {
      // Uma pessoa respondeu (ate pelo celular): o agente sai de cena.
      db.prepare("UPDATE wa_contacts SET assigned_agent_id = NULL WHERE id = ?").run(contactId);
    }
  }

  // Ponte com a IA: o agente passa para a equipe ou manda para outro setor.
  ai?.setTeamBridge?.({
    handoff(clinicId, contactId, agent) {
      db.prepare("UPDATE wa_contacts SET assigned_agent_id = NULL WHERE id = ? AND clinic_id = ?").run(contactId, clinicId);
      const cur = db.prepare("SELECT * FROM wa_contacts WHERE id = ?").get(contactId);
      const person = getSettings(clinicId).autoAssign === "balanced" ? pickAgent(clinicId, cur?.department_id || null) : null;
      if (person) db.prepare("UPDATE wa_contacts SET assigned_user_id = ? WHERE id = ?").run(person.id, contactId);
      event(clinicId, contactId, `${agent.name} passou para a equipe${person ? `: ${userName(person.id)}` : " (fila)"}`, {
        kind: "assign",
        userId: person?.id || null,
      });
    },
    route(clinicId, contactId, agent, depName) {
      const wanted = String(depName || "").trim().toLowerCase();
      const dep = listDepartments(clinicId).find((d) => d.name.trim().toLowerCase() === wanted);
      if (!dep) return false;
      const c = db.prepare("SELECT department_id FROM wa_contacts WHERE id = ?").get(contactId);
      if (c?.department_id === dep.id) return false;
      assign(clinicId, contactId, { departmentId: dep.id, by: { id: null, name: agent.name } });
      return true;
    },
  });

  wa.setHooks({ onInbound, onHumanReply });

  // ---------------------------------------------------------------------------
  // Quem esta com a conversa aberta
  // ---------------------------------------------------------------------------

  function touchViewer(contactId, user) {
    let m = viewers.get(contactId);
    if (!m) viewers.set(contactId, (m = new Map()));
    m.set(user.id, { name: user.name, at: Date.now() });
  }

  function otherViewers(contactId, userId) {
    const m = viewers.get(contactId);
    if (!m) return [];
    const out = [];
    for (const [uid, v] of m) {
      if (Date.now() - v.at > 15_000) m.delete(uid);
      else if (uid !== userId) out.push({ id: uid, name: v.name });
    }
    return out;
  }

  /** Assinatura "*Ana:*" na mensagem do atendente, se a clinica ligou. */
  function sign(clinicId, user, text) {
    if (!getSettings(clinicId).signature) return text;
    const n = firstName(user?.name);
    return n ? `*${n}:*\n${text}` : text;
  }

  return {
    getSettings,
    saveSettings,
    getTeam,
    setAvailable,
    addMember,
    removeMember,
    saveDepartment,
    deleteDepartment,
    addNote,
    assign,
    resolve,
    reopen,
    touchViewer,
    otherViewers,
    sign,
    memberRole,
    event,
    listDepartments,
    pauseAi: (clinicId, contactId) => ai?.pause(clinicId, contactId),
  };
}
