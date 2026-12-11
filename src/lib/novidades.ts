import type { Access } from "./spaces";

/** Muda a cada versão: quem ainda não viu esta, vê a tela uma vez. */
export const NOVIDADES_VERSAO = "2026-12";
export const NOVIDADES_TITULO = "Dezembro de 2026";

export type NovidadeArte = "abertura" | "coracao" | "arcada" | "fisio" | "bpa" | "recepcao" | "auditoria" | "seguranca" | "final";

export interface Novidade {
  id: string;
  arte: NovidadeArte;
  /** Quem vê este passo. */
  para: Access[];
  kicker: string;
  titulo: string;
  texto: string;
  itens?: string[];
  acao?: { label: string; href: string; para?: Access[] };
}

export interface Especialista {
  id: "dentista" | "cardiologista" | "fisioterapeuta";
  nome: string;
  conselho: string;
  foto: string;
  ganha: string[];
}

export const ESPECIALISTAS: Especialista[] = [
  {
    id: "dentista",
    nome: "Dentista",
    conselho: "CRO",
    foto: "/novidades/dentista.webp",
    ganha: [
      "Arcada 3D: clique no dente e marque cárie, canal, implante…",
      "Faces do dente e procedimento planejado",
      "Dentes marcados viram orçamento",
    ],
  },
  {
    id: "cardiologista",
    nome: "Cardiologista",
    conselho: "CRM",
    foto: "/novidades/cardiologista.webp",
    ganha: [
      "Coração 3D: clique na estrutura e marque o achado",
      "Vasos 3D: pulsos, trombose, varizes",
      "ECG, eco e escores CHA₂DS₂-VASc e HAS-BLED",
    ],
  },
  {
    id: "fisioterapeuta",
    nome: "Fisioterapeuta",
    conselho: "CREFITO",
    foto: "/novidades/fisioterapeuta.webp",
    ganha: [
      "Corpo 3D com o mapa da dor",
      "Goniometria e força muscular",
      "Testes especiais e condutas da sessão",
    ],
  },
];

const TODOS: Access[] = ["gestao", "profissional", "recepcao", "enfermagem"];
const CLINICOS: Access[] = ["gestao", "profissional", "enfermagem"];

export const NOVIDADES: Novidade[] = [
  {
    id: "abertura",
    arte: "abertura",
    para: TODOS,
    kicker: `Novidades · ${NOVIDADES_TITULO}`,
    titulo: "A Attria ficou especialista",
    texto: "Coração e arcada em 3D, BPA por prefeitura e auditoria do SUS. Leva um minuto para ver tudo.",
  },
  {
    id: "coracao",
    arte: "coracao",
    para: CLINICOS,
    kicker: "Cardiologia",
    titulo: "Um coração 3D que bate",
    texto: "Gire, clique na estrutura e marque o achado: vai direto para a evolução. Vasos 3D, ECG, eco e escores no mesmo lugar.",
  },
  {
    id: "arcada",
    arte: "arcada",
    para: CLINICOS,
    kicker: "Odontologia",
    titulo: "A arcada inteira, dente por dente",
    texto: "Clique no dente e marque cárie, canal ou implante, face por face. O que fica planejado já vira orçamento.",
  },
  {
    id: "fisio",
    arte: "fisio",
    para: CLINICOS,
    kicker: "Fisioterapia",
    titulo: "O mapa da dor no corpo",
    texto: "Marque onde dói, meça o ângulo e a força, registre os testes especiais e as condutas da sessão.",
  },
  {
    id: "bpa",
    arte: "bpa",
    para: ["gestao"],
    kicker: "BPA automático",
    titulo: "Um arquivo por prefeitura",
    texto: "Cada prefeitura tem o seu BPA-I, pronto para o BPA Magnético. Já testado: importou de primeira.",
    acao: { label: "Abrir o BPA", href: "/admin/bpa" },
  },
  {
    id: "recepcao",
    arte: "recepcao",
    para: ["recepcao", "gestao"],
    kicker: "Agenda",
    titulo: "Quem paga já vem marcado",
    texto: "Paciente da prefeitura? Marque uma vez na ficha e as próximas consultas já saem com ela no \"Pago por\", com o número da guia.",
    acao: { label: "Ver a agenda", href: "/admin/agenda", para: ["recepcao", "gestao"] },
  },
  {
    id: "auditoria",
    arte: "auditoria",
    para: ["gestao", "profissional"],
    kicker: "Auditoria do SUS",
    titulo: "Glosa não sai no arquivo",
    texto: "O que o SUS recusaria fica segurado até corrigir, com o motivo e onde arrumar. Errou o código? Corrija por adendo: o original fica guardado.",
    acao: { label: "Ver pendências", href: "/admin/bpa", para: ["gestao"] },
  },
  {
    id: "seguranca",
    arte: "seguranca",
    para: ["gestao"],
    kicker: "Segurança",
    titulo: "Nenhuma senha conhecida",
    texto: "A demonstração vem desligada e cada instalação cria a sua própria senha. Ninguém entra com senha de manual.",
  },
  {
    id: "final",
    arte: "final",
    para: TODOS,
    kicker: "Tudo pronto",
    titulo: "Bora usar",
    texto: "Dá para rever tudo isto quando quiser no ✨ do rodapé da barra lateral.",
  },
];

export const AUDITORIA_CHECAGENS = [
  "CBO × procedimento",
  "CID obrigatório e compatível",
  "Sexo e idade",
  "Serviço e classificação",
  "Quantidade máxima",
  "Fora do contrato",
  "Atendimento repetido",
  "Procedimento revogado",
];

export function novidadesPara(accesses: Access[]): Novidade[] {
  const tem = (lista: Access[]) => lista.some((a) => accesses.includes(a));
  return NOVIDADES.filter((n) => tem(n.para)).map((n) => (n.acao && n.acao.para && !tem(n.acao.para) ? { ...n, acao: undefined } : n));
}

const chave = (userId: string) => `pulso:novidades-vista:${userId}`;

export function novidadesVistas(userId: string): boolean {
  try {
    return window.localStorage.getItem(chave(userId)) === NOVIDADES_VERSAO;
  } catch {
    return true;
  }
}

export function marcarNovidadesVistas(userId: string): void {
  try {
    window.localStorage.setItem(chave(userId), NOVIDADES_VERSAO);
  } catch {
    // ignora (modo privado)
  }
}
