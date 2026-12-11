import { readVerComo } from "./ver-como";
/* ==========================================================================
   Attria — Cliente HTTP Tipado (Publico, Auth, Admin, Growth e DATASUS/SUS)
   ========================================================================== */

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  retryAfterSec?: number;

  constructor(
    message: string,
    status: number,
    code = "API_ERROR",
    details?: unknown,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSec = retryAfterSec;
  }
}

const CLINIC_STORAGE_KEY = "pulso_active_clinic_id";
let activeClinicIdMemory: string | null = null;

export function getStoredClinicId(): string | null {
  if (activeClinicIdMemory) return activeClinicIdMemory;
  if (typeof window === "undefined") return null;
  try {
    activeClinicIdMemory = window.localStorage.getItem(CLINIC_STORAGE_KEY);
    return activeClinicIdMemory;
  } catch {
    return null;
  }
}

export function setStoredClinicId(clinicId: string | null): void {
  activeClinicIdMemory = clinicId;
  if (typeof window === "undefined") return;
  try {
    if (clinicId) {
      window.localStorage.setItem(CLINIC_STORAGE_KEY, clinicId);
    } else {
      window.localStorage.removeItem(CLINIC_STORAGE_KEY);
    }
  } catch {
    // storage indisponivel em modo restrito
  }
}

/* ================= FORMATADORES PADRAO PT-BR ================= */

