import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Building2, ChevronLeft, ChevronRight, Download, FileCheck2, Loader2, Search, Send, Undo2, X } from "lucide-react";
import { ClinicStat } from "../components/ClinicStat";
import { Paginacao, usePaginacao } from "../components/Paginacao";
import { PatientDrawer360 } from "../components/PatientDrawer360";
import {
  api,
  ApiError,
  formatCurrency,
  type AdminContextResponse,
  type BpaIssue,
  type BpaOrigem,
  type BpaProducao,
  type BpaRow,
  type BpaRule,
} from "../lib/api";
import { navigate } from "../lib/router";
import "../styles/bpa.css";

type Tab = "pendencias" | "atendimentos" | "profissionais" | "regras" | "mapeamento" | "remessas" | "dados";
type Filtro = "todos" | "pronto" | "pendente" | "fora" | "alerta";

const thisComp = () => {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  return d.slice(0, 7).replace("-", "");
};
function shiftComp(comp: string, n: number) {
  const d = new Date(Date.UTC(Number(comp.slice(0, 4)), Number(comp.slice(4)) - 1 + n, 1));
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
const compLabel = (comp: string) => {
  const t = new Date(Date.UTC(Number(comp.slice(0, 4)), Number(comp.slice(4)) - 1, 15)).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const dayBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const whenBr = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "");
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

const FIX_LABEL: Record<BpaIssue["fix"], string> = {
  paciente: "Abrir cadastro",
  evolucao: "Abrir prontuário",
  profissional: "Corrigir profissional",
  clinica: "Preencher CNES",
  regra: "Ver regra",
  contrato: "Ver contrato",
};

const contratoDaUrl = () => {
  try {
    return new URLSearchParams(window.location.search).get("contrato");
  } catch {
    return null;
  }
};

/** Faturamento SUS do mês: a produção sai das evoluções e vira o arquivo do BPA Magnético. */
export const AdminBpa: React.FC<{ context: AdminContextResponse }> = ({ context }) => {
  const [comp, setComp] = useState(thisComp);
  const [data, setData] = useState<BpaProducao | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [tab, setTab] = useState<Tab | null>(null);
  const [busy, setBusy] = useState(false);
  const [openPatient, setOpenPatient] = useState<string | null>(null);
  const [contrato, setContrato] = useState<string | null>(contratoDaUrl);

  const load = useCallback(async (c: string, ct: string | null, quiet = false) => {
    if (!quiet) setLoading(true);
    setErr("");
    try {
      setData(await api.sus.bpa(c, ct));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não foi possível montar a produção do mês.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setTab(null);
    setMsg("");
    void load(comp, contrato);
  }, [load, comp, contrato, context.clinic?.id]);

  const reload = () => load(comp, contrato, true);
  const pref = data?.prefeitura || null;
  const s = data?.summary;
  const activeTab: Tab = tab || (s && s.pending > 0 ? "pendencias" : "atendimentos");
  const latest = data?.remessas[0];
  const configOk = Boolean(data?.remessa.ok && data?.clinic.cnesOk);

  const generate = async () => {
    if (!data) return;
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const { remessa } = await api.sus.bpaGenerate(data.competencia, data.prefeitura?.id);
      await api.sus.bpaDownload(remessa.id, remessa.fileName);
      setMsg(`Arquivo gerado (versão ${remessa.versao}): ${plural(remessa.recordCount, "atendimento", "atendimentos")} em ${plural(remessa.sheetCount, "folha", "folhas")}. Importe no BPA Magnético.`);
      await reload();
      setTab("remessas");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Não foi possível gerar o arquivo.");
    } finally {
      setBusy(false);
    }
  };

  const fixIssue = (row: BpaRow, issue: BpaIssue) => {
    if (issue.fix === "paciente" || issue.fix === "evolucao") setOpenPatient(row.patientId);
    else if (issue.fix === "profissional") setTab("profissionais");
    else if (issue.fix === "clinica") setTab("dados");
    else if (issue.fix === "contrato") navigate("/admin/contratos");
    else setTab("regras");
  };

  const steps = data && s
    ? [
      { n: 1, title: "Atendimentos", text: s.total ? plural(s.total, "no mês", "no mês") : "Nenhum ainda", state: s.total ? "done" : "now" },
      { n: 2, title: "Pendências", text: s.pending ? plural(s.pending, "para corrigir", "para corrigir") : "Tudo certo", state: !s.total ? "todo" : s.pending ? "now" : "done" },
      { n: 3, title: "Arquivo", text: latest ? `Versão ${latest.versao}${data.status.newSinceLatest ? " · desatualizado" : ""}` : "Não gerado", state: latest && !data.status.newSinceLatest && !data.status.leftLatest ? "done" : s.ready ? "now" : "todo" },
      { n: 4, title: "Entregue", text: data.status.sentAt ? whenBr(data.status.sentAt) : "Ainda não", state: data.status.sent ? "done" : latest ? "now" : "todo" },
    ]
    : [];

  return (
    <div className="bpa-page">
      <div className="page-head bpa-head">
        <div className="page-head-copy">
          <h1 className="page-title">BPA automático</h1>
          <p className="page-sub">
            O faturamento SUS do mês sai sozinho dos atendimentos. Toda evolução finalizada com procedimento SIGTAP entra no arquivo da prefeitura que paga o atendimento. Você confere, corrige o que faltar e importa no BPA Magnético.
          </p>
        </div>
      </div>

      <div className="bpa-month">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setComp((c) => shiftComp(c, -1))} aria-label="Competência anterior">
          <ChevronLeft size={16} />
        </button>
        <div className="bpa-month-label">
          <small>Competência</small>
          <strong>{compLabel(comp)}</strong>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setComp((c) => shiftComp(c, 1))} disabled={comp >= thisComp()} aria-label="Próxima competência">
          <ChevronRight size={16} />
        </button>
        {loading && <Loader2 size={15} className="wa-spin" aria-label="Carregando" />}
      </div>

      {data && data.prefeituras.length > 0 && (
        <div className="bpa-prefs" role="tablist" aria-label="Prefeitura">
          {data.prefeituras.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={pref?.id === p.id}
              className={`bpa-pref${pref?.id === p.id ? " is-on" : ""}${p.status !== "ativo" ? " is-off" : ""}`}
              onClick={() => { setContrato(p.id); setTab(null); setMsg(""); }}
            >
              <Building2 size={15} />
              <span>
                <strong>{p.nome}</strong>
                <small>{p.status !== "ativo" ? "Contrato não ativo · " : ""}{plural(p.atendimentos, "atendimento", "atendimentos")}</small>
              </span>
            </button>
          ))}
        </div>
      )}

      {steps.length > 0 && (
        <ol className="bpa-steps" aria-label="Andamento do mês">
          {steps.map((st) => (
            <li key={st.n} className={`is-${st.state}`}>
              <span className="bpa-step-n">{st.n}</span>
              <strong>{st.title}</strong>
              <small>{st.text}</small>
            </li>
          ))}
        </ol>
      )}

      {err && <p className="bpa-note is-err" role="alert">{err}</p>}
      {msg && <p className="bpa-note is-ok" role="status">{msg}</p>}

      {data && s && (
        <>
          <div className="bpa-kpis">
            <ClinicStat
              icon="checkCircle"
              tone="azul"
              hero
              label="Prontos para faturar"
              value={String(s.ready)}
              total={s.total ? String(s.total) : undefined}
              sub={s.ready ? `${plural(s.sheets, "folha", "folhas")} · ${plural(s.professionals, "profissional", "profissionais")}` : "Nenhum atendimento pronto"}
              bar={s.total ? s.ready / s.total : undefined}
            />
            <ClinicStat
              icon="bank"
              tone="menta"
              label="Valor previsto SUS"
              value={formatCurrency(s.readyValueCents)}
              sub={
                s.tetoCents
                  ? `Teto do contrato: ${formatCurrency(s.tetoCents)} (${Math.round((s.readyValueCents / s.tetoCents) * 100)}% usado)`
                  : data.susAvailable ? "Pela tabela SIGTAP da competência" : "Sincronize a base SUS para ver o valor"
              }
              bar={s.tetoCents ? Math.min(1, s.readyValueCents / s.tetoCents) : undefined}
            />
            <ClinicStat
              icon="warningCircle"
              tone="ambar"
              label="Pendências"
              value={String(s.pending)}
              sub={s.pending ? `${formatCurrency(s.pendingValueCents)} esperando correção` : "Nada travando o arquivo"}
              onClick={s.pending ? () => setTab("pendencias") : undefined}
            />
            <ClinicStat
              icon="shieldWarning"
              tone="rosa"
              label="Glosa segurada"
              value={String(s.glosaAlerts)}
              sub={
                !data.susAvailable
                  ? "Sem base SUS: nada conferido"
                  : s.glosaAlerts ? "Fora do arquivo até corrigir (a tabela SIGTAP recusaria)" : "Nada que a tabela SIGTAP recuse"
              }
              onClick={s.glosaAlerts ? () => setTab("pendencias") : undefined}
            />
          </div>

          {!configOk && (
            <div className="bpa-callout">
              <strong>Falta pouco para o arquivo sair</strong>
              <span>
                {!data.clinic.cnesOk && "Cadastre o CNES da clínica. "}
                {!data.remessa.ok && "Preencha o órgão de destino da remessa (secretaria de saúde que recebe o BPA)."}
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab("dados")}>Preencher agora</button>
            </div>
          )}

          {!data.susAvailable && (
            <div className="bpa-callout is-warn">
              <strong>Base SUS não sincronizada: a auditoria está desligada</strong>
              <span>
                Sem a tabela SIGTAP a Attria não confere CBO, sexo, idade, quantidade nem se o procedimento existe na competência. O arquivo sai, mas pode voltar glosado. Sincronize em Radar SUS.
              </span>
            </div>
          )}

          {s.tetoCents > 0 && s.readyValueCents > s.tetoCents && (
            <div className="bpa-callout is-warn">
              <strong>Passou do teto do contrato</strong>
              <span>
                {formatCurrency(s.readyValueCents)} prontos para um teto de {formatCurrency(s.tetoCents)} por mês. O que passar do teto a prefeitura pode não pagar.
              </span>
            </div>
          )}

          {data.semPrefeitura > 0 && (
            <div className="bpa-callout is-info">
              <strong>{plural(data.semPrefeitura, "atendimento com SIGTAP está", "atendimentos com SIGTAP estão")} sem prefeitura neste mês</strong>
              <span>
                Particular não entra no BPA. Se for da prefeitura, marque em "Pago por" na consulta (agenda) ou deixe a prefeitura padrão na ficha do paciente: os próximos já entram sozinhos.
              </span>
            </div>
          )}

          {data.status.newSinceLatest > 0 && latest && (
            <div className="bpa-callout is-info">
              <strong>{plural(data.status.newSinceLatest, "atendimento entrou", "atendimentos entraram")} depois da versão {latest.versao}</strong>
              <span>Gere o arquivo de novo para levar tudo.</span>
            </div>
          )}

          <div className="bpa-cta">
            <button type="button" className="btn btn-primary btn-lg" disabled={busy || !s.ready || !configOk} onClick={() => void generate()}>
              {busy ? <Loader2 size={16} className="wa-spin" /> : <FileCheck2 size={16} />}
              {latest ? "Gerar o arquivo de novo" : "Gerar arquivo do mês"}
            </button>
            <small>
              {s.ready
                ? `${plural(s.ready, "atendimento", "atendimentos")} entram. ${s.pending ? `${plural(s.pending, "pendência fica", "pendências ficam")} de fora até corrigir.` : ""}`
                : "Quando houver atendimento pronto, o botão libera."}
            </small>
          </div>

          <div className="seg-tabs bpa-tabs" role="tablist" aria-label="Partes do BPA">
            {([
              ["pendencias", "Pendências", s.pending],
              ["atendimentos", "Atendimentos", s.total],
              ["profissionais", "Por profissional", data.professionals.length],
              ["regras", "Regras por procedimento", data.procedures.length],
              ...(pref ? ([["mapeamento", "Mapeamento", null]] as Array<[Tab, string, number | null]>) : []),
              ["remessas", "Remessas", data.remessas.length],
              ["dados", "Dados da remessa", null],
            ] as Array<[Tab, string, number | null]>).map(([id, label, count]) => (
              <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={`seg-tab${activeTab === id ? " is-active" : ""}`} onClick={() => setTab(id)}>
                {label}
                {count !== null && <span className="seg-tab-count">{count}</span>}
              </button>
            ))}
          </div>

          {activeTab === "pendencias" && <Pendencias data={data} onFix={fixIssue} onChanged={reload} />}
          {activeTab === "atendimentos" && <Atendimentos data={data} onOpen={setOpenPatient} onChanged={reload} />}
          {activeTab === "profissionais" && <Profissionais data={data} onChanged={reload} />}
          {activeTab === "regras" && <Regras data={data} onChanged={reload} />}
          {activeTab === "mapeamento" && pref && <Mapeamento key={pref.id} data={data} onChanged={reload} />}
          {activeTab === "remessas" && <Remessas data={data} onChanged={reload} />}
          {activeTab === "dados" && <DadosRemessa data={data} onChanged={reload} />}
        </>
      )}

      <PatientDrawer360
        patientId={openPatient}
        context={context}
        onClose={() => setOpenPatient(null)}
        onChanged={() => void reload()}
      />
    </div>
  );
};

