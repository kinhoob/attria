import { CBOS_LIBERADOS } from "./cbo-liberados.mjs";
import { openSusDatabase } from "./datasus.mjs";

/**
 * Profissões liberadas no cadastro. Cada grupo abre a sua ficha no prontuário.
 * Outras profissões entram quando o prontuário delas estiver pronto.
 */
export const CBO_GRUPOS = [
  { id: "medico", label: "Médicos", conselho: "CRM", prontuario: "Prontuário médico (SOAP, corpo 3D, CID-10)" },
  { id: "dentista", label: "Dentistas", conselho: "CRO", prontuario: "Odontograma (arcada 3D, faces e plano por dente)" },
  { id: "fisio", label: "Fisioterapeutas", conselho: "CREFITO", prontuario: "Fisioterapia (EVA, goniometria, força e sessões)" },
];

const LIBERADOS = new Map(CBOS_LIBERADOS.map(([codigo, descricao, grupo]) => [codigo, { codigo, descricao, grupo }]));

/** CBO da tabela do SUS: 6 caracteres; alguns códigos do SUS têm letra (ex.: 2232B1). */
export function normalizeCbo(value) {
  const code = String(value || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  return /^\d{4}[0-9A-Z]{2}$/.test(code) ? code : "";
}

export function isOfficialCbo(value) {
  const code = normalizeCbo(value);
  if (!code) return false;
  if (LIBERADOS.has(code)) return true;
  try {
    return Boolean(openSusDatabase().prepare("SELECT 1 FROM sus_cbos WHERE codigo = ? LIMIT 1").get(code));
  } catch {
    return false;
  }
}

/** Só os CBOs liberados no cadastro (médicos, dentistas e fisioterapeutas). */
export function isAllowedCbo(value) {
  return LIBERADOS.has(normalizeCbo(value));
}

/**
 * Ficha do prontuário que o CBO abre. Regra única para cadastro, Estúdio e primeiro acesso.
 * Dentista: odontograma. Fisioterapeuta: fisioterapia. Cardiologista: painel de cardio. Outros médicos: SOAP geral.
 */
export function specialtyFromCbo(value) {
  const code = normalizeCbo(value);
  if (code.startsWith("2232")) return "odontologia";
  if (code.startsWith("2236")) return "fisioterapia";
  if (code === "225120") return "cardiologia";
  return "geral";
}

export function cboInfo(value) {
  const item = LIBERADOS.get(normalizeCbo(value));
  if (!item) return null;
  const grupo = CBO_GRUPOS.find((g) => g.id === item.grupo);
  return { ...item, formatado: formatCbo(item.codigo), grupoLabel: grupo?.label || "", conselho: grupo?.conselho || "", prontuario: grupo?.prontuario || "" };
}

export function listarCbosLiberados() {
  return CBO_GRUPOS.map((g) => ({
    ...g,
    cbos: CBOS_LIBERADOS.filter(([, , grupo]) => grupo === g.id).map(([codigo, descricao]) => ({ codigo, formatado: formatCbo(codigo), descricao })),
  }));
}

export const CBO_FORA_DA_LISTA =
  "Por enquanto a Attria cadastra médicos, dentistas e fisioterapeutas. Escolha o CBO na lista.";

export function formatCbo(value) {
  const code = normalizeCbo(value);
  return code ? `${code.slice(0, 4)}-${code.slice(4)}` : "";
}
