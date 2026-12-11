import { readVerComo, stopVerComo } from "./lib/ver-como";
import { Eye } from "lucide-react";
import React, { useMemo, Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  api,
  ApiError,
  getStoredClinicId,
  setStoredClinicId,
  type AdminContextResponse,
  type AuthMeResponse,
  type OverviewResponse,
} from "./lib/api";
import { navigate, useRoute } from "./lib/router";
import { SPACES, accessesOf, professionalIdOf, readSpace, saveSpace, sectionAllowed, type Access } from "./lib/spaces";
import { AdminShell, type AdminShellBadges } from "./components/AdminShell";
import { AuthGate } from "./components/AuthGate";
import { SessionLockOverlay } from "./components/SessionLockOverlay";
import { PulsoLogo } from "./components/PulsoLogo";
import { PrimeiroAcesso } from "./components/PrimeiroAcesso";
import { marcarNovidadesVistas, novidadesPara, novidadesVistas } from "./lib/novidades";
import type { PrimeiroAcesso as PrimeiroAcessoStatus } from "./lib/api";
import { ClinicLandingPage } from "./pages/ClinicLandingPage";

const ConfirmPage = lazy(() =>
  import("./pages/ConfirmPage").then((m) => ({ default: m.ConfirmPage })),
);
const TriagePage = lazy(() =>
  import("./pages/TriagePage").then((m) => ({ default: m.TriagePage })),
);
const ProposalPage = lazy(() =>
  import("./pages/ProposalPage").then((m) => ({ default: m.ProposalPage })),
);
// Novidades em tela cheia, antes do painel: só baixa quando aparece.
const NovidadesTela = lazy(() => import("./components/novidades/NovidadesTela"));
const TvPanelPage = lazy(() =>
  import("./pages/TvPanelPage").then((m) => ({ default: m.TvPanelPage })),
);
const AdminDashboard = lazy(() =>
  import("./pages/AdminDashboard").then((m) => ({ default: m.AdminDashboard })),
);
const AdminAgenda = lazy(() =>
  import("./pages/AdminAgenda").then((m) => ({ default: m.AdminAgenda })),
);
const AdminCrm = lazy(() =>
  import("./pages/AdminCrm").then((m) => ({ default: m.AdminCrm })),
);
const AdminRadar = lazy(() =>
  import("./pages/AdminRadar").then((m) => ({ default: m.AdminRadar })),
);
const AdminSusRadar = lazy(() =>
  import("./pages/AdminSusRadar").then((m) => ({ default: m.AdminSusRadar })),
);
const AdminFinance = lazy(() =>
  import("./pages/AdminFinance").then((m) => ({ default: m.AdminFinance })),
);
const AdminSiteStudio = lazy(() =>
  import("./pages/AdminSiteStudio").then((m) => ({ default: m.AdminSiteStudio })),
);
const AdminAgency = lazy(() =>
  import("./pages/AdminAgency").then((m) => ({ default: m.AdminAgency })),
);
const ConsultaSus = lazy(() => import("./pages/ConsultaSus").then((m) => ({ default: m.ConsultaSus })));
const MeuPerfil = lazy(() => import("./pages/MeuPerfil").then((m) => ({ default: m.MeuPerfil })));
const AdminPacientes = lazy(() =>
  import("./pages/AdminPacientes").then((m) => ({ default: m.AdminPacientes })),
);
const AdminConversas = lazy(() =>
  import("./pages/AdminConversas").then((m) => ({ default: m.AdminConversas })),
);
const AdminConexoes = lazy(() =>
  import("./pages/AdminConexoes").then((m) => ({ default: m.AdminConexoes })),
);
const AdminServicos = lazy(() => import("./pages/AdminServicos").then((m) => ({ default: m.AdminServicos })));
const AdminBpa = lazy(() => import("./pages/AdminBpa").then((m) => ({ default: m.AdminBpa })));
const AdminRelatorios = lazy(() => import("./pages/AdminRelatorios").then((m) => ({ default: m.AdminRelatorios })));
const AdminContratos = lazy(() => import("./pages/AdminContratos").then((m) => ({ default: m.AdminContratos })));
const AdminAtendimentos = lazy(() =>
  import("./pages/AdminAtendimentos").then((m) => ({ default: m.AdminAtendimentos })),
);
const AdminIa = lazy(() => import("./pages/AdminIa").then((m) => ({ default: m.AdminIa })));
const AdminPedagio = lazy(() =>
  import("./pages/AdminPedagio").then((m) => ({ default: m.AdminPedagio })),
);