/* ---------- Pendências ---------- */

const Pendencias: React.FC<{ data: BpaProducao; onFix: (r: BpaRow, i: BpaIssue) => void; onChanged: () => void }> = ({ data, onFix, onChanged }) => {
  const rows = useMemo(() => data.rows.filter((r) => r.status === "pendente"), [data]);
  const grupos = useMemo(() => {
    const m = new Map<string, { label: string; count: number; fix: BpaIssue["fix"]; sample: { row: BpaRow; issue: BpaIssue } }>();
    for (const r of rows) {
      for (const i of r.issues) {
        const g = m.get(i.label) || { label: i.label, count: 0, fix: i.fix, sample: { row: r, issue: i } };
        g.count += 1;
        m.set(i.label, g);
      }
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [rows]);
  const pag = usePaginacao(rows, data.competencia, 20);

  if (!rows.length) {
    return (
      <div className="panel bpa-empty">
        <strong>Nenhuma pendência</strong>
        <span>{data.summary.total ? "Todos os atendimentos do mês passaram nas regras do BPA." : "Ainda não há evolução com procedimento SIGTAP nesta competência."}</span>
      </div>
    );
  }
  return (
    <div className="bpa-stack">
      <div className="bpa-groups">
        {grupos.map((g) => (
          <button key={g.label} type="button" className="bpa-group" onClick={() => onFix(g.sample.row, g.sample.issue)}>
            <strong>{g.count}</strong>
            <span>{g.label}</span>
            <small>{FIX_LABEL[g.fix]}</small>
          </button>
        ))}
      </div>
      <div className="data-table-wrap">
        <table className="data-table bpa-table">
          <thead>
            <tr>
              <th>Dia</th>
              <th>Paciente</th>
              <th>Procedimento</th>
              <th>O que falta</th>
              <th aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {pag.itens.map((r) => (
              <tr key={r.noteId}>
                <td className="mono">{dayBr(r.date)}</td>
                <td>
                  <strong>{r.patientName}</strong>
                  <small>{r.professionalName || "Sem profissional"}</small>
                </td>
                <td>
                  <span className="mono">{r.sigtapFormatted}</span>
                  <small>{r.sigtapName}{r.retificado ? " · retificado por adendo" : ""}</small>
                </td>
                <td>
                  <div className="bpa-issues">
                    {r.issues.map((i) => (
                      <button key={i.field + i.message} type="button" className="bpa-issue" onClick={() => onFix(r, i)} title={FIX_LABEL[i.fix]}>
                        {i.message}
                      </button>
                    ))}
                  </div>
                </td>
                <td>
                  <TirarDoLote row={r} onChanged={onChanged} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > pag.porPagina && (
        <Paginacao pagina={pag.pagina} paginas={pag.paginas} total={pag.total} porPagina={pag.porPagina} onPagina={pag.setPagina} onPorPagina={pag.setPorPagina} rotulo="pendências" />
      )}
    </div>
  );
};

const TirarDoLote: React.FC<{ row: BpaRow; onChanged: () => void }> = ({ row, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  if (row.status === "fora") {
    return (
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await api.sus.bpaInclude(row.noteId); onChanged(); } finally { setBusy(false); }
      }}>
        <Undo2 size={14} /> Voltar ao lote
      </button>
    );
  }
  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
        Tirar do lote
      </button>
    );
  }
  return (
    <form className="bpa-tirar" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      try { await api.sus.bpaExclude(row.noteId, reason); onChanged(); } finally { setBusy(false); }
    }}>
      <input className="input input-sm" autoFocus placeholder="Motivo (opcional)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>Tirar</button>
      <button type="button" className="btn btn-ghost btn-sm" aria-label="Cancelar" onClick={() => setOpen(false)}><X size={14} /></button>
    </form>
  );
};

