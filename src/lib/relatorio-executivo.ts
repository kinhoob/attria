/**
 * Modelo de Relatório Executivo A4 (PDF/Impressão).
 * Mesmo modelo do ZapFlow OS (src/lib/executive-report-pdf.ts), que veio do
 * relatório de marcação da Secretaria de Saúde. Aqui, com os números da clínica.
 */
import type { MonthReport } from "./api";
import { escapeHtml, openHtmlPrintWindow } from "./a4-print";

const TEAL = "#0D9488";
const TEXT_PRIMARY = "#0F172A";
const TEXT_SECONDARY = "#334155";
const TEXT_LABEL = "#64748B";
const BORDER_SEP = "#E2E8F0";
const BG_SUBTLE = "#F8FAFC";

type KpiItem = {
  label: string;
  value: string;
  sub?: string;
  trend?: "up" | "down" | "flat";
  trendLabel?: string;
};

type DonutItem = { label: string; value: number; color: string };
type BarItem = { label: string; value: number; formatted?: string };

type ReportSection = {
  kicker: string;
  title: string;
  kpis?: KpiItem[];
  donut?: { title: string; items: DonutItem[]; centerLabel?: string; centerValue?: string };
  bars?: { title: string; items: BarItem[] };
  table?: { title?: string; columns: string[]; rows: string[][] };
  insights?: string[];
};

export type ExecutiveReportSpec = {
  workspaceName: string;
  reportTitle: string;
  subtitle: string;
  periodLabel: string;
  sections: ReportSection[];
};

