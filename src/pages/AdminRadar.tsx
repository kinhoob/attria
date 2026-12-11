import { Paginacao, usePaginacao } from "../components/Paginacao";
import React, { useCallback, useEffect, useState } from "react";
import { ClinicIcon, type ClinicTone } from "../components/ClinicStat";
import type { ClinicIconName } from "../lib/clinic-icons";
import {
  Check,
  CheckCircle2,
  Copy,
  MessageCircle,
  RefreshCw,
  Send,
  XCircle,
} from "lucide-react";
import { api, ApiError, formatCurrency, formatDateBr, type AdminContextResponse } from "../lib/api";
import { navigate } from "../lib/router";

interface RecoveryItem {
  id: string;
  queueType: "anti_noshow" | "stalled_proposal" | "overdue_return";
  urgency?: string;
  patientId: string;
  patientName: string;
  patientPhone: string;
  appointmentId?: string | null;
  proposalId?: string | null;
  title: string;
  subtitle: string;
  reason: string;
  potentialCents: number;
  depositCents?: number;
  confirmUrl?: string;
  proposalUrl?: string;
  scriptTitle?: string;
  script?: string;
  scriptText?: string;
  whatsappUrl?: string;
}

interface RecoveryHistoryItem {
  id: string;
  patientName?: string;
  queueType: string;
  status: string;
  recoveredCents: number;
  createdAt: string;
  notes?: string;
}

interface RecoveryPayload {
  summary: {
    totalAtRiskCents: number;
    antiNoshowCents: number;
    antiNoshowCount: number;
    stalledProposalsCents: number;
    stalledProposalsCount: number;
    overdueReturnsCents: number;
    overdueReturnsCount: number;
    totalItems: number;
    recovered30dCents: number;
    recoveredTotalCents: number;
    recoveredCount: number;
  };
  queues: {
    antiNoshow: RecoveryItem[];
    stalledProposals: RecoveryItem[];
    overdueReturns: RecoveryItem[];
  };
  /** O servidor devolve "history"; "recentActions" era o nome antigo que a tela esperava. */
  history?: RecoveryHistoryItem[];
  recentActions?: RecoveryHistoryItem[];
}

const QUEUE_LABEL: Record<string, string> = {
  anti_noshow: "Anti-No-Show",
  stalled_proposal: "Orçamento parado",
  overdue_return: "Retorno vencido",
};

type RadarTab = "antiNoshow" | "stalledProposals" | "overdueReturns" | "history";

