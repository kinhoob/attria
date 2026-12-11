import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  FileText,
  HeartPulse,
  KeyRound,
  Lock,
  ReceiptText,
  ShieldCheck,
  Smile,
  Activity,
  Sparkles,
} from "lucide-react";
import type { Access } from "../../lib/spaces";
import { AUDITORIA_CHECAGENS, ESPECIALISTAS, NOVIDADES_TITULO, novidadesPara, type NovidadeArte } from "../../lib/novidades";
import { PulsoLogo } from "../PulsoLogo";
import "../../styles/novidades-tela.css";

// O three.js só baixa quando o slide do coração ou da arcada aparece.
const Vitrine3D = lazy(() => import("./Vitrine3D").then((m) => ({ default: m.Vitrine3D })));
const foto = (id: "dentista" | "cardiologista" | "fisioterapeuta") => ESPECIALISTAS.find((e) => e.id === id)!.foto;

/** Celular fraco ou economia de dados: foto no lugar do 3D (e o three.js nem baixa). */
function podeMostrar3D(): boolean {
  try {
    const nav = navigator as Navigator & { connection?: { saveData?: boolean }; deviceMemory?: number };
    if (nav.connection?.saveData) return false;
    if (typeof nav.deviceMemory === "number" && nav.deviceMemory < 3) return false;
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** Título que entra palavra por palavra (só transform e opacidade: leve). */
const Titulo: React.FC<{ texto: string }> = ({ texto }) => (
  <h1 className="nt-titulo" aria-label={texto}>
    {texto.split(" ").map((p, i) => (
      <span key={i} aria-hidden="true" style={{ animationDelay: `${120 + i * 55}ms` }}>
        {p}
      </span>
    ))}
  </h1>
);

const Foto3D: React.FC<{ src: string }> = ({ src }) => <img className="nt-3d-foto" src={src} alt="" draggable={false} />;

/* ------------------------------------------------------------------ cenas */

const Abertura: React.FC = () => (
  <div className="nt-abertura" aria-hidden="true">
    <svg className="nt-ecg" viewBox="0 0 1200 200" preserveAspectRatio="none">
      <path pathLength={1} d="M0 110 H420 L445 110 L462 80 L480 110 L505 110 L522 24 L548 188 L568 92 L585 110 L640 110 L660 96 L680 110 H1200" />
    </svg>
    <span className="nt-onda is-1" />
    <span className="nt-onda is-2" />
    <span className="nt-onda is-3" />
    <img className="nt-pulsinho" src="/pulsinho.png" alt="" draggable={false} />
    {ESPECIALISTAS.map((e, i) => (
      <figure key={e.id} className={`nt-orbita is-${i} nt-p2`}>
        <img src={e.foto} alt="" draggable={false} />
        <figcaption>{e.nome}</figcaption>
      </figure>
    ))}
  </div>
);

const Vitrine: React.FC<{ modelo: "coracao" | "boca"; fotoSrc: string; para: string; chips: Array<{ t: string; cor: string }>; usar3d: boolean }> = ({ modelo, fotoSrc, para, chips, usar3d }) => (
  <div className={`nt-vitrine is-${modelo}`}>
    <div className="nt-vitrine-luz" aria-hidden="true" />
    <div className="nt-vitrine-modelo">
      {usar3d ? (
        <Suspense fallback={<Foto3D src={fotoSrc} />}>
          <Vitrine3D modelo={modelo} fallback={<span className="nt-3d-carregando" />} />
        </Suspense>
      ) : (
        <Foto3D src={fotoSrc} />
      )}
    </div>
    {chips.map((c, i) => (
      <span key={c.t} className={`nt-chip is-${i} nt-p2`} style={{ animationDelay: `${500 + i * 140}ms` }} aria-hidden="true">
        <i style={{ background: c.cor }} />
        {c.t}
      </span>
    ))}
    <figure className="nt-quem nt-p1" aria-hidden="true">
      <img src={fotoSrc} alt="" draggable={false} />
      <figcaption>{para}</figcaption>
    </figure>
    {usar3d && <span className="nt-dica">Arraste para girar</span>}
    {usar3d && (
      <span className="nt-credito">
        {modelo === "coracao" ? "Coração" : "Arcada"} 3D: BodyParts3D © DBCLS (CC BY-SA 2.1 Japão), via OrganUI
      </span>
    )}
  </div>
);

const Fisio: React.FC = () => (
  <div className="nt-fisio" aria-hidden="true">
    <figure className="nt-fisio-foto">
      <img src={foto("fisioterapeuta")} alt="" draggable={false} />
      <span className="nt-dor is-1" />
      <span className="nt-dor is-2" />
    </figure>
    <div className="nt-gonio nt-p2">
      <svg viewBox="0 0 120 70">
        <path className="nt-gonio-base" d="M10 60 A50 50 0 0 1 110 60" pathLength={1} />
        <path className="nt-gonio-arco" d="M10 60 A50 50 0 0 1 110 60" pathLength={1} />
      </svg>
      <strong>120°</strong>
      <small>Flexão do ombro</small>
    </div>
    <span className="nt-chip is-0 nt-p2" style={{ animationDelay: "650ms" }}>
      <i style={{ background: "#22c55e" }} />
      Força · grau 4
    </span>
    <span className="nt-chip is-1 nt-p2" style={{ animationDelay: "800ms" }}>
      <i style={{ background: "#f97316" }} />
      Lasègue positivo
    </span>
  </div>
);

const LINHAS_BPA = [
  "01#BPA#202612000004000001&5512ESTABELECIMENTO",
  "032155555202612225125000001010301010072",
  "032155555202612223208000001010301010153",
  "032155555202612225125000002010211020036",
];

const Bpa: React.FC = () => (
  <div className="nt-bpa" aria-hidden="true">
    <div className="nt-pilha nt-p2">
    <div className="nt-arquivo is-tras">
      <FileText size={15} /> BPA-202612-BOCAIUVA.txt
    </div>
    <div className="nt-arquivo">
      <header>
        <FileText size={16} /> BPA-202612-MONTES-CLAROS.txt
      </header>
      <pre>
        {LINHAS_BPA.map((l, i) => (
          <span key={i} style={{ animationDelay: `${350 + i * 260}ms` }}>
            {l}
          </span>
        ))}
      </pre>
    </div>
    <div className="nt-carimbo">
      <BadgeCheck size={18} /> Importado no BPA Magnético
    </div>
    </div>
  </div>
);

const Recepcao: React.FC = () => (
  <div className="nt-agenda nt-p2" aria-hidden="true">
    {[
      { h: "08:30", n: "Maria Souza", s: "Particular" },
      { h: "09:30", n: "João Pereira", s: "", destaque: true },
      { h: "10:00", n: "Ana Lima", s: "Particular" },
    ].map((r) => (
      <div key={r.h} className={`nt-agenda-linha${r.destaque ? " is-destaque" : ""}`}>
        <b>{r.h}</b>
        <span>{r.n}</span>
        {r.destaque ? (
          <span className="nt-pago">
            <ReceiptText size={13} /> Pago por: Prefeitura de Montes Claros
            <em>Guia 2026 0001 2345</em>
          </span>
        ) : (
          <small>{r.s}</small>
        )}
      </div>
    ))}
  </div>
);

const Auditoria: React.FC = () => {
  const metade = Math.ceil(AUDITORIA_CHECAGENS.length / 2);
  const coluna = (lista: string[], base: number) => (
    <ul>
      {lista.map((c, i) => (
        <li key={c} style={{ animationDelay: `${300 + (base + i) * 120}ms` }}>
          <Check size={14} strokeWidth={3} /> {c}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="nt-auditoria" aria-hidden="true">
      {coluna(AUDITORIA_CHECAGENS.slice(0, metade), 0)}
      <div className="nt-escudo nt-p1">
        <ShieldCheck size={72} strokeWidth={1.4} />
        <span className="nt-varredura" />
      </div>
      {coluna(AUDITORIA_CHECAGENS.slice(metade), metade)}
    </div>
  );
};

const Seguranca: React.FC = () => (
  <div className="nt-seguranca" aria-hidden="true">
    <div className="nt-cadeado nt-p1">
      <Lock size={54} strokeWidth={1.5} />
    </div>
    <div className="nt-senhas nt-p2">
      <span className="is-velha">
        <KeyRound size={14} /> senha padrão de manual
      </span>
      <ArrowDown size={16} />
      <span className="is-nova">
        {Array.from({ length: 16 }).map((_, i) => (
          <i key={i} style={{ animationDelay: `${700 + i * 45}ms` }} />
        ))}
      </span>
      <small>única desta instalação</small>
    </div>
  </div>
);

const ICONE: Partial<Record<NovidadeArte, React.ReactNode>> = {
  coracao: <HeartPulse size={15} />,
  arcada: <Smile size={15} />,
  fisio: <Activity size={15} />,
  bpa: <FileText size={15} />,
  recepcao: <ReceiptText size={15} />,
  auditoria: <ShieldCheck size={15} />,
  seguranca: <Lock size={15} />,
};

const Final: React.FC<{ vistos: Array<{ arte: NovidadeArte; titulo: string }> }> = ({ vistos }) => (
  <div className="nt-final" aria-hidden="true">
    {Array.from({ length: 16 }).map((_, i) => (
      <span key={i} className={`nt-confete c-${i % 4}`} style={{ left: `${6 + ((i * 37) % 88)}%`, animationDelay: `${(i % 8) * 90}ms` }} />
    ))}
    <img className="nt-pulsinho is-final" src="/pulsinho.png" alt="" draggable={false} />
    <ul className="nt-resumo">
      {vistos.map((v, i) => (
        <li key={v.arte} style={{ animationDelay: `${350 + i * 80}ms` }}>
          {ICONE[v.arte]} {v.titulo}
        </li>
      ))}
    </ul>
  </div>
);

/* ------------------------------------------------------------------ tela */

/**
 * Novidades da versão em tela cheia, antes do painel. Leve: este pedaço é carregado só
 * quando aparece, o 3D só no slide dele, e as animações mexem só em posição e opacidade.
 */
export const NovidadesTela: React.FC<{
  accesses: Access[];
  nome?: string;
  onEntrar: (href?: string) => void;
}> = ({ accesses, nome, onEntrar }) => {
  const passos = useMemo(() => novidadesPara(accesses), [accesses]);
  const [i, setI] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const [usar3d] = useState(podeMostrar3D);
  const raiz = useRef<HTMLDivElement | null>(null);
  const p = passos[Math.min(i, passos.length - 1)];
  const ultimo = i === passos.length - 1;
  const primeiroNome = (nome || "").trim().split(/\s+/).find((w) => !/^(dr|dra|prof|profa)\.?$/i.test(w)) || "";

  const ir = useCallback(
    (n: number) => {
      if (n < 0 || n >= passos.length) return;
      setDir(n > i ? 1 : -1);
      setI(n);
    },
    [i, passos.length],
  );

  useEffect(() => {
    raiz.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || (e.key === "Enter" && !ultimo)) ir(i + 1);
      else if (e.key === "ArrowLeft") ir(i - 1);
      else if (e.key === "Escape" || (e.key === "Enter" && ultimo)) onEntrar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, ir, ultimo, onEntrar]);

  // Paralaxe com o mouse: uma variável CSS por quadro, nada de re-render.
  useEffect(() => {
    const el = raiz.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce), (pointer: coarse)").matches) return;
    let raf = 0;
    const mover = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        el.style.setProperty("--mx", ((e.clientX / window.innerWidth) * 2 - 1).toFixed(3));
        el.style.setProperty("--my", ((e.clientY / window.innerHeight) * 2 - 1).toFixed(3));
      });
    };
    window.addEventListener("pointermove", mover, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", mover);
    };
  }, []);

  if (!p) return null;
  const titulo = p.arte === "abertura" && primeiroNome ? `${primeiroNome}, a Attria ficou especialista` : p.titulo;
  const vistos = passos.filter((x) => x.arte !== "abertura" && x.arte !== "final").map((x) => ({ arte: x.arte, titulo: x.titulo }));

  let arte: React.ReactNode = null;
  switch (p.arte) {
    case "abertura":
      arte = <Abertura />;
      break;
    case "coracao":
      arte = (
        <Vitrine
          modelo="coracao"
          fotoSrc={foto("cardiologista")}
          para="Para o cardiologista"
          usar3d={usar3d}
          chips={[
            { t: "Valva mitral · sopro", cor: "#f59e0b" },
            { t: "Ventrículo esquerdo", cor: "#ef4444" },
            { t: "ECG · ritmo sinusal", cor: "#22c55e" },
            { t: "CHA₂DS₂-VASc 2", cor: "#60a5fa" },
          ]}
        />
      );
      break;
    case "arcada":
      arte = (
        <Vitrine
          modelo="boca"
          fotoSrc={foto("dentista")}
          para="Para o dentista"
          usar3d={usar3d}
          chips={[
            { t: "36 · cárie oclusal", cor: "#dc2626" },
            { t: "11 · canal", cor: "#ea580c" },
            { t: "46 · implante → orçamento", cor: "#a78bfa" },
          ]}
        />
      );
      break;
    case "fisio":
      arte = <Fisio />;
      break;
    case "bpa":
      arte = <Bpa />;
      break;
    case "recepcao":
      arte = <Recepcao />;
      break;
    case "auditoria":
      arte = <Auditoria />;
      break;
    case "seguranca":
      arte = <Seguranca />;
      break;
    case "final":
      arte = <Final vistos={vistos} />;
      break;
  }

  return (
    <div ref={raiz} className={`nt cena-${p.arte}`} role="dialog" aria-modal="true" aria-label={`Novidades de ${NOVIDADES_TITULO}`} tabIndex={-1}>
      <div className="nt-luz" aria-hidden="true" />
      <div className="nt-grade" aria-hidden="true" />

      <header className="nt-topo">
        <span className="nt-marca">
          <PulsoLogo size={20} /> <b>Attria</b> <em>Novidades · {NOVIDADES_TITULO}</em>
        </span>
        <ol className="nt-progresso" aria-label={`Novidade ${i + 1} de ${passos.length}`}>
          {passos.map((x, n) => (
            <li key={x.id} className={n < i ? "is-feito" : n === i ? "is-agora" : ""}>
              <button type="button" onClick={() => ir(n)} aria-label={`Ir para: ${x.titulo}`} />
            </li>
          ))}
        </ol>
        <button type="button" className="nt-pular" onClick={() => onEntrar()}>
          {ultimo ? "Fechar" : "Pular para o painel"}
        </button>
      </header>

      <main className="nt-cena" key={p.id} style={{ ["--dir" as string]: dir }}>
        <div className="nt-arte">{arte}</div>
        <div className="nt-texto">
          <p className="nt-kicker">
            <Sparkles size={13} /> {p.kicker}
          </p>
          <Titulo texto={titulo} />
          <p className="nt-sub">{p.texto}</p>
        </div>
      </main>

      <footer className="nt-pe">
        <button type="button" className="nt-voltar" onClick={() => ir(i - 1)} disabled={i === 0} aria-label="Voltar">
          <ArrowLeft size={18} />
        </button>
        {p.acao && (
          <button type="button" className="nt-acao" onClick={() => onEntrar(p.acao!.href)}>
            {p.acao.label}
          </button>
        )}
        {ultimo ? (
          <button type="button" className="nt-seguir is-final" onClick={() => onEntrar()}>
            Entrar no painel <ArrowRight size={18} />
          </button>
        ) : (
          <button type="button" className="nt-seguir" onClick={() => ir(i + 1)}>
            Próximo <ArrowRight size={18} />
          </button>
        )}
      </footer>
    </div>
  );
};

export default NovidadesTela;
