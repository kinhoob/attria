import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, BadgeCheck, Check, CircleAlert, ExternalLink, FileText, Landmark, MapPin, MessageCircle, Plus, QrCode, Trash2 } from "lucide-react";
import { api, ApiError, type DadosProfissionalInput, type PrimeiroAcesso as Status } from "../lib/api";
import { adminPathFor, navigate, type AdminSection } from "../lib/router";
import { ESPECIALISTAS } from "../lib/novidades";
import { ArteCapa } from "./Novidades";
import { DadosProfissional, cnsValido, cpfValido, dadosVazios } from "./DadosProfissional";
import { SigtapPicker, formatSigtap } from "./SigtapPicker";
import "../styles/novidades.css";
import "../styles/dados-profissional.css";
import "../styles/primeiro-acesso.css";

type Dia = { enabled: boolean; start: string; end: string; lunchStart: string; lunchEnd: string };
type Horas = Record<number, Dia>;
type Servico = { nome: string; minutos: string; preco: string; sigtap: { code: string; name: string; cents: number } };
type Pessoa = { nome: string; dados: DadosProfissionalInput };
/** sigtapCents: valor da tabela SUS (é o que a prefeitura paga, não o preço particular). */
type Criado = { id: string; nome: string; sigtap: string; sigtapCents?: number };

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const DIAS_LONGOS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const TIPOS_PIX: Array<[string, string]> = [
  ["cnpj", "CNPJ"],
  ["cpf", "CPF"],
  ["email", "E-mail"],
  ["telefone", "Celular"],
  ["aleatoria", "Chave aleatória"],
];

const HORAS_PADRAO: Horas = {
  0: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
  1: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  2: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  3: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  4: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  5: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "13:00" },
  6: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
};

type PassoId = "oi" | "clinica" | "horario" | "equipe" | "servicos" | "sus" | "pagamento" | "pronto";
const TODOS: Array<{ id: PassoId; titulo: string }> = [
  { id: "oi", titulo: "Boas-vindas" },
  { id: "clinica", titulo: "Clínica" },
  { id: "horario", titulo: "Horário" },
  { id: "equipe", titulo: "Equipe" },
  { id: "servicos", titulo: "Serviços" },
  { id: "sus", titulo: "SUS" },
  { id: "pagamento", titulo: "Pagamento" },
  { id: "pronto", titulo: "Pronto" },
];

const hora = (t: string) => {
  const [h, m] = t.split(":");
  return m === "00" ? `${Number(h)}h` : `${Number(h)}h${m}`;
};

/** "Seg a sex, 8h às 18h · Sáb, 8h às 12h": junta dias seguidos com o mesmo horário. */
export function rotuloDoHorario(h: Horas): string {
  const grupos: Array<{ de: number; ate: number; faixa: string }> = [];
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    if (!h[d]?.enabled) continue;
    const faixa = `${hora(h[d].start)} às ${hora(h[d].end)}`;
    const ult = grupos[grupos.length - 1];
    const seguido = ult && (ult.ate + 1) % 7 === d && ult.faixa === faixa;
    if (seguido) ult.ate = d;
    else grupos.push({ de: d, ate: d, faixa });
  }
  if (!grupos.length) return "Horário a combinar";
  return grupos.map((g) => `${g.de === g.ate ? DIAS[g.de] : `${DIAS[g.de]} a ${DIAS[g.ate].toLowerCase()}`}, ${g.faixa}`).join(" · ");
}