const money = (cents: number) => (Number(cents || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (v: number) => Number(v || 0).toLocaleString("pt-BR");

function trunc(s: string, max: number) {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function buildDonutSvg(items: DonutItem[], centerValue?: string, centerLabel = "TOTAL"): string {
  const svgW = 220;
  const chartH = 114;
  const innerR = 30;
  const outerR = 48;
  const cx = svgW / 2;
  const cy = chartH / 2 + 4;
  const total = items.reduce((s, d) => s + d.value, 0) || 1;
  const active = items.filter((d) => d.value > 0);
  const legendStartY = chartH + 12;
  const totalH = legendStartY + Math.max(1, active.length) * 14 + 8;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${totalH}" width="220" height="${totalH}" style="display:block">`;
  let angle = -Math.PI / 2;
  if (active.length === 0) {
    svg += `<circle cx="${cx}" cy="${cy}" r="${(innerR + outerR) / 2}" fill="none" stroke="${BORDER_SEP}" stroke-width="${outerR - innerR}"/>`;
  } else if (active.length === 1) {
    svg += `<circle cx="${cx}" cy="${cy}" r="${(innerR + outerR) / 2}" fill="none" stroke="${active[0].color}" stroke-width="${outerR - innerR}"/>`;
  } else {
    for (const item of active) {
      const slice = (item.value / total) * Math.PI * 2;
      const x1o = cx + outerR * Math.cos(angle);
      const y1o = cy + outerR * Math.sin(angle);
      const x2o = cx + outerR * Math.cos(angle + slice);
      const y2o = cy + outerR * Math.sin(angle + slice);
      const x1i = cx + innerR * Math.cos(angle + slice);
      const y1i = cy + innerR * Math.sin(angle + slice);
      const x2i = cx + innerR * Math.cos(angle);
      const y2i = cy + innerR * Math.sin(angle);
      const large = slice > Math.PI ? 1 : 0;
      svg += `<path d="M ${x1o} ${y1o} A ${outerR} ${outerR} 0 ${large} 1 ${x2o} ${y2o} L ${x1i} ${y1i} A ${innerR} ${innerR} 0 ${large} 0 ${x2i} ${y2i} Z" fill="${item.color}"/>`;
      angle += slice;
    }
  }
  const center = centerValue ?? items.reduce((s, d) => s + d.value, 0).toLocaleString("pt-BR");
  svg += `<text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="${center.length > 9 ? 10 : 15}" font-weight="800" fill="${TEXT_PRIMARY}" font-family="system-ui,sans-serif">${escapeHtml(center)}</text>`;
  svg += `<text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="8" fill="${TEXT_LABEL}" font-family="system-ui,sans-serif">${escapeHtml(centerLabel)}</text>`;

  let ly = legendStartY;
  for (const item of active) {
    const pct = ((item.value / total) * 100).toFixed(1).replace(".", ",");
    svg += `<rect x="8" y="${ly - 8}" width="8" height="8" rx="1.5" fill="${item.color}"/>`;
    svg += `<text x="22" y="${ly}" font-size="8.5" fill="${TEXT_SECONDARY}" font-family="system-ui,sans-serif">${escapeHtml(trunc(item.label, 24))} (${pct}%)</text>`;
    ly += 14;
  }
  svg += "</svg>";
  return svg;
}

function buildBarsSvg(items: BarItem[]): string {
  const list = items.slice(0, 8);
  const maxVal = Math.max(1, ...list.map((i) => i.value));
  const rowH = 26;
  const h = Math.max(40, list.length * rowH + 10);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 ${h}" width="100%" height="${h}" style="display:block">`;
  if (!list.length) {
    svg += `<text x="0" y="22" font-size="10" fill="${TEXT_LABEL}" font-family="system-ui,sans-serif">Sem dados no período.</text>`;
  }
  list.forEach((it, idx) => {
    const y = idx * rowH + 6;
    const w = it.value > 0 ? Math.max(6, Math.round((it.value / maxVal) * 180)) : 0;
    svg += `<text x="0" y="${y + 12}" font-size="9.5" fill="${TEXT_SECONDARY}" font-family="system-ui,sans-serif">${escapeHtml(trunc(it.label, 22))}</text>`;
    svg += `<rect x="132" y="${y + 2}" width="180" height="12" rx="6" fill="#F1F5F9"/>`;
    if (w) svg += `<rect x="132" y="${y + 2}" width="${w}" height="12" rx="6" fill="${TEAL}"/>`;
    svg += `<text x="320" y="${y + 12}" font-size="9.5" font-weight="700" fill="${TEXT_PRIMARY}" font-family="ui-monospace,monospace">${escapeHtml(it.formatted ?? String(it.value))}</text>`;
  });
  svg += "</svg>";
  return svg;
}

function renderKpiCard(k: KpiItem): string {
  const pillBg = k.trend === "up" ? "#F0FDF4" : k.trend === "down" ? "#FEF2F2" : BG_SUBTLE;
  const pillColor = k.trend === "up" ? "#16A34A" : k.trend === "down" ? "#DC2626" : TEXT_LABEL;
  return `<div class="kpi">
    <div class="kpi-top">
      <span class="kpi-label">${escapeHtml(k.label)}</span>
      ${k.trendLabel ? `<span class="kpi-pill" style="background:${pillBg};color:${pillColor};">${escapeHtml(k.trendLabel)}</span>` : ""}
    </div>
    <div class="kpi-val">${escapeHtml(k.value)}</div>
    ${k.sub ? `<div class="kpi-sub">${escapeHtml(k.sub)}</div>` : ""}
  </div>`;
}

function renderTable(columns: string[], rows: string[][]): string {
  // Coluna de texto fica à esquerda; números e valores, à direita.
  const isNum = (v: string) => /^[-+]?(R\$\s?)?[\d.,%×\s-]+$/.test(String(v).trim());
  const right = columns.map((_, i) => i > 0 && rows.length > 0 && rows.every((r) => !r[i] || isNum(r[i])));
  const head = columns.map((c, i) => `<th${right[i] ? ' class="r"' : ""}>${escapeHtml(c)}</th>`).join("");
  const body = rows.length
    ? rows.map((r) => `<tr>${r.map((cell, i) => `<td${right[i] ? ' class="r"' : i === 0 && /^[\d.-]+$/.test(cell) ? ' class="nw"' : ""}>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="${columns.length}" style="color:${TEXT_LABEL};text-align:center;padding:16px;">Nenhum registro encontrado.</td></tr>`;
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export function buildExecutiveReportHtml(spec: ExecutiveReportSpec): string {
  const now = new Date();
  const dateStr = now.toLocaleDateString("pt-BR");
  const timeStr = now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const totalPages = 1 + spec.sections.length;

  const coverPage = `
  <section class="page cover">
    <div class="cover-bar"></div>
    <svg width="78" height="78" viewBox="0 0 90 90" style="margin-bottom:28px" aria-hidden="true">
      <rect x="15" y="15" width="48" height="48" rx="8" fill="${TEAL}" opacity="0.22" transform="rotate(45 39 39)" />
      <rect x="27" y="27" width="48" height="48" rx="8" fill="${TEAL}" opacity="0.34" transform="rotate(45 51 51)" />
    </svg>
    <div class="cover-kicker">${escapeHtml(spec.workspaceName.toUpperCase())} · RELATÓRIO EXECUTIVO</div>
    <h1 class="cover-title">${escapeHtml(spec.reportTitle)}</h1>
    <p class="cover-sub">${escapeHtml(spec.subtitle)}</p>
    <div class="cover-meta">
      <div><span>PERÍODO DE REFERÊNCIA</span><strong>${escapeHtml(spec.periodLabel)}</strong></div>
      <div><span>EMITIDO EM</span><strong>${dateStr} às ${timeStr}</strong></div>
      <div><span>ORIGEM DOS DADOS</span><strong>Agenda e Financeiro da Attria</strong></div>
      <div><span>SEÇÕES</span><strong>${spec.sections.length} cadernos analíticos</strong></div>
    </div>
    <div class="page-footer">
      <span>${escapeHtml(spec.reportTitle)}</span>
      <span>Página 1 de ${totalPages}</span>
      <span>${dateStr} ${timeStr}</span>
    </div>
  </section>`;

  const sectionPages = spec.sections
    .map((sec, idx) => {
      const pageNum = idx + 2;
      const isLast = idx === spec.sections.length - 1;
      return `
      <section class="page ${isLast ? "last" : ""}">
        <div class="page-header">
          <div class="page-header-row">
            <span>${escapeHtml(spec.workspaceName.toUpperCase())} — GESTÃO DA CLÍNICA</span>
            <span>${escapeHtml(sec.kicker)}</span>
          </div>
          <div class="sep"></div>
        </div>

        <div class="sec-title">
          <div class="sec-kicker">${escapeHtml(sec.kicker)}</div>
          <h2>${escapeHtml(sec.title)}</h2>
        </div>

        ${sec.kpis?.length ? `<div class="kpi-grid">${sec.kpis.map(renderKpiCard).join("")}</div>` : ""}

        ${
          sec.donut || sec.bars
            ? `<div class="charts-row">
          ${sec.donut ? `<div class="chart-box"><div class="chart-title">${escapeHtml(sec.donut.title)}</div>${buildDonutSvg(sec.donut.items, sec.donut.centerValue, sec.donut.centerLabel)}</div>` : ""}
          ${sec.bars ? `<div class="chart-box grow"><div class="chart-title">${escapeHtml(sec.bars.title)}</div>${buildBarsSvg(sec.bars.items)}</div>` : ""}
        </div>`
            : ""
        }

        ${
          sec.table
            ? `<div class="table-wrap">
          ${sec.table.title ? `<div class="chart-title">${escapeHtml(sec.table.title)}</div>` : ""}
          ${renderTable(sec.table.columns, sec.table.rows)}
        </div>`
            : ""
        }

        ${
          sec.insights?.length
            ? `<div class="insights">
          <div class="insights-title">INSIGHTS EXECUTIVOS</div>
          ${sec.insights.map((txt) => `<p><span>▪</span><span>${escapeHtml(txt)}</span></p>`).join("")}
        </div>`
            : ""
        }

        <div class="page-footer">
          <span>${escapeHtml(spec.reportTitle)}</span>
          <span>Página ${pageNum} de ${totalPages}</span>
          <span>${dateStr} ${timeStr}</span>
        </div>
      </section>`;
    })
    .join("");

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(spec.reportTitle)}</title>
  <style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #e2e8f0;
      color: ${TEXT_PRIMARY};
      font-family: 'Plus Jakarta Sans', Inter, system-ui, -apple-system, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      width: 210mm;
      min-height: 297mm;
      margin: 18px auto;
      padding: 18mm 18mm 26mm;
      background: #ffffff;
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 16px;
      box-shadow: 0 8px 28px rgba(15, 23, 42, 0.14);
      page-break-after: always;
    }
    .page.last { page-break-after: auto; }
    .cover { justify-content: center; padding-left: 24mm; }
    .cover-bar { position: absolute; left: 0; top: 0; bottom: 0; width: 10mm; background: ${TEAL}; }
    .cover-kicker { font-size: 10px; font-weight: 700; letter-spacing: 2px; color: ${TEAL}; text-transform: uppercase; margin-bottom: 10px; }
    .cover-title { font-size: 32px; font-weight: 800; letter-spacing: -0.6px; margin: 0 0 12px; color: ${TEXT_PRIMARY}; line-height: 1.15; }
    .cover-sub { font-size: 14px; color: ${TEXT_SECONDARY}; margin: 0 0 32px; max-width: 56ch; line-height: 1.55; }
    .cover-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 16px 24px; padding-top: 20px; border-top: 1px solid ${BORDER_SEP}; }
    .cover-meta span { display: block; font-size: 9px; font-weight: 700; letter-spacing: 1px; color: ${TEXT_LABEL}; }
    .cover-meta strong { display: block; font-size: 13px; color: ${TEXT_PRIMARY}; margin-top: 3px; }
    .page-header-row { display: flex; justify-content: space-between; font-size: 9px; color: ${TEXT_LABEL}; font-weight: 600; letter-spacing: 0.4px; }
    .sep { height: 1px; background: ${BORDER_SEP}; margin-top: 7px; }
    .sec-title { border-left: 3px solid ${TEAL}; padding-left: 12px; }
    .sec-kicker { font-size: 9.5px; letter-spacing: 1.8px; color: ${TEAL}; text-transform: uppercase; font-weight: 700; }
    .sec-title h2 { margin: 2px 0 0; font-size: 21px; font-weight: 800; letter-spacing: -0.4px; color: ${TEXT_PRIMARY}; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
    .kpi { border: 1px solid ${BORDER_SEP}; border-radius: 10px; padding: 12px; background: ${BG_SUBTLE}; }
    .kpi-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px; }
    .kpi-label { font-size: 10px; font-weight: 600; color: ${TEXT_LABEL}; }
    .kpi-pill { font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 999px; white-space: nowrap; }
    .kpi-val { font-size: 18px; font-weight: 800; color: ${TEXT_PRIMARY}; font-variant-numeric: tabular-nums; }
    .kpi-sub { font-size: 10px; color: ${TEXT_LABEL}; margin-top: 2px; }
    .charts-row { display: flex; gap: 14px; align-items: stretch; }
    .chart-box { border: 1px solid ${BORDER_SEP}; border-radius: 10px; padding: 14px; background: #ffffff; }
    .chart-box.grow { flex: 1; }
    .chart-title { font-size: 11px; font-weight: 700; color: ${TEXT_SECONDARY}; margin-bottom: 10px; text-transform: uppercase; letter-spacing: 0.6px; }
    table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
    thead th { text-align: left; background: #F1F5F9; color: ${TEXT_SECONDARY}; padding: 8px 10px; font-weight: 700; border-bottom: 1px solid #CBD5E1; }
    tbody td { padding: 8px 10px; border-bottom: 1px solid ${BORDER_SEP}; color: ${TEXT_PRIMARY}; font-variant-numeric: tabular-nums; }
    th.r, td.r { text-align: right; }
    td.nw { white-space: nowrap; }
    .insights { margin-top: auto; padding: 14px 18px; background: ${BG_SUBTLE}; border-radius: 0 8px 8px 0; border-left: 3px solid ${TEAL}; }
    .insights-title { font-size: 9.5px; font-weight: 800; letter-spacing: 1.4px; color: ${TEAL}; margin-bottom: 6px; }
    .insights p { margin: 0 0 5px; font-size: 11.5px; color: ${TEXT_SECONDARY}; line-height: 1.55; display: flex; gap: 8px; }
    .insights p span:first-child { color: ${TEAL}; }
    .page-footer { position: absolute; bottom: 12mm; left: 18mm; right: 18mm; border-top: 1px solid ${BORDER_SEP}; padding-top: 7px; display: flex; justify-content: space-between; font-size: 9px; color: ${TEXT_LABEL}; }
    @media print {
      html, body { background: #ffffff; }
      .page { margin: 0; box-shadow: none; }
    }
  </style>
</head>
<body>
  ${coverPage}
  ${sectionPages}
</body>
</html>`;
}

// ---------------------------------------------------------------- Relatório do mês da clínica

/** Variação contra o mês anterior. `lowerIsBetter` para faltas e despesas. */
export function compare(cur: number, prev: number, lowerIsBetter = false): { trend: "up" | "down" | "flat"; label: string } {
  if (!prev && !cur) return { trend: "flat", label: "igual" };
  if (!prev) return { trend: lowerIsBetter ? "down" : "up", label: "novo" };
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  if (pct === 0) return { trend: "flat", label: "igual" };
  const good = lowerIsBetter ? pct < 0 : pct > 0;
  return { trend: good ? "up" : "down", label: `${pct > 0 ? "+" : ""}${pct}%` };
}

const pct = (v: number) => `${String(v).replace(".", ",")}%`;

export function buildMonthReportSpec(r: MonthReport, clinicName: string): ExecutiveReportSpec {
  const s = r.summary;
  const p = r.previous.summary;
  const prevShort = r.previous.label.split(" de ")[0];
  const vs = (cur: number, prev: number, low = false) => {
    const c = compare(cur, prev, low);
    return { trend: c.trend, trendLabel: `${c.label} vs ${prevShort.slice(0, 3)}` };
  };
  const totalProd = r.byPayer.reduce((n, x) => n + x.producedCents, 0);
  const particular = r.byPayer.find((x) => !x.contractId)?.producedCents || 0;
  const topProf = r.byProfessional[0];
  const topService = r.byService[0];
  const payerColors = [TEAL, "#2563EB", "#D97706", "#7C3AED", "#DC2626", "#64748B"];

  return {
    workspaceName: clinicName,
    reportTitle: `Relatório do Mês — ${r.label[0].toUpperCase()}${r.label.slice(1)}`,
    subtitle: "Atendimentos, faltas, faturamento, repasse da equipe e quem pagou, comparados com o mês anterior.",
    periodLabel: `${r.label[0].toUpperCase()}${r.label.slice(1)} (comparado a ${r.previous.label})`,
    sections: [
      {
        kicker: "SEÇÃO 01 · ATENDIMENTOS",
        title: "Agenda do mês e faltas",
        kpis: [
          { label: "Atendimentos feitos", value: num(s.completed), sub: `${num(s.scheduled)} horários marcados`, ...vs(s.completed, p.completed) },
          { label: "Faltas", value: num(s.noShow), sub: `Taxa de falta ${pct(s.noShowRate)}`, ...vs(s.noShow, p.noShow, true) },
          { label: "Cancelados", value: num(s.cancelled), ...vs(s.cancelled, p.cancelled, true) },
          { label: "Pacientes novos", value: num(s.newPatients), sub: `${num(s.patientsSeen)} pacientes atendidos`, ...vs(s.newPatients, p.newPatients) },
        ],
        donut: {
          title: "Situação dos horários",
          items: [
            { label: "Feitos", value: s.completed, color: TEAL },
            { label: "Faltas", value: s.noShow, color: "#DC2626" },
            { label: "Cancelados", value: s.cancelled, color: "#64748B" },
            { label: "Em aberto", value: s.open, color: "#2563EB" },
          ],
        },
        bars: {
          title: "Atendimentos por profissional",
          items: r.byProfessional.map((x) => ({ label: x.name, value: x.completed, formatted: num(x.completed) })),
        },
        table: {
          title: "Por profissional",
          columns: ["Profissional", "Marcados", "Feitos", "Faltas", "Taxa de falta"],
          rows: r.byProfessional.map((x) => [x.name, num(x.scheduled), num(x.completed), num(x.noShow), pct(x.noShowRate)]),
        },
        insights: [
          `${num(s.completed)} atendimento(s) feitos em ${r.label}, contra ${num(p.completed)} em ${r.previous.label}.`,
          s.noShow
            ? `${num(s.noShow)} falta(s): taxa de ${pct(s.noShowRate)}. Cada falta é um horário que não volta; a Recuperação lista quem chamar.`
            : "Nenhuma falta no mês.",
          topProf && topProf.completed ? `${topProf.name} fez mais atendimentos: ${num(topProf.completed)}.` : "Sem atendimentos concluídos por profissional.",
        ],
      },
      {
        kicker: "SEÇÃO 02 · FATURAMENTO",
        title: "Dinheiro do mês",
        kpis: [
          { label: "Recebido", value: money(s.receivedCents), sub: "Pelo dia em que entrou", ...vs(s.receivedCents, p.receivedCents) },
          { label: "Despesas pagas", value: money(s.expensesCents), ...vs(s.expensesCents, p.expensesCents, true) },
          { label: "Repasse da equipe", value: money(s.payoutCents), sub: "Comissão sobre o recebido" },
          { label: "Resultado", value: money(s.resultCents), sub: "Recebido − despesas − repasse", trend: s.resultCents >= 0 ? "up" : "down", trendLabel: s.resultCents >= 0 ? "Positivo" : "Negativo" },
        ],
        donut: {
          title: "Para onde foi o recebido",
          centerValue: money(s.receivedCents),
          centerLabel: "RECEBIDO",
          items: [
            { label: "Resultado", value: Math.max(0, s.resultCents), color: TEAL },
            { label: "Despesas", value: s.expensesCents, color: "#D97706" },
            { label: "Repasse", value: s.payoutCents, color: "#2563EB" },
          ],
        },
        bars: {
          title: "Produção por serviço",
          items: r.byService.map((x) => ({ label: x.name, value: x.producedCents, formatted: money(x.producedCents) })),
        },
        table: {
          title: "Por serviço",
          columns: ["Serviço", "Atendimentos", "Produção", "Ticket médio"],
          rows: r.byService.map((x) => [x.name, num(x.completed), money(x.producedCents), money(x.completed ? Math.round(x.producedCents / x.completed) : 0)]),
        },
        insights: [
          `Entraram ${money(s.receivedCents)}; com despesas de ${money(s.expensesCents)} e repasse de ${money(s.payoutCents)}, o resultado foi ${money(s.resultCents)}.`,
          s.receivablePendingCents ? `Ainda falta receber ${money(s.receivablePendingCents)} com vencimento neste mês.` : "Nada pendente com vencimento neste mês.",
          s.overdueCents ? `Há ${money(s.overdueCents)} em atraso: vale cobrar pelo Financeiro.` : "Nenhuma cobrança em atraso.",
          topService ? `O serviço que mais produziu foi ${topService.name}: ${money(topService.producedCents)}.` : "",
        ].filter(Boolean),
      },
      {
        kicker: "SEÇÃO 03 · EQUIPE E PAGADORES",
        title: "Repasse e quem pagou",
        kpis: [
          { label: "Produção", value: money(s.producedCents), sub: "Valor dos atendimentos feitos", ...vs(s.producedCents, p.producedCents) },
          { label: "Ticket médio", value: money(s.avgTicketCents), ...vs(s.avgTicketCents, p.avgTicketCents) },
          { label: "Particular", value: totalProd ? pct(Math.round((particular / totalProd) * 1000) / 10) : "0%", sub: money(particular) },
          { label: "Convênios", value: num(r.byPayer.filter((x) => x.contractId).length), sub: money(totalProd - particular) },
        ],
        donut: {
          title: "Produção por pagador",
          centerValue: money(totalProd),
          centerLabel: "PRODUÇÃO",
          items: r.byPayer.map((x, i) => ({ label: x.name, value: x.producedCents, color: payerColors[i % payerColors.length] })),
        },
        table: {
          title: "Repasse por profissional",
          columns: ["Profissional", "Produção", "Recebido", "Comissão", "Repasse"],
          rows: r.byProfessional.map((x) => [x.name, money(x.producedCents), money(x.receivedCents), pct(x.commissionPct), money(x.payoutCents)]),
        },
        insights: [
          `Repasse total do mês: ${money(s.payoutCents)}, calculado sobre o que cada profissional recebeu.`,
          totalProd
            ? `${pct(Math.round((particular / totalProd) * 1000) / 10)} da produção veio de particular; o resto, de convênios e contratos.`
            : "Sem produção no mês.",
        ],
      },
    ],
  };
}

export function openMonthReport(r: MonthReport, clinicName: string): boolean {
  return openHtmlPrintWindow(buildExecutiveReportHtml(buildMonthReportSpec(r, clinicName)));
}