export function formatCurrency(cents: number | null | undefined): string {
  const value = Number(cents || 0) / 100;
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export function formatCurrencyReais(reais: number | null | undefined): string {
  const value = Number(reais || 0);
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export function formatNumberBr(value: number | null | undefined, digits = 0): string {
  return Number(value || 0).toLocaleString("pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatCompetencia(comp: string | null | undefined): string {
  const s = String(comp || "").trim();
  if (s.length !== 6) return s || "—";
  return `${s.slice(4, 6)}/${s.slice(0, 4)}`;
}

export function formatDateBr(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return "—";
  const d = isoOrDate.slice(0, 10).split("-");
  if (d.length !== 3) return isoOrDate;
  return `${d[2]}/${d[1]}/${d[0]}`;
}

export function formatTimeBr(isoStr: string | null | undefined): string {
  if (!isoStr) return "—";
  const m = isoStr.match(/T(\d{2}:\d{2})/);
  return m ? m[1] : isoStr.slice(0, 5);
}

/* ================= TIPOS DE DOMINIO ================= */

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  defaultClinicId: string | null;
  avatarUrl?: string;
  totpEnabled?: boolean;
  totpVerifiedAt?: string | null;
}

/** Telas que o papel "atendente" (multiatendimento) pode abrir. O servidor tambem barra o resto. */
export const ATENDENTE_SECTIONS = ["conversas", "pacientes", "agenda"] as const;

export function clinicRoleOf(clinics: { id: string; role?: string }[] | undefined, clinicId: string | undefined): string {
  return clinics?.find((c) => c.id === clinicId)?.role || "";
}

export interface ClinicBrief {
  role?: string;
  clinicalIdleTimeoutMin?: number;
  require2faClinical?: boolean;
  /** Acessos da pessoa nesta clinica (recepcao, enfermagem, profissional, gestao). */
  accesses?: string[];
  professionalId?: string | null;
  id: string;
  slug: string;
  name: string;
  logoUrl?: string;
  specialty: string;
  tagline?: string;
  palette: string;
  primaryColor?: string;
  city?: string;
  state?: string;
  isDemo?: boolean;
  whatsapp?: string;
  phone?: string;
  email?: string;
  address?: string;
  avgTicketCents?: number;
  depositRequired?: boolean;
  payAtClinic?: boolean;
  depositPolicy?: string;
  pixConfigured?: boolean;
  pixKey?: string;
  pixKeyType?: string;
  keyType?: string;
  pixHolderName?: string;
  pixCity?: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  locked?: boolean;
  lockedAt?: string | null;
  user: AuthUser | null;
  clinics?: ClinicBrief[];
  activeClinicId?: string | null;
  needsSetup: boolean;
  setupTokenRequired?: boolean;
  demoAvailable: boolean;
}

export interface ProfessionalItem {
  id: string;
  clinicId: string;
  name: string;
  role?: string;
  title?: string;
  registry?: string;
  specialty?: string;
  bio?: string;
  avatarUrl?: string;
  photoUrl?: string;
  roomName?: string;
  slotIntervalMin?: number;
  schedule?: Record<string, unknown>;
  color?: string;
  commissionPct?: number;
  active?: boolean;
}

export interface ServiceItem {
  id: string;
  clinicId: string;
  name: string;
  slug?: string;
  category?: string;
  description?: string;
  durationMin: number;
  priceCents: number;
  depositCents: number;
  returnCycleDays?: number;
  featured?: boolean;
  sigtapCode?: string | null;
  photoUrl?: string;
  active?: boolean;
  sortOrder?: number;
}

export type FilaStatus = "scheduled" | "confirmed" | "waiting" | "called" | "in_progress" | "completed" | "no_show" | "cancelled";
export type Risk = "" | "azul" | "verde" | "amarelo" | "vermelho";

export interface Escuta {
  pa?: string;
  fc?: number | null;
  fr?: number | null;
  temp?: number | null;
  peso?: number | null;
  altura?: number | null;
  glicemia?: number | null;
  sat?: number | null;
  queixa?: string;
  obs?: string;
  por?: string;
  em?: string;
}

export interface FilaItem {
  id: string;
  time: string;
  startsAt: string;
  status: FilaStatus;
  risk: Risk;
  channel: string;
  arrivedAt: string | null;
  calledAt: string | null;
  calledRoom: string;
  startedAt: string | null;
  finishedAt: string | null;
  patient: { id: string; name: string; phone: string } | null;
  professional: { id: string; name: string; room: string };
  service: string;
  escutaFeita: boolean;
  escuta: Escuta | null;
  chiefComplaint: string;
  allergies: string;
  triageDone: boolean;
  priceCents: number | null;
  depositCents: number | null;
  depositStatus: string | null;
  /** Quanto já entrou por este atendimento (sinal + recepção). Só para quem cuida do caixa. */
  paidCents: number | null;
  desfecho: { tipo: string; retornoDias: number | null } | null;
}

export interface CaixaHoje {
  date: string;
  totalCents: number;
  porForma: Record<string, number>;
  itens: { id: string; amountCents: number; method: string; sinal: boolean; hora: string; paciente: string }[];
}

export interface FilaResponse {
  date: string;
  items: FilaItem[];
  settings: { escutaInicial: boolean };
  me: { accesses: string[]; professionalId: string | null };
}

export interface TarefaRecepcao {
  id: string;
  kind: "agendar_retorno" | "cobrar" | "encaminhamento" | "exame_entregar" | "exame_retorno";
  title: string;
  detail: string;
  dueDate: string | null;
  patient: { id: string; name: string; phone: string } | null;
  appointmentId: string | null;
  examId: string | null;
  amountCents: number;
  createdAt: string;
  doneAt: string | null;
  doneBy: string;
}

export interface Exame {
  id: string;
  patient: { id: string; name: string };
  name: string;
  status: "pedido" | "chegou" | "avaliado" | "entregue";
  requestedBy: string;
  requestedAt: string;
  arrivedAt: string | null;
  evaluatedAt: string | null;
  deliveredAt: string | null;
  hasFile: boolean;
  fileName: string;
  resultNote: string;
  resultValue?: string;
  unit?: string;
  refRange?: string;
  isCritical?: boolean;
  acknowledgedBy?: string;
  acknowledgedAt?: string | null;
  ackNote?: string;
  recado: string;
  acao: "" | "entregar" | "agendar_retorno";
}

export interface Anexo {
  id: string;
  patientId: string;
  appointmentId: string | null;
  title: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
  mine: boolean;
}

export interface MemberAccess {
  id: string;
  name: string;
  email: string;
  role: string;
  accesses: string[];
  professionalId: string | null;
  totpEnabled?: boolean;
}

export interface AdminContextResponse {
  user: AuthUser;
  clinic: ClinicBrief;
  clinics: ClinicBrief[];
  professionals: ProfessionalItem[];
  services: ServiceItem[];
  stages: string[];
}

export interface PublicGalleryItem {
  url: string;
  caption?: string;
}

export interface PublicTestimonialItem {
  author?: string;
  name?: string;
  role?: string;
  text: string;
  rating?: number;
  highlight?: boolean;
}

export interface PublicFaqItem {
  q?: string;
  a?: string;
  question?: string;
  answer?: string;
}

export interface PublicSlotProfessional {
  id: string;
  name: string;
  role?: string;
  roomName?: string;
}

export interface PublicSlot {
  date?: string;
  startsAt: string;
  endsAt: string;
  time: string;
  professionalId?: string;
  professionalName?: string;
  professionalIds?: string[];
  professionals?: PublicSlotProfessional[];
  available: boolean;
}

export interface PublicSlotDay {
  date: string;
  dayOfWeek: number;
  availableCount: number;
  slots: PublicSlot[];
}

export interface PublicClinicPayload {
  clinic: Record<string, unknown> & {
    id: string;
    slug: string;
    name: string;
    specialty: string;
    tagline?: string;
    heroHeadline?: string;
    heroSubheadline?: string;
    aboutText?: string;
    palette: string;
    primaryColor?: string;
    phone?: string;
    whatsapp?: string;
    email?: string;
    address?: string;
    city?: string;
    state?: string;
    mapsUrl?: string;
    googleRating?: number;
    googleReviewsCount?: number;
    depositPolicy?: string;
    depositRequired?: boolean;
    payAtClinic?: boolean;
    avgTicketCents?: number;
    openingHours?: Record<string, unknown>;
    openingHoursLabel?: string;
    heroImage?: string;
    logoUrl?: string;
    heroPhotoUrl?: string;
    aboutPhotoUrl?: string;
    gallery?: PublicGalleryItem[];
    pixConfigured?: boolean;
    pixKey?: string;
    pixHolderName?: string;
    tvNotice?: string;
    isDemo?: boolean;
    hours?: Array<{ dayOfWeek: number; label?: string; open: string; close: string; closed?: boolean }>;
    testimonials?: PublicTestimonialItem[];
    faqs?: PublicFaqItem[];
  };
  professionals: ProfessionalItem[];
  services: ServiceItem[];
  nextAvailableSlot?: PublicSlot | null;
  links?: Record<string, string>;
}

export interface PublicSlotsResponse {
  clinicSlug: string;
  date: string;
  daysRequested?: number;
  serviceId?: string;
  durationMin: number;
  availableCount?: number;
  firstAvailable?: PublicSlot | null;
  days?: PublicSlotDay[];
  slots: PublicSlot[];
}

export interface PublicBookInput {
  serviceId: string;
  professionalId?: string;
  startsAt: string;
  patientName: string;
  patientPhone: string;
  patientEmail?: string;
  cpf?: string;
  birthDate?: string;
  chiefComplaint?: string;
  utmSource?: string;
  utmCampaign?: string;
  pagarNaClinica?: boolean;
  mode?: "presencial" | "online";
}

export interface PublicBookAppointment {
  id: string;
  status: string;
  title: string;
  startsAt: string;
  endsAt: string;
  durationMin: number;
  priceCents: number;
  depositCents: number;
  depositStatus: string;
  confirmToken: string;
  triageToken: string;
}

export interface PublicBookPix {
  payload: string;
  qrDataUrl: string;
  txid: string;
  amountCents: number;
  merchantName: string;
  merchantCity: string;
}

export interface PublicBookResponse {
  ok: boolean;
  appointment: PublicBookAppointment;
  patient: {
    id: string;
    name: string;
    phone: string;
    email?: string;
  };
  professional: ProfessionalItem;
  service: ServiceItem;
  pix: PublicBookPix | null;
  transactionId?: string | null;
  links: {
    confirmUrl: string;
    triageUrl: string;
    icsUrl: string;
    whatsappUrl?: string;
  };
}


export interface PublicPortalPix {
  payload: string;
  txid: string;
  amountCents: number;
  qrDataUrl: string;
}

export interface PublicConfirmResponse {
  appointment: {
    id: string;
    title: string;
    startsAt: string;
    endsAt: string;
    durationMin: number;
    status: string;
    priceCents: number;
    depositCents: number;
    depositStatus: string;
    depositPaidAt: string | null;
    confirmedAt: string | null;
    triageCompletedAt: string | null;
    confirmToken: string;
    triageToken: string | null;
  };
  clinic: {
    id: string;
    slug: string;
    name: string;
    specialty: string;
    phone: string;
    whatsapp: string;
    address: string;
    city: string;
    state: string;
    mapsUrl?: string;
    palette?: string;
    primaryColor?: string;
    depositPolicy?: string;
  };
  patient: {
    name: string;
    phone: string;
  };
  professional: {
    id: string;
    name: string;
    role: string;
    registry?: string;
    avatarUrl?: string;
    roomName?: string;
  };
  pix: PublicPortalPix | null;
  links: {
    triageUrl: string | null;
    icsUrl: string;
    whatsappUrl: string;
  };
}

export interface PublicConfirmActionInput {
  action: "confirm" | "reschedule" | "cancel" | "declare_pix";
  startsAt?: string;
  professionalId?: string;
  reason?: string;
}

export interface PublicConfirmActionResponse {
  ok: boolean;
  action: "confirm" | "reschedule" | "cancel" | "declare_pix";
  status?: string;
  confirmedAt?: string;
  depositStatus?: string;
  startsAt?: string;
  endsAt?: string;
  message?: string;
}

export interface PublicTriageSavedData {
  chiefComplaint?: string;
  allergies?: string;
  medications?: string;
  bloodType?: string;
  symptomsDuration?: string;
  conditions?: string[];
  surgeries?: string;
  painLevel?: number | null;
  pregnant?: boolean;
  smoker?: boolean;
  consentLgpd?: boolean;
  submittedAt?: string;
}

export interface PublicTriageResponse {
  appointment: {
    id: string;
    title: string;
    startsAt: string;
    endsAt: string;
    status: string;
    triageCompletedAt: string | null;
    chiefComplaint: string;
    confirmToken: string | null;
  };
  clinic: {
    id: string;
    slug: string;
    name: string;
    specialty: string;
    palette?: string;
    primaryColor?: string;
  };
  professional: {
    name: string;
    role: string;
    avatarUrl?: string;
  };
  patient: {
    name: string;
    cpf: string;
    birthDate: string;
    allergies: string;
    medications: string;
    bloodType: string;
    chiefComplaint: string;
    triage: PublicTriageSavedData;
  };
}

export interface PublicTriageSubmitInput {
  chiefComplaint: string;
  allergies?: string;
  medications?: string;
  bloodType?: string;
  cpf?: string;
  birthDate?: string;
  symptomsDuration?: string;
  conditions?: string[];
  surgeries?: string;
  painLevel?: number | null;
  pregnant?: boolean;
  smoker?: boolean;
  consentLgpd?: boolean;
}

export interface PublicTriageSubmitResponse {
  ok: boolean;
  triageCompletedAt: string;
  message: string;
}

export interface PublicProposalItem {
  name: string;
  description?: string;
  qty?: number;
  unit_cents?: number;
  unitCents?: number;
  total_cents?: number;
  totalCents?: number;
  bonus?: boolean;
}

export interface PublicProposalResponse {
  proposal: {
    id: string;
    token: string;
    title: string;
    summary: string;
    items: PublicProposalItem[];
    totalCents: number;
    discountCents: number;
    finalCents: number;
    depositCents: number;
    installmentsLabel: string;
    guaranteeText: string;
    status: string;
    validUntil: string | null;
    sentAt: string | null;
    viewedAt: string | null;
    acceptedAt: string | null;
  };
  clinic: {
    id: string;
    slug: string;
    name: string;
    specialty: string;
    phone: string;
    whatsapp: string;
    address: string;
    city: string;
    state: string;
    palette?: string;
    primaryColor?: string;
  };
  patient: {
    name: string;
  };
  professional: {
    name: string;
    role: string;
    registry?: string;
    avatarUrl?: string;
  } | null;
  pix: PublicPortalPix | null;
  links: {
    whatsappUrl: string;
  };
}

export interface PublicProposalActionInput {
  action: "accept" | "question";
  question?: string;
  notes?: string;
}

export interface PublicProposalActionResponse {
  ok: boolean;
  action: "accept" | "question";
  status?: string;
  acceptedAt?: string;
  pix?: PublicPortalPix | null;
  whatsappUrl?: string;
  message?: string;
}

export interface SusOverviewHighlight {
  codigo: string;
  descricao: string;
  oldCents: number;
  newCents: number;
  diffCents: number;
}

export interface SusOverviewSummary {
  indexed: boolean;
  latestCompetencia: string | null;
  previousCompetencia: string | null;
  totalProcedimentos: number;
  newCount: number;
  revokedCount: number;
  priceChangesCount: number;
  municipiosCount?: number;
  localPackagesCount: number;
  localPackages: string[];
  syncedAt: string | null;
  highlights: SusOverviewHighlight[];
  statusNote: string;
}

export interface OverviewAppointmentItem {
  id: string;
  clinicId: string;
  patientId: string | null;
  professionalId: string;
  serviceId: string | null;
  kind: string;
  title: string;
  startsAt: string;
  endsAt: string;
  date: string;
  time: string;
  durationMin: number;
  status: string;
  priceCents: number;
  depositCents: number;
  depositStatus: string;
  depositPaidAt: string | null;
  triageCompletedAt: string | null;
  confirmedAt: string | null;
  checkedInAt: string | null;
  calledAt: string | null;
  calledRoom: string;
  patient: {
    id: string;
    name: string;
    phone: string;
    email: string;
    stage: string;
    allergies: string;
  } | null;
  professional: {
    id: string;
    name: string;
    role: string;
    roomName: string;
    avatarUrl: string;
  };
  service: {
    id: string;
    name: string;
    category: string;
    durationMin: number;
    priceCents: number;
    depositCents: number;
  } | null;
  whatsappConfirmUrl?: string;
}

export interface OverviewSeriesPoint {
  date: string;
  label: string;
  total: number;
  completed: number;
  confirmed: number;
  scheduled: number;
  noShow: number;
  revenuePaidCents: number;
  bookedValueCents: number;
  confirmedCents: number;
  depositsPaidCents: number;
  noShowAvoidedCents: number;
  noShowLostCents: number;
}

export interface OverviewImmediateAction {
  id: string;
  kind: "pending_deposit" | "unconfirmed_24h" | "waiting_room" | "stalled_proposal" | "overdue_return" | string;
  priority: "high" | "medium" | "low" | string;
  title: string;
  subtitle: string;
  valueCents: number;
  depositCents: number;
  patientId: string | null;
  patientName: string;
  patientPhone: string;
  appointmentId: string | null;
  proposalId: string | null;
  actionLabel: string;
  whatsappUrl: string;
  linkPath: string;
}

export interface OverviewResponse {
  clinic: ClinicBrief;
  generatedAt: string;
  kpis: {
    guaranteedCashCents: number;
    received30dCents: number;
    futureConfirmedCents: number;
    futureConfirmedCount: number;
    depositsPaid30dCents: number;
    pendingDepositsCents: number;
    moneyAtRiskCents: number;
    moneyAtRiskBreakdown: {
      unconfirmedAppointments: { count: number; cents: number };
      stalledProposals: { count: number; cents: number };
      overdueReturns: { count: number; cents: number };
    };
    noShowAvoidedCents: number;
    protectedAppointmentsCount: number;
    protectedValueCents: number;
    depositProtectionRatePct: number;
    actualNoShowCount: number;
    actualNoShowLossCents: number;
    noShowRatePct: number;
    recoveredTotalCents: number;
  };
  today: {
    date: string;
    total: number;
    confirmed: number;
    waiting: number;
    called: number;
    completed: number;
    scheduled: number;
    noShow: number;
    expectedRevenueCents: number;
    guaranteedCents: number;
    appointments: OverviewAppointmentItem[];
  };
  series14d: OverviewSeriesPoint[];
  funnel: Array<{
    key: string;
    label: string;
    count: number;
    estimatedValueCents: number;
  }>;
  immediateActions: OverviewImmediateAction[];
  susSummary: SusOverviewSummary;
  /** Alertas do Radar SUS nos serviços e contratos desta clínica (selo do menu). */
  susClinicAlerts?: number;
}

export type SusClinicStatus = "ok" | "subiu" | "caiu" | "regra" | "novo" | "revogado" | "nao_encontrado" | "sem_codigo" | "sem_base";
export interface SusClinicService {
  serviceId: string;
  name: string;
  category: string;
  priceCents: number;
  sigtapCode: string;
  sigtapCodeFormatted: string;
  sigtapName: string;
  doneLast30: number;
  status: SusClinicStatus;
  procName?: string;
  lastSeenLabel?: string;
  susCents: number;
  prevCents: number;
  pct: number | null;
  rules: string[];
  changes: string[];
  history: { competencia: string; label: string; cents: number | null }[];
  susVsPricePct?: number | null;
}
export interface SusClinicContract {
  id: string;
  number: string;
  title: string;
  clientType: string;
  clientName: string;
  status: string;
  monthlyCapCents: number;
  alerts: number;
  items: { serviceId: string | null; name: string; unitCents: number; sigtapCode: string; status: SusClinicStatus; procName?: string; susCents: number; multiplier: number | null }[];
}
export interface SusClinicRadar {
  indexed: boolean;
  competencia: string | null;
  competenciaLabel: string;
  previous: string | null;
  previousLabel: string;
  summary: { services: number; linked: number; unlinked: number; alerts: number; revoked: number; priceUp: number; priceDown: number; ruleChanged: number; prefeituraContracts: number };
  services: SusClinicService[];
  contracts: SusClinicContract[];
}

export interface SusStatusResponse {
  ready: boolean;
  latestCompetencia: string | null;
  previousCompetencia: string | null;
  competencias: string[];
  counts: {
    procedimentosVigentes: number;
    procedimentosTotal: number;
    cids: number;
    cbos: number;
    regrasCbo: number;
    regrasCid: number;
    compatibilidades: number;
    municipios: number;
    ufs: number;
  };
  latestPackage: Record<string, unknown> | null;
  grupos: Array<{ code: string; label: string }>;
}

export interface SusDiffItem {
  codigo: string;
  nome: string;
  grupo: string;
  fromTotal?: number;
  toTotal?: number;
  deltaTotal?: number;
  deltaPct?: number | null;
  fromSa?: number;
  toSa?: number;
  fromSp?: number;
  toSp?: number;
  fromSh?: number;
  toSh?: number;
  changedRules?: string[];
}

export interface SusDiffResponse {
  from: string;
  to: string;
  competencias: string[];
  summary: {
    novos: number;
    revogados: number;
    altas: number;
    quedas: number;
    regrasAlteradas: number;
    totalMudancas: number;
  };
  novos: SusDiffItem[];
  revogados: SusDiffItem[];
  altas: SusDiffItem[];
  quedas: SusDiffItem[];
  regrasAlteradas: SusDiffItem[];
}

export interface SusSearchResponse {
  competencia: string | null;
  query: string;
  sigtap: Array<Record<string, unknown>>;
  cids: Array<Record<string, unknown>>;
  cbos: Array<Record<string, unknown>>;
}

export interface SusValidateInput {
  codigo: string;
  cbo?: string;
  cid?: string;
  idade?: number | null;
  sexo?: string;
  quantidade?: number;
  secundarios?: string[];
  competencia?: string;
}

export interface SusValidateResponse {
  status: "APROVADO" | "ALERTA" | "GLOSA_PROVAVEL";
  score: number;
  competencia: string;
  procedure: Record<string, unknown> | null;
  checks: Array<{
    rule: string;
    status: "ok" | "warn" | "error";
    title: string;
    detail: string;
  }>;
  estimatedTotalReais: number;
}

export interface SusSimulateInput {
  municipioCodigo?: string;
  multipliers?: number[];
  customMultiplier?: number;
  competencia?: string;
  items: Array<{
    codigo: string;
    quantidadeMensal: number;
    custoUnitario?: number;
  }>;
}

export interface SusSimulateResponse {
  competencia: string;
  municipio: Record<string, unknown> | null;
  items: Array<Record<string, unknown>>;
  scenarios: Array<{
    label: string;
    multiplier: number;
    receitaMensal: number;
    receitaAnual: number;
    custoMensal: number;
    margemMensal: number;
    margemPct: number;
    pctTetoPab: number | null;
  }>;
}

/* ================= CORE FETCH ================= */

type QueryParams = Record<string, string | number | boolean | null | undefined>;

function buildQuery(params?: QueryParams): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}


// ---------------------------------------------------------------- Relatório do mês e contratos

export interface MonthReportSummary {
  scheduled: number;
  completed: number;
  noShow: number;
  cancelled: number;
  open: number;
  producedCents: number;
  receivedCents: number;
  receivablePendingCents: number;
  overdueCents: number;
  expensesCents: number;
  expensesPendingCents: number;
  payoutCents: number;
  newPatients: number;
  patientsSeen: number;
  noShowRate: number;
  avgTicketCents: number;
  resultCents: number;
}

export interface MonthReport {
  month: string;
  label: string;
  summary: MonthReportSummary;
  previous: { month: string; label: string; summary: MonthReportSummary };
  byProfessional: {
    professionalId: string;
    name: string;
    role: string;
    commissionPct: number;
    scheduled: number;
    completed: number;
    noShow: number;
    cancelled: number;
    noShowRate: number;
    producedCents: number;
    receivedCents: number;
    payoutCents: number;
  }[];
  byService: { serviceId: string | null; name: string; completed: number; producedCents: number }[];
  byPayer: { contractId: string | null; name: string; completed: number; producedCents: number }[];
  daily: { date: string; completed: number; noShow: number }[];
}

export type ContractKind = "paciente" | "convenio";
export type ContractStatus = "rascunho" | "ativo" | "encerrado" | "cancelado";
export interface ContractItem {
  serviceId: string | null;
  name: string;
  sigtapCode?: string;
  qty: number;
  unitCents: number;
}

export interface Contract {
  id: string;
  number: string;
  kind: ContractKind;
  title: string;
  status: ContractStatus;
  patientId: string | null;
  patientName: string;
  proposalId: string | null;
  clientType: "" | "convenio" | "prefeitura" | "empresa";
  clientName: string;
  clientDoc: string;
  clientContact: string;
  clientEmail: string;
  clientPhone: string;
  items: ContractItem[];
  totalCents: number;
  installments: number;
  firstDueDate: string | null;
  method: string;
  monthlyCapCents: number;
  billingDay: number;
  startsOn: string;
  endsOn: string | null;
  terms: string;
  notes: string;
  activatedAt: string | null;
  createdAt: string;
  paidCents: number;
  sessions: { total: number; used: number; done: number } | null;
  expired: boolean;
  monthCompleted?: number;
  monthTotalCents?: number;
}

export interface ContractProduction {
  month: string;
  label: string;
  appointments: {
    appointmentId: string;
    date: string;
    status: string;
    patientName: string;
    professionalName: string;
    serviceName: string;
    valueCents: number;
    inTable: boolean;
  }[];
  completed: number;
  totalCents: number;
  billableCents: number;
  overCapCents: number;
  charge: { id: string; amountCents: number; status: string } | null;
}

export interface ContractDetail extends Contract {
  patient: { id: string; name: string; cpf: string; phone: string; email: string } | null;
  schedule: { id: string; description: string; amountCents: number; dueDate: string; status: string; paidAt: string | null }[];
  production: ContractProduction | null;
}

export interface ContractClinic {
  name: string;
  address: string;
  city: string;
  state: string;
  phone: string;
  email: string;
}

export interface ContractPayer {
  id: string;
  number: string;
  name: string;
  title: string;
  clientType: string;
  serviceIds: string[];
}

async function request<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    query?: QueryParams;
    includeClinic?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const { method = "GET", body, query, includeClinic = true, signal } = options;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (includeClinic && path.startsWith("/api/admin")) {
    const clinicId = getStoredClinicId();
    if (clinicId) {
      headers["X-Clinic-Id"] = clinicId;
    }
    const ver = readVerComo();
    if (ver && ver.clinicId === clinicId) {
      headers["X-Pulso-Ver-Como"] = ver.access;
      if (ver.professionalId) headers["X-Pulso-Ver-Como-Prof"] = ver.professionalId;
    }
  }

  const res = await fetch(`${path}${buildQuery(query)}`, {
    method,
    headers,
    credentials: "same-origin",
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const message =
      (json && typeof json.error === "string" && json.error) ||
      `Falha na requisicao (HTTP ${res.status}).`;
    const code = (json && typeof json.code === "string" && json.code) || `HTTP_${res.status}`;
    const retryAfterSec =
      json && typeof json.retryAfterSec === "number" ? json.retryAfterSec : undefined;
    throw new ApiError(message, res.status, code, json?.details, retryAfterSec);
  }

  return (json as T) ?? ({} as T);
}


/* ================= WHATSAPP (CONVERSAS + CONEXOES) ================= */

export type WaProviderId = "baileys" | "meta" | "evolution" | "zapi" | "uazapi" | "waha";

export interface WaStatus {
  provider: WaProviderId;
  label: string;
  official: boolean;
  banRisk: boolean;
  status: "disconnected" | "connecting" | "qr" | "connected";
  qrDataUrl: string | null;
  connectedUser: { id: string; name: string } | null;
  lastError: string | null;
  hasSavedSession: boolean;
}

export interface WaProviderField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  value: string;
  configured: boolean;
}

