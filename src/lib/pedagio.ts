/**
 * Pedágio da Attria: o que aparece na tela "Pedágio".
 * Troque pelos seus dados. Enquanto tiver "SEU_" no valor, a tela avisa que falta configurar.
 */
export const PEDAGIO = {
  /** Seu usuário no X, sem o @. */
  xUsuario: "mongarde_",
  /** Seu site. */
  site: "https://deidegraca.com.br",
  /** Página do cafezinho (Pix, apoio). Se ficar vazio, usa o site. */
  cafezinho: "",
};

export const pedagioConfigurado = () => !PEDAGIO.xUsuario.startsWith("SEU_") && !PEDAGIO.site.includes("SEU_");