/* ---------- Atendimentos ---------- */

const STATUS_TXT: Record<BpaRow["status"], [string, string]> = {
  pronto: ["Pronto", "badge-ok"],
  pendente: ["Pendente", "badge-warn"],
  fora: ["Fora do lote", "badge-neutral"],
};

const Atendimentos: React.FC<{ data: BpaProducao; onOpen: (id: string) => void; onChanged: () => void }> = ({ data, onOpen, onChanged }) => {
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.rows.filter((r) => {
      if (filtro === "alerta" ? !r.alerts.length : filtro !== "todos" && r.status !== filtro) return false;
      if (!term) return true;
      return `${r.patientName} ${r.professionalName} ${r.sigtap} ${r.sigtapName}`.toLowerCase().includes(term);
    });
  }, [data, filtro, q]);
  const pag = usePaginacao(rows, `${data.competencia}|${filtro}|${q}`, 25);
  const counts = {
    todos: data.rows.length,
    pronto: data.summary.ready,
    pendente: data.summary.pending,
    fora: data.summary.out,
    alerta: data.rows.filter((r) => r.alerts.length).length,
  };

  return (
    <div className="bpa-stack">
      <div className="bpa-filters">
        <div className="seg-tabs" role="tablist" aria-label="Filtrar atendimentos">
          {([["todos", "Todos"], ["pronto", "Prontos"], ["pendente", "Pendentes"], ["fora", "Fora do lote"], ["alerta", "Com aviso SIGTAP"]] as Array<[Filtro, string]>).map(([id, label]) => (
            <button key={id} type="button" className={`seg-tab${filtro === id ? " is-active" : ""}`} onClick={() => setFiltro(id)}>
              {label} <span className="seg-tab-count">{counts[id]}</span>
            </button>
          ))}
        </div>
        <label className="bpa-search">
          <Search size={15} />
          <input className="input" placeholder="Paciente, profissional ou procedimento" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      {data.summary.dateFromRecord > 0 && (
        <p className="bpa-hint">
          {plural(data.summary.dateFromRecord, "atendimento usa", "atendimentos usam")} o dia em que a evolução foi registrada, porque o profissional não marcou a data do atendimento (marcados com *).
        </p>
      )}
      <div className="data-table-wrap">
        <table className="data-table bpa-table">
          <thead>
            <tr>
              <th>Dia</th>
              <th>Paciente</th>
              <th>Procedimento</th>
              <th>Valor SUS</th>
              <th>Situação</th>
              <th aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {pag.itens.map((r) => (
              <tr key={r.noteId}>
                <td className="mono" title={r.dateFromRecord ? "Dia do registro da evolução" : "Dia do atendimento"}>
                  {dayBr(r.date)}{r.dateFromRecord ? "*" : ""}
                </td>
                <td>
                  <button type="button" className="bpa-link" onClick={() => onOpen(r.patientId)}>{r.patientName}</button>
                  <small>{r.professionalName || "Sem profissional"}</small>
                </td>
                <td>
                  <span className="mono">{r.sigtapFormatted}</span>{r.quantity > 1 ? <span className="mono"> × {r.quantity}</span> : null}
                  <small>{r.sigtapName}{r.retificado ? " · retificado por adendo" : ""}</small>
                </td>
                <td className="mono">{r.valueCents ? formatCurrency(r.valueCents) : "—"}</td>
                <td>
                  <span className={`badge ${STATUS_TXT[r.status][1]}`}>{STATUS_TXT[r.status][0]}</span>
                  {r.status === "fora" && r.excludedReason && <small>{r.excludedReason}</small>}
                  {r.alerts.map((a) => (
                    <small key={a.code} className={`bpa-alert is-${a.severity}`} title={a.message}>
                      {a.title}: {a.message}
                    </small>
                  ))}
                </td>
                <td>
                  <TirarDoLote row={r} onChanged={onChanged} />
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={6} className="bpa-empty-cell">
                  {data.rows.length ? "Nada neste filtro." : "Nenhuma evolução com procedimento SIGTAP nesta competência."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > pag.porPagina && (
        <Paginacao pagina={pag.pagina} paginas={pag.paginas} total={pag.total} porPagina={pag.porPagina} onPagina={pag.setPagina} onPorPagina={pag.setPorPagina} rotulo="atendimentos" />
      )}
    </div>
  );
};

/* ---------- Por profissional ---------- */

const CnsEditor: React.FC<{ id: string; value: string; onSaved: () => void }> = ({ id, value, onSaved }) => {
  const [cns, setCns] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => setCns(value), [value]);
  const dirty = cns.replace(/\D/g, "") !== value;
  return (
    <form className="bpa-cns" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      setErr("");
      try { await api.sus.updateBpaProfessionalCns(id, cns); onSaved(); } catch (x) { setErr(x instanceof ApiError ? x.message : "Não salvou."); } finally { setBusy(false); }
    }}>
      <input className="input input-sm mono" inputMode="numeric" maxLength={18} placeholder="CNS (15 dígitos)" value={cns} onChange={(e) => setCns(e.target.value)} aria-label="CNS do profissional" />
      {dirty && <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>Salvar</button>}
      {err && <small className="bpa-err">{err}</small>}
    </form>
  );
};