export interface WaProviderInfo {
  id: WaProviderId;
  label: string;
  official: boolean;
  banRisk: boolean;
  fields: WaProviderField[];
}

export interface WaConfig {
  activeProvider: WaProviderId;
  providers: Record<WaProviderId, WaProviderInfo>;
  webhook?: { url: string; metaUrl: string };
}

export interface WaAgent {
  id: string;
  name: string;
  instructions: string;
  /** null = triagem (conversas sem setor). */
  departmentId: string | null;
  active: boolean;
  /** Modelo deste agente ("" = o do atendimento no WhatsApp). */
  model?: string;
}

export interface WaConversation {
  /** Agente de IA que está com a conversa (entra na distribuição como um atendente). */
  assignedAgentId?: string | null;
  assignedAgentName?: string | null;
  id: string;
  phone: string;
  name: string;
  patientId: string | null;
  patientName: string | null;
  unreadCount: number;
  aiPausedUntil: string | null;
  needsHuman: boolean;
  aiError: string | null;
  status: "open" | "resolved";
  resolvedAt: string | null;
  assignedUserId: string | null;
  assignedName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  departmentColor: string | null;
  /** De quem e a vez: "clinic" = paciente esperando resposta. */
  turn: "clinic" | "patient" | null;
  waitingSince: string | null;
  lastMessageAt: string | null;
  lastPreview: string;
  createdAt: string;
}

export interface FinancePeriodo {
  receitaCents: number;
  despesaCents: number;
  resultadoCents: number;
  recebimentos: number;
  pacientes: number;
  ticketCents: number;
}
export interface FinancePainel {
  hoje: string;
  mes: string;
  meses: { mes: string; receitaCents: number; despesaCents: number }[];
  mesAteHoje: FinancePeriodo;
  mesmoPeriodoAnterior: FinancePeriodo;
  variacao: { receita: number | null; despesa: number | null; resultado: number | null; pacientes: number | null; ticket: number | null };
  previstoMes: { recebidoCents: number; previstoCents: number };
  aReceber: { cents: number; n: number; atrasadoCents: number; nAtrasado: number };
  aPagar: { cents: number; n: number };
  metodos: { method: string; cents: number }[];
  recentes: { id: string; description: string; amountCents: number; method: string; paidAt: string; patientName: string }[];
}

export interface WaMessage {
  /** Nome do agente de IA que escreveu (quando foi um agente). */
  agentName?: string | null;
  id: string;
  direction: "in" | "out" | "note" | "event";
  author: string;
  body: string;
  status: "received" | "sent" | "failed";
  error: string | null;
  createdAt: string;
  media: { kind: "audio" | "image" | "document"; url: string; mimetype: string; caption: string; fileName: string } | null;
  pix: { amountCents: number; txid: string; payload: string; description: string } | null;
  fromPhone: boolean;
  ai: boolean;
  rule: string | null;
  eventKind: string | null;
}

export interface WaTeamMember {
  accesses?: string[];
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "atendente" | string;
  available: boolean;
  openCount: number;
}

export interface WaDepartment {
  id: string;
  name: string;
  color: string;
  memberIds: string[];
}

export interface WaTeamSettings {
  autoAssign: "off" | "balanced";
  signature: boolean;
  reopenKeepsAttendant: boolean;
  closingMessage: string;
}

export interface WaTeam {
  me: { id: string; role: string | null; available: boolean; departmentIds?: string[] };
  canManage: boolean;
  /** Gestão: vê todas as conversas. Os outros veem só as dos seus setores, as suas e as sem setor. */
  seesAll?: boolean;
  /** Setores cujas conversas esta pessoa vê (os dela e os abertos, sem ninguém fixo). */
  visibleDepartmentIds?: string[];
  members: WaTeamMember[];
  departments: WaDepartment[];
  agents?: WaAgent[];
  settings: WaTeamSettings;
}

export type AiProviderId = "anthropic" | "openai" | "gemini" | "grok" | "deepseek" | "openrouter" | "ollama";

export interface AiProviderConfig {
  provider: AiProviderId | "";
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  configured: boolean;
  providers: { id: AiProviderId; label: string; defaultModel: string; needsKey: boolean }[];
}

export interface AiKeywordRule {
  id: string;
  words: string;
  reply: string;
  enabled: boolean;
}

export interface AiSettings {
  autoReply: boolean;
  debounceSec: number;
  humanPauseHours: number;
  maxRepliesPerDay: number;
  instructions: string;
  welcome: { enabled: boolean; text: string };
  away: { enabled: boolean; start: string; end: string; days: number[]; text: string };
  keywords: AiKeywordRule[];
  modelos: { whatsapp: string; medico: string };
  permissoes: {
    whatsapp: { precos: boolean; linkAgendamento: boolean; proximaConsulta: boolean; encaminharSetor: boolean };
    medico: { ativo: boolean; profissional: boolean; enfermagem: boolean; dadosDaConsulta: boolean };
  };
  custos: { dolar: number; tetoMensalReais: number; precos: Record<string, { in: number; out: number }> };
}

export interface ModeloIa {
  modelo: string;
  in: number;
  out: number;
  fonte: "oficial" | "estimativa" | "clinica" | "sem-preco" | "local";
  sugerido: boolean;
}

