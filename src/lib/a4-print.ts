/** Impressão em folha A4 numa janela própria (relatório executivo e contrato). */

export function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Abre o documento numa janela nova e chama a impressão (onde dá para salvar em PDF).
 * O script de impressão roda daqui: a política de segurança da Attria não deixa script embutido na janela.
 */
export function openHtmlPrintWindow(html: string): boolean {
  const win = window.open("", "_blank", "width=960,height=1080");
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (!(window as unknown as { __pulsoNoPrint?: boolean }).__pulsoNoPrint) {
    window.setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        /* janela fechada antes da impressão */
      }
    }, 350);
  }
  return true;
}
