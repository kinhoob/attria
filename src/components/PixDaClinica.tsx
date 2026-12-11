import React, { useEffect, useState } from "react";
import { Banknote, CheckCircle2, KeyRound, QrCode, Smartphone } from "lucide-react";
import { api, ApiError } from "../lib/api";
import "../styles/pix-clinica.css";

const TIPOS: Array<[string, string]> = [
  ["cnpj", "CNPJ"],
  ["cpf", "CPF"],
  ["email", "E-mail"],
  ["telefone", "Celular"],
  ["aleatoria", "Chave aleatória"],
];

/**
 * Pix da clínica: onde fica a chave e como o Pix funciona de verdade.
 * A chave é a da conta da clínica; a Attria só monta o código no padrão do Banco Central.
 */
export const PixDaClinica: React.FC<{ onSalvo?: () => void }> = ({ onSalvo }) => {
  const [f, setF] = useState<{ pixKey: string; pixKeyType: string; pixMerchantName: string; pixMerchantCity: string } | null>(null);
  const [abrir, setAbrir] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [regras, setRegras] = useState<{ sinal: boolean; naClinica: boolean }>({ sinal: true, naClinica: true });

  useEffect(() => {
    api.growth
      .getStudio()
      .then((r) => {
        const c = (r as { clinic?: Record<string, unknown> }).clinic || {};
        setRegras({ sinal: c.depositRequired !== false, naClinica: c.payAtClinic !== false });
        setF({
          pixKey: String(c.pixKey || ""),
          pixKeyType: String(c.pixKeyType || "aleatoria"),
          pixMerchantName: String(c.pixMerchantName || c.name || ""),
          pixMerchantCity: String(c.pixMerchantCity || c.city || ""),
        });
      })
      .catch(() => setF({ pixKey: "", pixKeyType: "aleatoria", pixMerchantName: "", pixMerchantCity: "" }));
  }, []);

  if (!f) return null;
  const tem = f.pixKey.trim().length > 0;

  async function trocarRegra(k: "sinal" | "naClinica") {
    const n = { ...regras, [k]: !regras[k] };
    setRegras(n);
    try {
      await api.growth.updateStudioClinic(k === "sinal" ? { depositRequired: n.sinal } : { payAtClinic: n.naClinica });
      setMsg({ ok: true, t: "Salvo. O agendamento online já segue essa regra." });
    } catch (err) {
      setRegras(regras);
      setMsg({ ok: false, t: err instanceof ApiError ? err.message : "Não deu para salvar." });
    }
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (!f) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.growth.updateStudioClinic({
        pixKey: f.pixKey.trim(),
        pixKeyType: f.pixKeyType,
        pixMerchantName: f.pixMerchantName.trim(),
        pixMerchantCity: f.pixMerchantCity.trim(),
      });
      setMsg({ ok: true, t: "Chave salva. Os próximos Pix já saem com ela." });
      setAbrir(false);
      onSalvo?.();
    } catch (err) {
      setMsg({ ok: false, t: err instanceof ApiError ? err.message : "Não deu para salvar." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pxc" aria-label="Pix da clínica">
      <header className="pxc-head">
        <span className={`pxc-selo ${tem ? "is-ok" : "is-falta"}`}>
          <KeyRound size={20} />
        </span>
        <h2>Pix da clínica</h2>
        {tem ? (
          <p>
            Recebendo na chave <strong>{f.pixKey}</strong>
            <br />
            em nome de {f.pixMerchantName || "—"}
            {f.pixMerchantCity ? `, ${f.pixMerchantCity}` : ""}
          </p>
        ) : (
          <p>Ainda sem chave. Sem ela não dá para gerar QR nem copia e cola.</p>
        )}
        <button type="button" className={`btn ${tem ? "btn-secondary" : "btn-primary"} btn-sm`} onClick={() => setAbrir((v) => !v)}>
          {abrir ? "Fechar" : tem ? "Trocar chave" : "Pôr a chave Pix"}
        </button>
      </header>

      {msg && <p className={msg.ok ? "pxc-ok" : "pxc-err"}>{msg.ok && <CheckCircle2 size={14} />} {msg.t}</p>}

      {abrir && (
        <form className="pxc-form" onSubmit={(e) => void salvar(e)}>
          <label>
            <span>Tipo de chave</span>
            <select className="select" value={f.pixKeyType} onChange={(e) => setF({ ...f, pixKeyType: e.target.value })}>
              {TIPOS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Chave</span>
            <input className="input" value={f.pixKey} onChange={(e) => setF({ ...f, pixKey: e.target.value })} placeholder="A chave da conta da clínica" maxLength={140} />
          </label>
          <label>
            <span>Nome de quem recebe</span>
            <input className="input" value={f.pixMerchantName} onChange={(e) => setF({ ...f, pixMerchantName: e.target.value })} maxLength={25} />
            <small>Até 25 letras. Aparece para o paciente na hora de pagar.</small>
          </label>
          <label>
            <span>Cidade</span>
            <input className="input" value={f.pixMerchantCity} onChange={(e) => setF({ ...f, pixMerchantCity: e.target.value })} maxLength={15} />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !f.pixKey.trim()}>
            {busy ? "Salvando…" : "Salvar chave"}
          </button>
        </form>
      )}

      <div className="pxc-regras" aria-label="Como o paciente paga no agendamento online">
        <button type="button" role="switch" aria-checked={regras.sinal} className={`pxc-regra${regras.sinal ? " is-on" : ""}`} onClick={() => void trocarRegra("sinal")}>
          <i aria-hidden="true" />
          <strong>Pedir sinal no Pix</strong>
          <span>Para segurar o horário no agendamento online.</span>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={regras.naClinica}
          disabled={!regras.sinal}
          className={`pxc-regra${regras.naClinica && regras.sinal ? " is-on" : ""}`}
          onClick={() => void trocarRegra("naClinica")}
        >
          <i aria-hidden="true" />
          <strong>Deixar pagar na clínica</strong>
          <span>{regras.sinal ? "O paciente escolhe: sinal no Pix ou tudo no dia, no dinheiro ou cartão." : "Sem sinal, tudo já é pago na clínica."}</span>
        </button>
      </div>

      <ol className="pxc-passos">
        <li>
          <span className="t-azul">
            <QrCode size={16} />
          </span>
          <div>
            <strong>A Attria monta o código</strong>
            <p>Com a sua chave, o valor e um número de identificação, no padrão do Banco Central. Sai o QR e o copia e cola.</p>
          </div>
        </li>
        <li>
          <span className="t-lilas">
            <Smartphone size={16} />
          </span>
          <div>
            <strong>O paciente paga no banco dele</strong>
            <p>Lê o QR ou cola o código. Vê o nome da clínica e o valor certo antes de pagar.</p>
          </div>
        </li>
        <li>
          <span className="t-menta">
            <Banknote size={16} />
          </span>
          <div>
            <strong>O dinheiro cai direto na conta da clínica</strong>
            <p>Sem passar pela Attria e sem taxa nossa.</p>
          </div>
        </li>
        <li>
          <span className="t-ambar">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <strong>Quem confere clica em "Recebi"</strong>
            <p>Este Pix não avisa a Attria sozinho: confira no app do banco e dê baixa aqui. Baixa automática precisa de Pix cobrança pela API de um banco.</p>
          </div>
        </li>
      </ol>
    </section>
  );
};