export interface GastosIa {
  dolar: number;
  tetoCents: number;
  mesCents: number;
  mesAnteriorCents: number;
  chamadas: number;
  tokens: { entrada: number; saida: number };
  porUso: Array<{ id: string; nome: string; chamadas: number; cents: number }>;
  porModelo: Array<{ modelo: string; provedor: string; chamadas: number; cents: number }>;
  meses: Array<{ mes: string; cents: number }>;
}

export interface PatientListItem {
  id: string;
  name: string;
  phone: string;
  email: string;
  stage: string;
  source: string;
  tags: string[];
  lastVisitAt: string | null;
  createdAt: string;
  appointmentsCount: number;
  nextAppointmentAt: string | null;
  openProposalsCents: number;
  totalPaidCents: number;
  waContactId: string | null;
  waLastMessageAt: string | null;
  whatsappUrl: string;
}

/* ================= CLIENTE PULSO API ================= */

export type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "waiting"
  | "called"
  | "in_progress"
  | "completed"
  | "no_show"
  | "cancelled"
  | "blocked";

export type AppointmentKind = "consultation" | "return" | "fit_in" | "block";

export interface AppointmentItem {
  id: string;
  clinicId: string;
  patientId: string | null;
  professionalId: string;
  serviceId: string | null;
  /** Convênio que paga o atendimento; null = particular. */
  contractId?: string | null;
  /** Nº da autorização/guia da prefeitura (BPA-I). */
  susAutorizacao?: string;
  kind: AppointmentKind;
  title: string;
  startsAt: string;
  endsAt: string;
  date: string;
  time: string;
  durationMin: number;
  status: AppointmentStatus;
  priceCents: number;
  depositCents: number;
  depositStatus: "none" | "pending" | "paid" | "refunded" | string;
  depositPaidAt: string | null;
  pixTxid: string;
  pixPayload: string;
  confirmToken: string | null;
  triageToken: string | null;
  confirmPath: string | null;
  triagePath: string | null;
  confirmUrl: string | null;
  triageUrl: string | null;
  icsPath: string | null;
  triageCompletedAt: string | null;
  confirmedAt: string | null;
  checkedInAt: string | null;
  calledAt: string | null;
  calledRoom: string;
  chiefComplaint: string;
  channel: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  patient: {
    id: string;
    name: string;
    phone: string;
    email: string;
    stage: string;
    allergies: string;
  } | null;
  professional: {
    id: string;
    name: string;
    role: string;
    roomName: string;
    avatarUrl: string;
  };
  service: {
    id: string;
    name: string;
    category: string;
    durationMin: number;
    priceCents: number;
    depositCents: number;
  } | null;
  whatsappConfirmUrl: string;
}

export interface AppointmentsListResponse {
  range: { from: string; to: string };
  counts: {
    total: number;
    scheduled: number;
    confirmed: number;
    waiting: number;
    called: number;
    completed: number;
    noShow: number;
    blocked: number;
    pendingDeposit: number;
  };
  appointments: AppointmentItem[];
  professionals: ProfessionalItem[];
  services: ServiceItem[];
}

export interface AppointmentMutationResponse {
  appointment: AppointmentItem;
  pix?: {
    txid: string;
    payload: string;
    qrDataUrl: string | null;
  } | null;
  tvCall?: {
    appointmentId: string;
    roomName: string;
    professionalName: string;
    calledAt: string;
  };
}

export interface PatientBriefItem {
  id: string;
  name: string;
  phone: string;
  email: string;
  stage: string;
  allergies?: string;
}

export interface SusCidDetail {
  codigo: string;
  descricao: string;
  sexoLabel: string;
  competencia: string | null;
  total: number;
  procedures: Array<{ codigo: string; codigoFormatado: string; descricao: string; cents: number; principal: boolean }>;
}

export interface PatientProblem {
  id: string;
  cidCode: string;
  label: string;
  status: "pendente" | "resolvido";
  openedAt: string;
  resolvedAt: string | null;
  history: Array<{ at: string; by: string; action: "aberto" | "resolvido" | "reaberto" | "nota"; note?: string }>;
}

export interface MeuPerfil {
  user: { name: string; email: string; avatarUrl: string };
  accesses: string[];
  clinicName?: string;
  memberSince?: string;
  stats?: { hoje: number; mes: number; pacientes: number } | null;
  professional: {
    id: string;
    name: string;
    specialty: string;
    registry: string;
    roomName: string;
    bio: string;
    slotIntervalMin: number;
    avatarUrl?: string;
  } | null;
}

export interface FotoArquivo {
  name: string;
  mime: string;
  dataBase64: string;
}

export interface FotosDaClinica {
  logoUrl: string;
  heroImage: string;
  gallery: Array<{ url: string; alt?: string }>;
  professionals: Array<{ id: string; name: string; role: string; avatarUrl: string }>;
}

