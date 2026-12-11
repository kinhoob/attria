import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Eye, IdCard, KeyRound, Loader2, Save, Shield, ShieldCheck, Trash2, UserPlus, X } from "lucide-react";
import { api, ApiError, type DadosProfissionalInput, type MemberAccess, type ProfissionalDados } from "../lib/api";
import { SPACES, type Access } from "../lib/spaces";
import { startVerComo } from "../lib/ver-como";
import { DadosProfissional, dadosDe, faltasBpa } from "./DadosProfissional";
import "../styles/dados-profissional.css";

const ORDER: Access[] = ["recepcao", "enfermagem", "profissional", "gestao"];
const VER_COMO: Array<"recepcao" | "enfermagem" | "profissional"> = ["recepcao", "enfermagem", "profissional"];

/** Senha inicial forte para o funcionário trocar depois. */
function gerarSenha() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (n) => abc[n % abc.length]).join("");
}

/** Avisa o App para reler a clínica (prontuário passa a abrir a ficha do CBO novo sem F5). */
const avisarContexto = () => window.dispatchEvent(new Event("pulso:contexto"));

type Prof = ProfissionalDados & { linkedUserId?: string | null };
type Acao = { id: string; tipo: "senha" | "apagar" | "dados" } | null;

/**
 * Funcionários da clínica: cadastrar, escolher as equipes, trocar a senha, apagar e ver o sistema como cada equipe.
 * Quem garante as regras é o servidor: aqui só se escolhe.
 */