const Profissionais: React.FC<{ data: BpaProducao; onChanged: () => void }> = ({ data, onChanged }) => (
  <div className="bpa-stack">
    <p className="bpa-hint">
      Cada profissional ganha as próprias folhas no arquivo (a partir da 001, até 99 linhas por folha). O CBO vem do cadastro da equipe, em Configurações.
    </p>
    <div className="data-table-wrap">
      <table className="data-table bpa-table">
        <thead>
          <tr>
            <th>Profissional</th>
            <th>CNS</th>
            <th>CBO</th>
            <th>Prontos</th>
            <th>Pendentes</th>
            <th>Folhas</th>
            <th>Valor SUS</th>
          </tr>
        </thead>
        <tbody>
          {data.professionals.map((p) => (
            <tr key={p.professionalId || "_"}>
              <td><strong>{p.name}</strong></td>
              <td>{p.professionalId ? <CnsEditor id={p.professionalId} value={p.cns} onSaved={onChanged} /> : "—"}</td>
              <td className="mono">
                {p.cbo || (
                  <button type="button" className="bpa-link is-warn" onClick={() => navigate("/admin/configuracoes")}>Cadastrar CBO</button>
                )}
              </td>
              <td className="mono">{p.ready}</td>
              <td className="mono">{p.pending}</td>
              <td className="mono">{p.sheets}</td>
              <td className="mono">{formatCurrency(p.valueCents)}</td>
            </tr>
          ))}
          {!data.professionals.length && (
            <tr><td colSpan={7} className="bpa-empty-cell">Nenhum atendimento nesta competência.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  </div>
);

/* ---------- Regras por procedimento ---------- */

const RegraRow: React.FC<{ p: BpaProducao["procedures"][number]; carater: Array<[string, string]>; onSaved: () => void }> = ({ p, carater, onSaved }) => {
  const [rule, setRule] = useState<BpaRule>(p.rule);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);
  useEffect(() => setRule(p.rule), [p.rule]);
  const dirty = JSON.stringify(rule) !== JSON.stringify(p.rule);
  const set = (k: keyof BpaRule, v: string) => { setOk(false); setRule((r) => ({ ...r, [k]: v })); };
  return (
    <tr>
      <td>
        <span className="mono">{p.sigtapFormatted}</span>
        <small>{p.name}</small>
      </td>
      <td className="mono">{p.count}</td>
      <td>
        <select className="select select-sm" value={rule.carater} onChange={(e) => set("carater", e.target.value)} aria-label="Caráter do atendimento">
          <option value="">Em branco</option>
          {carater.map(([c, l]) => <option key={c} value={c}>{c} · {l}</option>)}
        </select>
      </td>
      {p.servicos.length > 0 ? (
        // A tabela SIGTAP diz quais pares valem: escolhe na lista, com nome.
        <td colSpan={2}>
          <select
            className={`select select-sm bpa-srv${rule.servico ? "" : " is-falta"}`}
            value={rule.servico ? `${rule.servico}|${rule.classificacao}` : ""}
            onChange={(e) => {
              const [srv = "", csf = ""] = e.target.value.split("|");
              setOk(false);
              setRule((r) => ({ ...r, servico: srv, classificacao: csf }));
            }}
            aria-label="Serviço e classificação"
          >
            <option value="">Obrigatório: escolha o serviço</option>
            {rule.servico && !p.servicos.some((s) => s.servico === rule.servico && s.classificacao === rule.classificacao) && (
              <option value={`${rule.servico}|${rule.classificacao}`}>{rule.servico}/{rule.classificacao} · não aceito pela tabela</option>
            )}
            {p.servicos.map((s) => (
              <option key={`${s.servico}${s.classificacao}`} value={`${s.servico}|${s.classificacao}`}>
                {s.servico}/{s.classificacao} · {s.classificacaoNome || s.servicoNome}
              </option>
            ))}
          </select>
        </td>
      ) : (
        <>
          <td><input className="input input-sm mono bpa-3" inputMode="numeric" maxLength={3} placeholder="000" value={rule.servico} onChange={(e) => set("servico", e.target.value)} aria-label="Serviço" /></td>
          <td><input className="input input-sm mono bpa-3" inputMode="numeric" maxLength={3} placeholder="000" value={rule.classificacao} onChange={(e) => set("classificacao", e.target.value)} aria-label="Classificação" /></td>
        </>
      )}
      <td><input className="input input-sm mono bpa-3" inputMode="numeric" maxLength={6} placeholder="1" value={rule.quantidade} onChange={(e) => set("quantidade", e.target.value)} aria-label="Quantidade" /></td>
      <td>
        {dirty && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => {
            setBusy(true);
            setErr("");
            try { await api.sus.saveBpaRule(p.sigtap, rule); setOk(true); onSaved(); } catch (x) { setErr(x instanceof ApiError ? x.message : "Não salvou."); } finally { setBusy(false); }
          }}>Salvar</button>
        )}
        {ok && !dirty && <small className="bpa-ok">Salvo</small>}
        {err && <small className="bpa-err">{err}</small>}
      </td>
    </tr>
  );
};