export const api = {
  /* ---------- AUTH ---------- */
  auth: {
    me: () => request<AuthMeResponse>("/api/auth/me", { includeClinic: false }),
    setup: (data: { name: string; email: string; password: string; setupToken?: string }) =>
      request<AuthMeResponse>("/api/auth/setup", {
        method: "POST",
        body: data,
        includeClinic: false,
      }),
    login: (data: { email: string; password: string; totpCode?: string }) =>
      request<AuthMeResponse>("/api/auth/login", {
        method: "POST",
        body: data,
        includeClinic: false,
      }),
    twoFactor: {
      status: () =>
        request<{ enabled: boolean; verifiedAt: string | null; recoveryCodesRemaining: number }>("/api/auth/2fa/status", {
          includeClinic: false,
        }),
      setup: () =>
        request<{ secret: string; otpauthUrl: string; issuer: string; accountName: string }>("/api/auth/2fa/setup", {
          method: "POST",
          body: {},
          includeClinic: false,
        }),
      enable: (code: string) =>
        request<{ enabled: boolean; verifiedAt: string; recoveryCodes: string[]; recoveryCodesRemaining: number }>("/api/auth/2fa/enable", {
          method: "POST",
          body: { code },
          includeClinic: false,
        }),
      disable: (data: { currentPassword: string; code: string }) =>
        request<{ enabled: boolean }>("/api/auth/2fa/disable", {
          method: "POST",
          body: data,
          includeClinic: false,
        }),
    },
    session: {
      lock: (reason = "manual") =>
        request<{ locked: boolean; lockedAt: string }>("/api/auth/session/lock", {
          method: "POST",
          body: { reason },
          includeClinic: false,
        }),
      unlock: (data: { password: string; totpCode?: string }) =>
        request<{ locked: boolean; unlockedAt: string }>("/api/auth/session/unlock", {
          method: "POST",
          body: data,
          includeClinic: false,
        }),
    },
    /** as: entrar como alguém da equipe demo (recepcao, enfermagem, medico). Sem as: a dona. */
    demoLogin: (as?: "recepcao" | "enfermagem" | "medico" | "clinico" | "cardiologia" | "dentista" | "fisioterapia") =>
      request<AuthMeResponse>("/api/auth/demo-login", {
        method: "POST",
        body: as ? { as } : {},
        includeClinic: false,
      }),
    logout: () =>
      request<{ ok: boolean; authenticated: boolean }>("/api/auth/logout", {
        method: "POST",
        includeClinic: false,
      }),
    logoutAll: () =>
      request<{ ok: boolean; authenticated: boolean }>("/api/auth/logout-all", {
        method: "POST",
        includeClinic: false,
      }),
    changePassword: (data: { currentPassword: string; newPassword: string }) =>
      request<{ ok: boolean }>("/api/auth/password", {
        method: "POST",
        body: data,
        includeClinic: false,
      }),
  },

  whatsapp: {
    status: () => request<WaStatus>("/api/admin/whatsapp/status"),
    simular: (body: { text?: string; reset?: boolean }) =>
      request<{ conversation: WaConversation; passos: { tipo: "entrou" | "setor" | "ia" | "equipe"; texto: string }[] }>("/api/admin/whatsapp/simulador", {
        method: "POST",
        body,
      }),
    getConfig: () => request<WaConfig>("/api/admin/whatsapp/config"),
    saveConfig: (provider: WaProviderId, fields: Record<string, string>) =>
      request<WaConfig>("/api/admin/whatsapp/config", { method: "PUT", body: { provider, fields } }),
    setProvider: (provider: WaProviderId) =>
      request<WaStatus>("/api/admin/whatsapp/provider", { method: "POST", body: { provider } }),
    connect: () => request<WaStatus>("/api/admin/whatsapp/connect", { method: "POST", body: {} }),
    disconnect: (wipe = false) =>
      request<WaStatus>("/api/admin/whatsapp/disconnect", { method: "POST", body: { wipe } }),
    rotateWebhookToken: () =>
      request<{ ok: boolean }>("/api/admin/whatsapp/webhook-token/rotate", { method: "POST", body: {} }),
    listConversations: (q?: string) =>
      request<{ conversations: WaConversation[]; unreadTotal: number }>("/api/admin/whatsapp/conversations", {
        query: q ? { q } : undefined,
      }),
    startConversation: (body: { phone?: string; name?: string; patientId?: string }) =>
      request<{ conversation: WaConversation }>("/api/admin/whatsapp/conversations", { method: "POST", body }),
    listMessages: (id: string) =>
      request<{ messages: WaMessage[]; conversation: WaConversation; viewers: { id: string; name: string }[] }>(
        `/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/messages`,
      ),
    sendMessage: (id: string, text: string) =>
      request<{ message: WaMessage }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: { text },
      }),
    sendPix: (id: string, amountCents: number, description: string) =>
      request<{ message: WaMessage }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/pix`, {
        method: "POST",
        body: { amountCents, description },
      }),
    getTeam: () => request<WaTeam>("/api/admin/whatsapp/team"),
    setAvailable: (available: boolean) => request<WaTeam>("/api/admin/whatsapp/team/me", { method: "PUT", body: { available } }),
    saveTeamSettings: (body: Partial<WaTeamSettings>) =>
      request<WaTeamSettings>("/api/admin/whatsapp/team/settings", { method: "PUT", body }),
    addTeamMember: (body: { name: string; email: string; password: string; role: "atendente" | "admin" }) =>
      request<WaTeam>("/api/admin/whatsapp/team/members", { method: "POST", body }),
    removeTeamMember: (userId: string) =>
      request<WaTeam>(`/api/admin/whatsapp/team/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
    createDepartment: (body: { name: string; color?: string; memberIds: string[] }) =>
      request<WaTeam>("/api/admin/whatsapp/departments", { method: "POST", body }),
    updateDepartment: (id: string, body: { name: string; color?: string; memberIds: string[] }) =>
      request<WaTeam>(`/api/admin/whatsapp/departments/${encodeURIComponent(id)}`, { method: "PUT", body }),
    deleteDepartment: (id: string) =>
      request<WaTeam>(`/api/admin/whatsapp/departments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    /** Radar de Recuperação: manda pela conversa da Attria e anota o contato. 502 = ficou na conversa sem sair. */
    recoverySend: (body: {
      patientId: string;
      queueType: string;
      text: string;
      appointmentId?: string | null;
      proposalId?: string | null;
      potentialCents?: number;
      scriptTitle?: string;
    }) =>
      request<{ conversationId: string; message: WaMessage; action: Record<string, unknown> | null }>("/api/admin/whatsapp/recovery-send", {
        method: "POST",
        body,
      }),
    createAgent: (body: Partial<Omit<WaAgent, "id">>) => request<WaTeam>("/api/admin/whatsapp/agents", { method: "POST", body }),
    updateAgent: (id: string, body: Partial<Omit<WaAgent, "id">>) =>
      request<WaTeam>(`/api/admin/whatsapp/agents/${encodeURIComponent(id)}`, { method: "PUT", body }),
    deleteAgent: (id: string) => request<WaTeam>(`/api/admin/whatsapp/agents/${encodeURIComponent(id)}`, { method: "DELETE" }),
    assign: (id: string, body: { userId?: string | null; departmentId?: string | null; agentId?: string; note?: string }) =>
      request<{ conversation: WaConversation; visible?: boolean }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/assign`, {
        method: "POST",
        body,
      }),
    resolve: (id: string, sendClosing: boolean) =>
      request<{ conversation: WaConversation }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/resolve`, {
        method: "POST",
        body: { sendClosing },
      }),
    reopen: (id: string) =>
      request<{ conversation: WaConversation }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/reopen`, {
        method: "POST",
        body: {},
      }),
    addNote: (id: string, text: string) =>
      request<{ message: WaMessage }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/notes`, {
        method: "POST",
        body: { text },
      }),
    getAi: () =>
      request<{ provider: AiProviderConfig; settings: AiSettings; repliesToday: number; agents: WaAgent[]; gastos: GastosIa; modeloPadrao: string; catalogo: ModeloIa[] }>("/api/admin/whatsapp/ai"),
    gastosIa: () => request<GastosIa>("/api/admin/whatsapp/ai/gastos"),
    saveAiProvider: (body: { provider: AiProviderId; apiKey?: string; model?: string; baseUrl?: string }) =>
      request<AiProviderConfig>("/api/admin/whatsapp/ai/provider", { method: "PUT", body }),
    saveAiSettings: (body: Partial<AiSettings>) =>
      request<AiSettings>("/api/admin/whatsapp/ai/settings", { method: "PUT", body }),
    testAi: () => request<{ ok: boolean; sample?: string; error?: string }>("/api/admin/whatsapp/ai/test", { method: "POST", body: {} }),
    aiDraft: (id: string) =>
      request<{ text: string; handoff: boolean }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/ai-draft`, {
        method: "POST",
        body: {},
      }),
    setAiPaused: (id: string, paused: boolean) =>
      request<{ conversation: WaConversation }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/ai`, {
        method: "POST",
        body: { paused },
      }),
    linkPatient: (id: string, patientId: string | null) =>
      request<{ ok: boolean }>(`/api/admin/whatsapp/conversations/${encodeURIComponent(id)}/link-patient`, {
        method: "POST",
        body: { patientId },
      }),
  },

  /* ---------- PUBLICO (LANDING, AGENDAMENTO, PORTAL, TV) ---------- */
  pub: {
    listClinics: () =>
      request<{ clinics: ClinicBrief[] }>("/api/public/clinics", { includeClinic: false }),
    getClinic: (slug?: string | null) =>
      request<PublicClinicPayload>(
        slug ? `/api/public/clinic/${encodeURIComponent(slug)}` : "/api/public/clinic",
        { includeClinic: false },
      ),
    getSlots: (slug: string, query: { date?: string; days?: number; serviceId?: string; professionalId?: string; durationMin?: number }) =>
      request<PublicSlotsResponse>(`/api/public/clinic/${encodeURIComponent(slug)}/slots`, {
        query,
        includeClinic: false,
      }),
    book: (slug: string, body: PublicBookInput) =>
      request<PublicBookResponse>(`/api/public/clinic/${encodeURIComponent(slug)}/book`, {
        method: "POST",
        body,
        includeClinic: false,
      }),
    getConfirm: (token: string) =>
      request<PublicConfirmResponse>(`/api/public/confirm/${encodeURIComponent(token)}`, {
        includeClinic: false,
      }),
    postConfirm: (token: string, body: PublicConfirmActionInput) =>
      request<PublicConfirmActionResponse>(`/api/public/confirm/${encodeURIComponent(token)}`, {
        method: "POST",
        body,
        includeClinic: false,
      }),
    getTriage: (token: string) =>
      request<PublicTriageResponse>(`/api/public/triage/${encodeURIComponent(token)}`, {
        includeClinic: false,
      }),
    postTriage: (token: string, body: PublicTriageSubmitInput) =>
      request<PublicTriageSubmitResponse>(`/api/public/triage/${encodeURIComponent(token)}`, {
        method: "POST",
        body,
        includeClinic: false,
      }),
    getProposal: (token: string) =>
      request<PublicProposalResponse>(`/api/public/proposal/${encodeURIComponent(token)}`, {
        includeClinic: false,
      }),
    postProposal: (token: string, body: PublicProposalActionInput) =>
      request<PublicProposalActionResponse>(`/api/public/proposal/${encodeURIComponent(token)}`, {
        method: "POST",
        body,
        includeClinic: false,
      }),
    getTv: (slug: string, key: string) =>
      request<Record<string, unknown>>(`/api/public/tv/${encodeURIComponent(slug)}`, {
        query: { k: key },
        includeClinic: false,
      }),
    icsUrl: (token: string) => `/api/public/appointment/${encodeURIComponent(token)}/ics`,
  },

  /* ---------- ADMIN CORE (CONTEXTO, RAIO-X, AGENDA, CRM, PRONTUARIO) ---------- */
  fila: {
    list: (query?: { date?: string; mine?: "1" }) => request<FilaResponse>("/api/admin/fila", { query }),
    add: (body: { patientId?: string; name?: string; phone?: string; professionalId: string; serviceId?: string; queixa?: string }) =>
      request<{ item: FilaItem }>("/api/admin/fila", { method: "POST", body }),
    setConfig: (escutaInicial: boolean) => request<{ settings: { escutaInicial: boolean } }>("/api/admin/fila/config", { method: "PUT", body: { escutaInicial } }),
    naoAguardou: (id: string) => request<{ item: FilaItem }>(`/api/admin/fila/${encodeURIComponent(id)}/nao-aguardou`, { method: "POST", body: {} }),
    escuta: (id: string, body: Escuta & { risk?: Risk }) =>
      request<{ item: FilaItem }>(`/api/admin/fila/${encodeURIComponent(id)}/escuta`, { method: "POST", body }),
    iaMedico: () => request<{ podeUsar: boolean; configurada: boolean; dadosDaConsulta: boolean; modelo: string }>("/api/admin/fila/ia-medico"),
    perguntarIa: (id: string, body: { messages: Array<{ role: "user" | "assistant"; content: string }>; incluirConsulta: boolean; soap?: Record<string, string> }) =>
      request<{ text: string; enviouDados: boolean }>(`/api/admin/fila/${encodeURIComponent(id)}/ia`, { method: "POST", body }),
    chamar: async (id: string) => {
      const r = await request<{ item: FilaItem }>(`/api/admin/fila/${encodeURIComponent(id)}/chamar`, { method: "POST", body: {} });
      // Avisa na hora a TV aberta neste computador (as outras pegam em até 3 s).
      try {
        const c = new BroadcastChannel("pulso-tv");
        c.postMessage({ t: "chamada", id });
        c.close();
      } catch {
        /* navegador sem BroadcastChannel */
      }
      return r;
    },
    iniciar: (id: string) => request<{ item: FilaItem }>(`/api/admin/fila/${encodeURIComponent(id)}/iniciar`, { method: "POST", body: {} }),
    finalizar: (id: string, body: { tipo: "liberar" | "retorno" | "encaminhar"; retornoDias?: number; encaminhamento?: string; recado?: string; cobrar?: boolean }) =>
      request<{ item: FilaItem }>(`/api/admin/fila/${encodeURIComponent(id)}/finalizar`, { method: "POST", body }),
    pagamento: (id: string, body: { method: string; amountCents?: number; transactionId?: string }) =>
      request<{ ok: boolean }>(`/api/admin/fila/${encodeURIComponent(id)}/pagamento`, { method: "POST", body }),
    /** Pix da consulta gerado pela recepção: QR + copia e cola, fica pendente até confirmar. */
    pix: (id: string, amountCents: number) =>
      request<{ transactionId: string; pix: { payload: string; qrDataUrl: string; amountCents: number } }>(`/api/admin/fila/${encodeURIComponent(id)}/pix`, { method: "POST", body: { amountCents } }),
    caixaHoje: () => request<CaixaHoje>("/api/admin/caixa/hoje"),
    /** Código da TV da clínica (só recepção e gestão): a TV pública só abre com ele no link. */
    tvChave: (slug: string) => request<{ slug: string; key: string; path: string }>("/api/admin/tv/chave", { query: { slug } }),
    tarefas: () => request<{ tasks: TarefaRecepcao[] }>("/api/admin/tarefas"),
    concluirTarefa: (id: string) => request<{ ok: boolean }>(`/api/admin/tarefas/${encodeURIComponent(id)}/concluir`, { method: "POST", body: {} }),
    exames: (query?: { patientId?: string; status?: string; open?: "1" }) => request<{ exams: Exame[] }>("/api/admin/exames", { query }),
    pedirExames: (body: { patientId: string; names: string[]; appointmentId?: string }) =>
      request<{ exams: Exame[] }>("/api/admin/exames", { method: "POST", body }),
    exameChegou: (id: string, file?: { name: string; mime: string; dataBase64: string }) =>
      request<{ exam: Exame }>(`/api/admin/exames/${encodeURIComponent(id)}/chegou`, { method: "POST", body: file ? { file } : {} }),
    exameArquivoUrl: (id: string) => `/api/admin/exames/${encodeURIComponent(id)}/arquivo`,
    anexos: (patientId: string) => request<{ anexos: Anexo[] }>(`/api/admin/anexos?patientId=${encodeURIComponent(patientId)}`),
    anexar: (body: { patientId: string; appointmentId?: string | null; title?: string; file: { name: string; mime: string; dataBase64: string } }) =>
      request<{ anexo: Anexo }>("/api/admin/anexos", { method: "POST", body }),
    anexoUrl: (id: string) => `/api/admin/anexos/${encodeURIComponent(id)}/arquivo`,
    apagarAnexo: (id: string) => request<{ ok: boolean }>(`/api/admin/anexos/${encodeURIComponent(id)}`, { method: "DELETE" }),
    avaliarExame: (id: string, body: { resultNote: string; recado: string; acao: "entregar" | "agendar_retorno"; resultValue?: string; unit?: string; refRange?: string; isCritical?: boolean }) =>
      request<{ exam: Exame }>(`/api/admin/exames/${encodeURIComponent(id)}/avaliar`, { method: "POST", body }),
    acknowledgeExame: (id: string, note = "") =>
      request<{ exam: Exame }>(`/api/admin/exames/${encodeURIComponent(id)}/acknowledge`, { method: "POST", body: { note } }),
    exameEntregue: (id: string) => request<{ exam: Exame }>(`/api/admin/exames/${encodeURIComponent(id)}/entregue`, { method: "POST", body: {} }),
    acessos: () =>
      request<{
        professionalScope?: "clinic" | "own";
        clinicalIdleTimeoutMin?: number;
        require2faClinical?: boolean;
        members: MemberAccess[];
        professionals: (ProfissionalDados & { linkedUserId?: string | null })[];
      }>("/api/admin/acessos"),
    cbos: () => request<{ grupos: CboGrupo[] }>("/api/admin/cbos"),
    salvarDadosProfissional: (id: string, body: Partial<DadosProfissionalInput>) =>
      request<{ professional: ProfissionalDados }>(`/api/admin/profissionais/${encodeURIComponent(id)}/dados`, { method: "PUT", body }),
    salvarAcessos: (userId: string, body: { accesses: string[]; professionalId?: string | null } & Partial<DadosProfissionalInput>) =>
      request<{ ok: boolean; professionalCreated?: boolean }>(`/api/admin/acessos/${encodeURIComponent(userId)}`, { method: "PUT", body }),
    /** professionalId "new" ou vazio com a equipe Consultório: o cadastro da agenda nasce junto. */
    criarFuncionario: (body: {
      name: string;
      email: string;
      password: string;
      accesses: string[];
      professionalId?: string | null;
      professionalRole?: string;
      registry?: string;
      cboCode?: string;
      specialtyKey?: string;
    } & Partial<DadosProfissionalInput>) => request<{ ok: boolean; id: string; professionalCreated?: boolean }>("/api/admin/acessos", { method: "POST", body }),
    trocarSenha: (userId: string, password: string) =>
      request<{ ok: boolean }>(`/api/admin/acessos/${encodeURIComponent(userId)}/senha`, { method: "PUT", body: { password } }),
    apagarFuncionario: (userId: string) =>
      request<{ ok: boolean; deactivated: boolean }>(`/api/admin/acessos/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  },

  admin: {
    getContext: (clinicId?: string) =>
      request<AdminContextResponse>("/api/admin/context", {
        query: clinicId ? { clinicId } : undefined,
      }),
    getOverview: (days?: number) =>
      request<OverviewResponse>("/api/admin/overview", {
        query: days ? { days } : undefined,
      }),

    /* Agenda */
    listAppointments: (query?: {
      date?: string;
      from?: string;
      to?: string;
      professionalId?: string;
      status?: string;
      kind?: string;
      search?: string;
    }) => request<AppointmentsListResponse>("/api/admin/appointments", { query }),
    getAppointment: (id: string) =>
      request<{ appointment: AppointmentItem }>(
        `/api/admin/appointments/${encodeURIComponent(id)}`,
      ),
    createAppointment: (body: Record<string, unknown>) =>
      request<AppointmentMutationResponse>("/api/admin/appointments", { method: "POST", body }),
    updateAppointment: (id: string, body: Record<string, unknown>) =>
      request<AppointmentMutationResponse>(
        `/api/admin/appointments/${encodeURIComponent(id)}`,
        { method: "PATCH", body },
      ),
    deleteAppointment: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/appointments/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    setAppointmentStatus: (id: string, status: string, reason?: string) =>
      request<AppointmentMutationResponse>(
        `/api/admin/appointments/${encodeURIComponent(id)}/status`,
        { method: "POST", body: { status, reason } },
      ),
    checkinAppointment: (id: string) =>
      request<AppointmentMutationResponse>(
        `/api/admin/appointments/${encodeURIComponent(id)}/checkin`,
        { method: "POST" },
      ),
    callTvAppointment: async (id: string, roomName?: string) => {
      const r = await request<AppointmentMutationResponse>(
        `/api/admin/appointments/${encodeURIComponent(id)}/call-tv`,
        { method: "POST", body: roomName ? { roomName } : {} },
      );
      try {
        const c = new BroadcastChannel("pulso-tv");
        c.postMessage({ t: "chamada", id });
        c.close();
      } catch {
        /* navegador sem BroadcastChannel */
      }
      return r;
    },
    confirmDeposit: (id: string, body?: { paymentMethod?: string; notes?: string; amountCents?: number }) =>
      request<AppointmentMutationResponse>(
        `/api/admin/appointments/${encodeURIComponent(id)}/confirm-deposit`,
        { method: "POST", body: body || {} },
      ),

    /* CRM Pacientes & Prontuario */
    listPatients: (query?: { q?: string; stage?: string; limit?: number }) =>
      request<Record<string, unknown>>("/api/admin/patients", { query }),
    createPatient: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/patients", { method: "POST", body }),
    getPatient: (id: string) =>
      request<Record<string, unknown>>(`/api/admin/patients/${encodeURIComponent(id)}`),
    updatePatient: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/patients/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),
    /** Remove a pedido do paciente: arquiva se tem prontuário (guardado 20 anos), apaga se nunca foi atendido. */
    deletePatient: (id: string) =>
      request<{ ok: boolean; archived: boolean; message: string }>(`/api/admin/patients/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    /** Tudo o que a clínica guarda do paciente (LGPD art. 18), para entregar a ele. */
    exportPatient: (id: string) =>
      request<Record<string, unknown>>(`/api/admin/patients/${encodeURIComponent(id)}/export`),
    movePatientStage: (id: string, stage: string, reason?: string) =>
      request<Record<string, unknown>>(`/api/admin/patients/${encodeURIComponent(id)}/stage`, {
        method: "POST",
        body: { stage, reason },
      }),
    addAllergy: (
      patientId: string,
      body: {
        substance: string;
        reaction?: string;
        severity?: "leve" | "moderada" | "grave";
        source?: string;
      },
    ) =>
      request<{ allergy: StructuredAllergy; allergiesSummary: string }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/allergies`,
        { method: "POST", body },
      ),
    updateAllergy: (
      patientId: string,
      allergyId: string,
      body: {
        status?: "ativo" | "inativo" | "descartado";
        severity?: "leve" | "moderada" | "grave";
        reaction?: string;
        verify?: boolean;
      },
    ) =>
      request<{ ok: boolean; allergiesSummary: string }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/allergies/${encodeURIComponent(allergyId)}`,
        { method: "PATCH", body },
      ),
    addMedication: (
      patientId: string,
      body: {
        name: string;
        dosage?: string;
        frequency?: string;
        route?: string;
        source?: string;
      },
    ) =>
      request<{ medication: StructuredMedication; medicationsSummary: string }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/medications`,
        { method: "POST", body },
      ),
    updateMedication: (
      patientId: string,
      medId: string,
      body: {
        status?: "ativo" | "suspenso" | "concluido";
        dosage?: string;
        frequency?: string;
        route?: string;
        verify?: boolean;
      },
    ) =>
      request<{ ok: boolean; medicationsSummary: string }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/medications/${encodeURIComponent(medId)}`,
        { method: "PATCH", body },
      ),
    problemas: (patientId: string) =>
      request<{ problems: PatientProblem[] }>(`/api/admin/patients/${encodeURIComponent(patientId)}/problemas`),
    novoProblema: (patientId: string, body: { label: string; cidCode?: string; note?: string }) =>
      request<{ problems: PatientProblem[] }>(`/api/admin/patients/${encodeURIComponent(patientId)}/problemas`, { method: "POST", body }),
    mudarProblema: (patientId: string, problemId: string, body: { status?: "resolvido" | "pendente"; note?: string }) =>
      request<{ problems: PatientProblem[] }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/problemas/${encodeURIComponent(problemId)}`,
        { method: "PATCH", body },
      ),
    meuPerfil: () => request<MeuPerfil>("/api/admin/me/perfil"),
    minhaFoto: (file: FotoArquivo) => request<{ avatarUrl: string }>("/api/admin/midia/minha-foto", { method: "POST", body: { file } }),
    fotos: () => request<FotosDaClinica>("/api/admin/midia"),
    enviarFoto: (body: { alvo: "logo" | "capa" | "galeria" | "profissional"; professionalId?: string; legenda?: string; file: FotoArquivo }) =>
      request<FotosDaClinica & { url: string }>("/api/admin/midia", { method: "POST", body }),
    tirarFoto: (body: { alvo: "logo" | "galeria"; url?: string }) => request<FotosDaClinica>("/api/admin/midia", { method: "DELETE", body }),
    salvarMeuPerfil: (body: { name?: string; professional?: Partial<Omit<NonNullable<MeuPerfil["professional"]>, "id">> }) =>
      request<MeuPerfil>("/api/admin/me/perfil", { method: "PUT", body }),
    searchDcb: (q: string, limit = 12) =>
      request<{
        items: Array<{
          dcbCode: string;
          dcbName: string;
          synonyms: string[];
          defaultConcentration: string;
          defaultForm: string;
          defaultRoute: string;
          prescriptionType: "simples" | "antimicrobiano" | "controle_especial_c1" | "notificacao_b" | "notificacao_a";
          anvisaList: string;
        }>;
        notice: string;
      }>(`/api/admin/dcb/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(String(limit))}`),
    addClinicalNote: (patientId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/patients/${encodeURIComponent(patientId)}/notes`, {
        method: "POST",
        body,
      }),
    updateClinicalNote: (patientId: string, noteId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}`,
        { method: "PATCH", body },
      ),
    deleteClinicalNote: (patientId: string, noteId: string) =>
      request<{ ok: boolean }>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}`,
        { method: "DELETE" },
      ),
    sealDocument: (
      patientId: string,
      noteId: string,
      kind: "receita" | "atestado" | "guia" | "relatorio",
      signWithCertificate = true,
    ) =>
      request<{
        document: {
          id: string;
          verifyCode: string;
          sha256: string;
          signerName: string;
          signerRegistry: string;
          icpStatus: string;
          cryptoSigned?: boolean;
          cryptoVerified?: boolean;
          signatureScope?: string;
          pdfSignature?: string;
          signatureAlg?: string;
          signedAt?: string | null;
          certificate?: {
            subject: string;
            issuer: string;
            serialNumber: string;
            fingerprint256: string;
            isIcpBrasil: boolean;
          } | null;
          notice?: string;
          verifyPath: string;
          issuedAt: string;
        };
      }>(`/api/admin/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}/documents`, {
        method: "POST",
        body: { kind, signWithCertificate },
      }),
    listNoteDocuments: (patientId: string, noteId: string) =>
      request<{
        documents: Array<{
          id: string;
          kind: string;
          verifyCode: string;
          sha256: string;
          signerName: string;
          signerRegistry: string;
          icpStatus: string;
          cryptoSigned: boolean;
          cryptoVerified: boolean;
          signatureScope: string;
          pdfSignature: string;
          signatureAlg: string;
          signedAt: string | null;
          certificate: {
            subject: string;
            issuer: string;
            serialNumber: string;
            fingerprint256: string;
            isIcpBrasil: boolean;
          } | null;
          notice: string;
          verifyPath: string;
          issuedAt: string;
        }>;
      }>(`/api/admin/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}/documents`),
    certificates: {
      mine: () =>
        request<{
          active: {
            id: string;
            label: string;
            provider: string;
            subject: string;
            commonName: string;
            issuer: string;
            issuerCn: string;
            serialNumber: string;
            fingerprint256: string;
            validFrom: string;
            validTo: string;
            expired: boolean;
            isIcpBrasil: boolean;
            signatureAlg: string;
            active: boolean;
            createdAt: string;
            revokedAt: string | null;
          } | null;
          certificates: Array<{
            id: string;
            label: string;
            provider: string;
            subject: string;
            commonName: string;
            issuer: string;
            issuerCn: string;
            serialNumber: string;
            fingerprint256: string;
            validFrom: string;
            validTo: string;
            expired: boolean;
            isIcpBrasil: boolean;
            signatureAlg: string;
            active: boolean;
            createdAt: string;
            revokedAt: string | null;
          }>;
          providers: Array<{ id: string; name: string; mode: string; available: boolean; description: string }>;
        }>("/api/admin/certificates/mine"),
      install: (data: { certPem: string; keyPem: string; passphrase?: string; label?: string }) =>
        request<{
          certificate: {
            id: string;
            label: string;
            commonName: string;
            issuerCn: string;
            serialNumber: string;
            fingerprint256: string;
            validTo: string;
            isIcpBrasil: boolean;
            signatureAlg: string;
            active: boolean;
          };
        }>("/api/admin/certificates/mine", {
          method: "POST",
          body: data,
        }),
      revoke: (certId: string) =>
        request<{ ok: boolean; id: string; revokedAt: string }>(
          `/api/admin/certificates/mine/${encodeURIComponent(certId)}`,
          { method: "DELETE" },
        ),
    },
    breakGlass: (patientId: string, reason: string, durationHours = 4) =>
      request<{
        breakGlass: { id: string; patientId: string; reason: string; createdAt: string; expiresAt: string; durationHours: number };
      }>(`/api/admin/patients/${encodeURIComponent(patientId)}/break-glass`, {
        method: "POST",
        body: { reason, durationHours },
      }),
    setClinicVisibility: (professionalScope: "clinic" | "own") =>
      request<{ professionalScope: "clinic" | "own" }>("/api/admin/clinic/visibility", {
        method: "PATCH",
        body: { professionalScope },
      }),
    setClinicSecurityPolicy: (body: { clinicalIdleTimeoutMin?: number; require2faClinical?: boolean }) =>
      request<{ clinicalIdleTimeoutMin: number; require2faClinical: boolean }>("/api/admin/clinic/security-policy", {
        method: "PATCH",
        body,
      }),
    auditLogs: (query?: { limit?: number; offset?: number; action?: string; onlyBreakGlass?: string; patientId?: string; userId?: string }) =>
      request<{
        items: Array<{
          id: string;
          seq: number | null;
          prevHash: string;
          entryHash: string;
          userId: string | null;
          userName: string | null;
          userEmail: string | null;
          action: string;
          method: string;
          path: string;
          status: number;
          ip: string;
          meta: Record<string, unknown>;
          createdAt: string;
        }>;
        total: number;
        limit: number;
        offset: number;
        activeBreakGlass: Array<{
          id: string;
          userId: string;
          userName: string | null;
          userEmail: string | null;
          professionalId: string | null;
          patientId: string;
          patientName: string | null;
          reason: string;
          createdAt: string;
          expiresAt: string;
        }>;
        chainHead: { seq: number; entryHash: string };
      }>("/api/admin/audit-logs", { query }),
    verifyAuditChain: () =>
      request<{
        valid: boolean;
        totalEntries: number;
        clinicEntries: number;
        headSeq: number;
        headHash: string;
        genesisHash: string;
        immutableTriggersActive: boolean;
        brokenAt: { seq: number | null; id: string; expectedSeq: number; reason: string } | null;
        verifiedAt: string;
      }>("/api/admin/audit-logs/verify"),
    listPatientConsents: (patientId: string) =>
      request<{
        items: Array<{
          id: string;
          patientId: string;
          category: string;
          status: "granted" | "revoked" | "declined";
          termVersion: string;
          legalBasis: string;
          scopeDetail: string;
          guardianName: string;
          guardianDocument: string;
          evidenceChannel: string;
          recordedBy: string;
          recordedAt: string;
          revocationReason: string;
        }>;
        latestByCategory: Record<string, {
          id: string;
          patientId: string;
          category: string;
          status: "granted" | "revoked" | "declined";
          termVersion: string;
          legalBasis: string;
          scopeDetail: string;
          guardianName: string;
          guardianDocument: string;
          evidenceChannel: string;
          recordedBy: string;
          recordedAt: string;
          revocationReason: string;
        }>;
      }>(`/api/admin/patients/${encodeURIComponent(patientId)}/consents`),
    recordPatientConsent: (
      patientId: string,
      body: {
        category: string;
        status: "granted" | "revoked" | "declined";
        legalBasis?: string;
        termVersion?: string;
        scopeDetail?: string;
        guardianName?: string;
        guardianDocument?: string;
        evidenceChannel?: string;
        revocationReason?: string;
      },
    ) =>
      request<{
        consent: {
          id: string;
          patientId: string;
          category: string;
          status: "granted" | "revoked" | "declined";
          termVersion: string;
          legalBasis: string;
          scopeDetail: string;
          guardianName: string;
          guardianDocument: string;
          evidenceChannel: string;
          recordedBy: string;
          recordedAt: string;
          revocationReason: string;
        };
      }>(`/api/admin/patients/${encodeURIComponent(patientId)}/consents`, {
        method: "POST",
        body,
      }),
    addNoteAmendment: (
      patientId: string,
      noteId: string,
      body: { reason: string; content: string; sigtapCode?: string; sigtapLabel?: string; cidCode?: string; cidLabel?: string },
    ) =>
      request<Record<string, unknown>>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/notes/${encodeURIComponent(noteId)}/amendments`,
        { method: "POST", body },
      ),
    listProposals: (query?: { status?: string; patientId?: string }) =>
      request<Record<string, unknown>>("/api/admin/proposals", { query }),
    createProposal: (patientId: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/api/admin/patients/${encodeURIComponent(patientId)}/proposals`,
        { method: "POST", body },
      ),
    updateProposal: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/proposals/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),
  },

  /* ---------- GROWTH (RADAR, FINANCEIRO, ESTUDIO, AGENCIA, API KEYS, WEBHOOKS) ---------- */
  gestao: {
    monthReport: (month?: string) => request<MonthReport>("/api/admin/reports/month", { query: { month } }),
    listContracts: (kind?: ContractKind) => request<{ contracts: Contract[] }>("/api/admin/contracts", { query: { kind } }),
    getContract: (id: string, month?: string) =>
      request<{ contract: ContractDetail; clinic: ContractClinic | null }>(`/api/admin/contracts/${encodeURIComponent(id)}`, { query: { month } }),
    createContract: (body: Record<string, unknown>) => request<{ contract: ContractDetail }>("/api/admin/contracts", { method: "POST", body }),
    updateContract: (id: string, body: Record<string, unknown>) =>
      request<{ contract: ContractDetail }>(`/api/admin/contracts/${encodeURIComponent(id)}`, { method: "PUT", body }),
    setContractStatus: (id: string, status: ContractStatus) =>
      request<{ contract: ContractDetail; installmentsCreated: number; installmentsCancelled: number }>(
        `/api/admin/contracts/${encodeURIComponent(id)}/status`,
        { method: "POST", body: { status } },
      ),
    parcelaPix: (contractId: string, txId: string) =>
      request<{ payload: string; qrDataUrl: string; amountCents: number; whatsappUrl: string; message: string }>(
        `/api/admin/contracts/${encodeURIComponent(contractId)}/parcelas/${encodeURIComponent(txId)}/pix`,
        { method: "POST" },
      ),
    parcelaRecebida: (contractId: string, txId: string, method: string) =>
      request<{ contract: ContractDetail }>(`/api/admin/contracts/${encodeURIComponent(contractId)}/parcelas/${encodeURIComponent(txId)}/recebido`, {
        method: "POST",
        body: { method },
      }),
    deleteContract: (id: string) => request<{ ok: boolean }>(`/api/admin/contracts/${encodeURIComponent(id)}`, { method: "DELETE" }),
    billContract: (id: string, month: string) =>
      request<{ contract: ContractDetail; amountCents: number; dueDate: string }>(`/api/admin/contracts/${encodeURIComponent(id)}/bill`, {
        method: "POST",
        body: { month },
      }),
    payers: () => request<{ payers: ContractPayer[] }>("/api/admin/contracts/payers"),
    setPayer: (appointmentId: string, contractId: string | null, susAutorizacao?: string) =>
      request<{ appointmentId: string; contractId: string | null; payerName: string; susAutorizacao: string }>(
        `/api/admin/appointments/${encodeURIComponent(appointmentId)}/payer`,
        { method: "PUT", body: susAutorizacao === undefined ? { contractId } : { contractId, susAutorizacao } },
      ),
  },
  growth: {
    getRecovery: () => request<Record<string, unknown>>("/api/admin/recovery"),
    logRecoveryAction: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/recovery/actions", { method: "POST", body }),
    updateRecoveryAction: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/recovery/actions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),

    financePainel: () => request<FinancePainel>("/api/admin/finance/painel"),
    getFinanceSummary: (query?: { from?: string; to?: string }) =>
      request<Record<string, unknown>>("/api/admin/finance/summary", { query }),
    listTransactions: (query?: { kind?: string; status?: string; from?: string; to?: string; limit?: number }) =>
      request<Record<string, unknown>>("/api/admin/finance/transactions", { query }),
    createTransaction: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/finance/transactions", { method: "POST", body }),
    createPixCharge: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/finance/pix-charge", { method: "POST", body }),
    payTransaction: (id: string, body?: Record<string, unknown>) =>
      request<Record<string, unknown>>(
        `/api/admin/finance/transactions/${encodeURIComponent(id)}/pay`,
        { method: "POST", body: body || {} },
      ),
    updateTransaction: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/finance/transactions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),
    deleteTransaction: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/finance/transactions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),

    primeiroAcesso: () => request<PrimeiroAcesso>("/api/admin/primeiro-acesso"),
    primeiroAcessoEuAtendo: (body: { funcao: string; registro: string; cboCode: string }) =>
      request<{ ok: boolean; professionalId: string }>("/api/admin/primeiro-acesso/eu-atendo", { method: "POST", body }),
    primeiroAcessoConcluir: () => request<{ ok: boolean }>("/api/admin/primeiro-acesso/concluir", { method: "POST", body: {} }),
    getStudio: () => request<Record<string, unknown>>("/api/admin/studio"),
    updateStudioClinic: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/studio/clinic", { method: "PUT", body }),
    updateStudioHours: (hours: unknown[]) =>
      request<Record<string, unknown>>("/api/admin/studio/hours", { method: "PUT", body: { hours } }),
    updateStudioTestimonials: (testimonials: unknown[]) =>
      request<Record<string, unknown>>("/api/admin/studio/testimonials", {
        method: "PUT",
        body: { testimonials },
      }),
    updateStudioFaqs: (faqs: unknown[]) =>
      request<Record<string, unknown>>("/api/admin/studio/faqs", { method: "PUT", body: { faqs } }),
    listServices: () => request<Record<string, unknown>>("/api/admin/studio/services"),
    /** Serviços ativos com o código SUS, para o prontuário (consultório e recepção leem). */
    clinicServices: () =>
      request<{ services: { id: string; name: string; category: string; durationMin: number; sigtapCode: string; sigtapName: string }[] }>(
        "/api/admin/clinic-services",
      ),
    createService: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/studio/services", { method: "POST", body }),
    updateService: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/studio/services/${encodeURIComponent(id)}`, {
        method: "PUT",
        body,
      }),
    deleteService: (id: string) =>
      request<Record<string, unknown>>(`/api/admin/studio/services/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    createProfessional: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/studio/professionals", { method: "POST", body }),
    updateProfessional: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/studio/professionals/${encodeURIComponent(id)}`, {
        method: "PUT",
        body,
      }),
    deleteProfessional: (id: string) =>
      request<Record<string, unknown>>(`/api/admin/studio/professionals/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),

    listAgencyClinics: () => request<Record<string, unknown>>("/api/admin/agency/clinics"),
    createAgencyClinic: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/agency/clinics", { method: "POST", body }),
    cloneAgencyClinic: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/agency/clinics/clone", { method: "POST", body }),
    deleteAgencyClinic: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/agency/clinics/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),

    listApiKeys: () => request<Record<string, unknown>>("/api/admin/api-keys"),
    createApiKey: (body: { name: string; scopes?: string[] }) =>
      request<Record<string, unknown>>("/api/admin/api-keys", { method: "POST", body }),
    updateApiKey: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/api-keys/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),
    deleteApiKey: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/api-keys/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),

    listWebhooks: () => request<Record<string, unknown>>("/api/admin/webhooks"),
    createWebhook: (body: Record<string, unknown>) =>
      request<Record<string, unknown>>("/api/admin/webhooks", { method: "POST", body }),
    updateWebhook: (id: string, body: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/api/admin/webhooks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      }),
    deleteWebhook: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/webhooks/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    testWebhook: (id: string) =>
      request<Record<string, unknown>>(`/api/admin/webhooks/${encodeURIComponent(id)}/test`, {
        method: "POST",
      }),
    listWebhookLogs: (id?: string) =>
      request<Record<string, unknown>>(
        id ? `/api/admin/webhooks/${encodeURIComponent(id)}/logs` : "/api/admin/webhooks/logs",
      ),
  },

  /* ---------- DATASUS / SIA-SUS & PREFEITURAS ---------- */
  sus: {
    getStatus: () => request<SusStatusResponse>("/api/admin/sus/status"),
    clinic: () => request<SusClinicRadar>("/api/admin/sus/clinica"),
    listPackages: (remote = true) =>
      request<Record<string, unknown>>("/api/admin/sus/packages", {
        query: { remote: remote ? "1" : "0" },
      }),
    sync: (body?: { filename?: string; source?: "auto" | "local" | "ftp"; force?: boolean }) =>
      request<Record<string, unknown>>("/api/admin/sus/sync", {
        method: "POST",
        body: body || { source: "auto" },
      }),
    getDiff: (query?: { from?: string; to?: string; q?: string; group?: string; limit?: number }) =>
      request<SusDiffResponse>("/api/admin/sus/diff", { query }),
    search: (query: {
      q?: string;
      type?: "all" | "sigtap" | "cid" | "cbo";
      competencia?: string;
      group?: string;
      financiamento?: string;
      complexidade?: string;
      onlyPriced?: boolean;
      limit?: number;
    }) => request<SusSearchResponse>("/api/admin/sus/search", { query }),
    cid: (codigo: string) =>
      request<SusCidDetail>(`/api/admin/sus/cids/${encodeURIComponent(codigo)}`),
    getProcedure: (codigo: string, competencia?: string) =>
      request<Record<string, unknown>>(
        `/api/admin/sus/procedures/${encodeURIComponent(codigo)}`,
        { query: competencia ? { competencia } : undefined },
      ),
    validate: (body: SusValidateInput) =>
      request<SusValidateResponse>("/api/admin/sus/validate", { method: "POST", body }),
    simulate: (body: SusSimulateInput) =>
      request<SusSimulateResponse>("/api/admin/sus/simulate", { method: "POST", body }),
    listMunicipios: (query?: {
      q?: string;
      uf?: string;
      condicao?: string;
      sort?: string;
      limit?: number;
      offset?: number;
    }) => request<Record<string, unknown>>("/api/admin/sus/municipios", { query }),
    searchCiap2: (q = "", limit = 15) =>
      request<{ items: Array<{ code: string; label: string; chapter: string }> }>("/api/admin/sus/ciap2", {
        query: { q, limit },
      }),
    listBpaProfessionals: () =>
      request<{ professionals: Array<{ id: string; name: string; cns: string; cboCode: string }> }>("/api/admin/sus/bpa-professionals"),
    updateBpaProfessionalCns: (id: string, cns: string) =>
      request<{ cns: string }>(`/api/admin/sus/bpa-professionals/${encodeURIComponent(id)}`, { method: "PATCH", body: { cns } }),
    getBpaSettings: () =>
      request<{ settings: { responsibleName: string; responsibleAcronym: string; responsibleDocument: string; destinationName: string; destinationIndicator: "M" | "E" | ""; systemVersion: string } }>("/api/admin/sus/bpa-settings"),
    saveBpaSettings: (settings: { responsibleName: string; responsibleAcronym: string; responsibleDocument: string; destinationName: string; destinationIndicator: "M" | "E"; systemVersion: string }) =>
      request<{ ok: boolean }>("/api/admin/sus/bpa-settings", { method: "PUT", body: settings }),
    exportBpaI: (competencia?: string) =>
      request<{
        competencia: string;
        clinic: { id: string; name: string; cnes: string; hasValidCnes: boolean };
        summary: { totalNotes: number; readyCount: number; pendingCount: number; sheets: number; controlField: string };
        txt: string;
        pending: Array<{ noteId: string; patientName: string; professionalName?: string; sigtap?: string; missing: string[] }>;
        disclaimer: string;
      }>("/api/admin/sus/export/bpa-i", {
        query: competencia ? { competencia } : undefined,
      }),
    bpa: (competencia?: string, contrato?: string | null) =>
      request<BpaProducao>("/api/admin/sus/bpa", { query: { ...(competencia ? { competencia } : {}), ...(contrato ? { contrato } : {}) } }),
    bpaSavePrefeitura: (id: string, body: Partial<Pick<BpaPrefeitura, "destinoNome" | "destinoIndicador" | "municipioIbge" | "mapeamento">>) =>
      request<{ prefeitura: BpaPrefeitura }>(`/api/admin/sus/bpa/prefeituras/${encodeURIComponent(id)}`, { method: "PUT", body }),
    saveBpaRule: (sigtap: string, rule: BpaRule) =>
      request<{ rule: BpaRule }>(`/api/admin/sus/bpa/regras/${encodeURIComponent(sigtap)}`, { method: "PUT", body: rule }),
    bpaExclude: (noteId: string, reason: string) =>
      request<{ ok: boolean }>(`/api/admin/sus/bpa/fora/${encodeURIComponent(noteId)}`, { method: "POST", body: { reason } }),
    bpaInclude: (noteId: string) =>
      request<{ ok: boolean }>(`/api/admin/sus/bpa/fora/${encodeURIComponent(noteId)}`, { method: "DELETE" }),
    bpaGenerate: (competencia: string, contrato?: string | null) =>
      request<{ remessa: BpaRemessa }>("/api/admin/sus/bpa/remessas", { method: "POST", body: contrato ? { competencia, contrato } : { competencia } }),
    saveBpaCnes: (cnes: string) =>
      request<{ cnes: string }>("/api/admin/sus/bpa/cnes", { method: "PUT", body: { cnes } }),
    bpaMarkSent: (id: string) =>
      request<{ ok: boolean }>(`/api/admin/sus/bpa/remessas/${encodeURIComponent(id)}/enviada`, { method: "POST" }),
    /** Baixa o arquivo exatamente como foi gerado (bytes Latin-1, sem conversão). */
    bpaDownload: async (id: string, fileName: string) => {
      const headers: Record<string, string> = {};
      const clinicId = getStoredClinicId();
      if (clinicId) headers["X-Clinic-Id"] = clinicId;
      const res = await fetch(`/api/admin/sus/bpa/remessas/${encodeURIComponent(id)}/arquivo`, { headers, credentials: "same-origin" });
      if (!res.ok) throw new ApiError("Não foi possível baixar o arquivo.", res.status);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  },
};

export interface CboGrupo {
  id: "medico" | "dentista" | "fisio";
  label: string;
  conselho: string;
  prontuario: string;
  cbos: Array<{ codigo: string; formatado: string; descricao: string }>;
}

/** O que o cadastro do profissional guarda para agenda, prontuário e BPA. */
export interface DadosProfissionalInput {
  cboCode: string;
  professionalRole: string;
  council: string;
  councilUf: string;
  councilNumber: string;
  cpf: string;
  cns: string;
  ine: string;
}

export interface ProfissionalDados {
  id: string;
  name: string;
  role: string;
  cboCode: string;
  cboDescricao: string;
  cboGrupo: string;
  cboLiberado: boolean;
  specialtyKey: string;
  registry: string;
  council: string;
  councilUf: string;
  councilNumber: string;
  cpf: string;
  cns: string;
  ine: string;
}

export interface BpaRule {
  carater: string;
  servico: string;
  classificacao: string;
  quantidade: string;
}

export interface BpaServicoSus {
  servico: string;
  classificacao: string;
  servicoNome: string;
  classificacaoNome: string;
}

export interface BpaIssue {
  field: string;
  label: string;
  message: string;
  fix: "paciente" | "profissional" | "clinica" | "evolucao" | "regra" | "contrato";
  /** A tabela SIGTAP ou o contrato recusaria: fica fora do arquivo até corrigir. */
  glosa?: boolean;
}

export interface BpaAlert {
  code: string;
  title: string;
  message: string;
  severity: "glosa" | "atencao";
}

export interface BpaRow {
  noteId: string;
  patientId: string;
  patientName: string;
  professionalId: string | null;
  professionalName: string;
  date: string;
  dateFromRecord: boolean;
  sigtap: string;
  sigtapFormatted: string;
  sigtapName: string;
  /** SIGTAP ou CID corrigido por adendo (o original fica guardado). */
  retificado?: boolean;
  quantity: number;
  valueCents: number;
  status: "pronto" | "pendente" | "fora";
  issues: BpaIssue[];
  alerts: BpaAlert[];
  excludedReason: string;
}

export interface BpaRemessa {
  id: string;
  competencia: string;
  versao: number;
  fileName: string;
  sha256: string;
  recordCount: number;
  sheetCount: number;
  control: string;
  valueCents: number;
  noteIds: string[];
  createdAt: string;
  createdBy: string;
  sentAt: string | null;
  sentBy: string;
}

export type BpaOrigem = "pulso" | "fixo" | "vazio";
export interface BpaCampo {
  key: string;
  label: string;
  bloco: string;
  pulso: string;
  fixo: boolean;
  vazio: boolean;
  max?: number;
  num?: boolean;
  opcoes?: string[];
}
export interface BpaPrefeitura {
  id: string;
  numero: string;
  nome: string;
  cnpj: string;
  status: string;
  vigenciaInicio: string;
  vigenciaFim: string;
  tetoMensalCents: number;
  procedimentos: string[];
  destinoNome: string;
  destinoIndicador: "M" | "E" | string;
  municipioIbge: string;
  mapeamento: Record<string, { origem: BpaOrigem; valor: string }>;
  configurado: boolean;
}

export interface BpaProducao {
  competencia: string;
  clinic: { id: string; name: string; cnes: string; cnesOk: boolean };
  remessa: {
    ok: boolean;
    settings: { responsibleName: string; responsibleAcronym: string; responsibleDocument: string; destinationName: string; destinationIndicator: string; systemVersion: string };
  };
  susAvailable: boolean;
  summary: {
    total: number;
    ready: number;
    pending: number;
    out: number;
    readyValueCents: number;
    pendingValueCents: number;
    sheets: number;
    professionals: number;
    glosaAlerts: number;
    dateFromRecord: number;
    tetoCents: number;
  };
  /** Prefeitura aberta (null = clínica sem contrato de prefeitura: um arquivo só). */
  prefeitura: BpaPrefeitura | null;
  prefeituras: Array<{ id: string; nome: string; numero: string; status: string; atendimentos: number }>;
  semPrefeitura: number;
  campos: BpaCampo[];
  professionals: Array<{ professionalId: string | null; name: string; cns: string; cbo: string; ready: number; pending: number; out: number; valueCents: number; sheets: number }>;
  procedures: Array<{
    sigtap: string;
    sigtapFormatted: string;
    name: string;
    count: number;
    ready: number;
    valueCents: number;
    rule: BpaRule;
    /** Pares serviço/classificação aceitos pela tabela SIGTAP (vazio = não exige). */
    servicos: BpaServicoSus[];
  }>;
  rows: BpaRow[];
  remessas: BpaRemessa[];
  status: { sent: boolean; sentAt: string | null; latestVersion: number; newSinceLatest: number; leftLatest: number };
  carater: Array<[string, string]>;
}

export interface StructuredAllergy {
  id: string;
  substance: string;
  reaction: string;
  severity: "leve" | "moderada" | "grave" | string;
  status: "ativo" | "inativo" | "descartado" | string;
  source: string;
  recordedBy: string;
  recordedRegistry: string;
  verifiedAt: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface StructuredMedication {
  id: string;
  name: string;
  dosage: string;
  frequency: string;
  route: string;
  status: "ativo" | "suspenso" | "concluido" | string;
  source: string;
  recordedBy: string;
  recordedRegistry: string;
  verifiedAt: string;
  updatedAt?: string;
  updatedBy?: string;
}

export type PrimeiroAcesso = {
  mostrar: boolean;
  modo: "criar" | "completar" | null;
  usuario?: { nome: string };
  clinica?: { id: string; nome: string; especialidade: string; whatsapp: string; cidade: string; uf: string; endereco: string; slug: string; cnes?: string } | null;
  feito?: { profissionais: number; servicos: number; pix: boolean; euAtendo: boolean };
};