const centavos = (v: string) => Math.round(Number(String(v).replace(/\./g, "").replace(",", ".")) * 100) || 0;
const reais = (v: string) => (centavos(v) ? (centavos(v) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "");
const erroDe = (e: unknown) => (e instanceof ApiError ? e.message : "Não deu para salvar. Tente de novo.");
const servicoVazio = (): Servico => ({ nome: "", minutos: "30", preco: "", sigtap: { code: "", name: "", cents: 0 } });
const registroDe = (d: DadosProfissionalInput) => [d.council, d.councilNumber && `${d.councilNumber}${d.councilUf ? `/${d.councilUf}` : ""}`].filter(Boolean).join(" ");
const slugArquivo = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/^prefeitura( municipal)? de /i, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24) || "PREFEITURA";
const competencia = () => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const iniciais = (s: string) =>
  s
    .replace(/^(dr|dra|prof|profa)\.?\s+/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("") || "?";

/**
 * Primeiro acesso do dono, no mesmo visual das novidades: um palco azul que mostra ao vivo
 * o que a pessoa está preenchendo. Cada passo salva na hora. "Fazer depois" fecha e o
 * assistente volta no próximo login. O passo do SUS só aparece para quem atende SUS.
 */
export const PrimeiroAcesso: React.FC<{
  status: Status;
  onTrocarClinica: (clinicId: string) => Promise<void>;
  onFechar: (concluiu: boolean) => void;
}> = ({ status, onTrocarClinica, onFechar }) => {
  const criar = status.modo === "criar";
  const c0 = status.clinica;
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState("");
  const [slug, setSlug] = useState(c0?.slug || "");
  const [clinica, setClinica] = useState({
    nome: c0?.nome || "",
    especialidade: c0?.especialidade || "",
    whatsapp: c0?.whatsapp || "",
    cidade: c0?.cidade || "",
    uf: c0?.uf || "",
    endereco: c0?.endereco || "",
  });
  const [atendeSus, setAtendeSus] = useState(Boolean(c0?.cnes));
  const [criada, setCriada] = useState(!criar);
  const [horas, setHoras] = useState<Horas>(HORAS_PADRAO);
  const jaAtendo = !criar && Boolean(status.feito?.euAtendo);
  const [euAtendo, setEuAtendo] = useState(!jaAtendo);
  const [meus, setMeus] = useState<DadosProfissionalInput>(dadosVazios());
  const [outros, setOutros] = useState<Pessoa[]>([]);
  const [equipe, setEquipe] = useState<Array<{ nome: string; papel: string; semCns: boolean; eu?: boolean }>>([]);
  const [servicos, setServicos] = useState<Servico[]>([{ ...servicoVazio(), nome: "Consulta" }]);
  const [criados, setCriados] = useState<Criado[]>([]);
  const [jaComSus, setJaComSus] = useState<Criado[]>([]);
  const [cnes, setCnes] = useState(c0?.cnes || "");
  const [prefeituras, setPrefeituras] = useState<string[]>([""]);
  const [prefsCriadas, setPrefsCriadas] = useState<string[]>([]);
  const [pix, setPix] = useState({ tipo: "cnpj", chave: "", nome: "", cidade: "" });
  const [sinal, setSinal] = useState(false);
  const [valorSinal, setValorSinal] = useState("50");
  const [naClinica, setNaClinica] = useState(true);
  const [pixPronto, setPixPronto] = useState(false);
  const topo = useRef<HTMLDivElement | null>(null);

  const passos = useMemo(() => TODOS.filter((p) => p.id !== "sus" || atendeSus), [atendeSus]);
  const atual = passos[Math.min(idx, passos.length - 1)];
  const ultimo = atual.id === "pronto";
  const nomeUsuario = status.usuario?.nome || "";
  // "Dra. Ana Souza" -> "Ana" (título não é nome).
  const primeiroNome = nomeUsuario.trim().split(/\s+/).find((w) => !/^(dr|dra|prof|profa|sr|sra)\.?$/i.test(w)) || "";
  const rotulo = useMemo(() => rotuloDoHorario(horas), [horas]);
  const jaTinha = criar ? { profissionais: 0, servicos: 0, pix: false } : { profissionais: 0, servicos: 0, pix: false, ...status.feito };

  // Clínica que já existe: carrega horário, Pix e os serviços que já têm código SUS.
  useEffect(() => {
    if (!criada) return;
    api.growth
      .getStudio()
      .then((r) => {
        const c = (r as { clinic?: Record<string, unknown> }).clinic || {};
        if (c.openingHours && typeof c.openingHours === "object" && Object.keys(c.openingHours).length) setHoras(c.openingHours as Horas);
        setPix((p) => ({
          tipo: String(c.pixKeyType || p.tipo),
          chave: String(c.pixKey || ""),
          nome: String(c.pixMerchantName || clinica.nome || "").slice(0, 25),
          cidade: String(c.pixMerchantCity || clinica.cidade || "").slice(0, 15),
        }));
        if (c.slug) setSlug(String(c.slug));
      })
      .catch(() => undefined);
    api.growth
      .clinicServices()
      .then((r) => setJaComSus(r.services.filter((s) => s.sigtapCode).map((s) => ({ id: s.id, nome: s.name, sigtap: s.sigtapCode }))))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [criada]);

  useEffect(() => {
    topo.current?.scrollTo({ top: 0, behavior: "smooth" });
    setErro("");
  }, [idx]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !ultimo && onFechar(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [ultimo, onFechar]);

  // Quem atende SUS já entra com a prefeitura da própria cidade sugerida.
  useEffect(() => {
    if (atual.id === "sus" && prefeituras.length === 1 && !prefeituras[0] && clinica.cidade.trim() && !prefsCriadas.length) {
      setPrefeituras([`Prefeitura de ${clinica.cidade.trim()}`]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atual.id]);

  function conferirPessoa(d: DadosProfissionalInput, quem: string): string {
    if (!d.cboCode) return `Escolha a profissão (CBO) ${quem}.`;
    if (atendeSus && d.cpf && !cpfValido(d.cpf)) return `O CPF ${quem} não confere.`;
    if (atendeSus && d.cns && !cnsValido(d.cns)) return `O CNS ${quem} não confere.`;
    return "";
  }

  const dadosParaSalvar = (d: DadosProfissionalInput): Partial<DadosProfissionalInput> =>
    atendeSus ? d : { cboCode: d.cboCode, professionalRole: d.professionalRole, council: d.council, councilUf: d.councilUf, councilNumber: d.councilNumber };

  async function salvarPasso(): Promise<boolean> {
    const id = atual.id;
    if (id === "oi" || id === "pronto") return true;

    if (id === "clinica") {
      if (clinica.nome.trim().length < 2) {
        setErro("Escreva o nome da clínica.");
        return false;
      }
      const dados = {
        name: clinica.nome.trim(),
        specialty: clinica.especialidade.trim() || "Clínica",
        whatsapp: clinica.whatsapp.trim(),
        phone: clinica.whatsapp.trim(),
        city: clinica.cidade.trim(),
        state: clinica.uf.trim().toUpperCase().slice(0, 2),
        address: clinica.endereco.trim(),
      };
      if (!criada) {
        const r = (await api.growth.createAgencyClinic({ ...dados, depositRequired: false })) as { clinic?: { id: string; slug: string } };
        if (!r.clinic?.id) throw new Error("A clínica não foi criada.");
        setSlug(r.clinic.slug);
        await onTrocarClinica(r.clinic.id);
        setCriada(true);
      } else {
        await api.growth.updateStudioClinic(dados);
      }
      setPix((p) => ({ ...p, nome: p.nome || dados.name.slice(0, 25), cidade: p.cidade || dados.city.slice(0, 15) }));
      return true;
    }

    if (id === "horario") {
      if (!Object.values(horas).some((d) => d.enabled)) {
        setErro("Marque pelo menos um dia de atendimento.");
        return false;
      }
      await api.growth.updateStudioClinic({ openingHours: horas, openingHoursLabel: rotulo });
      return true;
    }

    if (id === "equipe") {
      const extras = outros.filter((o) => o.nome.trim());
      if (!euAtendo && !extras.length && !jaTinha.profissionais && !equipe.length) {
        setErro("Diga quem atende: você ou outra pessoa. A agenda precisa de alguém.");
        return false;
      }
      const problema = (euAtendo ? conferirPessoa(meus, "de você") : "") || extras.map((o) => conferirPessoa(o.dados, `de ${o.nome.trim()}`)).find(Boolean) || "";
      if (problema) {
        setErro(problema);
        return false;
      }
      const salvos: typeof equipe = [];
      if (euAtendo) {
        const r = await api.growth.primeiroAcessoEuAtendo({ funcao: meus.professionalRole.trim() || "Profissional", registro: registroDe(meus), cboCode: meus.cboCode });
        await api.fila.salvarDadosProfissional(r.professionalId, dadosParaSalvar(meus));
        salvos.push({ nome: nomeUsuario || "Você", papel: meus.professionalRole, semCns: !cnsValido(meus.cns), eu: true });
        setEuAtendo(false);
      }
      const ficaram: Pessoa[] = [];
      for (const o of extras) {
        try {
          const r = (await api.growth.createProfessional({ name: o.nome.trim(), role: o.dados.professionalRole.trim() || "Profissional", cboCode: o.dados.cboCode })) as { professional?: { id: string } };
          if (r.professional?.id) await api.fila.salvarDadosProfissional(r.professional.id, dadosParaSalvar(o.dados));
          salvos.push({ nome: o.nome.trim(), papel: o.dados.professionalRole, semCns: !cnsValido(o.dados.cns) });
        } catch (e) {
          ficaram.push(o);
          setErro(`${o.nome.trim()}: ${erroDe(e)}`);
        }
      }
      setEquipe((v) => [...v, ...salvos]);
      setOutros(ficaram);
      return ficaram.length === 0;
    }

    if (id === "servicos") {
      const validos = servicos.filter((s) => s.nome.trim());
      if (!validos.length && !jaTinha.servicos && !criados.length) {
        setErro("Cadastre pelo menos um serviço. É ele que o paciente escolhe ao agendar.");
        return false;
      }
      const novos: Criado[] = [];
      for (const s of validos) {
        const r = (await api.growth.createService({
          name: s.nome.trim(),
          durationMin: Math.max(10, Number(s.minutos) || 30),
          priceCents: centavos(s.preco),
          category: "Consulta",
          ...(atendeSus && s.sigtap.code ? { sigtapCode: s.sigtap.code, sigtapName: s.sigtap.name } : {}),
        })) as { service?: { id: string } };
        if (r.service?.id) novos.push({ id: r.service.id, nome: s.nome.trim(), sigtap: atendeSus ? s.sigtap.code : "", sigtapCents: s.sigtap.cents });
      }
      setCriados((v) => [...v, ...novos]);
      setServicos([]);
      return true;
    }

    if (id === "sus") {
      const c = cnes.replace(/\D/g, "");
      if (c.length !== 7) {
        setErro("O CNES da clínica tem 7 números. Ele vai no cabeçalho do arquivo do BPA.");
        return false;
      }
      await api.sus.saveBpaCnes(c);
      const nomes = prefeituras.map((p) => p.trim()).filter((p) => p.length >= 2 && !prefsCriadas.includes(p));
      if (nomes.length) {
        const vistos = new Set<string>();
        const itens = [...criados, ...jaComSus].filter((s) => s.sigtap && !vistos.has(s.id) && vistos.add(s.id));
        if (!itens.length) {
          setErro("Para a prefeitura pagar, pelo menos um serviço precisa do código SUS. Volte em Serviços e escolha o procedimento.");
          return false;
        }
        for (const nome of nomes) {
          const r = await api.gestao.createContract({
            kind: "convenio",
            clientType: "prefeitura",
            clientName: nome,
            title: `SUS · ${nome}`,
            items: itens.map((s) => ({ serviceId: s.id, unitCents: s.sigtapCents || 0 })),
          });
          await api.gestao.setContractStatus(r.contract.id, "ativo");
          setPrefsCriadas((v) => [...v, nome]);
        }
      }
      return true;
    }

    if (id === "pagamento") {
      const temChave = pix.chave.trim().length > 0;
      if (sinal && !temChave) {
        setErro("Para pedir sinal no Pix, ponha a chave Pix da clínica.");
        return false;
      }
      await api.growth.updateStudioClinic({
        ...(temChave
          ? { pixKey: pix.chave.trim(), pixKeyType: pix.tipo, pixMerchantName: pix.nome.trim().slice(0, 25), pixMerchantCity: pix.cidade.trim().slice(0, 15) }
          : {}),
        depositRequired: sinal,
        payAtClinic: sinal ? naClinica : true,
        // O texto da página acompanha a regra escolhida.
        heroSubheadline: sinal
          ? "Escolha o especialista, garanta a vaga com sinal abatido na consulta e chegue com a pré-triagem pronta."
          : "Escolha o especialista, marque o horário online e pague no dia da consulta.",
      });
      if (sinal) {
        const dep = centavos(valorSinal);
        for (const s of criados) await api.growth.updateService(s.id, { depositCents: dep });
      }
      setPixPronto(temChave);
      return true;
    }
    return true;
  }

  async function continuar() {
    if (busy) return;
    setBusy(true);
    setErro("");
    try {
      if (await salvarPasso()) {
        if (passos[idx + 1]?.id === "pronto") await api.growth.primeiroAcessoConcluir();
        setIdx((p) => Math.min(passos.length - 1, p + 1));
      }
    } catch (e) {
      setErro(erroDe(e));
    } finally {
      setBusy(false);
    }
  }

  const ir = (section: AdminSection) => {
    onFechar(true);
    navigate(adminPathFor(section));
  };

  const totalProf = jaTinha.profissionais + equipe.filter((p) => !(p.eu && jaAtendo)).length;
  const totalServ = jaTinha.servicos + criados.length;
  const semCns = equipe.filter((p) => p.semCns).length;
  const nomeClinica = clinica.nome.trim() || "Sua clínica";
  const servicosVisiveis = [
    ...criados.map((s) => ({ nome: s.nome, min: "", preco: "", sus: Boolean(s.sigtap) })),
    ...servicos.filter((s) => s.nome.trim()).map((s) => ({ nome: s.nome, min: s.minutos, preco: reais(s.preco), sus: atendeSus && Boolean(s.sigtap.code) })),
  ];
  const pessoasVisiveis = [
    ...equipe.map((p) => ({ nome: p.nome, papel: p.papel })),
    ...(euAtendo ? [{ nome: nomeUsuario || "Você", papel: meus.professionalRole }] : []),
    ...outros.filter((o) => o.nome.trim()).map((o) => ({ nome: o.nome, papel: o.dados.professionalRole })),
  ];

  /* ---------------- Palco: o que a pessoa preenche aparece aqui, ao vivo ---------------- */
  const palco = (() => {
    switch (atual.id) {
      case "oi":
        return <ArteCapa />;
      case "clinica":
        return (
          <div className="pa-arte" aria-hidden="true">
            <div className="pa-pagina">
              <div className="pa-pagina-barra">
                <i />
                <i />
                <i />
                <span>/c/{slug || "sua-clinica"}</span>
              </div>
              <div className="pa-pagina-corpo">
                <span className="pa-pagina-logo">{iniciais(nomeClinica)}</span>
                <strong>{nomeClinica}</strong>
                <small>{clinica.especialidade.trim() || "Especialidade"}</small>
                {(clinica.cidade.trim() || clinica.uf.trim()) && (
                  <small className="pa-pagina-onde">
                    <MapPin size={12} /> {[clinica.cidade.trim(), clinica.uf.trim()].filter(Boolean).join(" · ")}
                  </small>
                )}
                <div className="pa-pagina-botoes">
                  <span className="is-pri">Agendar online</span>
                  <span>
                    <MessageCircle size={12} /> WhatsApp
                  </span>
                </div>
              </div>
              {atendeSus && (
                <span className="pa-selo">
                  <BadgeCheck size={13} /> Atende SUS
                </span>
              )}
            </div>
          </div>
        );
      case "horario":
        return (
          <div className="pa-arte" aria-hidden="true">
            <div className="pa-semana">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const dia = horas[d] || HORAS_PADRAO[d];
                return (
                  <div key={d} className={`pa-semana-dia${dia.enabled ? " is-on" : ""}`}>
                    <strong>{DIAS[d]}</strong>
                    {dia.enabled ? (
                      <>
                        <span>{hora(dia.start)}</span>
                        <i />
                        <span>{hora(dia.end)}</span>
                      </>
                    ) : (
                      <span className="is-off">fechado</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      case "equipe":
        return (
          <div className="pa-arte" aria-hidden="true">
            {pessoasVisiveis.length ? (
              <div className="pa-time">
                {pessoasVisiveis.slice(0, 4).map((p, i) => (
                  <div key={i} className="pa-time-pessoa" style={{ animationDelay: `${i * 70}ms` }}>
                    <span>{iniciais(p.nome)}</span>
                    <strong>{p.nome}</strong>
                    <small>{p.papel || "Agenda própria"}</small>
                  </div>
                ))}
                {pessoasVisiveis.length > 4 && <span className="pa-time-mais">+{pessoasVisiveis.length - 4}</span>}
              </div>
            ) : (
              <div className="pa-fotos">
                {ESPECIALISTAS.map((e) => (
                  <img key={e.id} src={e.foto} alt="" draggable={false} />
                ))}
              </div>
            )}
          </div>
        );
      case "servicos":
        return (
          <div className="pa-arte" aria-hidden="true">
            <div className="pa-agendar">
              <small>{nomeClinica}</small>
              <strong>O que você quer agendar?</strong>
              <ul>
                {(servicosVisiveis.length ? servicosVisiveis : [{ nome: "Consulta", min: "30", preco: "", sus: false }]).slice(0, 4).map((s, i) => (
                  <li key={i}>
                    <span>{s.nome}</span>
                    {s.sus && <em>SUS</em>}
                    <small>{[s.min && `${s.min} min`, s.preco].filter(Boolean).join(" · ")}</small>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        );
      case "sus": {
        const nomes = prefeituras.map((p) => p.trim()).filter(Boolean);
        return (
          <div className="pa-arte" aria-hidden="true">
            <div className="pa-arquivos">
              {(nomes.length ? nomes : ["Prefeitura"]).slice(0, 3).map((n, i) => (
                <div key={i} className="pa-arquivo" style={{ animationDelay: `${i * 80}ms` }}>
                  <FileText size={22} strokeWidth={1.7} />
                  <span>
                    <strong>{n}</strong>
                    <small>
                      BPA-{competencia()}-{slugArquivo(n)}.txt
                    </small>
                  </span>
                </div>
              ))}
            </div>
            <span className="pa-selo is-baixo">
              <Landmark size={13} /> CNES {cnes.replace(/\D/g, "") || "0000000"}
            </span>
          </div>
        );
      }
      case "pagamento":
        return (
          <div className="pa-arte" aria-hidden="true">
            <div className="pa-pix">
              <QrCode size={64} strokeWidth={1.3} />
              <span>
                <small>Pix de {pix.nome.trim() || nomeClinica}</small>
                <strong>{pix.chave.trim() || "sua chave Pix"}</strong>
                <em>{sinal ? `Sinal de ${reais(valorSinal) || "R$ 0,00"} abatido na consulta` : "Paciente paga no dia"}</em>
              </span>
            </div>
          </div>
        );
      case "pronto":
        return (
          <div className="pa-arte" aria-hidden="true">
            <img className="pa-mascote" src="/pulsinho.png" alt="" draggable={false} />
            <span className="nv-tag is-a">
              <Check size={13} /> {totalProf} na equipe
            </span>
            <span className="nv-tag is-b">
              <Check size={13} /> {totalServ} serviço{totalServ === 1 ? "" : "s"}
            </span>
            {atendeSus && (
              <span className="nv-tag is-c">
                <Check size={13} /> SUS ligado
              </span>
            )}
          </div>
        );
    }
  })();

  /* ---------------- Cabeçalho de cada passo ---------------- */
  const cabeca: Record<PassoId, { titulo: string; texto: string }> = {
    oi: {
      titulo: primeiroNome ? `Oi, ${primeiroNome}! Bora montar a sua clínica` : "Bem-vindo aa Attria!",
      texto: criar
        ? `Você está vendo a clínica de exemplo, com pacientes de mentira para treinar. Agora vamos criar a sua: ${passos.length - 2} passos curtos, e cada um já fica salvo.`
        : `Falta pouco para a ${clinica.nome || "sua clínica"} receber paciente. São ${passos.length - 2} passos curtos, e cada um já fica salvo.`,
    },
    clinica: { titulo: "Sua clínica", texto: "É o que o paciente vê na página de agendamento e no WhatsApp. Olha ela aparecendo aí em cima." },
    horario: { titulo: "Quando vocês atendem?", texto: "A agenda online só oferece horário dentro disto. Dá para mudar por profissional depois." },
    equipe: {
      titulo: "Quem atende os pacientes?",
      texto: atendeSus
        ? "Cada profissional ganha agenda e ficha própria. CPF e CNS já deixam os atendimentos prontos para o BPA."
        : "Cada profissional ganha agenda e ficha própria. O login da recepção você cria depois, em Configurações.",
    },
    servicos: {
      titulo: "O que o paciente pode agendar?",
      texto: atendeSus ? "Comece pelo principal. Se for pelo SUS, escolha o procedimento (SIGTAP): é ele que vai no BPA." : "Comece pelo principal. O resto você completa em Serviços.",
    },
    sus: { titulo: "Quem paga pelo SUS?", texto: "Cada prefeitura vira um contrato e ganha o próprio arquivo do BPA no fim do mês." },
    pagamento: { titulo: "Como o paciente particular paga?", texto: "O Pix cai direto na conta da clínica, sem passar pela Attria. Dinheiro e cartão você registra no Financeiro." },
    pronto: { titulo: `${nomeClinica} está no ar!`, texto: "A agenda já recebe paciente pelo link. Quando quiser, ligue o resto." },
  };

  return (
    <div className="pa" role="dialog" aria-modal="true" aria-label="Primeiro acesso" ref={topo}>
      <div className={`pa-caixa is-${atual.id}`}>
        <div className={`pa-palco nv-palco is-${atual.id === "oi" ? "capa" : atual.id}`}>
          <ol className="pa-trilha" aria-label={`Passo ${idx + 1} de ${passos.length}`}>
            {passos.map((p, i) => (
              <li key={p.id} className={i < idx ? "is-feito" : i === idx ? "is-agora" : ""}>
                <span>{i < idx ? <Check size={11} strokeWidth={3} /> : i + 1}</span>
                <small>{p.titulo}</small>
              </li>
            ))}
          </ol>
          <div className="pa-palco-arte" key={atual.id}>
            {palco}
          </div>
        </div>

        <div className="pa-miolo">
          <header className="pa-cabeca">
            <p className="nv-kicker">{ultimo ? "Tudo certo" : atual.id === "oi" ? (criar ? "Primeiro acesso" : "Falta pouco") : `Passo ${idx} de ${passos.length - 2}`}</p>
            <h1>{cabeca[atual.id].titulo}</h1>
            <p>{cabeca[atual.id].texto}</p>
          </header>

          <div className="pa-corpo">
            {atual.id === "oi" && (
              <ul className="pa-roteiro">
                {passos.slice(1, -1).map((p, i) => (
                  <li key={p.id}>
                    <span>{i + 1}</span>
                    {p.titulo}
                  </li>
                ))}
              </ul>
            )}

            {atual.id === "clinica" && (
              <>
                <div className="pa-form">
                  <label className="pa-campo is-cheio">
                    <span>Nome da clínica</span>
                    <input className="input" autoFocus value={clinica.nome} maxLength={140} onChange={(e) => setClinica({ ...clinica, nome: e.target.value })} placeholder="Ex.: Clínica Bem Viver" />
                  </label>
                  <label className="pa-campo is-cheio">
                    <span>Especialidade</span>
                    <input className="input" value={clinica.especialidade} maxLength={160} onChange={(e) => setClinica({ ...clinica, especialidade: e.target.value })} placeholder="Ex.: Odontologia e fisioterapia" />
                  </label>
                  <label className="pa-campo is-cheio">
                    <span>WhatsApp da clínica</span>
                    <input className="input" inputMode="tel" value={clinica.whatsapp} maxLength={40} onChange={(e) => setClinica({ ...clinica, whatsapp: e.target.value })} placeholder="(38) 90000-0000" />
                  </label>
                  <label className="pa-campo">
                    <span>Cidade</span>
                    <input className="input" value={clinica.cidade} maxLength={80} onChange={(e) => setClinica({ ...clinica, cidade: e.target.value })} />
                  </label>
                  <label className="pa-campo is-uf">
                    <span>UF</span>
                    <input className="input" value={clinica.uf} maxLength={2} onChange={(e) => setClinica({ ...clinica, uf: e.target.value.toUpperCase() })} placeholder="MG" />
                  </label>
                  <label className="pa-campo is-cheio">
                    <span>Endereço</span>
                    <input className="input" value={clinica.endereco} maxLength={240} onChange={(e) => setClinica({ ...clinica, endereco: e.target.value })} placeholder="Rua, número, bairro" />
                  </label>
                </div>
                <button type="button" role="switch" aria-checked={atendeSus} className={`pa-opcao${atendeSus ? " is-on" : ""}`} onClick={() => setAtendeSus((v) => !v)}>
                  <i aria-hidden="true" />
                  <strong>A clínica atende pelo SUS</strong>
                  <span>Para prefeitura ou consórcio. A Attria monta o BPA de cada prefeitura sozinho.</span>
                </button>
              </>
            )}

            {atual.id === "horario" && (
              <>
                <div className="pa-dias">
                  {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                    const dia = horas[d] || HORAS_PADRAO[d];
                    const muda = (p: Partial<Dia>) => setHoras({ ...horas, [d]: { ...dia, ...p } });
                    return (
                      <div key={d} className={`pa-dia${dia.enabled ? " is-on" : ""}`}>
                        <button type="button" role="switch" aria-checked={dia.enabled} aria-label={`Atende ${DIAS_LONGOS[d]}`} onClick={() => muda({ enabled: !dia.enabled })}>
                          <i aria-hidden="true" />
                          <strong>{DIAS_LONGOS[d]}</strong>
                        </button>
                        {dia.enabled ? (
                          <span className="pa-dia-horas">
                            <input className="input" type="time" aria-label={`${DIAS_LONGOS[d]}: abre`} value={dia.start} onChange={(e) => muda({ start: e.target.value })} />
                            <em>às</em>
                            <input className="input" type="time" aria-label={`${DIAS_LONGOS[d]}: fecha`} value={dia.end} onChange={(e) => muda({ end: e.target.value })} />
                          </span>
                        ) : (
                          <span className="pa-dia-fechado">Fechado</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="pa-nota">
                  Na página vai aparecer: <strong>{rotulo}</strong>
                </p>
              </>
            )}

            {atual.id === "equipe" && (
              <>
                {equipe.length > 0 && (
                  <p className="pa-nota">
                    <BadgeCheck size={15} /> Já salvos: {equipe.map((p) => p.nome).join(", ")}.
                  </p>
                )}
                {!jaAtendo && !equipe.some((p) => p.eu) && (
                  <button type="button" role="switch" aria-checked={euAtendo} className={`pa-opcao${euAtendo ? " is-on" : ""}`} onClick={() => setEuAtendo((v) => !v)}>
                    <i aria-hidden="true" />
                    <strong>Eu também atendo</strong>
                    <span>Você ganha agenda e prontuário, e continua com a gestão.</span>
                  </button>
                )}
                {euAtendo && (
                  <section className="pa-pessoa">
                    <h2>{nomeUsuario || "Você"}</h2>
                    <DadosProfissional idPrefix="pa-eu" value={meus} onChange={setMeus} semSus={!atendeSus} />
                  </section>
                )}
                {outros.map((o, i) => (
                  <section key={i} className="pa-pessoa">
                    <div className="pa-pessoa-topo">
                      <input
                        className="input"
                        value={o.nome}
                        autoFocus={i === outros.length - 1}
                        maxLength={120}
                        placeholder="Nome do profissional"
                        aria-label="Nome do profissional"
                        onChange={(e) => setOutros(outros.map((x, j) => (j === i ? { ...x, nome: e.target.value } : x)))}
                      />
                      <button type="button" className="pa-tirar" aria-label="Tirar" onClick={() => setOutros(outros.filter((_, j) => j !== i))}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                    <DadosProfissional idPrefix={`pa-o${i}`} value={o.dados} onChange={(dados) => setOutros(outros.map((x, j) => (j === i ? { ...x, dados } : x)))} semSus={!atendeSus} />
                  </section>
                ))}
                <button type="button" className="pa-mais" onClick={() => setOutros([...outros, { nome: "", dados: dadosVazios() }])}>
                  <Plus size={15} /> Outro profissional
                </button>
              </>
            )}

            {atual.id === "servicos" && (
              <div className="pa-linhas">
                {criados.length > 0 && (
                  <p className="pa-nota">
                    <BadgeCheck size={15} /> Já salvos: {criados.map((s) => s.nome).join(", ")}.
                  </p>
                )}
                {servicos.map((s, i) => {
                  const muda = (p: Partial<Servico>) => setServicos(servicos.map((x, j) => (j === i ? { ...x, ...p } : x)));
                  return (
                    <div key={i} className={`pa-servico${atendeSus ? " is-sus" : ""}`}>
                      <div className="pa-linha is-servico">
                        <input className="input" value={s.nome} maxLength={120} placeholder="Nome do serviço" aria-label="Nome do serviço" onChange={(e) => muda({ nome: e.target.value })} />
                        <label className="pa-mini">
                          <input className="input" inputMode="numeric" value={s.minutos} aria-label="Duração em minutos" onChange={(e) => muda({ minutos: e.target.value.replace(/\D/g, "") })} />
                          <span>min</span>
                        </label>
                        <label className="pa-mini is-preco">
                          <span>R$</span>
                          <input className="input" inputMode="decimal" value={s.preco} placeholder="0,00" aria-label="Preço" onChange={(e) => muda({ preco: e.target.value.replace(/[^\d,.]/g, "") })} />
                        </label>
                        <button type="button" className="pa-tirar" aria-label="Tirar" onClick={() => setServicos(servicos.filter((_, j) => j !== i))}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                      {atendeSus && (
                        <div className="pa-sigtap">
                          <span>Procedimento SUS (SIGTAP){s.sigtap.code ? `: ${formatSigtap(s.sigtap.code)}` : ", se for pelo SUS"}</span>
                          <SigtapPicker code={s.sigtap.code} name={s.sigtap.name} onPick={(code, name, cents) => muda({ sigtap: { code, name, cents: cents || 0 } })} />
                        </div>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="pa-mais" onClick={() => setServicos([...servicos, servicoVazio()])}>
                  <Plus size={15} /> Outro serviço
                </button>
              </div>
            )}

            {atual.id === "sus" && (
              <>
                <div className="pa-form">
                  <label className="pa-campo is-cheio">
                    <span>CNES da clínica</span>
                    <input className="input mono" inputMode="numeric" value={cnes} maxLength={7} placeholder="7 números" onChange={(e) => setCnes(e.target.value.replace(/\D/g, "").slice(0, 7))} />
                  </label>
                </div>
                <div className="pa-linhas">
                  {prefsCriadas.length > 0 && (
                    <p className="pa-nota">
                      <BadgeCheck size={15} /> Contratos criados: {prefsCriadas.join(", ")}.
                    </p>
                  )}
                  {prefeituras.map((p, i) => (
                    <div key={i} className="pa-linha is-pref">
                      <input
                        className="input"
                        value={p}
                        maxLength={160}
                        placeholder="Ex.: Prefeitura de Montes Claros"
                        aria-label="Prefeitura"
                        onChange={(e) => setPrefeituras(prefeituras.map((x, j) => (j === i ? e.target.value : x)))}
                      />
                      <button type="button" className="pa-tirar" aria-label="Tirar" onClick={() => setPrefeituras(prefeituras.filter((_, j) => j !== i))}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                  <button type="button" className="pa-mais" onClick={() => setPrefeituras([...prefeituras, ""])}>
                    <Plus size={15} /> Outra prefeitura
                  </button>
                </div>
                <p className="pa-nota is-fraca">Os serviços com código SUS entram no contrato de cada prefeitura. Código IBGE e órgão de destino você confere depois, na tela do BPA.</p>
              </>
            )}

            {atual.id === "pagamento" && (
              <>
                <div className="pa-form">
                  <label className="pa-campo">
                    <span>Tipo de chave Pix</span>
                    <select className="select" value={pix.tipo} onChange={(e) => setPix({ ...pix, tipo: e.target.value })}>
                      {TIPOS_PIX.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="pa-campo">
                    <span>Chave</span>
                    <input className="input" value={pix.chave} maxLength={140} onChange={(e) => setPix({ ...pix, chave: e.target.value })} placeholder="Opcional" />
                  </label>
                  {pix.chave.trim() && (
                    <>
                      <label className="pa-campo">
                        <span>Nome de quem recebe</span>
                        <input className="input" value={pix.nome} maxLength={25} onChange={(e) => setPix({ ...pix, nome: e.target.value })} />
                      </label>
                      <label className="pa-campo">
                        <span>Cidade</span>
                        <input className="input" value={pix.cidade} maxLength={15} onChange={(e) => setPix({ ...pix, cidade: e.target.value })} />
                      </label>
                    </>
                  )}
                </div>
                <div className="pa-opcoes">
                  <button type="button" role="switch" aria-checked={sinal} className={`pa-opcao${sinal ? " is-on" : ""}`} onClick={() => setSinal((v) => !v)}>
                    <i aria-hidden="true" />
                    <strong>Pedir sinal no Pix</strong>
                    <span>Segura o horário marcado pelo site. Abate do valor no dia.</span>
                  </button>
                  <button type="button" role="switch" aria-checked={!sinal || naClinica} disabled={!sinal} className={`pa-opcao${!sinal || naClinica ? " is-on" : ""}`} onClick={() => setNaClinica((v) => !v)}>
                    <i aria-hidden="true" />
                    <strong>Deixar pagar na clínica</strong>
                    <span>{sinal ? "O paciente escolhe: sinal no Pix ou tudo no dia." : "Sem sinal, tudo é pago no dia, no dinheiro, cartão ou Pix."}</span>
                  </button>
                </div>
                {sinal && (
                  <label className="pa-campo pa-sinal">
                    <span>Valor do sinal</span>
                    <span className="pa-mini is-preco">
                      <span>R$</span>
                      <input className="input" inputMode="decimal" value={valorSinal} onChange={(e) => setValorSinal(e.target.value.replace(/[^\d,.]/g, ""))} />
                    </span>
                  </label>
                )}
              </>
            )}

            {atual.id === "pronto" && (
              <>
                {atendeSus && (semCns > 0 || prefsCriadas.length > 0) && (
                  <ul className="pa-falta">
                    {semCns > 0 && (
                      <li>
                        <CircleAlert size={15} /> {semCns === 1 ? "1 profissional está" : `${semCns} profissionais estão`} sem CNS: os atendimentos ficam fora do BPA até completar.
                      </li>
                    )}
                    {prefsCriadas.length > 0 && (
                      <li>
                        <CircleAlert size={15} /> Confira o código IBGE e o órgão de destino {prefsCriadas.length === 1 ? "da prefeitura" : `das ${prefsCriadas.length} prefeituras`} na tela do BPA.
                      </li>
                    )}
                  </ul>
                )}
                <div className="pa-proximos">
                  {slug && (
                    <a className="pa-proximo" href={`/c/${slug}`} target="_blank" rel="noreferrer">
                      <strong>Ver minha página</strong>
                      <span>O link que vai no Instagram e no WhatsApp</span>
                      <ExternalLink size={14} />
                    </a>
                  )}
                  {atendeSus && (
                    <button type="button" className="pa-proximo" onClick={() => ir("bpa")}>
                      <strong>Abrir o BPA</strong>
                      <span>Dados da remessa e arquivo de cada prefeitura</span>
                      <ArrowRight size={14} />
                    </button>
                  )}
                  <button type="button" className="pa-proximo" onClick={() => ir("configuracoes")}>
                    <strong>Conectar o WhatsApp</strong>
                    <span>E criar o login da recepção e da equipe</span>
                    <ArrowRight size={14} />
                  </button>
                  {!atendeSus && (
                    <button type="button" className="pa-proximo" onClick={() => ir("ia")}>
                      <strong>Ligar a IA</strong>
                      <span>Atendimento no WhatsApp e assistente do médico</span>
                      <ArrowRight size={14} />
                    </button>
                  )}
                </div>
                {!pixPronto && !jaTinha.pix && <p className="pa-nota is-fraca">O Pix ficou para depois: dá para pôr em Configurações quando quiser.</p>}
              </>
            )}

            {erro && (
              <p className="pa-erro" role="alert">
                {erro}
              </p>
            )}
          </div>

          <footer className="pa-pe">
            {ultimo ? (
              <button type="button" className="btn btn-primary pa-principal" onClick={() => ir("dashboard")}>
                Ir para o painel <ArrowRight size={16} />
              </button>
            ) : (
              <>
                <div className="pa-botoes">
                  {idx > 0 && (
                    <button type="button" className="btn btn-secondary" onClick={() => setIdx((p) => p - 1)} disabled={busy}>
                      <ArrowLeft size={16} /> Voltar
                    </button>
                  )}
                  <button type="button" className="btn btn-primary pa-principal" onClick={() => void continuar()} disabled={busy}>
                    {busy ? "Salvando…" : idx === 0 ? (criar ? "Criar minha clínica" : "Começar") : passos[idx + 1]?.id === "pronto" ? "Concluir" : "Continuar"}
                    {!busy && <ArrowRight size={16} />}
                  </button>
                </div>
                <button type="button" className="pa-depois" onClick={() => onFechar(false)}>
                  Fazer depois
                </button>
              </>
            )}
          </footer>
        </div>
      </div>
    </div>
  );
};
