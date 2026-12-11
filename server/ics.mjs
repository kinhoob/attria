/**
 * Gerador RFC 5545 (.ics) para o paciente salvar a consulta direto na agenda do celular/computador.
 */

function escapeIcsText(value) {
  return String(value || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function formatUtcTimestamp(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Data invalida para geracao de ICS: ${dateInput}`);
  }
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    "T" +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z"
  );
}

/**
 * Dobra linhas acima de 75 octetos conforme RFC 5545 secao 3.1.
 */
function foldIcsLine(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const chunks = [];
  let current = "";
  let currentBytes = 0;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    const limit = chunks.length === 0 ? 75 : 74;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join("\r\n ");
}

export function generateAppointmentIcs({
  uid,
  title,
  description = "",
  location = "",
  startsAt,
  endsAt,
  organizerName = "",
  organizerEmail = "",
  url = "",
  status = "CONFIRMED",
}) {
  const safeUid = String(uid || `pulso-${Date.now()}@pulso.clinic`).replace(/\s+/g, "");
  const nowUtc = formatUtcTimestamp(new Date());
  const startUtc = formatUtcTimestamp(startsAt);
  const endUtc = formatUtcTimestamp(endsAt);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Attria//Agenda Clinica//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${safeUid}`,
    `DTSTAMP:${nowUtc}`,
    `DTSTART:${startUtc}`,
    `DTEND:${endUtc}`,
    `SUMMARY:${escapeIcsText(title || "Consulta Medica")}`,
  ];

  if (description) {
    lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  }
  if (location) {
    lines.push(`LOCATION:${escapeIcsText(location)}`);
  }
  if (url) {
    lines.push(`URL:${String(url).trim()}`);
  }
  if (organizerEmail) {
    const cn = organizerName ? `;CN=${escapeIcsText(organizerName)}` : "";
    lines.push(`ORGANIZER${cn}:mailto:${String(organizerEmail).trim()}`);
  }

  lines.push(
    `STATUS:${status}`,
    "BEGIN:VALARM",
    "TRIGGER:-P1D",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcsText("Lembrete: sua consulta e amanha - " + (title || "Consulta"))}`,
    "END:VALARM",
    "BEGIN:VALARM",
    "TRIGGER:-PT2H",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcsText("Sua consulta comeca em 2 horas - " + (title || "Consulta"))}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  );

  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}