import React, { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Copy, KeyRound, Lock, LogOut, Moon, ShieldCheck, Sun } from "lucide-react";
import { api, type MeuPerfil as Perfil } from "../lib/api";
import { ClinicIcon, ClinicStat } from "../components/ClinicStat";
import { fileToBase64 } from "../components/ExamesPanel";
import { navigate } from "../lib/router";
import type { ClinicIconName } from "../lib/clinic-icons";
import "../styles/meu-perfil.css";

const ACESSO: Record<string, { label: string; tone: "azul" | "menta" | "ambar" | "lilas" }> = {
  gestao: { label: "Gestão", tone: "lilas" },
  profissional: { label: "Consultório", tone: "azul" },
  enfermagem: { label: "Enfermagem", tone: "ambar" },
  recepcao: { label: "Recepção", tone: "menta" },
};

/** Atalhos do dia por equipe: o que cada uma mais abre. */
const ATALHOS: Record<string, Array<{ to: string; icon: ClinicIconName; tone: "azul" | "menta" | "ambar" | "lilas" | "agua" | "rosa"; title: string; sub: string }>> = {
  recepcao: [
    { to: "/admin/atendimentos", icon: "userList", tone: "azul", title: "Fila de hoje", sub: "Quem chegou e quem falta" },
    { to: "/admin/agenda", icon: "calendarDots", tone: "lilas", title: "Agenda", sub: "Marcar, remarcar, encaixar" },
    { to: "/admin/conversas", icon: "whatsapp", tone: "menta", title: "Conversas", sub: "WhatsApp da clínica" },
    { to: "/admin/contratos", icon: "handshake", tone: "ambar", title: "Contratos e Pix", sub: "Pacotes e cobranças" },
  ],
  enfermagem: [
    { to: "/admin/atendimentos", icon: "heartbeat", tone: "rosa", title: "Escuta inicial", sub: "Sinais e prioridade" },
    { to: "/admin/agenda", icon: "calendarDots", tone: "lilas", title: "Agenda do dia", sub: "Quem vem agora" },
    { to: "/admin/consulta", icon: "firstAid", tone: "agua", title: "Consulta SUS", sub: "CID e procedimentos" },
  ],
  profissional: [
    { to: "/admin/atendimentos", icon: "stethoscope", tone: "azul", title: "Minha fila", sub: "Chamar o próximo" },
    { to: "/admin/agenda", icon: "calendarCheck", tone: "lilas", title: "Minha agenda", sub: "Dia, semana e mês" },
    { to: "/admin/consulta", icon: "firstAid", tone: "agua", title: "Consulta SUS", sub: "CID e procedimentos" },
  ],
  gestao: [
    { to: "/admin/dashboard", icon: "chartUp", tone: "azul", title: "Painel", sub: "Caixa e indicadores" },
    { to: "/admin/site", icon: "monitor", tone: "lilas", title: "Site e fotos", sub: "Logo, capa e equipe" },
    { to: "/admin/configuracoes", icon: "gear", tone: "agua", title: "Configurações", sub: "Equipe e acessos" },
  ],
};

