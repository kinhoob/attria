import React, { useCallback, useEffect, useState } from "react";
import { Bot, CheckCircle2, Loader2, Plus, Save, ShieldCheck, Stethoscope, Trash2, Zap } from "lucide-react";
import { api, ApiError, type AiProviderConfig, type AiProviderId, type AiSettings } from "../lib/api";

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export const AiAssistantPanel: React.FC<{ clinicId?: string; onNotice: (tone: "ok" | "err", text: string) => void }> = ({
  clinicId,
  onNotice,
}) => {
  const [provider, setProvider] = useState<AiProviderConfig | null>(null);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [repliesToday, setRepliesToday] = useState(0);
  const [form, setForm] = useState<{ provider: AiProviderId | ""; apiKey: string; model: string; baseUrl: string }>({
    provider: "",
    apiKey: "",
    model: "",
    baseUrl: "",
  });
  const [busy, setBusy] = useState<"" | "provider" | "test" | "settings">("");

  const load = useCallback(async () => {
    try {
      const r = await api.whatsapp.getAi();
      setProvider(r.provider);
      setSettings(r.settings);
      setRepliesToday(r.repliesToday);
      setForm({ provider: r.provider.provider || "", apiKey: "", model: r.provider.model, baseUrl: r.provider.baseUrl });
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível carregar a IA.");
    }
  }, [onNotice]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  const selectedDef = provider?.providers.find((p) => p.id === form.provider);

  async function saveProvider(e: React.FormEvent) {
    e.preventDefault();
    if (!form.provider) {
      onNotice("err", "Escolha o provedor de IA.");
      return;
    }
    setBusy("provider");
    try {
      const out = await api.whatsapp.saveAiProvider({
        provider: form.provider,
        apiKey: form.apiKey,
        model: form.model,
        baseUrl: form.baseUrl,
      });
      setProvider(out);
      setForm((f) => ({ ...f, apiKey: "" }));
      onNotice("ok", "IA conectada. Use o botão Testar para conferir.");
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível salvar.");
    } finally {
      setBusy("");
    }
  }

  async function test() {
    setBusy("test");
    try {
      const r = await api.whatsapp.testAi();
      onNotice(r.ok ? "ok" : "err", r.ok ? "A IA respondeu. Tudo certo." : r.error || "A IA não respondeu.");
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Falha no teste.");
    } finally {
      setBusy("");
    }
  }

  async function saveSettings(next?: Partial<AiSettings>) {
    if (!settings) return;
    setBusy("settings");
    try {
      const out = await api.whatsapp.saveAiSettings({ ...settings, ...(next || {}) });
      setSettings(out);
      onNotice("ok", "Assistente salvo.");
    } catch (err) {
      onNotice("err", err instanceof ApiError ? err.message : "Não foi possível salvar.");
    } finally {
      setBusy("");
    }
  }

  const set = <K extends keyof AiSettings>(key: K, value: AiSettings[K]) =>
    setSettings((s) => (s ? { ...s, [key]: value } : s));

  if (!provider || !settings) {
    return (
      <div className="panel">
        <p className="wa-wait">
          <Loader2 size={16} className="wa-spin" /> Carregando…
        </p>
      </div>
    );
  }

  return (
    <>
      <form className="panel wa-config" onSubmit={saveProvider}>
        <div>
          <p className="panel-title">Provedor de IA</p>
          <p className="panel-sub">
            Use a chave da sua conta. O custo vai direto para o provedor, sem intermediário.
          </p>
        </div>
        <div className="wa-fields">
          <div className="field">
            <label className="field-label" htmlFor="ai-provider">Provedor</label>
            <select
              id="ai-provider"
              className="input"
              value={form.provider}
              onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value as AiProviderId, model: "" }))}
            >
              <option value="">— Escolha —</option>
              {provider.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          {selectedDef?.needsKey !== false && (
            <div className="field">
              <label className="field-label" htmlFor="ai-key">Chave de API</label>
              <input
                id="ai-key"
                className="input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={provider.hasApiKey && provider.provider === form.provider ? "•••••••• salva (deixe em branco para manter)" : "Cole a chave aqui"}
                value={form.apiKey}
                onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
              />
            </div>
          )}
          <div className="field">
            <label className="field-label" htmlFor="ai-model">Modelo</label>
            <input
              id="ai-model"
              className="input"
              spellCheck={false}
              placeholder={selectedDef?.defaultModel || "padrão do provedor"}
              value={form.model}
              onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
            />
          </div>
          {(form.provider === "ollama" || form.provider === "openai" || form.provider === "openrouter") && (
            <div className="field">
              <label className="field-label" htmlFor="ai-url">URL base (opcional)</label>
              <input
                id="ai-url"
                className="input"
                spellCheck={false}
                placeholder={form.provider === "ollama" ? "http://127.0.0.1:11434/v1" : "padrão do provedor"}
                value={form.baseUrl}
                onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
              />
            </div>
          )}
        </div>
        <p className="field-hint">
          <ShieldCheck size={13} /> A chave fica criptografada no banco e nunca volta para esta tela.
        </p>
        <div className="wa-config-actions">
          <button type="submit" className="btn btn-primary" disabled={busy !== ""}>
            <Save size={16} /> Salvar IA
          </button>
          {provider.configured && (
            <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => void test()}>
              {busy === "test" ? <Loader2 size={16} className="wa-spin" /> : <Zap size={16} />} Testar
            </button>
          )}
          {provider.configured && (
            <span className="wa-ok-inline">
              <CheckCircle2 size={15} /> {provider.providers.find((p) => p.id === provider.provider)?.label} conectada
            </span>
          )}
        </div>
      </form>

      <div className="panel wa-config">
        <div className="wa-ai-head">
          <div>
            <p className="panel-title">
              <Bot size={17} /> Responder pacientes automaticamente
            </p>
            <p className="panel-sub">
              {settings.autoReply
                ? `Ligado. ${repliesToday} resposta(s) da IA hoje (limite ${settings.maxRepliesPerDay}).`
                : "Desligado. A IA só sugere respostas quando você pede, no botão ✨ da conversa."}
            </p>
          </div>
          <label className="wa-switch">
            <input
              type="checkbox"
              checked={settings.autoReply}
              disabled={!provider.configured || busy !== ""}
              onChange={(e) => void saveSettings({ autoReply: e.target.checked })}
            />
            <span aria-hidden="true" />
            <span className="sr-only">Responder automaticamente</span>
          </label>
        </div>
        {!provider.configured && <p className="field-hint">Conecte um provedor acima para ligar.</p>}

        <div className="wa-guard">
          <Stethoscope size={18} />
          <div>
            <strong>Regras de saúde que a IA sempre segue</strong>
            <ul>
              <li>Não diagnostica, não interpreta exame, não indica nem doseia remédio.</li>
              <li>Sinal de emergência: manda ligar 192 (SAMU) e chama a equipe.</li>
              <li>Não marca, cancela nem confirma consulta sozinha: manda o link de agendamento ou chama a equipe.</li>
              <li>Só usa preços, serviços e horários cadastrados na Attria. Prontuário não vai para a IA.</li>
              <li>Quando um atendente responde, a IA para naquela conversa por {settings.humanPauseHours}h.</li>
            </ul>
          </div>
        </div>

        <div className="wa-fields">
          <div className="field">
            <label className="field-label" htmlFor="ai-wait">Esperar o paciente terminar (seg)</label>
            <input
              id="ai-wait"
              className="input"
              type="number"
              min={0}
              max={60}
              value={settings.debounceSec}
              onChange={(e) => set("debounceSec", Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ai-pause">Pausa quando a equipe responde (h)</label>
            <input
              id="ai-pause"
              className="input"
              type="number"
              min={0}
              max={720}
              value={settings.humanPauseHours}
              onChange={(e) => set("humanPauseHours", Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ai-cap">Limite de respostas por dia</label>
            <input
              id="ai-cap"
              className="input"
              type="number"
              min={0}
              max={5000}
              value={settings.maxRepliesPerDay}
              onChange={(e) => set("maxRepliesPerDay", Number(e.target.value))}
            />
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="ai-instr">Instruções da clínica para a IA</label>
          <textarea
            id="ai-instr"
            className="input"
            rows={4}
            maxLength={4000}
            placeholder="Ex.: Atendemos Unimed e Bradesco. Estacionamento conveniado na rua de trás. Tratar todos por você."
            value={settings.instructions}
            onChange={(e) => set("instructions", e.target.value)}
          />
          <span className="field-hint">Serviços, preços, profissionais, endereço e horário já vão automaticamente do cadastro.</span>
        </div>
      </div>

      <div className="panel wa-config">
        <div>
          <p className="panel-title">Respostas prontas (sem IA)</p>
          <p className="panel-sub">
            Funcionam mesmo sem chave de IA. Use {"{nome}"} para o primeiro nome e {"{clinica}"} para o nome da clínica.
          </p>
        </div>

        <div className="wa-rule">
          <label className="wa-check">
            <input
              type="checkbox"
              checked={settings.welcome.enabled}
              onChange={(e) => set("welcome", { ...settings.welcome, enabled: e.target.checked })}
            />
            Boas-vindas para quem escreve pela primeira vez
          </label>
          <textarea
            className="input"
            rows={2}
            value={settings.welcome.text}
            onChange={(e) => set("welcome", { ...settings.welcome, text: e.target.value })}
            aria-label="Texto de boas-vindas"
          />
        </div>

        <div className="wa-rule">
          <label className="wa-check">
            <input
              type="checkbox"
              checked={settings.away.enabled}
              onChange={(e) => set("away", { ...settings.away, enabled: e.target.checked })}
            />
            Aviso fora do horário
          </label>
          <div className="wa-away-row">
            <input
              className="input"
              type="time"
              value={settings.away.start}
              onChange={(e) => set("away", { ...settings.away, start: e.target.value })}
              aria-label="Abre às"
            />
            <span>às</span>
            <input
              className="input"
              type="time"
              value={settings.away.end}
              onChange={(e) => set("away", { ...settings.away, end: e.target.value })}
              aria-label="Fecha às"
            />
            <div className="wa-days">
              {DIAS.map((d, i) => {
                const on = settings.away.days.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    className={`wa-day-btn ${on ? "on" : ""}`}
                    aria-pressed={on}
                    onClick={() =>
                      set("away", {
                        ...settings.away,
                        days: on ? settings.away.days.filter((x) => x !== i) : [...settings.away.days, i].sort(),
                      })
                    }
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </div>
          <textarea
            className="input"
            rows={2}
            value={settings.away.text}
            onChange={(e) => set("away", { ...settings.away, text: e.target.value })}
            aria-label="Texto fora do horário"
          />
        </div>

        <div className="wa-rule">
          <span className="field-label">Palavras-chave</span>
          {settings.keywords.map((k, idx) => (
            <div className="wa-kw" key={k.id}>
              <input
                className="input"
                placeholder="endereço, onde fica, estacionamento"
                value={k.words}
                onChange={(e) =>
                  set(
                    "keywords",
                    settings.keywords.map((x, i) => (i === idx ? { ...x, words: e.target.value } : x)),
                  )
                }
                aria-label="Palavras que disparam"
              />
              <input
                className="input"
                placeholder="Resposta"
                value={k.reply}
                onChange={(e) =>
                  set(
                    "keywords",
                    settings.keywords.map((x, i) => (i === idx ? { ...x, reply: e.target.value } : x)),
                  )
                }
                aria-label="Resposta"
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => set("keywords", settings.keywords.filter((_, i) => i !== idx))}
                aria-label="Remover palavra-chave"
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-ghost btn-sm wa-add-kw"
            onClick={() =>
              set("keywords", [...settings.keywords, { id: `kw_${Date.now().toString(36)}`, words: "", reply: "", enabled: true }])
            }
          >
            <Plus size={15} /> Adicionar palavra-chave
          </button>
        </div>

        <div className="wa-config-actions">
          <button type="button" className="btn btn-primary" disabled={busy !== ""} onClick={() => void saveSettings()}>
            <Save size={16} /> Salvar assistente
          </button>
        </div>
      </div>
    </>
  );
};
