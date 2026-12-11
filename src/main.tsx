import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/manrope";
import "@fontsource-variable/fraunces";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-mono/700.css";
import "./styles/tokens.css";
import "./styles/admin.css";
import "./styles/clinical.css";
import "./styles/crm-radar-tv.css";
import "./styles/modules-polish.css";
import "./styles/pulso-ui.css";
import "./styles/equipes.css";
import "./styles/configuracoes.css";
import "./styles/atendimento.css";
import "./styles/clinic-stat.css";
import "./styles/clinica-ui.css";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}