const THEME_STORAGE_KEY = "pulso_theme";
/** "Fazer depois" vale até fechar a aba: no próximo acesso o assistente volta, até terminar. */
const PRIMEIRO_ACESSO_DEPOIS = "pulso.primeiroAcesso.depois";

function readInitialTheme(): "light" | "dark" {
  if (typeof window === "undefined") return "light";
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore
  }
  return "light";
}

function applyThemeToDom(theme: "light" | "dark"): void {
  const html = document.documentElement;
  html.classList.add("sem-transicao");
  html.setAttribute("data-theme", theme);
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      html.classList.remove("sem-transicao");
    });
  });
}

const ModuleFallback: React.FC = () => (
  <div className="panel" style={{ padding: 28 }}>
    <p className="panel-title">Carregando módulo...</p>
    <p className="panel-sub">Sincronizando dados em tempo real.</p>
  </div>
);

export const App: React.FC = () => {
  const { route } = useRoute();
  const [theme, setTheme] = useState<"light" | "dark">(readInitialTheme);
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [adminCtx, setAdminCtx] = useState<AdminContextResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [adminError, setAdminError] = useState<string>("");
  const [adminRefreshing, setAdminRefreshing] = useState<boolean>(false);
  const [primeiroAcesso, setPrimeiroAcesso] = useState<PrimeiroAcessoStatus | null>(null);
  const [sessionLocked, setSessionLocked] = useState<boolean>(false);
  // Novidades só abrem depois de saber se há primeiro acesso na frente.
  const [paChecado, setPaChecado] = useState(false);
  // Aberta pelo ✨ da barra lateral (fora isso, abre sozinha uma vez por versão).
  const [novidadesManual, setNovidadesManual] = useState(false);
  const [, setNovidadesRev] = useState(0);
  useEffect(() => {
    const abrir = () => setNovidadesManual(true);
    window.addEventListener("pulso:novidades", abrir);
    return () => window.removeEventListener("pulso:novidades", abrir);
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }, []);

  // Espacos por equipe: o menu mostra so o espaco escolhido; a rota respeita a soma dos acessos.
  const verComo = useMemo(() => readVerComo(), []);
  const accesses = useMemo<Access[]>(() => accessesOf(adminCtx?.clinics, adminCtx?.clinic?.id), [adminCtx]);
  const [space, setSpaceState] = useState<Access>("gestao");
  useEffect(() => {
    if (adminCtx?.clinic?.id) setSpaceState(readSpace(adminCtx.clinic.id, accesses));
  }, [adminCtx?.clinic?.id, accesses]);
  const changeSpace = useCallback(
    (next: Access) => {
      setSpaceState(next);
      saveSpace(adminCtx?.clinic?.id, next);
      if (route.kind === "admin" && !SPACES[next].sections.includes(route.section)) navigate(`/admin/${SPACES[next].home}`);
    },
    [adminCtx?.clinic?.id, route],
  );
  useEffect(() => {
    if (route.kind !== "admin" || !adminCtx || !accesses.includes(space)) return;
    if (SPACES[space].sections.includes(route.section)) return;
    const other = accesses.find((a) => SPACES[a].sections.includes(route.section));
    if (other) {
      setSpaceState(other);
      saveSpace(adminCtx.clinic?.id, other);
    } else if (!sectionAllowed(accesses, route.section)) {
      navigate(`/admin/${SPACES[space].home}`, { replace: true });
    }
  }, [route, adminCtx, accesses, space]);

  const loadAdminState = useCallback(async (preferredClinicId?: string | null) => {
    setAdminError("");
    setAdminRefreshing(true);
    if (preferredClinicId) {
      setStoredClinicId(preferredClinicId);
    }
    try {
      const [ctx, ov] = await Promise.all([
        api.admin.getContext(preferredClinicId || undefined),
        // Atendente nao ve o resumo (financeiro): o painel abre mesmo sem ele.
        api.admin.getOverview().catch(() => null),
      ]);
      setStoredClinicId(ctx.clinic.id);
      setAdminCtx(ctx);
      setOverview(ov);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 423 || err.code === "SESSION_LOCKED")) {
        setSessionLocked(true);
      } else {
        setAdminError(err instanceof Error ? err.message : "Falha ao carregar o painel.");
      }
    } finally {
      setAdminRefreshing(false);
    }
  }, []);

  // Cadastro de profissional mudou (CBO, conselho…): relê a clínica para o prontuário abrir a ficha certa.
  const clinicaAtualId = adminCtx?.clinic?.id;
  useEffect(() => {
    const reler = () => void loadAdminState(clinicaAtualId);
    window.addEventListener("pulso:contexto", reler);
    return () => window.removeEventListener("pulso:contexto", reler);
  }, [loadAdminState, clinicaAtualId]);

  useEffect(() => {
    const uid = adminCtx?.user?.id || auth?.user?.id;
    if (primeiroAcesso?.mostrar && uid) marcarNovidadesVistas(uid);
  }, [primeiroAcesso, adminCtx, auth]);

  const verPrimeiroAcesso = useCallback(async () => {
    try {
      if (window.sessionStorage.getItem(PRIMEIRO_ACESSO_DEPOIS)) return;
    } catch {
      // ignore
    }
    try {
      const st = await api.growth.primeiroAcesso().catch(() => null);
      if (st?.mostrar) setPrimeiroAcesso(st);
    } finally {
      setPaChecado(true);
    }
  }, []);

  useEffect(() => {
    if (route.kind !== "admin") return;

    let cancelled = false;
    setAuthLoading(true);
    api.auth
      .me()
      .then(async (me) => {
        if (cancelled) return;
        setAuth(me);
        setSessionLocked(Boolean(me.locked));
        if (me.authenticated && !me.locked) {
          // A clínica guardada no navegador pode ser de quem usou antes (computador da recepção):
          // só vale se esta pessoa tiver acesso a ela.
          const guardada = getStoredClinicId();
          const initialClinic =
            (guardada && me.clinics?.some((c) => c.id === guardada) ? guardada : null) || me.activeClinicId || me.clinics?.[0]?.id || null;
          await loadAdminState(initialClinic);
          void verPrimeiroAcesso();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuth({
            authenticated: false,
            user: null,
            needsSetup: false,
            demoAvailable: true,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [route.kind, loadAdminState, verPrimeiroAcesso]);

  const handleAuthenticated = useCallback(
    async (payload: AuthMeResponse) => {
      setAuth(payload);
      setSessionLocked(false);
      const nextClinic = payload.activeClinicId || payload.clinics?.[0]?.id || null;
      await loadAdminState(nextClinic);
      void verPrimeiroAcesso();
    },
    [loadAdminState, verPrimeiroAcesso],
  );

  // Timeout configurável de sessão clínica (SBIS/CFM NGS2) + atalho Alt+L para bloqueio rápido
  const idleTimeoutMin = Number(adminCtx?.clinic?.clinicalIdleTimeoutMin ?? 15);
  useEffect(() => {
    if (route.kind !== "admin" || !auth?.authenticated || sessionLocked) return;

    const triggerLock = (reason: string) => {
      setSessionLocked(true);
      void api.auth.session.lock(reason).catch(() => {});
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        triggerLock("shortcut");
      }
    };
    window.addEventListener("keydown", onKeyDown);

    if (!idleTimeoutMin || idleTimeoutMin <= 0) {
      return () => window.removeEventListener("keydown", onKeyDown);
    }

    let lastActivity = Date.now();
    const bump = () => {
      lastActivity = Date.now();
    };
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "mousedown", "touchstart", "scroll"];
    for (const ev of events) window.addEventListener(ev, bump, { passive: true });

    const interval = window.setInterval(() => {
      if (Date.now() - lastActivity >= idleTimeoutMin * 60 * 1000) {
        triggerLock("idle_timeout");
      }
    }, 15_000);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      for (const ev of events) window.removeEventListener(ev, bump);
      window.clearInterval(interval);
    };
  }, [route.kind, auth?.authenticated, sessionLocked, idleTimeoutMin]);

  const handleSelectClinic = useCallback(
    (clinicId: string) => {
      void loadAdminState(clinicId);
    },
    [loadAdminState],
  );

  const handleLogout = useCallback(async () => {
    try {
      await api.auth.logout();
    } catch {
      // ignore
    }
    setSessionLocked(false);
    setAdminCtx(null);
    setOverview(null);
    setAuth((prev) => ({
      authenticated: false,
      user: null,
      needsSetup: prev?.needsSetup ?? false,
      demoAvailable: prev?.demoAvailable ?? true,
    }));
  }, []);

  const fecharPrimeiroAcesso = (concluiu: boolean) => {
    setPrimeiroAcesso(null);
    if (!concluiu) {
      try {
        window.sessionStorage.setItem(PRIMEIRO_ACESSO_DEPOIS, "1");
      } catch {
        // ignore
      }
    }
  };

  if (route.kind === "landing") {
    return <ClinicLandingPage slug={route.slug} />;
  }
  if (route.kind === "confirm") {
    return (
      <Suspense fallback={<ModuleFallback />}>
        <ConfirmPage token={route.token} />
      </Suspense>
    );
  }
  if (route.kind === "triage") {
    return (
      <Suspense fallback={<ModuleFallback />}>
        <TriagePage token={route.token} />
      </Suspense>
    );
  }
  if (route.kind === "proposal") {
    return (
      <Suspense fallback={<ModuleFallback />}>
        <ProposalPage token={route.token} />
      </Suspense>
    );
  }
  if (route.kind === "tv") {
    return (
      <Suspense fallback={<ModuleFallback />}>
        <TvPanelPage slug={route.slug} />
      </Suspense>
    );
  }

  if (authLoading || !auth) {
    return (
      <div className="auth-stage">
        <div className="panel" style={{ width: "min(420px, 100%)", alignItems: "center" }}>
          <span className="pulso-brand-mark">
            <PulsoLogo size={22} />
          </span>
          <p className="panel-title">Abrindo a Attria...</p>
          <p className="panel-sub">Verificando sessão e contexto da clínica ativa.</p>
        </div>
      </div>
    );
  }

  if (!auth.authenticated || !auth.user) {
    return (
      <AuthGate
        needsSetup={auth.needsSetup}
        setupTokenRequired={Boolean(auth.setupTokenRequired)}
        demoAvailable={auth.demoAvailable}
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (sessionLocked) {
    return (
      <SessionLockOverlay
        user={adminCtx?.user || auth.user}
        clinicName={adminCtx?.clinic?.name || auth.clinics?.[0]?.name}
        onUnlocked={() => {
          setSessionLocked(false);
          const guardada = getStoredClinicId();
          const nextClinic = adminCtx?.clinic?.id || (guardada && auth.clinics?.some((c) => c.id === guardada) ? guardada : null) || auth.activeClinicId || auth.clinics?.[0]?.id || null;
          void loadAdminState(nextClinic);
        }}
        onLogout={() => void handleLogout()}
      />
    );
  }

  const badges: AdminShellBadges = {
    riskCount: overview?.immediateActions?.length || 0,
    // Só o que pede ação na clínica (código revogado, preço caiu, regra mudou).
    susChangesCount: overview?.susClinicAlerts || 0,
  };

  const refreshActive = () => {
    if (adminCtx?.clinic?.id) void loadAdminState(adminCtx.clinic.id);
  };

  // Novidades: tela própria, antes do painel. Quem nunca viu esta versão não vê o painel por trás.
  const uidNovidades = adminCtx?.user?.id || auth.user?.id || "";
  const novidadesPendentes = Boolean(uidNovidades) && !novidadesVistas(uidNovidades) && novidadesPara(accesses).length > 0;
  const abrindo = (
    <div className="auth-stage" style={{ background: "#050a1c" }}>
      <span className="pulso-brand-mark">
        <PulsoLogo size={22} />
      </span>
    </div>
  );
  if (novidadesManual || (novidadesPendentes && adminCtx && paChecado && !primeiroAcesso?.mostrar)) {
    const entrar = (href?: string) => {
      if (uidNovidades) marcarNovidadesVistas(uidNovidades);
      setNovidadesManual(false);
      setNovidadesRev((r) => r + 1);
      if (href) navigate(href);
    };
    return (
      <Suspense fallback={abrindo}>
        <NovidadesTela accesses={accesses} nome={adminCtx?.user?.name || auth.user?.name || ""} onEntrar={entrar} />
      </Suspense>
    );
  }
  // Ainda decidindo (primeiro acesso ou novidades): segura o painel para não piscar.
  if (novidadesPendentes && !paChecado) return abrindo;

  return (
    <AdminShell
      section={route.section}
      user={adminCtx?.user || auth.user}
      clinic={adminCtx?.clinic || auth.clinics?.[0] || null}
      clinics={adminCtx?.clinics || auth.clinics || []}
      space={space}
      accesses={accesses}
      onSpaceChange={changeSpace}
      theme={theme}
      badges={badges}
      onSelectClinic={handleSelectClinic}
      onToggleTheme={toggleTheme}
      onLogout={handleLogout}
    >
      {verComo && verComo.clinicId === adminCtx?.clinic?.id && (
        <div className="ver-como-bar" role="status">
          <Eye size={16} aria-hidden="true" />
          <span>
            <strong>Modo visitante:</strong> você está vendo a Attria como <strong>{SPACES[verComo.access].label}</strong>. Só para ver, nada é gravado.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              stopVerComo();
              window.location.assign("/admin/configuracoes#acessos");
            }}
          >
            Sair do modo visitante
          </button>
        </div>
      )}
      {adminError && (
        <div className="auth-error" role="alert">
          {adminError}
        </div>
      )}

      {adminCtx ? (
        <Suspense fallback={<ModuleFallback />}>
          {route.section === "dashboard" && (
            <AdminDashboard
              ctx={adminCtx}
              overview={overview}
              refreshing={adminRefreshing}
              onRefresh={refreshActive}
            />
          )}
          {route.section === "agenda" && (
            <AdminAgenda
              ctx={adminCtx}
              onRefreshGlobal={refreshActive}
              initialProfessionalId={space === "profissional" ? professionalIdOf(adminCtx.clinics, adminCtx.clinic?.id) : null}
              consultorio={space === "profissional" || space === "enfermagem"}
            />
          )}
          {route.section === "crm" && (
            <AdminCrm context={adminCtx} onRefreshContext={refreshActive} />
          )}
          {route.section === "radar" && (
            <AdminRadar context={adminCtx} onRefreshContext={refreshActive} />
          )}
          {route.section === "sus" && <AdminSusRadar context={adminCtx} />}
          {route.section === "financeiro" && (
            <AdminFinance context={adminCtx} onRefreshContext={refreshActive} />
          )}
          {route.section === "site" && (
            <AdminSiteStudio context={adminCtx} onRefreshContext={refreshActive} />
          )}
          {route.section === "agencia" && (
            <AdminAgency
              context={adminCtx}
              onSelectClinic={handleSelectClinic}
              onRefreshContext={refreshActive}
            />
          )}
          {route.section === "pacientes" && (
            <AdminPacientes key={route.id || "lista"} context={adminCtx} onRefreshContext={refreshActive} initialOpenId={route.id || null} />
          )}
          {route.section === "consulta" && <ConsultaSus code={route.id} />}
          {route.section === "perfil" && <MeuPerfil theme={theme} onToggleTheme={toggleTheme} onSaved={refreshActive} />}
          {route.section === "conversas" && <AdminConversas context={adminCtx} />}
          {route.section === "configuracoes" && <AdminConexoes context={adminCtx} />}
          {route.section === "pedagio" && <AdminPedagio />}
          {route.section === "ia" && <AdminIa />}
          {route.section === "servicos" && <AdminServicos context={adminCtx} />}
          {route.section === "relatorios" && <AdminRelatorios context={adminCtx} />}
          {route.section === "bpa" && <AdminBpa context={adminCtx} />}
          {route.section === "contratos" && <AdminContratos context={adminCtx} soPaciente={space === "recepcao"} />}
          {route.section === "atendimentos" && <AdminAtendimentos context={adminCtx} space={space} accesses={accesses} />}
        </Suspense>
      ) : (
        <div className="panel">
          <p className="panel-title">Carregando clínica ativa...</p>
          <p className="panel-sub">Sincronizando equipe, agenda, financeiro e inteligência SUS.</p>
        </div>
      )}

      {primeiroAcesso?.mostrar && (
        <PrimeiroAcesso
          status={primeiroAcesso}
          onTrocarClinica={async (id) => {
            await loadAdminState(id);
            const me = await api.auth.me().catch(() => null);
            if (me) setAuth(me);
          }}
          onFechar={fecharPrimeiroAcesso}
        />
      )}
    </AdminShell>
  );
};