export const AdminRadar: React.FC<{
  context: AdminContextResponse | null;
  onRefreshContext?: () => void;
}> = ({ context, onRefreshContext }) => {
  const [data, setData] = useState<RecoveryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<RadarTab>("antiNoshow");
  const [scripts, setScripts] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string; conversationId?: string } | null>(null);
  const [waOnline, setWaOnline] = useState<boolean | null>(null);

  useEffect(() => {
    api.whatsapp
      .status()
      .then((st) => setWaOnline(st.status === "connected"))
      .catch(() => setWaOnline(null));
  }, [context?.clinic?.id]);

  const loadRadar = useCallback(async () => {
    setLoading(true);
    try {
      const res = (await api.growth.getRecovery()) as unknown as RecoveryPayload;
      setData(res);
      const map: Record<string, string> = {};
      [
        ...(res.queues?.antiNoshow || []),
        ...(res.queues?.stalledProposals || []),
        ...(res.queues?.overdueReturns || []),
      ].forEach((it) => {
        if (it.script) map[it.id] = it.script;
      });
      setScripts(map);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRadar();
  }, [loadRadar, context?.clinic?.id]);

  const handleCopy = (item: RecoveryItem) => {
    const text = scripts[item.id] ?? item.scriptText ?? item.script ?? "";
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(item.id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const flash = (tone: "ok" | "err", text: string, conversationId?: string) => {
    setNotice({ tone, text, conversationId });
    window.setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 6000);
  };

  // Manda pela conversa da Attria: fica registrada, a resposta do paciente cai em Conversas e o contato entra no histórico.
  const handleSend = async (item: RecoveryItem) => {
    const text = (scripts[item.id] ?? item.scriptText ?? item.script ?? "").trim();
    if (!text) return flash("err", "Escreva a mensagem antes de enviar.");
    setBusyId(item.id);
    try {
      const res = await api.whatsapp.recoverySend({
        patientId: item.patientId,
        queueType: item.queueType,
        text,
        appointmentId: item.appointmentId || null,
        proposalId: item.proposalId || null,
        potentialCents: item.potentialCents,
        scriptTitle: item.scriptTitle,
      });
      flash("ok", `Enviada para ${item.patientName.split(" ")[0]}. A resposta chega em Conversas.`, res.conversationId);
      await loadRadar();
      onRefreshContext?.();
    } catch (err) {
      const convId = err instanceof ApiError ? (err.details as { conversationId?: string } | undefined)?.conversationId : undefined;
      flash("err", err instanceof ApiError ? `Não saiu: ${err.message}` : "Não foi possível enviar.", convId);
    } finally {
      setBusyId(null);
    }
  };

  const handleLogOutcome = async (
    item: RecoveryItem,
    outcome: "contacted" | "recovered" | "dismissed",
  ) => {
    setBusyId(item.id);
    try {
      await api.growth.logRecoveryAction({
        patientId: item.patientId,
        appointmentId: item.appointmentId || undefined,
        proposalId: item.proposalId || undefined,
        queueType: item.queueType,
        channel: "whatsapp",
        status: outcome,
        potentialCents: item.potentialCents,
        recoveredCents: outcome === "recovered" ? item.potentialCents : 0,
        messageText: scripts[item.id] ?? item.scriptText ?? item.script ?? "",
      });
      await loadRadar();
      onRefreshContext?.();
    } finally {
      setBusyId(null);
    }
  };

  const summary = data?.summary;
  const historyItems = data?.history || data?.recentActions || [];
  const activeItems =
    tab === "antiNoshow"
      ? data?.queues?.antiNoshow || []
      : tab === "stalledProposals"
        ? data?.queues?.stalledProposals || []
        : tab === "overdueReturns"
          ? data?.queues?.overdueReturns || []
          : [];
  const pagHist = usePaginacao(historyItems, tab, 15);
  const pagAtivo = usePaginacao(activeItems, tab, 10);

  return (
    <div className="radar-page">
      <div className="page-head">
        <div>
          <span className="page-eyebrow">Radar de recuperação · Dinheiro na mesa</span>
          <h1 className="page-title">Radar de recuperação</h1>
          <p className="page-sub">
            Três filas ordenadas pelo maior retorno imediato: sinal pendente antes da falta, orçamentos parados e retornos vencidos.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={loadRadar}>
            <RefreshCw size={15} /> Recalcular filas
          </button>
        </div>
      </div>

      {notice && (
        <div className={`radar-notice radar-notice-${notice.tone}`} role={notice.tone === "err" ? "alert" : "status"}>
          <span>{notice.text}</span>
          {notice.conversationId && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(`/admin/conversas?c=${encodeURIComponent(notice.conversationId || "")}`)}>
              Abrir conversa
            </button>
          )}
        </div>
      )}

      {waOnline === false && (
        <div className="radar-notice radar-notice-warn" role="status">
          <span>O WhatsApp da clínica não está conectado: a mensagem fica na conversa como não enviada até você conectar.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/admin/configuracoes#whatsapp")}>
            Conectar
          </button>
        </div>
      )}

      <div className="radar-impact-grid">
        <div className="panel" style={{ padding: 20 }}>
          <div className="page-eyebrow">Dinheiro em risco agora</div>
          <div className="radar-big-num">{formatCurrency(summary?.totalAtRiskCents || 0)}</div>
          <div className="cpill-list">
            {(
              [
                ["calendarX", "ambar", "Faltas a evitar", summary?.antiNoshowCents || 0],
                ["clipboard", "lilas", "Orçamentos parados", summary?.stalledProposalsCents || 0],
                ["repeat", "agua", "Retornos atrasados", summary?.overdueReturnsCents || 0],
              ] as Array<[ClinicIconName, ClinicTone, string, number]>
            ).map(([ic, tone, lbl, cents]) => {
              const tot = summary?.totalAtRiskCents || 0;
              const share = tot > 0 ? Math.round((cents / tot) * 100) : 0;
              return (
                <div key={lbl} className={`cpill t-${tone}`}>
                  <ClinicIcon name={ic} tone={tone} size={38} />
                  <span className="cpill-main">
                    <span className="cpill-label">{lbl}</span>
                    <strong className="cpill-val">{formatCurrency(cents)}</strong>
                  </span>
                  <span className="cpill-pct">{share}%</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="panel panel-action" style={{ padding: 20 }}>
          <div className="page-eyebrow" style={{ color: "rgba(255,255,255,0.8)" }}>
            Recuperado pelo Radar (30d)
          </div>
          <div className="radar-big-num" style={{ color: "#ffffff" }}>
            {formatCurrency(summary?.recovered30dCents || 0)}
          </div>
          <div className="radar-saved-meta" style={{ color: "rgba(255,255,255,0.85)" }}>
            {summary?.recoveredCount || 0} pacientes salvos de volta para a agenda · Total acumulado:{" "}
            <strong>{formatCurrency(summary?.recoveredTotalCents || 0)}</strong>
          </div>
        </div>
      </div>

      <div className="seg-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "antiNoshow"}
          className={`seg-tab${tab === "antiNoshow" ? " is-active" : ""}`}
          onClick={() => setTab("antiNoshow")}
        >
          Anti-No-Show 24h
          <span className="seg-tab-count">{summary?.antiNoshowCount || 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "stalledProposals"}
          className={`seg-tab${tab === "stalledProposals" ? " is-active" : ""}`}
          onClick={() => setTab("stalledProposals")}
        >
          Orçamentos Parados
          <span className="seg-tab-count">{summary?.stalledProposalsCount || 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overdueReturns"}
          className={`seg-tab${tab === "overdueReturns" ? " is-active" : ""}`}
          onClick={() => setTab("overdueReturns")}
        >
          Retornos Vencidos
          <span className="seg-tab-count">{summary?.overdueReturnsCount || 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          className={`seg-tab${tab === "history" ? " is-active" : ""}`}
          onClick={() => setTab("history")}
        >
          Histórico
          <span className="seg-tab-count">{historyItems.length}</span>
        </button>
      </div>

      {loading && !data ? (
        <div className="panel" style={{ padding: 24, color: "var(--tinta-2)" }}>
          Analisando oportunidades de recuperação...
        </div>
      ) : tab === "history" ? (
        <div className="radar-list">
          {historyItems.length === 0 ? (
            <div className="panel" style={{ padding: 24, color: "var(--tinta-2)" }}>
              Nenhuma ação registrada ainda.
            </div>
          ) : (
            pagHist.itens.map((act) => (
              <div key={act.id} className="radar-history-row">
                <div>
                  <strong>{act.patientName || "Paciente"}</strong> · {QUEUE_LABEL[act.queueType] || act.queueType}
                  <div style={{ fontSize: 12, color: "var(--tinta-2)" }}>
                    {formatDateBr(act.createdAt)}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  {act.recoveredCents > 0 && (
                    <span className="mono" style={{ fontWeight: 700, color: "var(--ok)" }}>
                      +{formatCurrency(act.recoveredCents)}
                    </span>
                  )}
                  <span
                    className={`badge ${act.status === "recovered" ? "badge-ok" : "badge-neutral"}`}
                  >
                    {act.status === "recovered"
                      ? "Recuperado"
                      : act.status === "contacted"
                        ? "Contatado"
                        : "Dispensado"}
                  </span>
                </div>
              </div>
            ))
          )}
          <Paginacao pagina={pagHist.pagina} paginas={pagHist.paginas} total={pagHist.total} porPagina={pagHist.porPagina} onPagina={pagHist.setPagina} onPorPagina={pagHist.setPorPagina} rotulo="ações" />
        </div>
      ) : (
        <div className="radar-list">
          {activeItems.length === 0 ? (
            <div className="panel" style={{ padding: 24, color: "var(--tinta-2)" }}>
              Fila limpa nesta categoria. Nenhum dinheiro parado aqui agora.
            </div>
          ) : (
            pagAtivo.itens.map((item) => (
              <article key={item.id} className="radar-item">
                <div className="radar-item-head">
                  <div className="radar-item-who">
                    <span className="radar-patient-btn">{item.patientName}</span>
                    <div className="radar-item-sub">
                      {item.title} · {item.subtitle}
                    </div>
                  </div>
                  <div className="radar-item-value-box">
                    <div className="radar-item-money">{formatCurrency(item.potentialCents)}</div>
                    <span className="badge badge-warn">{item.reason}</span>
                  </div>
                </div>

                <div className="radar-script-wrap">
                  <div className="radar-script-head">
                    <span className="radar-script-title">
                      {item.scriptTitle || "Mensagem pronta para o WhatsApp"}
                    </span>
                  </div>
                  <textarea
                    className="radar-script-textarea"
                    rows={3}
                    value={scripts[item.id] ?? item.scriptText ?? item.script ?? ""}
                    onChange={(e) => setScripts({ ...scripts, [item.id]: e.target.value })}
                  />
                </div>

                <div className="radar-actions-row">
                  <div className="radar-actions-group">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => void handleSend(item)}
                      title="Manda pelo WhatsApp da clínica. Fica registrado na conversa e no histórico."
                    >
                      <MessageCircle size={14} /> Enviar pelo WhatsApp
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleCopy(item)}
                    >
                      {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
                      {copiedId === item.id ? "Copiado" : "Copiar script"}
                    </button>
                  </div>

                  <div className="radar-actions-group">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => handleLogOutcome(item, "contacted")}
                    >
                      <Send size={14} /> Registrar contato
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => handleLogOutcome(item, "recovered")}
                    >
                      <CheckCircle2 size={14} /> Marcar recuperado
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => handleLogOutcome(item, "dismissed")}
                      title="Dispensar"
                    >
                      <XCircle size={14} />
                    </button>
                  </div>
                </div>
              </article>
            ))
          )}
          <Paginacao pagina={pagAtivo.pagina} paginas={pagAtivo.paginas} total={pagAtivo.total} porPagina={pagAtivo.porPagina} onPagina={pagAtivo.setPagina} onPorPagina={pagAtivo.setPorPagina} rotulo="na fila" />
        </div>
      )}
    </div>
  );
};
