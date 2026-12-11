import React, { useEffect, useRef, useState } from "react";
import { Camera, ImagePlus, Trash2 } from "lucide-react";
import { api, type FotosDaClinica } from "../lib/api";
import { fileToBase64 } from "./ExamesPanel";
import "../styles/fotos-site.css";

type Alvo = "logo" | "capa" | "galeria" | "profissional";

/**
 * Fotos do site: logo, foto de capa, galeria e foto de cada profissional.
 * Tudo aparece na hora na página pública da clínica (e o logo no menu da Attria).
 */
export const FotosDoSite: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const [d, setD] = useState<FotosDaClinica | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const pending = useRef<{ alvo: Alvo; professionalId?: string } | null>(null);

  useEffect(() => {
    api.admin
      .fotos()
      .then(setD)
      .catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Não deu para carregar as fotos." }));
  }, []);

  const escolher = (alvo: Alvo, professionalId?: string) => {
    pending.current = { alvo, professionalId };
    input.current?.click();
  };

  const enviar = async (f: File | undefined) => {
    const p = pending.current;
    if (!f || !p) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return setMsg({ ok: false, text: "Use JPG, PNG ou WEBP." });
    if (f.size > 5 * 1024 * 1024) return setMsg({ ok: false, text: "A foto passa de 5 MB. Escolha uma menor." });
    const key = p.alvo + (p.professionalId || "");
    setBusy(key);
    setMsg(null);
    try {
      const r = await api.admin.enviarFoto({ alvo: p.alvo, professionalId: p.professionalId, file: { name: f.name, mime: f.type, dataBase64: await fileToBase64(f) } });
      setD(r);
      setMsg({ ok: true, text: "Foto salva. Já está no site." });
      onChanged?.();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não deu para enviar." });
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };

  const tirar = async (alvo: "logo" | "galeria", url?: string) => {
    setBusy(`del${url || alvo}`);
    try {
      setD(await api.admin.tirarFoto({ alvo, url }));
      setMsg({ ok: true, text: "Foto tirada." });
      onChanged?.();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Não deu para tirar." });
    } finally {
      setBusy(null);
    }
  };

  if (!d) return <p className="fs-wait">{msg?.text || "Carregando fotos…"}</p>;

  return (
    <div className="fs">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void enviar(e.target.files?.[0])} />
      {msg && <p className={msg.ok ? "fs-ok" : "fs-err"}>{msg.text}</p>}

      <section className="fs-block">
        <div className="fs-head">
          <strong>Logo</strong>
          <span>Aparece no topo do site e no menu da Attria. Fundo transparente (PNG) fica melhor.</span>
        </div>
        <div className="fs-logo-row">
          <div className="fs-logo">{d.logoUrl ? <img src={d.logoUrl} alt="Logo atual" /> : <span>Sem logo</span>}</div>
          <div className="fs-btns">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => escolher("logo")} disabled={busy === "logo"}>
              <Camera size={14} /> {busy === "logo" ? "Enviando…" : d.logoUrl ? "Trocar logo" : "Subir logo"}
            </button>
            {d.logoUrl && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void tirar("logo")}>
                Tirar
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="fs-block">
        <div className="fs-head">
          <strong>Foto de capa</strong>
          <span>A primeira foto que o paciente vê. Use uma foto real da clínica ou da equipe.</span>
        </div>
        <button type="button" className="fs-cover" onClick={() => escolher("capa")} disabled={busy === "capa"}>
          {d.heroImage && <img src={d.heroImage} alt="Capa atual" />}
          <span className="fs-over">
            <Camera size={16} /> {busy === "capa" ? "Enviando…" : "Trocar capa"}
          </span>
        </button>
      </section>

      <section className="fs-block">
        <div className="fs-head">
          <strong>Galeria</strong>
          <span>Até 8 fotos: recepção, consultório, equipamentos, fachada.</span>
        </div>
        <div className="fs-gallery">
          {d.gallery.map((g) => (
            <figure key={g.url} className="fs-thumb">
              <img src={g.url} alt={g.alt || ""} />
              <button type="button" aria-label="Tirar esta foto" onClick={() => void tirar("galeria", g.url)} disabled={busy === `del${g.url}`}>
                <Trash2 size={14} />
              </button>
            </figure>
          ))}
          {d.gallery.length < 8 && (
            <button type="button" className="fs-add" onClick={() => escolher("galeria")} disabled={busy === "galeria"}>
              <ImagePlus size={20} />
              <span>{busy === "galeria" ? "Enviando…" : "Pôr foto"}</span>
            </button>
          )}
        </div>
      </section>

      <section className="fs-block">
        <div className="fs-head">
          <strong>Equipe</strong>
          <span>Foto pública de cada profissional no site. Quem atende também troca a própria em Meu perfil.</span>
        </div>
        <div className="fs-team">
          {d.professionals.map((p) => (
            <div key={p.id} className="fs-person">
              <button type="button" className="fs-avatar" onClick={() => escolher("profissional", p.id)} aria-label={`Trocar foto de ${p.name}`} disabled={busy === `profissional${p.id}`}>
                {p.avatarUrl ? <img src={p.avatarUrl} alt="" /> : <span>{p.name.slice(0, 1)}</span>}
                <i>
                  <Camera size={13} />
                </i>
              </button>
              <strong>{p.name}</strong>
              <small>{busy === `profissional${p.id}` ? "Enviando…" : p.role}</small>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
