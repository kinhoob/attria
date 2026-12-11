import React, { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Save, Trash2, UserPlus, Users } from "lucide-react";
import { api, ApiError, type WaTeam, type WaTeamSettings } from "../lib/api";
import { SectorManager } from "./SectorManager";
import { AgentManager } from "./AgentManager";
import { SPACES, type Access } from "../lib/spaces";
import "../styles/setores.css";

const ROLE_LABEL: Record<string, string> = { owner: "Dono", admin: "Gestão", atendente: "Recepção" };

/** Equipe do multiatendimento: pessoas, setores e regras de distribuicao. */
export const TeamPanel: React.FC<{ clinicId?: string; onNotice: (tone: "ok" | "err", text: string) => void }> = ({
  clinicId,
  onNotice,
}) => {
  const [team, setTeam] = useState<WaTeam | null>(null);
  const [settings, setSettings] = useState<WaTeamSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [newMember, setNewMember] = useState({ name: "", email: "", password: "", role: "atendente" as "atendente" | "admin" });

  const load = useCallback(async () => {
    try {
      const t = await api.whatsapp.getTeam();
      setTeam(t);
      setSettings(t.settings);
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível carregar a equipe.");
    }
  }, [onNotice]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  async function act(fn: () => Promise<WaTeam | WaTeamSettings>, ok: string) {
    setBusy(true);
    try {
      const out = await fn();
      if ("members" in out) {
        setTeam(out);
        setSettings(out.settings);
      } else {
        setSettings(out);
        setTeam((t) => (t ? { ...t, settings: out } : t));
      }
      onNotice("ok", ok);
      return true;
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não deu certo.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!team || !settings) {
    return (
      <div className="panel">
        <p className="wa-wait">
          <Loader2 size={16} className="wa-spin" /> Carregando…
        </p>
      </div>
    );
  }

  const can = team.canManage;

  return (
    <>
      <div className="panel wa-config">
        <div className="wa-ai-head">
          <div>
            <p className="panel-title">
              <Users size={17} /> Pessoas que atendem
            </p>
            <p className="panel-sub">Todo mundo aqui usa o mesmo WhatsApp da clínica, cada um com seu login.</p>
          </div>
        </div>

        <ul className="tm-list">
          {team.members.map((m) => (
            <li key={m.id} className="tm-row">
              <span className="wa-mini-avatar tm-avatar" aria-hidden="true">
                {m.name
                  .split(/\s+/)
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join("")
                  .toUpperCase()}
              </span>
              <span className="tm-who">
                <strong>
                  {m.name}
                  {m.id === team.me.id ? " (você)" : ""}
                </strong>
                <span>
                  {m.email} ·{" "}
                  {m.role === "owner"
                    ? "Dono"
                    : m.accesses?.length
                      ? m.accesses.map((x) => SPACES[x as Access]?.label || x).join(", ")
                      : ROLE_LABEL[m.role] || m.role}
                </span>
              </span>
              <span className={`tm-status ${m.available ? "on" : ""}`}>
                <span className="wa-conn-dot" aria-hidden="true" /> {m.available ? "Disponível" : "Ausente"}
              </span>
              <span className="tm-count" title="Conversas abertas com esta pessoa">
                {m.openCount} {m.openCount === 1 ? "aberta" : "abertas"}
              </span>
              {can && m.role !== "owner" && m.id !== team.me.id && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  aria-label={`Remover ${m.name}`}
                  onClick={() => {
                    if (window.confirm(`Remover ${m.name} da equipe? As conversas dela voltam para a fila.`)) {
                      void act(() => api.whatsapp.removeTeamMember(m.id), "Removido da equipe.");
                    }
                  }}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>

        {can && (
          <form
            className="tm-add"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await act(() => api.whatsapp.addTeamMember(newMember), "Pessoa adicionada. Passe o e-mail e a senha inicial para ela.");
              if (ok) setNewMember({ name: "", email: "", password: "", role: "atendente" });
            }}
          >
            <p className="field-label">
              <UserPlus size={14} /> Adicionar pessoa
            </p>
            <div className="tm-add-grid">
              <input className="input" placeholder="Nome" value={newMember.name} onChange={(e) => setNewMember({ ...newMember, name: e.target.value })} aria-label="Nome" />
              <input
                className="input"
                type="email"
                placeholder="E-mail de login"
                autoComplete="off"
                value={newMember.email}
                onChange={(e) => setNewMember({ ...newMember, email: e.target.value })}
                aria-label="E-mail"
              />
              <input
                className="input"
                type="password"
                placeholder="Senha inicial (10+ caracteres)"
                autoComplete="new-password"
                value={newMember.password}
                onChange={(e) => setNewMember({ ...newMember, password: e.target.value })}
                aria-label="Senha inicial"
              />
              <select
                className="input"
                value={newMember.role}
                onChange={(e) => setNewMember({ ...newMember, role: e.target.value as "atendente" | "admin" })}
                aria-label="Papel"
              >
                <option value="atendente">Recepção</option>
                <option value="admin">Gestão</option>
              </select>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Plus size={16} /> Adicionar
              </button>
            </div>
            <span className="field-hint">Se o e-mail já tem login na Attria, a pessoa só ganha acesso a esta clínica.</span>
          </form>
        )}
      </div>

      <div className="panel wa-config">
        <div>
          <p className="panel-title">Setores</p>
          <p className="panel-sub">Ex.: Recepção, Financeiro, Pós-consulta. O setor define quem vê cada conversa. Também dá para mexer pela tela Conversas.</p>
        </div>
        <SectorManager team={team} onTeam={(t) => { setTeam(t); setSettings(t.settings); }} onNotice={onNotice} />
      </div>

      <div className="panel wa-config">
        <div>
          <p className="panel-title">Agentes de IA</p>
          <p className="panel-sub">Atendentes virtuais por setor. Também dá para mexer pela tela Conversas.</p>
        </div>
        <AgentManager team={team} onTeam={(t) => { setTeam(t); setSettings(t.settings); }} onNotice={onNotice} />
      </div>

      <div className="panel wa-config">
        <div>
          <p className="panel-title">Regras do atendimento</p>
          {!can && <p className="panel-sub">Só o dono ou um administrador muda estas regras.</p>}
        </div>
        <fieldset className="tm-fieldset" disabled={!can || busy}>
          <label className="wa-check">
            <input
              type="checkbox"
              checked={settings.autoAssign === "balanced"}
              onChange={(e) => setSettings({ ...settings, autoAssign: e.target.checked ? "balanced" : "off" })}
            />
            Distribuir conversas novas automaticamente
          </label>
          <span className="field-hint tm-indent">
            Vai para quem está disponível e com menos conversas abertas. Desligado, tudo cai na Fila e alguém assume.
          </span>
          <label className="wa-check">
            <input type="checkbox" checked={settings.signature} onChange={(e) => setSettings({ ...settings, signature: e.target.checked })} />
            Assinar mensagens com o nome de quem responde
          </label>
          <span className="field-hint tm-indent">O paciente vê “*Ana:*” antes da mensagem.</span>
          <label className="wa-check">
            <input
              type="checkbox"
              checked={settings.reopenKeepsAttendant}
              onChange={(e) => setSettings({ ...settings, reopenKeepsAttendant: e.target.checked })}
            />
            Paciente voltou a escrever: a conversa volta para quem atendia
          </label>
          <span className="field-hint tm-indent">Desligado, conversa reaberta vai para a Fila.</span>
          <div className="field">
            <label className="field-label" htmlFor="tm-closing">Mensagem de despedida (opcional)</label>
            <textarea
              id="tm-closing"
              className="input"
              rows={2}
              maxLength={1000}
              value={settings.closingMessage}
              onChange={(e) => setSettings({ ...settings, closingMessage: e.target.value })}
            />
            <span className="field-hint">Ao finalizar, você escolhe se envia ou não.</span>
          </div>
          <div className="wa-config-actions">
            <button type="button" className="btn btn-primary" onClick={() => void act(() => api.whatsapp.saveTeamSettings(settings), "Regras salvas.")}>
              <Save size={16} /> Salvar regras
            </button>
          </div>
        </fieldset>
      </div>
    </>
  );
};
