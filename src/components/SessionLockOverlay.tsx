import React, { useState } from "react";
import { Lock, LogOut, ShieldCheck } from "lucide-react";
import { api, ApiError, type AuthUser } from "../lib/api";
import { PulsoLogo } from "./PulsoLogo";

interface SessionLockOverlayProps {
  user: AuthUser;
  clinicName?: string;
  onUnlocked: () => void;
  onLogout: () => void;
}

export const SessionLockOverlay: React.FC<SessionLockOverlayProps> = ({
  user,
  clinicName,
  onUnlocked,
  onLogout,
}) => {
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [needsTotp, setNeedsTotp] = useState(Boolean(user.totpEnabled));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!password) {
      setError("Informe sua senha para desbloquear a sessão clínica.");
      return;
    }
    setBusy(true);
    try {
      await api.auth.session.unlock({
        password,
        totpCode: totpCode.trim() || undefined,
      });
      setPassword("");
      setTotpCode("");
      onUnlocked();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "TOTP_REQUIRED" || err.code === "INVALID_TOTP") {
          setNeedsTotp(true);
        }
        setError(err.message);
      } else {
        setError("Não foi possível desbloquear a sessão.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-stage" role="dialog" aria-modal="true" aria-labelledby="lock-title">
      <div className="panel" style={{ width: "min(440px, 100%)", padding: 28, gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <span className="pulso-brand-mark" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <PulsoLogo size={22} />
            <strong>Attria</strong>
          </span>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              padding: "4px 10px",
              borderRadius: 999,
              background: "rgba(245, 158, 11, 0.14)",
              color: "#b45309",
              fontWeight: 600,
            }}
          >
            <Lock size={13} /> Sessão bloqueada
          </span>
        </div>

        <div>
          <h2 id="lock-title" className="panel-title" style={{ marginBottom: 4 }}>
            Estação clínica protegida
          </h2>
          <p className="panel-sub" style={{ margin: 0 }}>
            <strong>{user.name}</strong> ({user.email})
            {clinicName ? ` · ${clinicName}` : ""}
          </p>
          <p style={{ fontSize: 12.5, opacity: 0.78, margin: "8px 0 0" }}>
            Os dados de pacientes ficam ocultos até a reautenticação (SBIS/CFM NGS2).
          </p>
        </div>

        {error && (
          <div className="auth-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleUnlock} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="field">
            <label className="field-label" htmlFor="lock-password">
              Sua senha
            </label>
            <input
              id="lock-password"
              className="input"
              type="password"
              autoComplete="current-password"
              autoFocus
              placeholder="Digite sua senha para retomar"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {needsTotp && (
            <div className="field">
              <label className="field-label" htmlFor="lock-totp">
                Código 2FA (6 dígitos ou recuperação)
              </label>
              <input
                id="lock-totp"
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                maxLength={12}
              />
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={busy}>
            <ShieldCheck size={16} /> {busy ? "Desbloqueando..." : "Desbloquear sessão"}
          </button>
        </form>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 6, borderTop: "1px solid var(--border)" }}>
          <span style={{ fontSize: 12, opacity: 0.7 }}>Não é {user.name.split(" ")[0]}?</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
            <LogOut size={14} /> Trocar usuário
          </button>
        </div>
      </div>
    </div>
  );
};