export const AcessosPanel: React.FC<{
  clinicId?: string;
  meId?: string;
  isOwner?: boolean;
  onNotice: (tone: "ok" | "err", text: string) => void;
}> = ({ clinicId, meId, isOwner = false, onNotice }) => {
  const [members, setMembers] = useState<MemberAccess[] | null>(null);
  const [profs, setProfs] = useState<Prof[]>([]);
  const [draft, setDraft] = useState<Record<string, { accesses: Access[]; professionalId: string }>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [novo, setNovo] = useState(false);
  const [acao, setAcao] = useState<Acao>(null);
  const [senha, setSenha] = useState("");
  const [verProf, setVerProf] = useState("");
  const [professionalScope, setProfessionalScope] = useState<"clinic" | "own">("clinic");
  const [savingScope, setSavingScope] = useState(false);
  const [clinicalIdleTimeoutMin, setClinicalIdleTimeoutMin] = useState<number>(15);
  const [require2faClinical, setRequire2faClinical] = useState<boolean>(false);
  const [savingSecPolicy, setSavingSecPolicy] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditFilter, setAuditFilter] = useState<"all" | "break_glass" | "reads" | "writes" | "consents">("all");
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditVerifyLoading, setAuditVerifyLoading] = useState(false);
  const [auditIntegrity, setAuditIntegrity] = useState<{
    valid: boolean;
    totalEntries: number;
    clinicEntries: number;
    headSeq: number;
    headHash: string;
    immutableTriggersActive: boolean;
    brokenAt: { seq: number | null; id: string; expectedSeq: number; reason: string } | null;
    verifiedAt: string;
  } | null>(null);
  const [auditData, setAuditData] = useState<{
    items: Array<{
      id: string;
      seq?: number | null;
      entryHash?: string;
      userName: string | null;
      userEmail: string | null;
      action: string;
      method: string;
      path: string;
      status: number;
      meta: Record<string, unknown>;
      createdAt: string;
    }>;
    total: number;
    activeBreakGlass: Array<{
      id: string;
      userName: string | null;
      patientName: string | null;
      patientId: string;
      reason: string;
      createdAt: string;
      expiresAt: string;
    }>;
  } | null>(null);

  const loadAudit = useCallback(async (filter: typeof auditFilter, offset: number) => {
    setAuditLoading(true);
    try {
      const q: Record<string, string | number> = { limit: 20, offset };
      if (filter === "break_glass") q.onlyBreakGlass = "1";
      else if (filter === "reads") q.action = "admin.read_patient";
      else if (filter === "writes") q.action = "admin.write";
      else if (filter === "consents") q.action = "patient.consent_recorded";
      const res = await api.admin.auditLogs(q);
      setAuditData({ items: res.items, total: res.total, activeBreakGlass: res.activeBreakGlass });
    } catch (e) {
      onNotice("err", e instanceof ApiError ? e.message : "Não foi possível carregar a trilha de auditoria.");
    } finally {
      setAuditLoading(false);
    }
  }, [onNotice]);

  const verifyAudit = useCallback(async () => {
    setAuditVerifyLoading(true);
    try {
      const report = await api.admin.verifyAuditChain();
      setAuditIntegrity(report);
      if (report.valid) {
        onNotice("ok", `Cadeia SHA-256 íntegra: ${report.totalEntries} registros verificados.`);
      } else {
        onNotice("err", `ALERTA: Violação detectada na trilha de auditoria (${report.brokenAt?.reason || "HASH"}).`);
      }
    } catch (e) {
      onNotice("err", e instanceof ApiError ? e.message : "Não foi possível verificar a integridade da auditoria.");
    } finally {
      setAuditVerifyLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    if (auditOpen) void loadAudit(auditFilter, auditOffset);
  }, [auditOpen, auditFilter, auditOffset, loadAudit]);

  const load = useCallback(async () => {
    try {
      const r = await api.fila.acessos();
      setMembers(r.members);
      setProfs(r.professionals);
      setProfessionalScope(r.professionalScope === "own" ? "own" : "clinic");
      setClinicalIdleTimeoutMin(Number(r.clinicalIdleTimeoutMin ?? 15));
      setRequire2faClinical(Boolean(r.require2faClinical));
      const d: typeof draft = {};
      for (const m of r.members) d[m.id] = { accesses: m.accesses as Access[], professionalId: m.professionalId || "" };
      setDraft(d);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else onNotice("err", err instanceof ApiError ? err.message : "Não foi possível carregar os funcionários.");
    }
  }, [onNotice]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  if (denied) return null;
  if (!members) {
    return (
      <div className="panel">
        <p className="wa-wait">
          <Loader2 size={16} className="wa-spin" /> Carregando…
        </p>
      </div>
    );
  }

  const primeiro = (nome: string) => nome.split(" ")[0];
  // Ninguém mexe no dono nem em si mesmo por aqui; só o dono mexe em quem é da gestão.
  const travado = (m: MemberAccess) => m.role === "owner" || m.id === meId || (m.role === "admin" && !isOwner);

  const dirty = (m: MemberAccess) => {
    const d = draft[m.id];
    if (!d) return false;
    return [...d.accesses].sort().join() !== [...m.accesses].sort().join() || (d.professionalId || "") !== (m.professionalId || "");
  };

  /** Entrar no Consultório sem cadastro na agenda: primeiro os dados profissionais (CBO é obrigatório). */
  const precisaDados = (m: MemberAccess) => {
    const d = draft[m.id];
    return Boolean(d && d.accesses.includes("profissional") && !d.professionalId && !m.professionalId);
  };

  const salvar = async (m: MemberAccess, dados?: DadosProfissionalInput) => {
    const d = draft[m.id];
    if (!dados && precisaDados(m)) {
      setAcao({ id: m.id, tipo: "dados" });
      return;
    }
    setSaving(m.id);
    try {
      const res = await api.fila.salvarAcessos(m.id, { accesses: d.accesses, professionalId: d.professionalId || null, ...(dados || {}) });
      avisarContexto();
      setAcao(null);
      onNotice(
        "ok",
        res.professionalCreated
          ? `Equipes de ${primeiro(m.name)} salvas, e o cadastro dela na agenda e no site foi criado.`
          : `Equipes de ${primeiro(m.name)} salvas. Vale no próximo carregamento da tela.`,
      );
      await load();
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não deu certo.");
    } finally {
      setSaving(null);
    }
  };

  const trocarSenha = async (m: MemberAccess) => {
    setSaving(m.id);
    try {
      await api.fila.trocarSenha(m.id, senha);
      onNotice("ok", `Senha de ${primeiro(m.name)} trocada. Passe a senha nova para a pessoa; ela foi desconectada.`);
      setAcao(null);
      setSenha("");
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não deu certo.");
    } finally {
      setSaving(null);
    }
  };

  const apagar = async (m: MemberAccess) => {
    setSaving(m.id);
    try {
      await api.fila.apagarFuncionario(m.id);
      onNotice("ok", `${primeiro(m.name)} saiu da equipe e foi desconectada.`);
      setAcao(null);
      await load();
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não deu certo.");
    } finally {
      setSaving(null);
    }
  };

  const alterarVisibilidade = async (next: "clinic" | "own") => {
    if (next === professionalScope || savingScope) return;
    setSavingScope(true);
    try {
      const res = await api.admin.setClinicVisibility(next);
      setProfessionalScope(res.professionalScope);
      onNotice(
        "ok",
        res.professionalScope === "own"
          ? "Escopo restrito ativado: profissionais veem apenas a própria carteira, com acesso emergencial (break-glass) auditado."
          : "Escopo amplo ativado: profissionais podem consultar todos os pacientes da clínica.",
      );
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível atualizar a política de visibilidade.");
    } finally {
      setSavingScope(false);
    }
  };

  const salvarPoliticaSeguranca = async (nextIdle: number, nextReq2fa: boolean) => {
    setSavingSecPolicy(true);
    try {
      const res = await api.admin.setClinicSecurityPolicy({
        clinicalIdleTimeoutMin: nextIdle,
        require2faClinical: nextReq2fa,
      });
      setClinicalIdleTimeoutMin(res.clinicalIdleTimeoutMin);
      setRequire2faClinical(res.require2faClinical);
      onNotice(
        "ok",
        res.clinicalIdleTimeoutMin > 0
          ? `Bloqueio automático clínico definido para ${res.clinicalIdleTimeoutMin} min.`
          : "Bloqueio automático clínico desativado.",
      );
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível salvar a política de sessão.");
    } finally {
      setSavingSecPolicy(false);
    }
  };

  const verComo = (access: "recepcao" | "enfermagem" | "profissional") => {
    if (!clinicId) return;
    startVerComo({ clinicId, access, professionalId: access === "profissional" ? verProf || profs[0]?.id || null : null });
    window.location.assign(`/admin/${SPACES[access].home}`);
  };

  return (
    <div className="panel wa-config ac-panel">
      <div className="ac-head">
        <div>
          <p className="panel-sub">
            Cada pessoa entra com o próprio login e trabalha no espaço da sua equipe. A recepção nunca abre prontuário.
          </p>
        </div>
        {!novo && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setNovo(true)}>
            <UserPlus size={15} /> Cadastrar funcionário
          </button>
        )}
      </div>

      {novo && (
        <NovoFuncionario
          profs={profs}
          isOwner={isOwner}
          onCancel={() => setNovo(false)}
          onDone={async (nome) => {
            setNovo(false);
            onNotice("ok", `${primeiro(nome)} cadastrada. Passe o e-mail e a senha inicial para a pessoa.`);
            await load();
          }}
          onError={(t) => onNotice("err", t)}
        />
      )}

      <ul className="ac-list">
        {members.map((m) => {
          const d = draft[m.id] || { accesses: [], professionalId: "" };
          const needsProf = d.accesses.includes("profissional");
          const lock = travado(m);
          const aberta = acao?.id === m.id ? acao.tipo : null;
          const prof = m.professionalId ? profs.find((p) => p.id === m.professionalId) : undefined;
          const needsNew = (x: MemberAccess) => precisaDados(x);
          return (
            <li key={m.id} className="ac-item">
              <div className="ac-row">
                <span className="ac-who">
                  <strong>{m.name}</strong>
                  <span>
                    {m.email}
                    {m.role === "owner" ? " · dono" : m.id === meId ? " · você" : ""}
                    {" · "}
                    <strong style={{ color: m.totpEnabled ? "#047857" : "#b45309", fontWeight: 600 }}>
                      {m.totpEnabled ? "2FA ativo" : "Sem 2FA"}
                    </strong>
                  </span>
                  {prof && <ProfLinha prof={prof} />}
                </span>
                <div className="ac-chips" role="group" aria-label={`Equipes de ${m.name}`}>
                  {ORDER.map((a) => {
                    const on = d.accesses.includes(a);
                    const locked = (m.role === "owner" && a === "gestao") || (a === "gestao" && !isOwner) || (lock && m.role !== "owner");
                    return (
                      <button
                        key={a}
                        type="button"
                        aria-pressed={on}
                        disabled={locked}
                        title={
                          m.role === "owner" && a === "gestao"
                            ? "O dono da clínica sempre tem a gestão"
                            : a === "gestao" && !isOwner
                              ? "Só o dono dá ou tira a gestão"
                              : undefined
                        }
                        className={`ac-chip c-${SPACES[a].color}${on ? " is-on" : ""}`}
                        onClick={() =>
                          setDraft((x) => ({
                            ...x,
                            [m.id]: { ...d, accesses: on ? d.accesses.filter((y) => y !== a) : [...d.accesses, a] },
                          }))
                        }
                      >
                        <span className="px-space-dot" aria-hidden="true" />
                        {SPACES[a].label}
                      </button>
                    );
                  })}
                </div>
                {needsProf ? (
                  <select
                    className="select ac-prof"
                    value={d.professionalId}
                    disabled={lock && m.role !== "owner"}
                    onChange={(e) => setDraft((x) => ({ ...x, [m.id]: { ...d, professionalId: e.target.value } }))}
                    aria-label={`Cadastro na agenda de ${m.name}`}
                  >
                    <option value="">{m.professionalId ? "Manter o cadastro atual" : "Criar cadastro novo na agenda"}</option>
                    {profs.map((p) => {
                      const deOutro = p.linkedUserId && p.linkedUserId !== m.id;
                      return (
                        <option key={p.id} value={p.id} disabled={Boolean(deOutro)}>
                          {p.name}
                          {deOutro ? " (já é de outra pessoa)" : ""}
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <span className="ac-prof ac-prof-empty" />
                )}
                <div className="ac-actions">
                  {dirty(m) && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={saving === m.id || !d.accesses.length} onClick={() => void salvar(m)}>
                      <Save size={14} /> Salvar
                    </button>
                  )}
                  {prof && !needsNew(m) && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-expanded={aberta === "dados"}
                      onClick={() => setAcao(aberta === "dados" ? null : { id: m.id, tipo: "dados" })}
                    >
                      <IdCard size={14} /> Dados
                    </button>
                  )}
                  {!lock && (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-expanded={aberta === "senha"}
                        onClick={() => {
                          setSenha("");
                          setAcao(aberta === "senha" ? null : { id: m.id, tipo: "senha" });
                        }}
                      >
                        <KeyRound size={14} /> Senha
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm ac-danger"
                        aria-expanded={aberta === "apagar"}
                        onClick={() => setAcao(aberta === "apagar" ? null : { id: m.id, tipo: "apagar" })}
                      >
                        <Trash2 size={14} /> Apagar
                      </button>
                    </>
                  )}
                </div>
              </div>

              {aberta === "senha" && (
                <form
                  className="ac-inline"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void trocarSenha(m);
                  }}
                >
                  <label className="field-label" htmlFor={`senha-${m.id}`}>
                    Senha nova de {primeiro(m.name)}
                  </label>
                  <div className="ac-inline-row">
                    <input
                      id={`senha-${m.id}`}
                      className="input"
                      type="text"
                      autoComplete="new-password"
                      spellCheck={false}
                      minLength={10}
                      placeholder="Pelo menos 10 caracteres"
                      value={senha}
                      onChange={(e) => setSenha(e.target.value)}
                    />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSenha(gerarSenha())}>
                      Gerar
                    </button>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={saving === m.id || senha.length < 10}>
                      Trocar senha
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" aria-label="Cancelar" onClick={() => setAcao(null)}>
                      <X size={14} />
                    </button>
                  </div>
                  <p className="field-hint">A pessoa é desconectada de todos os aparelhos e entra com a senha nova.</p>
                </form>
              )}

              {aberta === "dados" && !prof && precisaDados(m) && (
                <ProfEditor
                  titulo={`Cadastro de ${primeiro(m.name)} na agenda`}
                  onCancel={() => setAcao(null)}
                  salvar={(dados) => salvar(m, dados)}
                />
              )}

              {aberta === "dados" && prof && (
                <ProfEditor
                  prof={prof}
                  titulo={`Dados profissionais de ${primeiro(m.name)}`}
                  onCancel={() => setAcao(null)}
                  salvar={async (dados) => {
                    try {
                      await api.fila.salvarDadosProfissional(prof.id, dados);
                      avisarContexto();
                      setAcao(null);
                      onNotice("ok", `Dados de ${primeiro(m.name)} salvos.`);
                      await load();
                    } catch (err) {
                      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível salvar.");
                    }
                  }}
                />
              )}

              {aberta === "apagar" && (
                <div className="ac-inline ac-inline-danger" role="alert">
                  <p>
                    Apagar <strong>{m.name}</strong>? A pessoa sai desta clínica, é desconectada na hora e as conversas dela voltam para a fila.
                    O histórico do que ela fez continua guardado.
                  </p>
                  <div className="ac-inline-row">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAcao(null)}>
                      Cancelar
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" disabled={saving === m.id} onClick={() => void apagar(m)}>
                      <Trash2 size={14} /> Apagar {primeiro(m.name)}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="ac-ver" style={{ marginBottom: 14 }}>
        <div>
          <p className="ac-ver-title">
            <Shield size={15} aria-hidden="true" /> Política de visibilidade de prontuários (LGPD)
          </p>
          <p className="panel-sub">
            Define se cada profissional vê todos os pacientes da clínica ou apenas a própria carteira. No modo restrito, atendimentos de intercorrência liberam o prontuário via <strong>acesso emergencial (break-glass)</strong> com justificativa auditada. A escolha formal deve ser validada pelo responsável técnico e encarregado de dados (DPO).
          </p>
        </div>
        <div className="ac-ver-opts" role="radiogroup" aria-label="Escopo de visibilidade profissional">
          <button
            type="button"
            role="radio"
            aria-checked={professionalScope === "clinic"}
            disabled={savingScope}
            className={`btn btn-sm ${professionalScope === "clinic" ? "btn-primary" : "btn-secondary"}`}
            onClick={() => void alterarVisibilidade("clinic")}
          >
            Toda a clínica
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={professionalScope === "own"}
            disabled={savingScope}
            className={`btn btn-sm ${professionalScope === "own" ? "btn-primary" : "btn-secondary"}`}
            onClick={() => void alterarVisibilidade("own")}
          >
            Somente própria carteira (com break-glass)
          </button>
        </div>
      </div>

      <div className="ac-ver" style={{ marginBottom: 14 }}>
        <div>
          <p className="ac-ver-title">
            <KeyRound size={15} aria-hidden="true" /> Sessão clínica & 2FA (SBIS/CFM NGS2)
          </p>
          <p className="ac-ver-sub">
            Bloqueio automático por inatividade oculta dados do prontuário até reautenticação (atalho rápido: <code>Alt+L</code>).
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select
            className="input"
            style={{ width: "auto", minWidth: 165 }}
            aria-label="Timeout de inatividade clínica"
            disabled={savingSecPolicy}
            value={clinicalIdleTimeoutMin}
            onChange={(e) => void salvarPoliticaSeguranca(Number(e.target.value), require2faClinical)}
          >
            <option value={5}>Bloquear em 5 min</option>
            <option value={10}>Bloquear em 10 min</option>
            <option value={15}>Bloquear em 15 min (padrão)</option>
            <option value={30}>Bloquear em 30 min</option>
            <option value={60}>Bloquear em 60 min</option>
            <option value={0}>Desativar bloqueio automático</option>
          </select>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={savingSecPolicy}
              checked={require2faClinical}
              onChange={(e) => void salvarPoliticaSeguranca(clinicalIdleTimeoutMin, e.target.checked)}
            />
            Exigir 2FA para equipe clínica
          </label>
        </div>
      </div>

      <div className="ac-ver" style={{ marginBottom: 14, flexDirection: "column", alignItems: "stretch", gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <p className="ac-ver-title">
              <Shield size={15} aria-hidden="true" /> Trilha de auditoria & Break-Glass (LGPD)
            </p>
            <p className="panel-sub">
              Consulta paginada de acessos clínicos, alterações e liberações emergenciais (<em>break-glass</em>) sem expor segredos.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setAuditOpen((v) => !v)}
          >
            {auditOpen ? "Ocultar auditoria" : "Abrir trilha de auditoria"}
          </button>
        </div>

        {auditOpen && (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {([
                ["all", "Todos"],
                ["break_glass", "Break-Glass"],
                ["reads", "Leituras clínicas"],
                ["writes", "Alterações"],
                ["consents", "Consentimentos"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`btn btn-sm ${auditFilter === key ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => {
                    setAuditFilter(key);
                    setAuditOffset(0);
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5 }}
                disabled={auditVerifyLoading}
                onClick={() => void verifyAudit()}
              >
                {auditVerifyLoading ? <Loader2 size={13} className="spin" /> : <ShieldCheck size={13} />}
                Verificar integridade (SHA-256)
              </button>
              {auditLoading && <Loader2 size={15} className="spin" aria-label="Carregando" />}
            </div>

            {auditIntegrity && (
              <div
                style={{
                  background: auditIntegrity.valid ? "#f0fdf4" : "#fef2f2",
                  border: `1px solid ${auditIntegrity.valid ? "#86efac" : "#fca5a5"}`,
                  color: auditIntegrity.valid ? "#166534" : "#991b1b",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 12,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                {auditIntegrity.valid ? <ShieldCheck size={15} /> : <AlertTriangle size={15} />}
                {auditIntegrity.valid ? (
                  <span>
                    <strong>Trilha íntegra (Hash Chain SHA-256):</strong> {auditIntegrity.totalEntries} registros encadeados
                    {auditIntegrity.headSeq ? ` · selo #${auditIntegrity.headSeq} (${auditIntegrity.headHash.slice(0, 12)}…)` : ""}
                    {" · "}
                    {auditIntegrity.immutableTriggersActive ? "proteção append-only ativa no banco" : "triggers append-only inativos"}
                    {" · "}verificado às {new Date(auditIntegrity.verifiedAt).toLocaleTimeString("pt-BR")}.
                  </span>
                ) : (
                  <span>
                    <strong>VIOLAÇÃO DE INTEGRIDADE DETECTADA:</strong> quebra no registro{" "}
                    <code>#{auditIntegrity.brokenAt?.seq ?? auditIntegrity.brokenAt?.expectedSeq}</code> (
                    <code>{auditIntegrity.brokenAt?.reason}</code>). Contate o responsável técnico imediatamente.
                  </span>
                )}
              </div>
            )}

            {auditData && auditData.activeBreakGlass.length > 0 && (
              <div style={{ background: "#fffbeb", border: "1px solid #f59e0b", borderRadius: 8, padding: 10, fontSize: 12 }}>
                <strong style={{ color: "#92400e" }}>
                  Acessos emergenciais (break-glass) ativos agora ({auditData.activeBreakGlass.length}):
                </strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {auditData.activeBreakGlass.map((bg) => (
                    <li key={bg.id} style={{ marginBottom: 4 }}>
                      <strong>{bg.userName || "Profissional"}</strong> → Paciente <strong>{bg.patientName || bg.patientId}</strong>{" "}
                      · Motivo: <em>{bg.reason}</em>{" "}
                      · Expira em {new Date(bg.expiresAt).toLocaleString("pt-BR")}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {auditData && (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid #e2e8f0", color: "#475569" }}>
                      <th style={{ padding: "6px 8px" }}>Data/Hora</th>
                      <th style={{ padding: "6px 8px" }}>Usuário</th>
                      <th style={{ padding: "6px 8px" }}>Evento</th>
                      <th style={{ padding: "6px 8px" }}>Rota</th>
                      <th style={{ padding: "6px 8px" }}>Status</th>
                      <th style={{ padding: "6px 8px" }}>Selo</th>
                      <th style={{ padding: "6px 8px" }}>Detalhes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditData.items.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ padding: 12, color: "#64748b", textAlign: "center" }}>
                          Nenhum evento encontrado para este filtro.
                        </td>
                      </tr>
                    ) : (
                      auditData.items.map((row) => {
                        const detailParts: string[] = [];
                        if (row.meta?.reason) detailParts.push(`Motivo: ${String(row.meta.reason)}`);
                        if (row.meta?.category) detailParts.push(`${String(row.meta.category)} (${String(row.meta.status || "")})`);
                        if (Array.isArray(row.meta?.changedFields) && row.meta.changedFields.length) {
                          detailParts.push(`Campos: ${row.meta.changedFields.join(", ")}`);
                        }
                        return (
                          <tr key={row.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                            <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
                              {new Date(row.createdAt).toLocaleString("pt-BR")}
                            </td>
                            <td style={{ padding: "6px 8px" }}>{row.userName || row.userEmail || "Sistema"}</td>
                            <td style={{ padding: "6px 8px" }}><code>{row.action}</code></td>
                            <td style={{ padding: "6px 8px" }}><code>{row.method} {row.path}</code></td>
                            <td style={{ padding: "6px 8px" }}>{row.status}</td>
                            <td style={{ padding: "6px 8px", whiteSpace: "nowrap", fontSize: 11, color: "#64748b" }}>
                              {row.seq ? <code>#{row.seq} · {(row.entryHash || "").slice(0, 8)}</code> : "—"}
                            </td>
                            <td style={{ padding: "6px 8px", color: "#475569" }}>{detailParts.join(" · ") || "—"}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, fontSize: 12, color: "#64748b" }}>
                  <span>
                    Mostrando {auditData.total === 0 ? 0 : auditOffset + 1}–{Math.min(auditOffset + 20, auditData.total)} de {auditData.total}
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={auditOffset === 0 || auditLoading}
                      onClick={() => setAuditOffset((o) => Math.max(0, o - 20))}
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={auditOffset + 20 >= auditData.total || auditLoading}
                      onClick={() => setAuditOffset((o) => o + 20)}
                    >
                      Próxima
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="ac-ver">
        <div>
          <p className="ac-ver-title">
            <Eye size={15} aria-hidden="true" /> Ver o sistema como
          </p>
          <p className="panel-sub">Abre a Attria exatamente como cada equipe vê. Só para olhar: nada é gravado.</p>
        </div>
        <div className="ac-ver-opts">
          {VER_COMO.map((a) => (
            <button key={a} type="button" className={`ac-chip c-${SPACES[a].color}`} onClick={() => verComo(a)}>
              <span className="px-space-dot" aria-hidden="true" />
              {SPACES[a].label}
            </button>
          ))}
          {profs.length > 1 && (
            <select className="select ac-prof" value={verProf} onChange={(e) => setVerProf(e.target.value)} aria-label="Consultório de qual profissional">
              <option value="">Consultório de: {profs[0]?.name}</option>
              {profs.slice(1).map((p) => (
                <option key={p.id} value={p.id}>
                  Consultório de: {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
    </div>
  );
};

/** Linha curta embaixo do nome: CBO, conselho e se já dá para entrar no BPA. */
const ProfLinha: React.FC<{ prof: Prof }> = ({ prof }) => {
  const faltas = faltasBpa(dadosDe(prof));
  return (
    <span className="ac-prof-line">
      {prof.cboLiberado ? (
        <>
          <span className="mono">{prof.cboCode}</span> {prof.cboDescricao}
        </>
      ) : (
        <>Sem CBO da lista</>
      )}
      {prof.registry ? ` · ${prof.registry}` : ""}
      {" · "}
      <strong className={faltas.length ? "is-warn" : "is-ok"}>{faltas.length ? `BPA: falta ${faltas.join(" e ")}` : "BPA ok"}</strong>
    </span>
  );
};

/** Editar (ou criar) os dados profissionais de quem atende. */
const ProfEditor: React.FC<{
  prof?: Prof;
  titulo: string;
  onCancel: () => void;
  salvar: (dados: DadosProfissionalInput) => Promise<void>;
}> = ({ prof, titulo, onCancel, salvar }) => {
  const [dados, setDados] = useState<DadosProfissionalInput>(() => dadosDe(prof));
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="ac-inline ac-dados"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await salvar(dados);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="ac-dados-title">{titulo}</p>
      {prof && !prof.cboLiberado && prof.cboCode && (
        <p className="field-hint">O CBO atual ({prof.cboCode}) não está na lista de agora. Escolha um para continuar.</p>
      )}
      <DadosProfissional idPrefix={`pe-${prof?.id || "novo"}`} value={dados} onChange={setDados} />
      <div className="ac-inline-row ac-novo-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !dados.cboCode}>
          {busy ? <Loader2 size={14} className="wa-spin" /> : <Save size={14} />} Salvar
        </button>
      </div>
    </form>
  );
};

const NovoFuncionario: React.FC<{
  profs: Prof[];
  isOwner: boolean;
  onCancel: () => void;
  onDone: (nome: string) => void | Promise<void>;
  onError: (text: string) => void;
}> = ({ profs, isOwner, onCancel, onDone, onError }) => {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState(() => gerarSenha());
  const [accesses, setAccesses] = useState<Access[]>(["recepcao"]);
  const [professionalId, setProfessionalId] = useState("new");
  const [dados, setDados] = useState<DadosProfissionalInput>(() => dadosDe(null));
  const [busy, setBusy] = useState(false);
  const livres = profs.filter((p) => !p.linkedUserId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const consultorio = accesses.includes("profissional");
      await api.fila.criarFuncionario({
        name,
        email,
        password,
        accesses,
        professionalId: consultorio ? professionalId || "new" : null,
        ...(consultorio ? dados : {}),
      });
      avisarContexto();
      await onDone(name);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Não foi possível cadastrar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ac-novo" onSubmit={submit}>
      <div className="ac-novo-grid">
        <div className="field">
          <label className="field-label" htmlFor="nf-nome">Nome</label>
          <input id="nf-nome" className="input" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="nf-email">E-mail (é o login)</label>
          <input id="nf-email" className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="nf-senha">Senha inicial</label>
          <div className="ac-inline-row">
            <input id="nf-senha" className="input" type="text" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" spellCheck={false} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPassword(gerarSenha())}>
              Gerar
            </button>
          </div>
        </div>
      </div>
      <div className="field">
        <span className="field-label">Equipes</span>
        <div className="ac-chips" role="group" aria-label="Equipes do funcionário">
          {ORDER.map((a) => {
            const on = accesses.includes(a);
            const locked = a === "gestao" && !isOwner;
            return (
              <button
                key={a}
                type="button"
                aria-pressed={on}
                disabled={locked}
                title={locked ? "Só o dono cadastra alguém na gestão" : undefined}
                className={`ac-chip c-${SPACES[a].color}${on ? " is-on" : ""}`}
                onClick={() => setAccesses((x) => (on ? x.filter((y) => y !== a) : [...x, a]))}
              >
                <span className="px-space-dot" aria-hidden="true" />
                {SPACES[a].label}
              </button>
            );
          })}
        </div>
      </div>
      {accesses.includes("profissional") && (
        <div className="field">
          <label className="field-label" htmlFor="nf-prof">Cadastro na agenda e no site</label>
          <select id="nf-prof" className="select" value={professionalId} onChange={(e) => { const id = e.target.value; setProfessionalId(id); setDados(dadosDe(id === "new" ? null : profs.find((p) => p.id === id))); }}>
            <option value="new">Criar agora, com o nome {name.trim() ? `"${name.trim()}"` : "da pessoa"}</option>
            {livres.map((p) => (
              <option key={p.id} value={p.id}>
                Usar o que já existe: {p.name}
              </option>
            ))}
          </select>
          <DadosProfissional idPrefix="nf" value={dados} onChange={setDados} />
          <span className="field-hint">A pessoa já aparece na agenda e no site. Foto, sala e horários você ajusta depois no Estúdio do Site.</span>
        </div>
      )}
      <div className="ac-inline-row ac-novo-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !accesses.length || password.length < 10}>
          <UserPlus size={15} /> Cadastrar
        </button>
      </div>
    </form>
  );
};