const Regras: React.FC<{ data: BpaProducao; onChanged: () => void }> = ({ data, onChanged }) => (
  <div className="bpa-stack">
    <p className="bpa-hint">
      Valores fixos que entram em toda linha do procedimento, como no tipo de produção do BPA. Deixe em branco o que a sua secretaria não pede. Quando a tabela SIGTAP exige serviço e classificação, aparece a lista só com os pares aceitos; escolha um que o CNES da clínica tenha habilitado.
    </p>
    <div className="data-table-wrap">
      <table className="data-table bpa-table bpa-rules">
        <thead>
          <tr>
            <th>Procedimento</th>
            <th>No mês</th>
            <th>Caráter do atendimento</th>
            <th>Serviço</th>
            <th>Classificação</th>
            <th>Quantidade</th>
            <th aria-label="Salvar" />
          </tr>
        </thead>
        <tbody>
          {data.procedures.map((p) => <RegraRow key={p.sigtap} p={p} carater={data.carater} onSaved={onChanged} />)}
          {!data.procedures.length && (
            <tr><td colSpan={7} className="bpa-empty-cell">Cadastre o código SUS nos Serviços ou registre uma evolução com procedimento SIGTAP.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  </div>
);

/* ---------- Remessas ---------- */

const Remessas: React.FC<{ data: BpaProducao; onChanged: () => void }> = ({ data, onChanged }) => {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  if (!data.remessas.length) {
    return (
      <div className="panel bpa-empty">
        <strong>Nenhum arquivo gerado em {compLabel(data.competencia).toLowerCase()}</strong>
        <span>Cada vez que você gera, a Attria guarda o arquivo exato, para baixar de novo quando precisar.</span>
      </div>
    );
  }
  return (
    <div className="bpa-stack">
      {err && <p className="bpa-note is-err">{err}</p>}
      <div className="data-table-wrap">
        <table className="data-table bpa-table">
          <thead>
            <tr>
              <th>Versão</th>
              <th>Gerado</th>
              <th>Linhas</th>
              <th>Folhas</th>
              <th>Controle</th>
              <th>Valor SUS</th>
              <th>Entrega</th>
              <th aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {data.remessas.map((r, i) => (
              <tr key={r.id}>
                <td>
                  <strong>v{r.versao}</strong>
                  {i === 0 && <small>mais recente</small>}
                </td>
                <td>
                  {whenBr(r.createdAt)}
                  <small>{r.createdBy}</small>
                </td>
                <td className="mono">{r.recordCount}</td>
                <td className="mono">{r.sheetCount}</td>
                <td className="mono">{r.control}</td>
                <td className="mono">{formatCurrency(r.valueCents)}</td>
                <td>
                  {r.sentAt ? (
                    <>
                      <span className="badge badge-ok">Entregue</span>
                      <small>{whenBr(r.sentAt)}{r.sentBy ? ` · ${r.sentBy}` : ""}</small>
                    </>
                  ) : (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === r.id} onClick={async () => {
                      setBusy(r.id);
                      setErr("");
                      try { await api.sus.bpaMarkSent(r.id); onChanged(); } catch (x) { setErr(x instanceof ApiError ? x.message : "Não marcou."); } finally { setBusy(""); }
                    }}>
                      <Send size={14} /> Marcar entregue
                    </button>
                  )}
                </td>
                <td>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={async () => {
                    setErr("");
                    try { await api.sus.bpaDownload(r.id, r.fileName); } catch (x) { setErr(x instanceof ApiError ? x.message : "Não baixou."); }
                  }}>
                    <Download size={14} /> Baixar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="bpa-hint">
        O arquivo sai no formato do BPA Magnético: Latin-1, linhas de 350 posições, cabeçalho com o campo de controle. Importe pelo menu de importação do BPA e transmita como de costume.
      </p>
    </div>
  );
};

/* ---------- Dados da remessa ---------- */

const DadosRemessa: React.FC<{ data: BpaProducao; onChanged: () => void }> = ({ data, onChanged }) => {
  const pref = data.prefeitura;
  const [form, setForm] = useState({ ...data.remessa.settings, destinationIndicator: data.remessa.settings.destinationIndicator || "M" });
  const [ibge, setIbge] = useState(pref?.municipioIbge || "");
  const [cnes, setCnes] = useState(data.clinic.cnes);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      if (cnes.replace(/\D/g, "") !== data.clinic.cnes) await api.sus.saveBpaCnes(cnes);
      const indicador = form.destinationIndicator === "E" ? "E" : "M";
      // Com prefeitura, o destino é dela; o resto (órgão responsável) é da clínica.
      if (pref) await api.sus.bpaSavePrefeitura(pref.id, { destinoNome: form.destinationName, destinoIndicador: indicador, municipioIbge: ibge });
      await api.sus.saveBpaSettings({ ...form, destinationIndicator: indicador });
      setMsg("Dados salvos.");
      onChanged();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel bpa-dados" onSubmit={save}>
      <p className="bpa-hint">
        Os mesmos dados que você preenche no BPA Magnético. Vão no cabeçalho do arquivo (órgão responsável e órgão de destino) e em toda linha (CNES).
        {pref && <> O órgão de destino é desta prefeitura: <strong>{pref.nome}</strong>. Cada prefeitura tem o seu.</>}
      </p>
      <div className="bpa-form-grid">
        <label className="field"><span className="field-label">CNES da clínica (7 dígitos)</span><input className="input mono" required inputMode="numeric" maxLength={9} value={cnes} onChange={(e) => setCnes(e.target.value)} /></label>
        <label className="field"><span className="field-label">Órgão responsável (até 30)</span><input className="input" required maxLength={30} value={form.responsibleName} onChange={(e) => set("responsibleName", e.target.value)} /></label>
        <label className="field"><span className="field-label">Sigla (até 6)</span><input className="input" required maxLength={6} value={form.responsibleAcronym} onChange={(e) => set("responsibleAcronym", e.target.value)} /></label>
        <label className="field"><span className="field-label">CPF ou CNPJ do responsável</span><input className="input mono" required inputMode="numeric" maxLength={18} value={form.responsibleDocument} onChange={(e) => set("responsibleDocument", e.target.value)} /></label>
        {pref && (
          <label className="field"><span className="field-label">Município da prefeitura (IBGE)</span><input className="input mono" inputMode="numeric" maxLength={7} placeholder="3143302" value={ibge} onChange={(e) => setIbge(e.target.value.replace(/\D/g, ""))} /></label>
        )}
        <label className="field"><span className="field-label">Órgão de destino (até 40)</span><input className="input" required maxLength={40} placeholder="Ex.: SECRETARIA MUNICIPAL DE SAUDE" value={form.destinationName} onChange={(e) => set("destinationName", e.target.value)} /></label>
        <label className="field"><span className="field-label">Gestão do destino</span>
          <select className="select" value={form.destinationIndicator} onChange={(e) => set("destinationIndicator", e.target.value)}>
            <option value="M">Municipal</option>
            <option value="E">Estadual</option>
          </select>
        </label>
        <label className="field"><span className="field-label">Versão do sistema (até 10)</span><input className="input mono" required maxLength={10} placeholder="PULSO" value={form.systemVersion} onChange={(e) => set("systemVersion", e.target.value)} /></label>
      </div>
      <div className="bpa-form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <Loader2 size={15} className="wa-spin" />} Salvar dados</button>
        {msg && <span className="bpa-ok" role="status">{msg}</span>}
        {err && <span className="bpa-err" role="alert">{err}</span>}
      </div>
    </form>
  );
};

/* ---------- Mapeamento (regra por campo, como no bpa_automatico) ---------- */

const ORIGEM_LABEL: Record<BpaOrigem, string> = { pulso: "Da Attria", fixo: "Valor fixo", vazio: "Deixar vazio" };

const Mapeamento: React.FC<{ data: BpaProducao; onChanged: () => void }> = ({ data, onChanged }) => {
  const pref = data.prefeitura!;
  const [map, setMap] = useState(pref.mapeamento);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const blocos = useMemo(() => {
    const m = new Map<string, typeof data.campos>();
    for (const c of data.campos) m.set(c.bloco, [...(m.get(c.bloco) || []), c]);
    return [...m.entries()];
  }, [data.campos]);
  const set = (key: string, patch: Partial<{ origem: BpaOrigem; valor: string }>) =>
    setMap((m) => ({ ...m, [key]: { ...(m[key] || { origem: "pulso", valor: "" }), ...patch } }));

  const save = async () => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const r = await api.sus.bpaSavePrefeitura(pref.id, { mapeamento: map });
      setMap(r.prefeitura.mapeamento);
      setMsg("Mapeamento salvo. Vale para o próximo arquivo desta prefeitura.");
      onChanged();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "Não foi possível salvar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel bpa-map">
      <p className="bpa-hint">
        De onde sai cada campo do BPA-I de <strong>{pref.nome}</strong>. Já vem pronto: a Attria preenche com o que está no sistema (ficha, evolução, regra do procedimento, consulta).
        Mude só se a prefeitura pedir diferente: valor fixo vale para todas as linhas; vazio deixa o campo em branco.
      </p>
      {blocos.map(([bloco, campos]) => (
        <div key={bloco} className="bpa-map-bloco">
          <h3>{bloco}</h3>
          <div className="data-table-wrap">
            <table className="data-table bpa-table">
              <thead>
                <tr>
                  <th>Campo</th>
                  <th>De onde vem</th>
                  <th>Valor</th>
                  <th>Na Attria</th>
                </tr>
              </thead>
              <tbody>
                {campos.map((c) => {
                  const r = map[c.key] || { origem: "pulso" as BpaOrigem, valor: "" };
                  return (
                    <tr key={c.key}>
                      <td><strong>{c.label}</strong></td>
                      <td>
                        <select className="select" value={r.origem} aria-label={`Origem de ${c.label}`} onChange={(e) => set(c.key, { origem: e.target.value as BpaOrigem, valor: e.target.value === "vazio" ? "" : r.valor })}>
                          <option value="pulso">{ORIGEM_LABEL.pulso}</option>
                          {c.fixo && <option value="fixo">{ORIGEM_LABEL.fixo}</option>}
                          {c.vazio && <option value="vazio">{ORIGEM_LABEL.vazio}</option>}
                        </select>
                      </td>
                      <td>
                        {r.origem === "vazio" || !c.fixo ? (
                          <span className="bpa-map-none">—</span>
                        ) : c.opcoes ? (
                          <select className="select" value={r.valor} aria-label={`Valor de ${c.label}`} onChange={(e) => set(c.key, { valor: e.target.value })}>
                            <option value="">{r.origem === "pulso" ? "Sem padrão" : "Escolha"}</option>
                            {c.opcoes.map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        ) : (
                          <input
                            className="input mono"
                            maxLength={c.max}
                            inputMode={c.num ? "numeric" : undefined}
                            placeholder={r.origem === "pulso" ? "Padrão quando faltar" : "Valor"}
                            value={r.valor}
                            aria-label={`Valor de ${c.label}`}
                            onChange={(e) => set(c.key, { valor: c.num ? e.target.value.replace(/\D/g, "") : e.target.value.toUpperCase() })}
                          />
                        )}
                      </td>
                      <td><small>{r.origem === "pulso" ? c.pulso : r.origem === "fixo" ? "Mesmo valor em toda linha" : "Fica em branco no arquivo"}</small></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      <div className="bpa-form-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy && <Loader2 size={15} className="wa-spin" />} Salvar mapeamento</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setMap(pref.mapeamento)}>Desfazer mudanças</button>
        {msg && <span className="bpa-ok" role="status">{msg}</span>}
        {err && <span className="bpa-err" role="alert">{err}</span>}
      </div>
    </div>
  );
};

export default AdminBpa;
