import React, { useState } from "react";
import { Check, Coffee, ExternalLink, Globe } from "lucide-react";
import { PEDAGIO, pedagioConfigurado } from "../lib/pedagio";
import "../styles/pedagio.css";

const CHAVE = "pulso.pedagio.v2";
type Feito = { x?: boolean; site?: boolean };

const lerFeito = (): Feito => {
  try {
    return JSON.parse(localStorage.getItem(CHAVE) || "{}") as Feito;
  } catch {
    return {};
  }
};

const LogoX: React.FC<{ size?: number }> = ({ size = 22 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="currentColor">
    <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.77L17.75 3Zm-1.08 16.2h1.7L7.4 4.73H5.58l11.09 14.47Z" />
  </svg>
);

/** A cancela: duas luzes (X e site). Com as duas acesas, o braço sobe. */
const Cancela: React.FC<{ x: boolean; site: boolean }> = ({ x, site }) => {
  const aberta = x && site;
  return (
    <svg className={`pg-cancela${aberta ? " is-aberta" : ""}`} viewBox="0 -70 360 220" role="img" aria-label={aberta ? "Cancela aberta" : `Cancela fechada, ${Number(x) + Number(site)} de 2`}>
      <defs>
        <linearGradient id="pg-chao" x1="0" x2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0" />
          <stop offset=".5" stopColor="currentColor" stopOpacity=".18" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="0" y="128" width="360" height="3" rx="1.5" fill="url(#pg-chao)" />
      <rect x="44" y="40" width="34" height="90" rx="10" className="pg-poste" />
      <circle cx="61" cy="60" r="7" className={`pg-luz${x ? " is-on" : ""}`} />
      <circle cx="61" cy="82" r="7" className={`pg-luz${site ? " is-on" : ""}`} />
      <g className="pg-braco">
        <rect x="70" y="100" width="250" height="14" rx="7" className="pg-braco-base" />
        {[0, 1, 2, 3, 4].map((i) => (
          <rect key={i} x={98 + i * 46} y="100" width="22" height="14" className="pg-braco-faixa" />
        ))}
        <circle cx="70" cy="107" r="11" className="pg-eixo" />
      </g>
    </svg>
  );
};

/**
 * Pedágio: a Attria é de graça. Dois cliques (seguir no X e entrar no site)
 * abrem a cancela; se ajudou a clínica, um cafezinho.
 */
export const AdminPedagio: React.FC = () => {
  const [feito, setFeito] = useState<Feito>(lerFeito);
  const marcar = (k: keyof Feito) => {
    const n = { ...feito, [k]: true };
    setFeito(n);
    try {
      localStorage.setItem(CHAVE, JSON.stringify(n));
    } catch {
      /* sem armazenamento: só não lembra */
    }
  };
  const usuario = PEDAGIO.xUsuario.replace(/^@/, "");
  const urlX = `https://x.com/intent/follow?screen_name=${encodeURIComponent(usuario)}`;
  const urlSite = PEDAGIO.site;
  const urlCafe = PEDAGIO.cafezinho || PEDAGIO.site;
  const pronto = Boolean(feito.x && feito.site);
  const feitos = Number(Boolean(feito.x)) + Number(Boolean(feito.site));
  const dominio = urlSite.replace(/^https?:\/\//, "").replace(/\/$/, "");

  return (
    <div className="pg">
      <div className="pg-palco">
        <span className="pg-eyebrow">{pronto ? "Cancela aberta" : `${feitos} de 2`}</span>
        <h1 className="pg-titulo">
          {pronto ? (
            <>
              Valeu! <em>Bom atendimento.</em>
            </>
          ) : (
            <>
              A Attria é de graça.
              <br />
              <em>O pedágio são dois cliques.</em>
            </>
          )}
        </h1>

        <Cancela x={Boolean(feito.x)} site={Boolean(feito.site)} />

        {!pedagioConfigurado() && (
          <p className="pg-aviso" role="note">
            Falta pôr o @ do X e o site em <code>src/lib/pedagio.ts</code>.
          </p>
        )}

        <div className="pg-passos">
          <a className={`pg-passo${feito.x ? " is-feito" : ""}`} href={urlX} target="_blank" rel="noreferrer" onClick={() => marcar("x")}>
            <span className="pg-icone is-x">
              <LogoX />
            </span>
            <strong>Siga no X</strong>
            <span className="pg-detalhe">@{usuario}</span>
            <span className="pg-acao">
              {feito.x ? (
                <>
                  <Check size={15} /> Seguindo
                </>
              ) : (
                <>
                  Seguir <ExternalLink size={14} />
                </>
              )}
            </span>
          </a>

          <span className="pg-mais" aria-hidden="true">
            +
          </span>

          <a className={`pg-passo${feito.site ? " is-feito" : ""}`} href={urlSite} target="_blank" rel="noreferrer" onClick={() => marcar("site")}>
            <span className="pg-icone is-site">
              <Globe size={22} />
            </span>
            <strong>Entre no site</strong>
            <span className="pg-detalhe">{dominio}</span>
            <span className="pg-acao">
              {feito.site ? (
                <>
                  <Check size={15} /> Visitado
                </>
              ) : (
                <>
                  Abrir <ExternalLink size={14} />
                </>
              )}
            </span>
          </a>
        </div>

        <section className={`pg-cafe${pronto ? " is-pronto" : ""}`}>
          <span className="pg-xicara" aria-hidden="true">
            <span className="pg-vapor" />
            <span className="pg-vapor" />
            <span className="pg-vapor" />
            <Coffee size={30} />
          </span>
          <strong>Isso ajudou a clínica?</strong>
          <p>Entra no site e manda um cafezinho.</p>
          <a className="btn btn-primary pg-cafe-btn" href={urlCafe} target="_blank" rel="noreferrer">
            <Coffee size={16} /> Mandar um cafezinho
          </a>
        </section>
      </div>
    </div>
  );
};