const iniciais = (n: string) =>
  n
    .replace(/^(dra?\.?|enf\.?)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");

/**
 * Meu perfil: quem é você na Attria. Foto (quem atende: a mesma do site), dados,
 * o cadastro do consultório com prévia de como aparece no site, tema e segurança.
 */
export const MeuPerfil: React.FC<{ theme: "light" | "dark"; onToggleTheme: () => void; onSaved?: () => void }> = ({ theme, onToggleTheme, onSaved }) => {
  const [p, setP] = useState<Perfil | null>(null);
  const [name, setName] = useState("");
  const [prof, setProf] = useState({ specialty: "", registry: "", roomName: "", bio: "", slotIntervalMin: 30 });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [foto, setFoto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [mfaStatus, setMfaStatus] = useState<{ enabled: boolean; verifiedAt: string | null; recoveryCodesRemaining: number } | null>(null);
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[] | null>(null);
  const [mfaDisableOpen, setMfaDisableOpen] = useState(false);
  const [mfaDisablePwd, setMfaDisablePwd] = useState("");
  const [mfaDisableCode, setMfaDisableCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [certData, setCertData] = useState<{
    active: {
      id: string;
      label: string;
      commonName: string;
      issuerCn: string;
      serialNumber: string;
      fingerprint256: string;
      validTo: string;
      isIcpBrasil: boolean;
      signatureAlg: string;
    } | null;
    providers: Array<{ id: string; name: string; available: boolean; description: string }>;
  } | null>(null);
  const [certFormOpen, setCertFormOpen] = useState(false);
  const [certLabel, setCertLabel] = useState("");
  const [certPem, setCertPem] = useState("");
  const [keyPem, setKeyPem] = useState("");
  const [certPass, setCertPass] = useState("");
  const [certBusy, setCertBusy] = useState(false);

  const fill = (r: Perfil) => {
    setP(r);
    setName(r.user.name);
    setFoto(r.user.avatarUrl || "");
    if (r.professional) {
      const { specialty, registry, roomName, bio, slotIntervalMin } = r.professional;
      setProf({ specialty, registry, roomName, bio, slotIntervalMin });
    }
  };

  useEffect(() => {
    api.admin
      .meuPerfil()
      .then(fill)
      .catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Não deu para carregar." }));
    api.auth.twoFactor
      .status()
      .then(setMfaStatus)
      .catch(() => {});
    api.admin.certificates
      .mine()
      .then((r) => setCertData({ active: r.active, providers: r.providers }))
      .catch(() => {});
  }, []);

  const instalarCertificado = async () => {
    if (!certPem.trim() || !keyPem.trim()) return;
    setCertBusy(true);
    setMsg(null);
    try {
      await api.admin.certificates.install({
        label: certLabel.trim() || undefined,
        certPem: certPem.trim(),
        keyPem: keyPem.trim(),
        passphrase: certPass || undefined,
      });
      const r = await api.admin.certificates.mine();
      setCertData({ active: r.active, providers: r.providers });
      setCertFormOpen(false);
      setCertLabel("");
      setCertPem("");
      setKeyPem("");
      setCertPass("");
      setMsg({ ok: true, text: "Certificado digital A1 instalado com chave privada cifrada (AES-256-GCM)." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não foi possível instalar o certificado A1." });
    } finally {
      setCertBusy(false);
    }
  };

  const revogarCertificado = async (id: string) => {
    setCertBusy(true);
    setMsg(null);
    try {
      await api.admin.certificates.revoke(id);
      const r = await api.admin.certificates.mine();
      setCertData({ active: r.active, providers: r.providers });
      setMsg({ ok: true, text: "Certificado A1 revogado. Assinaturas anteriores permanecem verificáveis." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não foi possível revogar o certificado." });
    } finally {
      setCertBusy(false);
    }
  };

  const iniciar2FA = async () => {
    setMfaBusy(true);
    setMsg(null);
    try {
      const res = await api.auth.twoFactor.setup();
      setMfaSetup({ secret: res.secret, otpauthUrl: res.otpauthUrl });
      setMfaRecoveryCodes(null);
      setMfaCode("");
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não foi possível iniciar o 2FA." });
    } finally {
      setMfaBusy(false);
    }
  };

  const confirmar2FA = async () => {
    if (!mfaCode.trim()) return;
    setMfaBusy(true);
    setMsg(null);
    try {
      const res = await api.auth.twoFactor.enable(mfaCode.trim());
      setMfaStatus({ enabled: true, verifiedAt: res.verifiedAt, recoveryCodesRemaining: res.recoveryCodesRemaining });
      setMfaRecoveryCodes(res.recoveryCodes);
      setMfaSetup(null);
      setMfaCode("");
      setMsg({ ok: true, text: "2FA ativado com sucesso. Guarde os códigos de recuperação em local seguro." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Código 2FA inválido." });
    } finally {
      setMfaBusy(false);
    }
  };

  const desativar2FA = async () => {
    setMfaBusy(true);
    setMsg(null);
    try {
      await api.auth.twoFactor.disable({ currentPassword: mfaDisablePwd, code: mfaDisableCode.trim() });
      setMfaStatus({ enabled: false, verifiedAt: null, recoveryCodesRemaining: 0 });
      setMfaDisableOpen(false);
      setMfaDisablePwd("");
      setMfaDisableCode("");
      setMfaRecoveryCodes(null);
      setMsg({ ok: true, text: "2FA desativado." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não foi possível desativar o 2FA." });
    } finally {
      setMfaBusy(false);
    }
  };

  const bloquearAgora = async () => {
    try {
      await api.auth.session.lock("manual");
    } finally {
      window.location.reload();
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const r = await api.admin.salvarMeuPerfil({ name: name.trim(), professional: p?.professional ? prof : undefined });
      fill(r);
      setMsg({ ok: true, text: "Perfil salvo." });
      onSaved?.();
    } catch (e2) {
      setMsg({ ok: false, text: e2 instanceof Error ? e2.message : "Não deu para salvar." });
    } finally {
      setSaving(false);
    }
  };

  const trocarFoto = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return setMsg({ ok: false, text: "Use uma foto JPG, PNG ou WEBP." });
    if (f.size > 5 * 1024 * 1024) return setMsg({ ok: false, text: "A foto passa de 5 MB. Escolha uma menor." });
    setEnviando(true);
    setMsg(null);
    try {
      const r = await api.admin.minhaFoto({ name: f.name, mime: f.type, dataBase64: await fileToBase64(f) });
      setFoto(r.avatarUrl);
      setMsg({ ok: true, text: p?.professional ? "Foto trocada. Ela já aparece no site da clínica." : "Foto trocada." });
      onSaved?.();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não deu para enviar a foto." });
    } finally {
      setEnviando(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const sairDeTudo = async () => {
    try {
      await fetch("/api/auth/logout-all", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin" });
    } finally {
      window.location.href = "/admin";
    }
  };

  if (!p) return <div className="mp2">{msg ? <p className="mp2-err">{msg.text}</p> : <p className="mp2-wait">Carregando…</p>}</div>;

  const principal = p.accesses[0] || "recepcao";
  const atalhos = ATALHOS[principal] || [];
  // Uma foto só: a sua. Se ainda não pôs, vale a foto que a clínica já usa no site.
  const minhaFoto = foto || p.professional?.avatarUrl || "";
  const desde = p.memberSince ? new Date(p.memberSince).toLocaleDateString("pt-BR", { month: "long", year: "numeric" }) : "";

  return (
    <form className="mp2" onSubmit={(e) => void save(e)}>
      {/* Cartão de quem é você */}
      <section className="mp2-hero">
        <div className="mp2-photo">
          {minhaFoto ? <img src={minhaFoto} alt={`Foto de ${name}`} /> : <span className="mp2-ini" aria-hidden="true">{iniciais(name) || "?"}</span>}
          <button type="button" className="mp2-cam" onClick={() => fileRef.current?.click()} disabled={enviando} aria-label="Trocar minha foto">
            <Camera size={17} />
          </button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void trocarFoto(e.target.files?.[0])} />
        </div>
        <div className="mp2-who">
          <span className="mp2-eyebrow">Meu perfil</span>
          <h1>{name || "Seu nome"}</h1>
          <p>
            {p.professional?.specialty ? `${p.professional.specialty} · ` : ""}
            {p.clinicName}
            {desde ? ` · na equipe desde ${desde}` : ""}
          </p>
          <div className="mp2-tags">
            {p.accesses.map((a) => (
              <span key={a} className={`mp2-tag t-${ACESSO[a]?.tone || "azul"}`}>
                {ACESSO[a]?.label || a}
              </span>
            ))}
            {enviando && <span className="mp2-tag t-grafite">Enviando foto…</span>}
          </div>
          <p className="mp2-onde">
            <Camera size={13} /> {p.professional
              ? "Sua foto aparece no menu ao lado do seu nome, no site da clínica, no agendamento online e na confirmação que o paciente recebe."
              : "Sua foto aparece no menu ao lado do seu nome."}
          </p>
        </div>
        {p.stats && (
          <div className="mp2-stats">
            <ClinicStat icon="calendarCheck" tone="azul" label="Consultas hoje" value={p.stats.hoje} />
            <ClinicStat icon="checkCircle" tone="menta" label="Atendidos em 30 dias" value={p.stats.mes} />
            <ClinicStat icon="usersThree" tone="lilas" label="Pacientes que você já atendeu" value={p.stats.pacientes} />
          </div>
        )}
      </section>

      {msg && (
        <p className={msg.ok ? "mp2-ok" : "mp2-err"} role="status">
          {msg.ok && <CheckCircle2 size={15} />} {msg.text}
        </p>
      )}

      <div className={`mp2-grid${p.professional ? " has-site" : ""}`}>
        <div className="mp2-col">
          <section className="mp2-card">
            <header>
              <ClinicIcon name="person" tone="azul" />
              <div>
                <h2>Seus dados</h2>
                <p>Como a equipe vê você no sistema.</p>
              </div>
            </header>
            <label className="mp2-field">
              <span>Nome completo</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </label>
            <label className="mp2-field">
              <span>E-mail de acesso</span>
              <input className="input" value={p.user.email} disabled />
              <small>Para trocar o e-mail, fale com quem cuida da gestão.</small>
            </label>
          </section>

          {p.professional && (
            <section className="mp2-card">
              <header>
                <ClinicIcon name="stethoscope" tone="lilas" />
                <div>
                  <h2>Meu consultório</h2>
                  <p>Sai na agenda, na TV da recepção, nas receitas e no site.</p>
                </div>
              </header>
              <div className="mp2-two">
                <label className="mp2-field">
                  <span>Especialidade</span>
                  <input className="input" value={prof.specialty} onChange={(e) => setProf({ ...prof, specialty: e.target.value })} maxLength={80} />
                </label>
                <label className="mp2-field">
                  <span>Registro (CRM, COREN…)</span>
                  <input className="input" value={prof.registry} onChange={(e) => setProf({ ...prof, registry: e.target.value })} maxLength={80} />
                </label>
                <label className="mp2-field">
                  <span>Sala</span>
                  <input className="input" value={prof.roomName} onChange={(e) => setProf({ ...prof, roomName: e.target.value })} maxLength={60} />
                </label>
                <label className="mp2-field">
                  <span>Tempo de cada consulta</span>
                  <select className="input" value={prof.slotIntervalMin} onChange={(e) => setProf({ ...prof, slotIntervalMin: Number(e.target.value) })}>
                    {[10, 15, 20, 30, 40, 45, 60].map((m) => (
                      <option key={m} value={m}>
                        {m} minutos
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="mp2-field">
                <span>Apresentação no site</span>
                <textarea className="textarea" rows={4} value={prof.bio} onChange={(e) => setProf({ ...prof, bio: e.target.value })} maxLength={600} />
                <small>{prof.bio.length}/600 · Fale da sua formação e do que você cuida.</small>
              </label>
            </section>
          )}

        </div>

        <div className="mp2-col">
          {p.professional && (
            <section className="mp2-card mp2-site">
              <header>
                <ClinicIcon name="monitor" tone="agua" />
                <div>
                  <h2>Como você aparece no site</h2>
                  <p>Prévia do cartão na página da clínica.</p>
                </div>
              </header>
              <div className="mp2-preview">
                <div className="mp2-preview-photo">
                  {minhaFoto ? <img src={minhaFoto} alt="" /> : <span>{iniciais(name)}</span>}
                </div>
                <strong>{name}</strong>
                <span>
                  {prof.specialty}
                  {prof.registry ? ` · ${prof.registry}` : ""}
                </span>
                <p>{prof.bio || "Escreva sua apresentação ao lado para ela aparecer aqui."}</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
                <Camera size={14} /> {minhaFoto ? "Trocar minha foto" : "Pôr minha foto"}
              </button>
            </section>
          )}

          {atalhos.length > 0 && (
            <section className="mp2-card">
              <header>
                <ClinicIcon name="lightning" tone="ambar" />
                <div>
                  <h2>Atalhos do seu dia</h2>
                  <p>O que você mais abre.</p>
                </div>
              </header>
              <div className="mp2-shortcuts">
                {atalhos.map((a) => (
                  <button key={a.to} type="button" className="mp2-short" onClick={() => navigate(a.to)}>
                    <ClinicIcon name={a.icon} tone={a.tone} size={40} />
                    <span>
                      <strong>{a.title}</strong>
                      <small>{a.sub}</small>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

        </div>
      </div>

        <div className="mp2-actions mp2-salvar">
            <button type="submit" className="btn btn-primary" disabled={saving || name.trim().length < 3}>
              {saving ? "Salvando…" : "Salvar alterações"}
            </button>
        </div>

      <div className="mp2-fim">
            <section className="mp2-card">
              <header>
                <ClinicIcon name="eye" tone="grafite" />
                <div>
                  <h2>Aparência</h2>
                  <p>Vale só para você, neste aparelho.</p>
                </div>
              </header>
              <div className="mp2-themes" role="radiogroup" aria-label="Tema da tela">
                {(["light", "dark"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    aria-checked={theme === t}
                    className={`mp2-theme is-${t}${theme === t ? " is-on" : ""}`}
                    onClick={() => theme !== t && onToggleTheme()}
                  >
                    <span className="mp2-theme-mock" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="mp2-theme-label">
                      {t === "light" ? <Sun size={14} /> : <Moon size={14} />} {t === "light" ? "Claro" : "Escuro"}
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <section className="mp2-card">
              <header>
                <ClinicIcon name="shieldCheck" tone="menta" />
                <div>
                  <h2>Segurança</h2>
                  <p>Esqueceu a Attria aberto em outro computador?</p>
                </div>
              </header>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 12, padding: 12, borderRadius: 10, border: "1px solid var(--border)" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <KeyRound size={14} /> Autenticação em 2 fatores (2FA / TOTP)
                  </strong>
                  <span style={{ fontSize: 11.5, fontWeight: 600, padding: "2px 8px", borderRadius: 999, background: mfaStatus?.enabled ? "rgba(16,185,129,0.14)" : "rgba(245,158,11,0.14)", color: mfaStatus?.enabled ? "#047857" : "#b45309" }}>
                    {mfaStatus?.enabled ? `Ativo · ${mfaStatus.recoveryCodesRemaining} códigos reserva` : "Desativado"}
                  </span>
                </div>

                {!mfaStatus?.enabled && !mfaSetup && (
                  <button type="button" className="btn btn-primary btn-sm" disabled={mfaBusy} onClick={() => void iniciar2FA()}>
                    <ShieldCheck size={14} /> {mfaBusy ? "Gerando chave..." : "Ativar 2FA (App Autenticador)"}
                  </button>
                )}

                {mfaSetup && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
                    <p style={{ margin: 0 }}>
                      1. Adicione esta chave no Google Authenticator, Authy ou 1Password:
                    </p>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <code style={{ flex: 1, padding: "6px 8px", borderRadius: 6, background: "var(--surface-2, rgba(0,0,0,0.05))", wordBreak: "break-all", fontSize: 12 }}>
                        {mfaSetup.secret}
                      </code>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(mfaSetup.secret);
                          setMsg({ ok: true, text: "Chave TOTP copiada." });
                        }}
                      >
                        <Copy size={13} /> Copiar
                      </button>
                    </div>
                    <p style={{ margin: 0 }}>2. Digite o código de 6 dígitos exibido no app para confirmar:</p>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        className="input"
                        type="text"
                        inputMode="numeric"
                        placeholder="000000"
                        value={mfaCode}
                        onChange={(e) => setMfaCode(e.target.value)}
                        maxLength={8}
                      />
                      <button type="button" className="btn btn-primary btn-sm" disabled={mfaBusy || mfaCode.trim().length < 6} onClick={() => void confirmar2FA()}>
                        Confirmar
                      </button>
                    </div>
                  </div>
                )}

                {mfaRecoveryCodes && (
                  <div style={{ padding: 10, borderRadius: 8, background: "rgba(245,158,11,0.12)", fontSize: 12 }}>
                    <strong>Códigos de recuperação (exibidos uma única vez):</strong>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 4, marginTop: 6, fontFamily: "monospace" }}>
                      {mfaRecoveryCodes.map((c) => <span key={c}>{c}</span>)}
                    </div>
                  </div>
                )}

                {mfaStatus?.enabled && !mfaDisableOpen && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMfaDisableOpen(true)}>
                    Desativar 2FA
                  </button>
                )}

                {mfaStatus?.enabled && mfaDisableOpen && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <input
                      className="input"
                      type="password"
                      placeholder="Senha atual"
                      value={mfaDisablePwd}
                      onChange={(e) => setMfaDisablePwd(e.target.value)}
                    />
                    <input
                      className="input"
                      type="text"
                      placeholder="Código 2FA (6 dígitos) ou código de recuperação"
                      value={mfaDisableCode}
                      onChange={(e) => setMfaDisableCode(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-primary btn-sm" disabled={mfaBusy} onClick={() => void desativar2FA()}>
                        Confirmar desativação
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMfaDisableOpen(false)}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {certData && (
                <div style={{ padding: "12px 14px", borderRadius: 12, border: "1px solid var(--border)", marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
                      <ShieldCheck size={14} /> Assinatura digital (Certificado A1 / ICP-Brasil)
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: certData.active ? (certData.active.isIcpBrasil ? "#15803d" : "#0369a1") : "var(--text-muted)" }}>
                      {certData.active
                        ? certData.active.isIcpBrasil
                          ? "ICP-Brasil A1 ativo"
                          : "A1 ativo (cadeia não validada)"
                        : "Não configurado"}
                    </span>
                  </div>
                  {certData.active ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 4 }}>
                      <span>Titular: <strong>{certData.active.commonName}</strong> · Emissor: {certData.active.issuerCn}</span>
                      <span>Série: <code>{certData.active.serialNumber}</code> · Algoritmo: {certData.active.signatureAlg} · Válido até {new Date(certData.active.validTo).toLocaleDateString("pt-BR")}</span>
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={certBusy} onClick={() => setCertFormOpen((v) => !v)}>
                          Substituir A1
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={certBusy} onClick={() => void revogarCertificado(certData.active!.id)}>
                          Revogar certificado
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 6 }}>
                      <span>Instale seu certificado A1 (PEM + chave privada) para assinar receitas, atestados e laudos com verificação criptográfica real.</span>
                      <div>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCertFormOpen((v) => !v)}>
                          {certFormOpen ? "Fechar formulário" : "Instalar certificado A1 (PEM)"}
                        </button>
                      </div>
                    </div>
                  )}
                  {certFormOpen && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                      <input
                        className="input"
                        type="text"
                        placeholder="Rótulo (opcional, ex.: e-CPF Dra. Ana)"
                        value={certLabel}
                        onChange={(e) => setCertLabel(e.target.value)}
                      />
                      <textarea
                        className="input"
                        rows={3}
                        placeholder="-----BEGIN CERTIFICATE----- ..."
                        value={certPem}
                        onChange={(e) => setCertPem(e.target.value)}
                        style={{ fontFamily: "monospace", fontSize: 11 }}
                      />
                      <textarea
                        className="input"
                        rows={3}
                        placeholder="-----BEGIN PRIVATE KEY----- ..."
                        value={keyPem}
                        onChange={(e) => setKeyPem(e.target.value)}
                        style={{ fontFamily: "monospace", fontSize: 11 }}
                      />
                      <input
                        className="input"
                        type="password"
                        placeholder="Senha da chave privada (se protegida)"
                        value={certPass}
                        onChange={(e) => setCertPass(e.target.value)}
                      />
                      <div style={{ display: "flex", gap: 6 }}>
                        <button type="button" className="btn btn-primary btn-sm" disabled={certBusy || !certPem.trim() || !keyPem.trim()} onClick={() => void instalarCertificado()}>
                          {certBusy ? "Validando..." : "Validar e instalar A1"}
                        </button>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCertFormOpen(false)}>
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    Nuvem A3 (BirdID / VIDaaS): pronto para acoplar via credenciamento OAuth2/mTLS institucional.
                  </span>
                </div>
              )}

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void bloquearAgora()} title="Atalho: Alt+L">
                  <Lock size={14} /> Bloquear tela agora (Alt+L)
                </button>
                <button type="button" className="btn btn-secondary btn-sm mp2-out" onClick={() => void sairDeTudo()}>
                  <LogOut size={14} /> Sair de todos os aparelhos
                </button>
              </div>
              <p className="mp2-note">
                <ShieldCheck size={13} /> Tudo o que você faz fica registrado com seu nome na trilha Hash Chain (SBIS/CFM).
              </p>
            </section>
      </div>
    </form>
  );
};
