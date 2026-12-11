import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..");
export const DEFAULT_DATA_DIR = path.join(PROJECT_ROOT, "data");
export const DEFAULT_SUS_DB_PATH = path.join(DEFAULT_DATA_DIR, "sus.sqlite");
export const DEFAULT_DATASUS_DIR = path.join(DEFAULT_DATA_DIR, "datasus");

export const DATASUS_FTP_HOST = "arpoador.datasus.gov.br";
export const DATASUS_FTP_PORT = 21;
export const DATASUS_FTP_DIR = "/siasus/sia";
export const SEVEN_ZIP_SIGNATURE = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
export const BDSIA_FILENAME_RE = /^BDSIA(\d{6})([a-z0-9]*)\.exe$/i;

export const UF_BY_IBGE = {
  "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO",
  "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA",
  "31": "MG", "32": "ES", "33": "RJ", "35": "SP",
  "41": "PR", "42": "SC", "43": "RS",
  "50": "MS", "51": "MT", "52": "GO", "53": "DF",
};

export const GRUPOS_SIGTAP = {
  "01": "Ações de promoção e prevenção em saúde",
  "02": "Procedimentos com finalidade diagnóstica",
  "03": "Procedimentos clínicos",
  "04": "Procedimentos cirúrgicos",
  "05": "Transplantes de órgãos, tecidos e células",
  "06": "Medicamentos",
  "07": "Órteses, próteses e materiais especiais (OPM)",
  "08": "Ações complementares da atenção à saúde",
  "09": "Ofertas de Cuidados Integrados (OCI)",
};

export const COMPLEXIDADE_LABELS = {
  "0": "Não se aplica",
  "1": "Atenção Básica",
  "2": "Média Complexidade",
  "3": "Alta Complexidade",
};

export const FINANCIAMENTO_LABELS = {
  "01": "Atenção Básica (PAB)",
  "02": "Assistência Farmacêutica",
  "04": "FAEC (Fundo de Ações Estratégicas)",
  "05": "Incentivo MAC",
  "06": "Média e Alta Complexidade (MAC)",
  "07": "Vigilância em Saúde",
  "08": "Emendas / Outros",
};

export const INSTRUMENTOS_LABELS = {
  "01": "BPA Consolidado",
  "02": "BPA Individualizado",
  "03": "AIH Principal",
  "04": "AIH Especial",
  "05": "AIH Secundário",
  "06": "APAC Principal",
  "07": "APAC Secundário",
  "08": "RAAS Domiciliar",
  "09": "RAAS Psicossocial",
  "10": "e-SUS / Atenção Básica",
};

export const DOC_LABELS = {
  "0": "BPA Consolidado",
  "1": "BPA Individualizado",
  "2": "BPA Individualizado / APAC",
  "3": "APAC (Principal / Secundário)",
  "A": "RAAS Psicossocial",
  "B": "BPA (Consolidado / Individualizado)",
  "D": "BPA / APAC Secundário",
  "F": "BPA / RAAS / e-SUS",
};

export const SEXO_LABELS = {
  A: "Ambos",
  M: "Masculino",
  F: "Feminino",
};

export function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function formatSigtapCode(code) {
  const digits = String(code || "").replace(/\D/g, "");
  if (digits.length === 10) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return digits;
}

export function formatCompetenciaLabel(cmp) {
  const s = String(cmp || "").replace(/\D/g, "");
  if (s.length !== 6) return s;
  return `${s.slice(4, 6)}/${s.slice(0, 4)}`;
}

export function parseInstrumentos(raw) {
  const s = String(raw || "").replace(/\D/g, "");
  const out = [];
  for (let i = 0; i + 2 <= s.length; i += 2) {
    const code = s.slice(i, i + 2);
    out.push({
      code,
      label: INSTRUMENTOS_LABELS[code] || `Instrumento ${code}`,
    });
  }
  return out;
}

function parseMoneyToCents(raw) {
  const n = Number.parseFloat(String(raw || "0").replace(",", "."));
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function parseIntSafe(raw, fallback = 0) {
  const n = Number.parseInt(String(raw || "").trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

function parsePackageMeta(filename) {
  const m = String(filename || "").match(BDSIA_FILENAME_RE);
  if (!m) return null;
  return {
    filename,
    competencia: m[1],
    revision: (m[2] || "").toLowerCase(),
  };
}

function comparePackageNamesDesc(a, b) {
  const ma = parsePackageMeta(a);
  const mb = parsePackageMeta(b);
  if (ma && mb) {
    if (ma.competencia !== mb.competencia) {
      return mb.competencia.localeCompare(ma.competencia);
    }
    return mb.revision.localeCompare(ma.revision);
  }
  return b.localeCompare(a);
}

function mapCidSex(raw) {
  const v = String(raw || "").trim();
  if (v === "1") return "M";
  if (v === "3") return "F";
  return "A";
}

function cleanCidDescription(code, rawDesc) {
  const desc = String(rawDesc || "").trim();
  const escaped = code.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const prefixRe = new RegExp(`^${escaped}\\s+`, "i");
  return desc.replace(prefixRe, "").trim() || desc;
}

/* ============================================================================
 * 1. SCHEMA DEDICADO data/sus.sqlite
 * ========================================================================== */

const susDbCache = new Map();

export function resolveSusDbPath(customPath) {
  return customPath || process.env.PULSO_SUS_DB_PATH || DEFAULT_SUS_DB_PATH;
}

export function resolveDatasusDir(customDir) {
  return customDir || process.env.PULSO_DATASUS_DIR || DEFAULT_DATASUS_DIR;
}

export function openSusDatabase(susDbPath = resolveSusDbPath()) {
  const resolved = path.resolve(susDbPath);
  if (susDbCache.has(resolved)) {
    return susDbCache.get(resolved);
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA temp_store = MEMORY;");
  ensureSusSchema(db);
  susDbCache.set(resolved, db);
  return db;
}

export function closeSusDatabase(susDbPath = resolveSusDbPath()) {
  const resolved = path.resolve(susDbPath);
  const db = susDbCache.get(resolved);
  if (db) {
    try {
      db.close();
    } catch {
      // ignora
    }
    susDbCache.delete(resolved);
  }
}

export function ensureSusSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sus_packages (
      id TEXT PRIMARY KEY,
      filename TEXT UNIQUE NOT NULL,
      competencia TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      file_size INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'local',
      competencias_json TEXT NOT NULL DEFAULT '[]',
      stats_json TEXT NOT NULL DEFAULT '{}',
      notes_preview TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sus_procedimentos (
      competencia TEXT NOT NULL,
      codigo TEXT NOT NULL,
      codigo9 TEXT NOT NULL,
      dv TEXT NOT NULL DEFAULT '',
      grupo TEXT NOT NULL DEFAULT '',
      descricao TEXT NOT NULL,
      descricao_norm TEXT NOT NULL,
      rubrica TEXT NOT NULL DEFAULT '',
      complexidade TEXT NOT NULL DEFAULT '',
      financiamento TEXT NOT NULL DEFAULT '',
      sexo TEXT NOT NULL DEFAULT 'A',
      idade_min INTEGER NOT NULL DEFAULT 999,
      idade_max INTEGER NOT NULL DEFAULT 999,
      qtd_max INTEGER NOT NULL DEFAULT 9999,
      eletiva TEXT NOT NULL DEFAULT 'N',
      valor_amb_cents INTEGER NOT NULL DEFAULT 0,
      valor_hosp_cents INTEGER NOT NULL DEFAULT 0,
      valor_prof_cents INTEGER NOT NULL DEFAULT 0,
      valor_total_cents INTEGER NOT NULL DEFAULT 0,
      instrumentos TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (competencia, codigo)
    );
    CREATE INDEX IF NOT EXISTS idx_sus_proc_codigo_cmp ON sus_procedimentos(codigo, competencia);
    CREATE INDEX IF NOT EXISTS idx_sus_proc_cmp_codigo9 ON sus_procedimentos(competencia, codigo9);
    CREATE INDEX IF NOT EXISTS idx_sus_proc_cmp_norm ON sus_procedimentos(competencia, descricao_norm);
    CREATE INDEX IF NOT EXISTS idx_sus_proc_cmp_val ON sus_procedimentos(competencia, valor_amb_cents DESC);

    CREATE TABLE IF NOT EXISTS sus_pa_regras (
      competencia TEXT NOT NULL,
      codigo TEXT NOT NULL,
      codigo9 TEXT NOT NULL,
      descricao TEXT NOT NULL DEFAULT '',
      valor_total_cents INTEGER NOT NULL DEFAULT 0,
      pab TEXT NOT NULL DEFAULT '',
      faec TEXT NOT NULL DEFAULT '',
      doc TEXT NOT NULL DEFAULT '',
      laudo TEXT NOT NULL DEFAULT '00',
      princ TEXT NOT NULL DEFAULT 'N',
      secun TEXT NOT NULL DEFAULT 'N',
      ide_bpa TEXT NOT NULL DEFAULT 'N',
      cpf_pcn TEXT NOT NULL DEFAULT 'N',
      cns_pcn TEXT NOT NULL DEFAULT 'N',
      cnrac TEXT NOT NULL DEFAULT 'N',
      eletiva TEXT NOT NULL DEFAULT 'N',
      apac_ont TEXT NOT NULL DEFAULT 'N',
      exig_cbo TEXT NOT NULL DEFAULT 'N',
      exig_aut TEXT NOT NULL DEFAULT 'N',
      exig_cas TEXT NOT NULL DEFAULT 'N',
      sec_obri TEXT NOT NULL DEFAULT 'N',
      six_meses TEXT NOT NULL DEFAULT 'N',
      perman INTEGER NOT NULL DEFAULT 9999,
      idade_min INTEGER NOT NULL DEFAULT 999,
      idade_max INTEGER NOT NULL DEFAULT 999,
      sexo TEXT NOT NULL DEFAULT 'A',
      qtd_max INTEGER NOT NULL DEFAULT 9999,
      PRIMARY KEY (competencia, codigo)
    );
    CREATE INDEX IF NOT EXISTS idx_sus_pa_cmp_codigo9 ON sus_pa_regras(competencia, codigo9);

    CREATE TABLE IF NOT EXISTS sus_cids (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT NOT NULL,
      descricao TEXT NOT NULL,
      descricao_norm TEXT NOT NULL,
      categoria TEXT NOT NULL DEFAULT '',
      subcategoria TEXT NOT NULL DEFAULT '',
      restr_sexo TEXT NOT NULL DEFAULT 'A',
      restr_sexo_raw TEXT NOT NULL DEFAULT '5',
      estadio TEXT NOT NULL DEFAULT 'N',
      cmp_ini TEXT NOT NULL DEFAULT '',
      cmp_fim TEXT NOT NULL DEFAULT '999999',
      is_current INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_sus_cids_codigo_cur ON sus_cids(codigo, is_current);
    CREATE INDEX IF NOT EXISTS idx_sus_cids_norm_cur ON sus_cids(is_current, descricao_norm);

    CREATE TABLE IF NOT EXISTS sus_cbos (
      codigo TEXT PRIMARY KEY,
      descricao TEXT NOT NULL,
      descricao_norm TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sus_cbos_norm ON sus_cbos(descricao_norm);

    CREATE TABLE IF NOT EXISTS sus_rubricas (
      codigo TEXT PRIMARY KEY,
      descricao TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sus_pacbo (
      competencia TEXT NOT NULL,
      codigo9 TEXT NOT NULL,
      cbo TEXT NOT NULL,
      PRIMARY KEY (competencia, codigo9, cbo)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_sus_pacbo_cbo ON sus_pacbo(competencia, cbo);

    CREATE TABLE IF NOT EXISTS sus_pacid (
      competencia TEXT NOT NULL,
      codigo9 TEXT NOT NULL,
      cid TEXT NOT NULL,
      principal TEXT NOT NULL DEFAULT 'N',
      PRIMARY KEY (competencia, codigo9, cid)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_sus_pacid_cid ON sus_pacid(competencia, cid);

    CREATE TABLE IF NOT EXISTS sus_papa (
      competencia TEXT NOT NULL,
      tratamento TEXT NOT NULL,
      princ9 TEXT NOT NULL,
      secun9 TEXT NOT NULL,
      qtd_max INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (competencia, tratamento, princ9, secun9)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_sus_papa_secun ON sus_papa(competencia, secun9);

    -- S_PASRV: pares serviço/classificação aceitos por procedimento (BPA-I prd_srv/prd_clf).
    CREATE TABLE IF NOT EXISTS sus_pasrv (
      competencia TEXT NOT NULL,
      codigo9 TEXT NOT NULL,
      servico TEXT NOT NULL,
      classificacao TEXT NOT NULL,
      PRIMARY KEY (competencia, codigo9, servico, classificacao)
    ) WITHOUT ROWID;

    -- Nomes de serviço (3 dígitos, S_CDN tabela 05) e classificação (6 dígitos, tabela 06).
    CREATE TABLE IF NOT EXISTS sus_servicos (
      codigo TEXT PRIMARY KEY,
      descricao TEXT NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS sus_municipios (
      codigo_ibge TEXT PRIMARY KEY,
      cod_uf TEXT NOT NULL,
      uf TEXT NOT NULL,
      cod_munic TEXT NOT NULL,
      nome TEXT NOT NULL,
      nome_norm TEXT NOT NULL,
      condicao TEXT NOT NULL DEFAULT '',
      teto_pab_cents INTEGER NOT NULL DEFAULT 0,
      calc_pab_cents INTEGER NOT NULL DEFAULT 0,
      dt_habil TEXT NOT NULL DEFAULT '',
      cib_sas TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sus_mun_uf_norm ON sus_municipios(uf, nome_norm);
    CREATE INDEX IF NOT EXISTS idx_sus_mun_teto ON sus_municipios(teto_pab_cents DESC);
  `);
}

/* ============================================================================
 * 2. CLIENTE FTP NATIVO (RFC 959 PASV) + FALLBACK LOCAL
 * ========================================================================== */

function parsePasvEndpoint(line) {
  const m = String(line || "").match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
  if (!m) return null;
  return {
    host: `${m[1]}.${m[2]}.${m[3]}.${m[4]}`,
    port: Number(m[5]) * 256 + Number(m[6]),
  };
}

function createFtpClient({ host = DATASUS_FTP_HOST, port = DATASUS_FTP_PORT, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const control = net.createConnection({ host, port });
    control.setTimeout(timeoutMs);

    let buffer = "";
    let pending = null;
    let greetingResolved = false;

    const failAll = (err) => {
      if (pending) {
        const p = pending;
        pending = null;
        p.reject(err);
      }
      if (!greetingResolved) {
        greetingResolved = true;
        reject(err);
      }
    };

    const readResponse = () =>
      new Promise((res, rej) => {
        pending = { resolve: res, reject: rej, lines: [] };
      });

    control.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop() || "";
      for (const line of parts) {
        if (!line) continue;
        if (pending) {
          pending.lines.push(line);
          if (/^\d{3} /.test(line)) {
            const p = pending;
            pending = null;
            p.resolve({
              code: Number.parseInt(line.slice(0, 3), 10),
              line,
              lines: p.lines,
            });
          }
        }
      }
    });

    control.on("timeout", () => {
      control.destroy();
      failAll(new Error("Tempo limite excedido ao conectar no FTP DATASUS."));
    });
    control.on("error", (err) => {
      failAll(err);
    });
    control.on("close", () => {
      if (pending) {
        failAll(new Error("Conexão FTP encerrada inesperadamente."));
      }
    });

    const command = async (cmd) => {
      const p = readResponse();
      control.write(`${cmd}\r\n`);
      return p;
    };

    const close = () => {
      try {
        control.write("QUIT\r\n");
      } catch {
        // ignora
      }
      setTimeout(() => {
        try {
          control.destroy();
        } catch {
          // ignora
        }
      }, 200);
    };

    readResponse()
      .then((banner) => {
        if (banner.code !== 220) {
          throw new Error(`FTP respondeu código inesperado: ${banner.line}`);
        }
        greetingResolved = true;
        resolve({ control, command, readResponse, close });
      })
      .catch(failAll);
  });
}

export async function listRemotePackages({
  host = DATASUS_FTP_HOST,
  port = DATASUS_FTP_PORT,
  dir = DATASUS_FTP_DIR,
  timeoutMs = 8000,
} = {}) {
  const client = await createFtpClient({ host, port, timeoutMs });
  try {
    const rUser = await client.command("USER anonymous");
    if (rUser.code === 331) {
      const rPass = await client.command("PASS pulso@local");
      if (rPass.code !== 230) throw new Error(`Falha login FTP: ${rPass.line}`);
    } else if (rUser.code !== 230) {
      throw new Error(`Falha usuário FTP: ${rUser.line}`);
    }

    const rCwd = await client.command(`CWD ${dir}`);
    if (rCwd.code !== 250) throw new Error(`Falha CWD FTP: ${rCwd.line}`);

    const rPasv = await client.command("PASV");
    if (rPasv.code !== 227) throw new Error(`Falha PASV FTP: ${rPasv.line}`);
    const endpoint = parsePasvEndpoint(rPasv.line);
    if (!endpoint) throw new Error("Endereço PASV inválido do FTP.");

    const dataPromise = new Promise((resolve, reject) => {
      const dataSock = net.createConnection({ host: endpoint.host, port: endpoint.port });
      dataSock.setTimeout(timeoutMs);
      let raw = "";
      dataSock.on("data", (d) => {
        raw += d.toString("latin1");
      });
      dataSock.on("end", () => resolve(raw));
      dataSock.on("timeout", () => {
        dataSock.destroy();
        reject(new Error("Timeout na listagem FTP DATASUS."));
      });
      dataSock.on("error", reject);
    });

    const rNlst = await client.command("NLST");
    if (rNlst.code !== 150 && rNlst.code !== 125) {
      throw new Error(`Falha NLST FTP: ${rNlst.line}`);
    }
    const listing = await dataPromise;
    await client.readResponse().catch(() => null);

    const files = listing
      .split(/\r?\n/)
      .map((l) => l.trim().split("/").pop())
      .filter((name) => BDSIA_FILENAME_RE.test(name))
      .sort(comparePackageNamesDesc);

    return files.map((filename) => {
      const meta = parsePackageMeta(filename);
      return {
        filename,
        competencia: meta.competencia,
        competenciaLabel: formatCompetenciaLabel(meta.competencia),
        revision: meta.revision,
        url: `ftp://${host}${dir}/${filename}`,
      };
    });
  } finally {
    client.close();
  }
}

export async function downloadRemotePackage(
  filename,
  destDir = resolveDatasusDir(),
  { host = DATASUS_FTP_HOST, port = DATASUS_FTP_PORT, dir = DATASUS_FTP_DIR, timeoutMs = 90000 } = {},
) {
  if (!BDSIA_FILENAME_RE.test(String(filename || ""))) {
    throw new Error("Nome de pacote BDSIA inválido.");
  }
  fs.mkdirSync(destDir, { recursive: true });
  const safeName = path.basename(filename);
  const finalPath = path.join(destDir, safeName);
  const tmpPath = path.join(destDir, `${safeName}.part-${Date.now()}`);

  const client = await createFtpClient({ host, port, timeoutMs });
  try {
    const rUser = await client.command("USER anonymous");
    if (rUser.code === 331) {
      const rPass = await client.command("PASS pulso@local");
      if (rPass.code !== 230) throw new Error(`Falha login FTP: ${rPass.line}`);
    }
    const rCwd = await client.command(`CWD ${dir}`);
    if (rCwd.code !== 250) throw new Error(`Falha CWD FTP: ${rCwd.line}`);
    const rType = await client.command("TYPE I");
    if (rType.code !== 200) throw new Error(`Falha TYPE I FTP: ${rType.line}`);

    const rPasv = await client.command("PASV");
    if (rPasv.code !== 227) throw new Error(`Falha PASV FTP: ${rPasv.line}`);
    const endpoint = parsePasvEndpoint(rPasv.line);
    if (!endpoint) throw new Error("Endereço PASV inválido.");

    const ws = fs.createWriteStream(tmpPath);
    let totalBytes = 0;

    const downloadPromise = new Promise((resolve, reject) => {
      const dataSock = net.createConnection({ host: endpoint.host, port: endpoint.port });
      dataSock.setTimeout(timeoutMs);
      dataSock.on("data", (chunk) => {
        totalBytes += chunk.length;
        ws.write(chunk);
      });
      dataSock.on("end", () => {
        ws.end(() => resolve(totalBytes));
      });
      dataSock.on("timeout", () => {
        dataSock.destroy();
        ws.destroy();
        reject(new Error("Timeout durante download do pacote BDSIA."));
      });
      dataSock.on("error", (err) => {
        ws.destroy();
        reject(err);
      });
    });

    const rRetr = await client.command(`RETR ${safeName}`);
    if (rRetr.code !== 150 && rRetr.code !== 125) {
      ws.destroy();
      throw new Error(`Pacote não encontrado no FTP (${rRetr.line}).`);
    }

    await downloadPromise;
    await client.readResponse().catch(() => null);

    if (totalBytes < 1024 * 50) {
      throw new Error("Pacote baixado está incompleto ou corrompido.");
    }
    fs.renameSync(tmpPath, finalPath);
    return { path: finalPath, filename: safeName, size: totalBytes };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignora
    }
    throw err;
  } finally {
    client.close();
  }
}

export function listLocalPackages(packagesDir = resolveDatasusDir()) {
  if (!fs.existsSync(packagesDir)) return [];
  const names = fs
    .readdirSync(packagesDir)
    .filter((f) => BDSIA_FILENAME_RE.test(f))
    .sort(comparePackageNamesDesc);

  return names.map((filename) => {
    const fullPath = path.join(packagesDir, filename);
    const stat = fs.statSync(fullPath);
    const meta = parsePackageMeta(filename);
    return {
      filename,
      path: fullPath,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      competencia: meta.competencia,
      competenciaLabel: formatCompetenciaLabel(meta.competencia),
      revision: meta.revision,
    };
  });
}

/* ============================================================================
 * 3. EXTRATOR 7Z SEGURO (SEM EXECUTAR O .EXE) + PARSER DBF NATIVO
 * ========================================================================== */

export function extractBdsiaPackage(exePath) {
  if (!fs.existsSync(exePath)) {
    throw new Error(`Pacote BDSIA não encontrado em ${exePath}`);
  }
  const buf = fs.readFileSync(exePath);
  const sigOffset = buf.indexOf(SEVEN_ZIP_SIGNATURE);
  if (sigOffset < 0) {
    throw new Error("Assinatura 7z (37 7a bc af 27 1c) não encontrada no arquivo BDSIA.");
  }

  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pulso-bdsia-"));
  const archivePath = path.join(tmpRoot, "payload.7z");
  const extractDir = path.join(tmpRoot, "files");
  fs.mkdirSync(extractDir, { recursive: true });

  // Fatia somente o payload 7z embutido; NUNCA executa o binario .exe
  fs.writeFileSync(archivePath, buf.subarray(sigOffset));

  const tarBin = process.platform === "win32" ? "tar.exe" : "tar";
  try {
    execFileSync(tarBin, ["-xf", archivePath, "-C", extractDir], {
      stdio: "pipe",
      timeout: 60000,
    });
  } catch (err) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    throw new Error(`Falha ao extrair payload 7z com ${tarBin}: ${err.message}`);
  }

  const files = fs.readdirSync(extractDir).sort();
  return {
    extractDir,
    files,
    sigOffset,
    fileSize: buf.length,
    sha256,
    cleanup() {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignora
      }
    },
  };
}

export function parseDbfHeader(buf) {
  if (!buf || buf.length < 32) {
    throw new Error("Arquivo DBF inválido ou truncado.");
  }
  const version = buf[0];
  const numRecords = buf.readUInt32LE(4);
  const headerLen = buf.readUInt16LE(8);
  const recordLen = buf.readUInt16LE(10);

  const fields = [];
  let pos = 32;
  let offset = 1; // byte 0 do registro e flag de delecao (0x20 ativo, 0x2a deletado)
  while (pos + 32 <= headerLen && buf[pos] !== 0x0d) {
    const name = buf.subarray(pos, pos + 11).toString("ascii").replace(/\0.*$/, "").trim();
    const type = String.fromCharCode(buf[pos + 11]);
    const length = buf[pos + 16];
    const decimal = buf[pos + 17];
    fields.push({ name, type, length, decimal, offset });
    offset += length;
    pos += 32;
  }

  const fieldMap = new Map(fields.map((f) => [f.name, f]));
  return { version, numRecords, headerLen, recordLen, fields, fieldMap };
}

export function readDbfRecords(filePath, onRecord) {
  const buf = fs.readFileSync(filePath);
  const header = parseDbfHeader(buf);
  const { numRecords, headerLen, recordLen, fields } = header;
  let count = 0;

  for (let i = 0; i < numRecords; i++) {
    const base = headerLen + i * recordLen;
    if (base + recordLen > buf.length) break;
    if (buf[base] === 0x2a) continue; // registro marcado como deletado
    const row = {};
    for (let j = 0; j < fields.length; j++) {
      const f = fields[j];
      row[f.name] = buf.subarray(base + f.offset, base + f.offset + f.length).toString("latin1").trim();
    }
    count++;
    onRecord(row, count);
  }
  return { count, header };
}

function iterateDbfPicked(filePath, fieldNames, onValues) {
  const buf = fs.readFileSync(filePath);
  const header = parseDbfHeader(buf);
  const picked = fieldNames.map((name) => {
    const f = header.fieldMap.get(name);
    if (!f) throw new Error(`Campo ${name} não encontrado em ${path.basename(filePath)}`);
    return f;
  });
  const { numRecords, headerLen, recordLen } = header;
  const vals = new Array(picked.length);
  let count = 0;

  for (let i = 0; i < numRecords; i++) {
    const base = headerLen + i * recordLen;
    if (base + recordLen > buf.length) break;
    if (buf[base] === 0x2a) continue;
    for (let j = 0; j < picked.length; j++) {
      const f = picked[j];
      vals[j] = buf.subarray(base + f.offset, base + f.offset + f.length).toString("latin1").trim();
    }
    count++;
    onValues(vals);
  }
  return count;
}

function findFileInsensitive(dir, filename) {
  const wanted = filename.toLowerCase();
  const match = fs.readdirSync(dir).find((f) => f.toLowerCase() === wanted);
  return match ? path.join(dir, match) : null;
}

/* ============================================================================
 * 4. INDEXADOR COMPLETO DE PACOTE BDSIA EM data/sus.sqlite
 * ========================================================================== */

let syncInFlight = null;

export function importBdsiaPackage(
  exePath,
  { susDbPath = resolveSusDbPath(), source = "local" } = {},
) {
  const startedAt = Date.now();
  const filename = path.basename(exePath);
  const meta = parsePackageMeta(filename);
  if (!meta) {
    throw new Error(`Nome de pacote inválido: ${filename}`);
  }

  const extracted = extractBdsiaPackage(exePath);
  const db = openSusDatabase(susDbPath);

  try {
    const dir = extracted.extractDir;
    const fProced = findFileInsensitive(dir, "S_PROCED.DBF");
    const fPa = findFileInsensitive(dir, "S_PA.DBF");
    const fCid = findFileInsensitive(dir, "S_CID.DBF");
    const fPacbo = findFileInsensitive(dir, "S_PACBO.DBF");
    const fPacid = findFileInsensitive(dir, "S_PACID.DBF");
    const fPapa = findFileInsensitive(dir, "S_PAPA.DBF");
    const fCadmun = findFileInsensitive(dir, "CADMUN.DBF");
    const fCdn = findFileInsensitive(dir, "S_CDN.DBF");
    const fRub = findFileInsensitive(dir, "S_RUB.DBF");
    const fNotas = findFileInsensitive(dir, "BDNOTAS.TXT");

    if (!fProced || !fPa) {
      throw new Error("Pacote BDSIA não contém S_PROCED.DBF ou S_PA.DBF.");
    }

    const notesPreview = fNotas
      ? fs.readFileSync(fNotas, "latin1").slice(0, 1400).trim()
      : "";

    const competenciasSet = new Set();
    const paTotalByKey = new Map();
    const paRows = [];
    readDbfRecords(fPa, (r) => {
      if (!r.PA_CMP || !r.PA_ID) return;
      competenciasSet.add(r.PA_CMP);
      const codigo = `${r.PA_ID}${r.PA_DV || ""}`;
      const totalCents = parseMoneyToCents(r.PA_TOTAL);
      paTotalByKey.set(`${r.PA_CMP}:${codigo}`, totalCents);
      paRows.push(r);
    });

    const procedRows = [];
    readDbfRecords(fProced, (r) => {
      if (!r.PA_CMP || !r.PA_ID) return;
      competenciasSet.add(r.PA_CMP);
      procedRows.push(r);
    });

    const competencias = [...competenciasSet].sort();
    const cmpPlaceholders = competencias.map(() => "?").join(",");

    const stats = {
      competenciasCount: competencias.length,
      procedimentos: 0,
      paRegras: 0,
      cids: 0,
      cidsUnicosVigentes: 0,
      cbos: 0,
      rubricas: 0,
      pacbo: 0,
      pacid: 0,
      papa: 0,
      municipios: 0,
    };

    db.exec("PRAGMA synchronous = OFF;");
    db.exec("BEGIN;");
    try {
      if (competencias.length > 0) {
        db.prepare(`DELETE FROM sus_procedimentos WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
        db.prepare(`DELETE FROM sus_pa_regras WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
        db.prepare(`DELETE FROM sus_pacbo WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
        db.prepare(`DELETE FROM sus_pacid WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
        db.prepare(`DELETE FROM sus_papa WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
        db.prepare(`DELETE FROM sus_pasrv WHERE competencia IN (${cmpPlaceholders})`).run(...competencias);
      }

      // 1. S_PROCED.DBF
      const insProc = db.prepare(`
        INSERT OR REPLACE INTO sus_procedimentos (
          competencia, codigo, codigo9, dv, grupo, descricao, descricao_norm,
          rubrica, complexidade, financiamento, sexo, idade_min, idade_max,
          qtd_max, eletiva, valor_amb_cents, valor_hosp_cents, valor_prof_cents,
          valor_total_cents, instrumentos
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of procedRows) {
        const codigo = `${r.PA_ID}${r.PA_DV || ""}`;
        const valorAmb = parseMoneyToCents(r.PA_SA);
        const valorHosp = parseMoneyToCents(r.PA_SH);
        const valorProf = parseMoneyToCents(r.PA_SP);
        const paTotal = paTotalByKey.get(`${r.PA_CMP}:${codigo}`) || 0;
        const valorTotal = Math.max(paTotal, valorAmb + valorHosp + valorProf);
        insProc.run(
          r.PA_CMP,
          codigo,
          r.PA_ID,
          r.PA_DV || "",
          r.PA_ID.slice(0, 2),
          r.PA_DC,
          normalizeText(r.PA_DC),
          r.PA_RUB || "",
          r.PA_CPX || "",
          r.PA_CTF || "",
          r.PA_SEXO || "A",
          parseIntSafe(r.PA_IDADEMN, 999),
          parseIntSafe(r.PA_IDADEMX, 999),
          parseIntSafe(r.PA_QTDMAX, 9999),
          r.PA_ELETIVA || "N",
          valorAmb,
          valorHosp,
          valorProf,
          valorTotal,
          r.PA_TPREG || "",
        );
        stats.procedimentos++;
      }

      // 2. S_PA.DBF
      const insPa = db.prepare(`
        INSERT OR REPLACE INTO sus_pa_regras (
          competencia, codigo, codigo9, descricao, valor_total_cents, pab, faec,
          doc, laudo, princ, secun, ide_bpa, cpf_pcn, cns_pcn, cnrac, eletiva,
          apac_ont, exig_cbo, exig_aut, exig_cas, sec_obri, six_meses, perman,
          idade_min, idade_max, sexo, qtd_max
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of paRows) {
        const codigo = `${r.PA_ID}${r.PA_DV || ""}`;
        insPa.run(
          r.PA_CMP,
          codigo,
          r.PA_ID,
          r.PA_DC || "",
          parseMoneyToCents(r.PA_TOTAL),
          r.PA_PAB || "",
          r.PA_FAEC || "",
          r.PA_DOC || "",
          r.PA_LAUDO || "00",
          r.PA_PRINC || "N",
          r.PA_SECUN || "N",
          r.PA_IDEBPA || "N",
          r.PA_CPFPCN || "N",
          r.PA_CNSPCN || "N",
          r.PA_CNRAC || "N",
          r.PA_ELETIVA || "N",
          r.PA_APACONT || "N",
          r.PA_EXIGCBO || "N",
          r.PA_EXIGAUT || "N",
          r.PA_EXIGCAS || "N",
          r.PA_SECOBRI || "N",
          r.PA_6MESES || "N",
          parseIntSafe(r.PA_PERMAN, 9999),
          parseIntSafe(r.PA_IDADEMN, 999),
          parseIntSafe(r.PA_IDADEMX, 999),
          r.PA_SEXO || "A",
          parseIntSafe(r.PA_QTDMAX, 9999),
        );
        stats.paRegras++;
      }

      // 3. S_CID.DBF (preserva todos os 15.615 registros e marca o mais vigente por codigo)
      if (fCid) {
        const cidRaw = [];
        const bestIndexByCode = new Map();
        readDbfRecords(fCid, (r) => {
          if (!r.CD_COD) return;
          const idx = cidRaw.length;
          const code = r.CD_COD.toUpperCase();
          const cmpFim = r.CMP_FIM || "999999";
          const cmpIni = r.CMP_INI || "000000";
          const entry = {
            code,
            desc: cleanCidDescription(code, r.CD_DESCR),
            cat: r.CAT || "",
            subcat: r.SUBCAT || "",
            restrSexo: mapCidSex(r.RESTRSEXO),
            restrSexoRaw: r.RESTRSEXO || "5",
            estadio: r.ESTADIO || "N",
            cmpIni,
            cmpFim,
          };
          cidRaw.push(entry);
          const prevIdx = bestIndexByCode.get(code);
          if (prevIdx === undefined) {
            bestIndexByCode.set(code, idx);
          } else {
            const prev = cidRaw[prevIdx];
            const currScore = `${cmpFim}:${cmpIni}`;
            const prevScore = `${prev.cmpFim}:${prev.cmpIni}`;
            if (currScore >= prevScore) {
              bestIndexByCode.set(code, idx);
            }
          }
        });

        db.exec("DELETE FROM sus_cids;");
        const insCid = db.prepare(`
          INSERT INTO sus_cids (
            codigo, descricao, descricao_norm, categoria, subcategoria,
            restr_sexo, restr_sexo_raw, estadio, cmp_ini, cmp_fim, is_current
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (let i = 0; i < cidRaw.length; i++) {
          const c = cidRaw[i];
          const isCurrent = bestIndexByCode.get(c.code) === i ? 1 : 0;
          insCid.run(
            c.code,
            c.desc,
            normalizeText(c.desc),
            c.cat,
            c.subcat,
            c.restrSexo,
            c.restrSexoRaw,
            c.estadio,
            c.cmpIni,
            c.cmpFim,
            isCurrent,
          );
          stats.cids++;
        }
        stats.cidsUnicosVigentes = bestIndexByCode.size;
      }

      // 4. S_CDN.DBF (CBOs oficiais tabela 50)
      if (fCdn) {
        const insCbo = db.prepare(`
          INSERT OR REPLACE INTO sus_cbos (codigo, descricao, descricao_norm)
          VALUES (?, ?, ?)
        `);
        iterateDbfPicked(fCdn, ["CDN_TB", "CDN_IT", "CDN_DSCR"], (v) => {
          if (v[0] === "50" && v[1]) {
            insCbo.run(v[1], v[2], normalizeText(v[2]));
            stats.cbos++;
          }
        });
      }

      // 5. S_RUB.DBF
      if (fRub) {
        const insRub = db.prepare(`
          INSERT OR REPLACE INTO sus_rubricas (codigo, descricao)
          VALUES (?, ?)
        `);
        readDbfRecords(fRub, (r) => {
          if (r.RUB_ID) {
            insRub.run(r.RUB_ID, r.RUB_DC || "");
            stats.rubricas++;
          }
        });
      }

      // 6. S_PACBO.DBF (~1.17M registros)
      if (fPacbo) {
        const insPacbo = db.prepare(`
          INSERT OR IGNORE INTO sus_pacbo (competencia, codigo9, cbo)
          VALUES (?, ?, ?)
        `);
        stats.pacbo = iterateDbfPicked(
          fPacbo,
          ["PACBO_CMP", "PACBO_PA", "PACBO_CBO"],
          (v) => {
            if (v[0] && v[1] && v[2]) {
              insPacbo.run(v[0], v[1], v[2]);
            }
          },
        );
      }

      // 7. S_PACID.DBF (~489k registros)
      if (fPacid) {
        const insPacid = db.prepare(`
          INSERT OR IGNORE INTO sus_pacid (competencia, codigo9, cid, principal)
          VALUES (?, ?, ?, ?)
        `);
        stats.pacid = iterateDbfPicked(
          fPacid,
          ["PACID_CMP", "PACID_PA", "PACID_CID", "PACID_PRIN"],
          (v) => {
            if (v[0] && v[1] && v[2]) {
              insPacid.run(v[0], v[1], v[2].toUpperCase(), v[3] || "N");
            }
          },
        );
      }

      // 8. S_PAPA.DBF (~26k registros)
      if (fPapa) {
        const insPapa = db.prepare(`
          INSERT OR IGNORE INTO sus_papa (competencia, tratamento, princ9, secun9, qtd_max)
          VALUES (?, ?, ?, ?, ?)
        `);
        stats.papa = iterateDbfPicked(
          fPapa,
          ["PAPA_CMP", "PAPA_TRAT", "PAPA_PRINC", "PAPA_SECUN", "PAPA_QTMAX"],
          (v) => {
            if (v[0] && v[2] && v[3]) {
              insPapa.run(v[0], v[1] || "01", v[2], v[3], parseIntSafe(v[4], 0));
            }
          },
        );
      }

      // 8b. S_PASRV.DBF + nomes (S_CDN 05/06): serviço/classificação por procedimento
      Object.assign(stats, lerServicosSus(db, dir));

      // 9. CADMUN.DBF (5.722 municipios IBGE + Teto PAB)
      if (fCadmun) {
        const insMun = db.prepare(`
          INSERT OR REPLACE INTO sus_municipios (
            codigo_ibge, cod_uf, uf, cod_munic, nome, nome_norm,
            condicao, teto_pab_cents, calc_pab_cents, dt_habil, cib_sas
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        readDbfRecords(fCadmun, (r) => {
          if (!r.CODUF || !r.CODMUNIC) return;
          const ibge = `${r.CODUF}${r.CODMUNIC}`;
          insMun.run(
            ibge,
            r.CODUF,
            UF_BY_IBGE[r.CODUF] || r.CODUF,
            r.CODMUNIC,
            r.NOME || "",
            normalizeText(r.NOME || ""),
            r.CONDIC || "",
            parseMoneyToCents(r.TETOPAB),
            parseMoneyToCents(r.CALCPAB),
            r.DTHABIL || "",
            r.CIB_SAS || "",
          );
          stats.municipios++;
        });
      }

      const importedAt = new Date().toISOString();
      db.prepare(`
        INSERT INTO sus_packages (
          id, filename, competencia, revision, sha256, file_size, source,
          competencias_json, stats_json, notes_preview, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(filename) DO UPDATE SET
          sha256 = excluded.sha256,
          file_size = excluded.file_size,
          source = excluded.source,
          competencias_json = excluded.competencias_json,
          stats_json = excluded.stats_json,
          notes_preview = excluded.notes_preview,
          imported_at = excluded.imported_at
      `).run(
        `pkg_${meta.competencia}${meta.revision}`,
        filename,
        meta.competencia,
        meta.revision,
        extracted.sha256,
        extracted.fileSize,
        source,
        JSON.stringify(competencias),
        JSON.stringify(stats),
        notesPreview,
        importedAt,
      );

      db.exec("COMMIT;");
      return {
        filename,
        competencia: meta.competencia,
        revision: meta.revision,
        source,
        sha256: extracted.sha256,
        fileSize: extracted.fileSize,
        sigOffset: extracted.sigOffset,
        competencias,
        stats,
        durationMs: Date.now() - startedAt,
        importedAt,
      };
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignora
      }
      throw err;
    } finally {
      db.exec("PRAGMA synchronous = NORMAL;");
    }
  } finally {
    extracted.cleanup();
  }
}

export async function syncDatasusPackage({
  filename = null,
  source = "auto",
  force = false,
  susDbPath = resolveSusDbPath(),
  packagesDir = resolveDatasusDir(),
} = {}) {
  if (syncInFlight) {
    return syncInFlight;
  }

  const run = async () => {
    let chosenPath = null;
    let chosenSource = "local";
    let ftpChecked = false;
    let ftpError = null;

    const localPkgs = listLocalPackages(packagesDir);
    const localMap = new Map(localPkgs.map((p) => [p.filename.toLowerCase(), p]));

    if (filename) {
      if (!BDSIA_FILENAME_RE.test(filename)) {
        throw new Error("Nome de pacote BDSIA inválido. Use o padrão BDSIA202611a.exe.");
      }
      const existing = localMap.get(filename.toLowerCase());
      if (existing && source !== "ftp") {
        chosenPath = existing.path;
        chosenSource = "local";
      } else {
        ftpChecked = true;
        const dl = await downloadRemotePackage(filename, packagesDir);
        chosenPath = dl.path;
        chosenSource = "ftp";
      }
    } else if (source === "ftp") {
      ftpChecked = true;
      const remote = await listRemotePackages();
      if (!remote.length) throw new Error("Nenhum pacote BDSIA encontrado no FTP oficial.");
      const latest = remote[0];
      const existing = localMap.get(latest.filename.toLowerCase());
      if (existing && !force) {
        chosenPath = existing.path;
        chosenSource = "local";
      } else {
        const dl = await downloadRemotePackage(latest.filename, packagesDir);
        chosenPath = dl.path;
        chosenSource = "ftp";
      }
    } else if (source === "local") {
      if (!localPkgs.length) {
        throw new Error("Nenhum pacote BDSIA local encontrado em data/datasus/.");
      }
      chosenPath = localPkgs[0].path;
      chosenSource = "local";
    } else {
      try {
        ftpChecked = true;
        const remote = await listRemotePackages({ timeoutMs: 6000 });
        if (remote.length > 0) {
          const latest = remote[0];
          const existing = localMap.get(latest.filename.toLowerCase());
          if (existing) {
            chosenPath = existing.path;
            chosenSource = "local";
          } else {
            const dl = await downloadRemotePackage(latest.filename, packagesDir);
            chosenPath = dl.path;
            chosenSource = "ftp";
          }
        }
      } catch (err) {
        ftpError = err.message;
      }

      if (!chosenPath) {
        if (!localPkgs.length) {
          throw new Error(
            ftpError
              ? `FTP indisponível (${ftpError}) e nenhum pacote local em data/datasus/.`
              : "Nenhum pacote BDSIA disponível.",
          );
        }
        chosenPath = localPkgs[0].path;
        chosenSource = "local";
      }
    }

    const db = openSusDatabase(susDbPath);
    const chosenName = path.basename(chosenPath);
    if (!force) {
      const already = db
        .prepare("SELECT * FROM sus_packages WHERE LOWER(filename) = LOWER(?)")
        .get(chosenName);
      if (already) {
        const procCount =
          db.prepare("SELECT COUNT(*) AS total FROM sus_procedimentos").get()?.total || 0;
        if (procCount > 0) {
          try { completarServicosSus({ susDbPath, packagesDir, log: {} }); } catch { /* segue */ }
          return {
            skipped: true,
            reason: "Pacote já está indexado na base local.",
            filename: already.filename,
            competencia: already.competencia,
            revision: already.revision,
            source: already.source,
            importedAt: already.imported_at,
            competencias: JSON.parse(already.competencias_json || "[]"),
            stats: JSON.parse(already.stats_json || "{}"),
            ftpChecked,
            ftpError,
          };
        }
      }
    }

    const result = importBdsiaPackage(chosenPath, { susDbPath, source: chosenSource });
    return {
      skipped: false,
      ftpChecked,
      ftpError,
      ...result,
    };
  };

  syncInFlight = run().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

/** Lê S_PASRV e os nomes de serviço/classificação de um pacote já extraído. */
function lerServicosSus(db, dir) {
  const stats = { pasrv: 0, servicosNomes: 0 };
  const fPasrv = findFileInsensitive(dir, "S_PASRV.DBF");
  const fCdn = findFileInsensitive(dir, "S_CDN.DBF");
  if (fPasrv) {
    const ins = db.prepare("INSERT OR IGNORE INTO sus_pasrv (competencia, codigo9, servico, classificacao) VALUES (?, ?, ?, ?)");
    iterateDbfPicked(fPasrv, ["PASRV_CMP", "PASRV_PA", "PASRV_SRV", "PASRV_CSF"], (v) => {
      if (/^\d{6}$/.test(v[0]) && /^\d{9}$/.test(v[1]) && /^\d{3}$/.test(v[2]) && /^\d{3}$/.test(v[3])) {
        ins.run(v[0], v[1], v[2], v[3]);
        stats.pasrv++;
      }
    });
  }
  if (fCdn) {
    const ins = db.prepare("INSERT OR REPLACE INTO sus_servicos (codigo, descricao) VALUES (?, ?)");
    iterateDbfPicked(fCdn, ["CDN_TB", "CDN_IT", "CDN_DSCR"], (v) => {
      if ((v[0] === "05" && /^\d{3}$/.test(v[1])) || (v[0] === "06" && /^\d{6}$/.test(v[1]))) {
        ins.run(v[1], String(v[2] || "").trim());
        stats.servicosNomes++;
      }
    });
  }
  return stats;
}

/**
 * Base indexada antes de existir serviço/classificação: lê só S_PASRV e os nomes
 * do pacote local mais novo, sem refazer o resto. Roda uma vez (se a tabela estiver vazia).
 */
export function completarServicosSus({ susDbPath = resolveSusDbPath(), packagesDir = resolveDatasusDir(), log = console } = {}) {
  let db;
  try { db = openSusDatabase(susDbPath); } catch { return null; }
  const tem = db.prepare("SELECT 1 FROM sus_pasrv LIMIT 1").get();
  const procs = db.prepare("SELECT 1 FROM sus_procedimentos LIMIT 1").get();
  if (tem || !procs) return null;
  const pkg = listLocalPackages(packagesDir)[0];
  if (!pkg) return null;
  const extracted = extractBdsiaPackage(pkg.path);
  try {
    let stats;
    db.exec("BEGIN");
    try {
      stats = lerServicosSus(db, extracted.extractDir);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    log.log?.(`[pulso] Base SUS: serviço/classificação indexados (${stats.pasrv} pares, ${stats.servicosNomes} nomes).`);
    return stats;
  } finally {
    extracted.cleanup();
  }
}

/** Pares serviço/classificação aceitos para o procedimento na competência (com nome). */
export function servicosDoProcedimento(db, codigo, competencia) {
  const cod9 = String(codigo || "").replace(/\D/g, "").slice(0, 9);
  if (cod9.length !== 9) return [];
  const cmps = db.prepare("SELECT DISTINCT competencia FROM sus_pasrv ORDER BY competencia DESC").all().map((r) => r.competencia);
  if (!cmps.length) return [];
  const cmp = competencia && cmps.includes(competencia) ? competencia : cmps.find((c) => !competencia || c <= competencia) || cmps[0];
  return db.prepare(`
    SELECT p.servico, p.classificacao, s.descricao AS servico_nome, c.descricao AS classificacao_nome
      FROM sus_pasrv p
      LEFT JOIN sus_servicos s ON s.codigo = p.servico
      LEFT JOIN sus_servicos c ON c.codigo = p.servico || p.classificacao
     WHERE p.competencia = ? AND p.codigo9 = ?
     ORDER BY p.servico, p.classificacao
  `).all(cmp, cod9).map((r) => ({
    servico: r.servico,
    classificacao: r.classificacao,
    servicoNome: r.servico_nome || "",
    classificacaoNome: r.classificacao_nome || "",
  }));
}

/* ============================================================================
 * 5. CONSULTAS, STATUS, DIFF CIRÚRGICO, ANTI-GLOSA E SIMULADOR DE PREFEITURA
 * ========================================================================== */

export function getAvailableCompetencias(db) {
  return db
    .prepare("SELECT DISTINCT competencia FROM sus_procedimentos ORDER BY competencia DESC")
    .all()
    .map((r) => r.competencia);
}

export function getSusStatus(db, packagesDir = resolveDatasusDir()) {
  const competencias = getAvailableCompetencias(db);
  const latest = competencias[0] || null;
  const previous = competencias[1] || null;

  const counts = {
    procedimentosTotal: db.prepare("SELECT COUNT(*) AS c FROM sus_procedimentos").get()?.c || 0,
    procedimentosAtual: latest
      ? db.prepare("SELECT COUNT(*) AS c FROM sus_procedimentos WHERE competencia = ?").get(latest)?.c || 0
      : 0,
    paRegras: db.prepare("SELECT COUNT(*) AS c FROM sus_pa_regras").get()?.c || 0,
    cids: db.prepare("SELECT COUNT(*) AS c FROM sus_cids").get()?.c || 0,
    cidsVigentes: db.prepare("SELECT COUNT(*) AS c FROM sus_cids WHERE is_current = 1").get()?.c || 0,
    cbos: db.prepare("SELECT COUNT(*) AS c FROM sus_cbos").get()?.c || 0,
    pacbo: db.prepare("SELECT COUNT(*) AS c FROM sus_pacbo").get()?.c || 0,
    pacid: db.prepare("SELECT COUNT(*) AS c FROM sus_pacid").get()?.c || 0,
    papa: db.prepare("SELECT COUNT(*) AS c FROM sus_papa").get()?.c || 0,
    municipios: db.prepare("SELECT COUNT(*) AS c FROM sus_municipios").get()?.c || 0,
  };

  const importedPackages = db
    .prepare("SELECT * FROM sus_packages ORDER BY imported_at DESC")
    .all()
    .map((p) => ({
      id: p.id,
      filename: p.filename,
      competencia: p.competencia,
      competenciaLabel: formatCompetenciaLabel(p.competencia),
      revision: p.revision,
      sha256: p.sha256,
      fileSize: p.file_size,
      source: p.source,
      competencias: JSON.parse(p.competencias_json || "[]"),
      stats: JSON.parse(p.stats_json || "{}"),
      importedAt: p.imported_at,
    }));

  const localPackages = listLocalPackages(packagesDir);

  let latestDiffSummary = null;
  if (latest && previous) {
    const diff = computeCompetenciaDiff(db, { from: previous, to: latest, limit: 5 });
    latestDiffSummary = diff.summary;
  }

  return {
    indexed: competencias.length > 0,
    latestCompetencia: latest,
    latestCompetenciaLabel: latest ? formatCompetenciaLabel(latest) : null,
    previousCompetencia: previous,
    previousCompetenciaLabel: previous ? formatCompetenciaLabel(previous) : null,
    competencias: competencias.map((c) => ({
      code: c,
      label: formatCompetenciaLabel(c),
    })),
    counts,
    importedPackages,
    localPackages,
    latestDiffSummary,
    ftpUrl: `ftp://${DATASUS_FTP_HOST}${DATASUS_FTP_DIR}/`,
  };
}

function decorateProcedureRow(row) {
  if (!row) return null;
  const grupo = row.grupo || String(row.codigo || "").slice(0, 2);
  return {
    competencia: row.competencia,
    competenciaLabel: formatCompetenciaLabel(row.competencia),
    codigo: row.codigo,
    codigoFormatado: formatSigtapCode(row.codigo),
    codigo9: row.codigo9,
    grupo,
    grupoLabel: GRUPOS_SIGTAP[grupo] || `Grupo ${grupo}`,
    descricao: row.descricao,
    rubrica: row.rubrica || "",
    complexidade: row.complexidade || "",
    complexidadeLabel: COMPLEXIDADE_LABELS[row.complexidade] || "Não informada",
    financiamento: row.financiamento || "",
    financiamentoLabel: FINANCIAMENTO_LABELS[row.financiamento] || "Não informado",
    sexo: row.sexo || "A",
    sexoLabel: SEXO_LABELS[row.sexo] || "Ambos",
    idadeMin: row.idade_min,
    idadeMax: row.idade_max,
    qtdMax: row.qtd_max,
    eletiva: row.eletiva === "S",
    valorAmbCents: row.valor_amb_cents,
    valorHospCents: row.valor_hosp_cents,
    valorProfCents: row.valor_prof_cents,
    valorTotalCents: row.valor_total_cents,
    instrumentos: parseInstrumentos(row.instrumentos),
  };
}

export function computeCompetenciaDiff(
  db,
  { from = null, to = null, search = "", group = "", limit = 120 } = {},
) {
  const available = getAvailableCompetencias(db);
  if (available.length < 2) {
    return {
      from: from || available[0] || null,
      to: to || available[0] || null,
      availableCompetencias: available.map((c) => ({ code: c, label: formatCompetenciaLabel(c) })),
      summary: {
        totalFrom: 0,
        totalTo: 0,
        novosCount: 0,
        revogadosCount: 0,
        priceUpCount: 0,
        priceDownCount: 0,
        ruleChangesCount: 0,
        maxIncreasePct: 0,
        maxIncreaseCents: 0,
      },
      novos: [],
      revogados: [],
      reajustes: { altas: [], quedas: [] },
      mudancasRegras: [],
    };
  }

  const targetTo = to && available.includes(to) ? to : available[0];
  let targetFrom =
    from && available.includes(from)
      ? from
      : available.find((c) => c < targetTo) || available[1];
  if (targetFrom === targetTo) {
    targetFrom = available.find((c) => c !== targetTo) || available[1];
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 120, 1), 500);
  const searchNorm = normalizeText(search);
  const searchDigits = String(search || "").replace(/\D/g, "");
  const groupFilter = String(group || "").replace(/\D/g, "").slice(0, 2);

  const loadMap = (cmp) => {
    const rows = db
      .prepare(`
        SELECT p.*, r.doc AS pa_doc, r.laudo AS pa_laudo, r.exig_cbo AS pa_exig_cbo,
               r.exig_aut AS pa_exig_aut, r.cpf_pcn AS pa_cpf_pcn, r.cns_pcn AS pa_cns_pcn
        FROM sus_procedimentos p
        LEFT JOIN sus_pa_regras r
          ON r.competencia = p.competencia AND r.codigo = p.codigo
        WHERE p.competencia = ?
      `)
      .all(cmp);
    return new Map(rows.map((r) => [r.codigo, r]));
  };

  const mapFrom = loadMap(targetFrom);
  const mapTo = loadMap(targetTo);

  const matchesFilter = (row) => {
    if (groupFilter && row.grupo !== groupFilter) return false;
    if (!searchNorm && !searchDigits) return true;
    if (searchDigits && row.codigo.includes(searchDigits)) return true;
    if (searchNorm && row.descricao_norm.includes(searchNorm)) return true;
    return false;
  };

  const novos = [];
  const revogados = [];
  const altas = [];
  const quedas = [];
  const mudancasRegras = [];

  for (const [codigo, curr] of mapTo) {
    const prev = mapFrom.get(codigo);
    if (!prev) {
      if (matchesFilter(curr)) {
        novos.push(decorateProcedureRow(curr));
      }
      continue;
    }

    if (!matchesFilter(curr)) continue;

    const oldCents = prev.valor_amb_cents;
    const newCents = curr.valor_amb_cents;
    if (newCents !== oldCents) {
      const diffCents = newCents - oldCents;
      const pctChange = oldCents > 0 ? Math.round((diffCents / oldCents) * 1000) / 10 : null;
      const item = {
        ...decorateProcedureRow(curr),
        oldCents,
        newCents,
        diffCents,
        pctChange,
        direction: diffCents > 0 ? "up" : "down",
      };
      if (diffCents > 0) altas.push(item);
      else quedas.push(item);
    }

    const changes = [];
    if (prev.sexo !== curr.sexo) {
      changes.push({
        field: "sexo",
        label: "Sexo permitido",
        before: SEXO_LABELS[prev.sexo] || prev.sexo,
        after: SEXO_LABELS[curr.sexo] || curr.sexo,
      });
    }
    if (prev.idade_min !== curr.idade_min || prev.idade_max !== curr.idade_max) {
      const fmtAge = (mn, mx) =>
        mn >= 999 && mx >= 999 ? "Livre" : `${mn >= 999 ? 0 : mn} a ${mx >= 999 ? "∞" : mx} anos`;
      changes.push({
        field: "idade",
        label: "Faixa etária",
        before: fmtAge(prev.idade_min, prev.idade_max),
        after: fmtAge(curr.idade_min, curr.idade_max),
      });
    }
    if (prev.qtd_max !== curr.qtd_max) {
      changes.push({
        field: "qtd_max",
        label: "Quantidade máxima",
        before: prev.qtd_max >= 9999 ? "Livre" : String(prev.qtd_max),
        after: curr.qtd_max >= 9999 ? "Livre" : String(curr.qtd_max),
      });
    }
    if ((prev.pa_laudo || "00") !== (curr.pa_laudo || "00")) {
      changes.push({
        field: "laudo",
        label: "Exigência de Laudo",
        before: prev.pa_laudo && prev.pa_laudo !== "00" ? `Laudo ${prev.pa_laudo}` : "Sem laudo",
        after: curr.pa_laudo && curr.pa_laudo !== "00" ? `Laudo ${curr.pa_laudo}` : "Sem laudo",
      });
    }
    if ((prev.pa_doc || "") !== (curr.pa_doc || "")) {
      changes.push({
        field: "doc",
        label: "Instrumento SIA",
        before: DOC_LABELS[prev.pa_doc] || prev.pa_doc || "—",
        after: DOC_LABELS[curr.pa_doc] || curr.pa_doc || "—",
      });
    }
    if ((prev.pa_exig_cbo || "") !== (curr.pa_exig_cbo || "")) {
      changes.push({
        field: "exig_cbo",
        label: "Exige CBO",
        before: prev.pa_exig_cbo === "S" ? "Sim" : "Não",
        after: curr.pa_exig_cbo === "S" ? "Sim" : "Não",
      });
    }
    if (changes.length > 0) {
      mudancasRegras.push({
        ...decorateProcedureRow(curr),
        changes,
      });
    }
  }

  for (const [codigo, prev] of mapFrom) {
    if (!mapTo.has(codigo) && matchesFilter(prev)) {
      revogados.push({
        ...decorateProcedureRow(prev),
        alert: "Procedimento revogado — faturar este código causa glosa seca automática.",
      });
    }
  }

  novos.sort((a, b) => b.valorAmbCents - a.valorAmbCents || a.codigo.localeCompare(b.codigo));
  revogados.sort((a, b) => b.valorAmbCents - a.valorAmbCents || a.codigo.localeCompare(b.codigo));
  altas.sort((a, b) => b.diffCents - a.diffCents);
  quedas.sort((a, b) => a.diffCents - b.diffCents);
  mudancasRegras.sort((a, b) => b.changes.length - a.changes.length || b.valorAmbCents - a.valorAmbCents);

  const maxIncreasePct = altas.reduce(
    (max, item) => (item.pctChange && item.pctChange > max ? item.pctChange : max),
    0,
  );
  const maxIncreaseCents = altas.length > 0 ? altas[0].diffCents : 0;

  return {
    from: targetFrom,
    fromLabel: formatCompetenciaLabel(targetFrom),
    to: targetTo,
    toLabel: formatCompetenciaLabel(targetTo),
    availableCompetencias: available.map((c) => ({ code: c, label: formatCompetenciaLabel(c) })),
    summary: {
      totalFrom: mapFrom.size,
      totalTo: mapTo.size,
      novosCount: novos.length,
      revogadosCount: revogados.length,
      priceUpCount: altas.length,
      priceDownCount: quedas.length,
      ruleChangesCount: mudancasRegras.length,
      maxIncreasePct,
      maxIncreaseCents,
    },
    novos: novos.slice(0, safeLimit),
    revogados: revogados.slice(0, safeLimit),
    reajustes: {
      altas: altas.slice(0, safeLimit),
      quedas: quedas.slice(0, safeLimit),
    },
    mudancasRegras: mudancasRegras.slice(0, safeLimit),
  };
}

function findProcedureRow(db, rawCode, competencia) {
  const digits = String(rawCode || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) {
    return db
      .prepare("SELECT * FROM sus_procedimentos WHERE competencia = ? AND codigo = ?")
      .get(competencia, digits);
  }
  if (digits.length === 9) {
    return db
      .prepare("SELECT * FROM sus_procedimentos WHERE competencia = ? AND codigo9 = ? LIMIT 1")
      .get(competencia, digits);
  }
  return db
    .prepare("SELECT * FROM sus_procedimentos WHERE competencia = ? AND codigo LIKE ? LIMIT 1")
    .get(competencia, `${digits}%`);
}

export function getProcedureDetail(db, rawCode, { competencia = null } = {}) {
  const available = getAvailableCompetencias(db);
  const targetCmp = competencia && available.includes(competencia) ? competencia : available[0];
  if (!targetCmp) return null;

  const row = findProcedureRow(db, rawCode, targetCmp);
  if (!row) return null;

  const paRule = db
    .prepare("SELECT * FROM sus_pa_regras WHERE competencia = ? AND codigo = ?")
    .get(targetCmp, row.codigo);

  const history = db
    .prepare(`
      SELECT competencia, valor_amb_cents, valor_hosp_cents, valor_prof_cents,
             valor_total_cents, sexo, idade_min, idade_max, qtd_max
      FROM sus_procedimentos
      WHERE codigo = ?
      ORDER BY competencia ASC
    `)
    .all(row.codigo)
    .map((h) => ({
      competencia: h.competencia,
      competenciaLabel: formatCompetenciaLabel(h.competencia),
      valorAmbCents: h.valor_amb_cents,
      valorHospCents: h.valor_hosp_cents,
      valorProfCents: h.valor_prof_cents,
      valorTotalCents: h.valor_total_cents,
      sexo: h.sexo,
      idadeMin: h.idade_min,
      idadeMax: h.idade_max,
      qtdMax: h.qtd_max,
    }));

  const allowedCbosCount =
    db
      .prepare("SELECT COUNT(*) AS total FROM sus_pacbo WHERE competencia = ? AND codigo9 = ?")
      .get(targetCmp, row.codigo9)?.total || 0;

  const allowedCbos = db
    .prepare(`
      SELECT p.cbo AS codigo, COALESCE(c.descricao, 'CBO ' || p.cbo) AS descricao
      FROM sus_pacbo p
      LEFT JOIN sus_cbos c ON c.codigo = p.cbo
      WHERE p.competencia = ? AND p.codigo9 = ?
      ORDER BY p.cbo ASC
      LIMIT 30
    `)
    .all(targetCmp, row.codigo9);

  const allowedCidsCount =
    db
      .prepare("SELECT COUNT(*) AS total FROM sus_pacid WHERE competencia = ? AND codigo9 = ?")
      .get(targetCmp, row.codigo9)?.total || 0;

  const allowedCids = db
    .prepare(`
      SELECT p.cid AS codigo, p.principal,
             COALESCE(c.descricao, 'CID ' || p.cid) AS descricao
      FROM sus_pacid p
      LEFT JOIN sus_cids c ON c.codigo = p.cid AND c.is_current = 1
      WHERE p.competencia = ? AND p.codigo9 = ?
      ORDER BY p.principal DESC, p.cid ASC
      LIMIT 30
    `)
    .all(targetCmp, row.codigo9);

  const compatibleSecondaries = db
    .prepare(`
      SELECT pp.secun9, pp.qtd_max, pp.tratamento,
             pr.codigo AS secun_codigo, pr.descricao AS secun_descricao,
             pr.valor_amb_cents
      FROM sus_papa pp
      LEFT JOIN sus_procedimentos pr
        ON pr.competencia = pp.competencia AND pr.codigo9 = pp.secun9
      WHERE pp.competencia = ? AND pp.princ9 = ?
      ORDER BY pp.secun9 ASC
      LIMIT 25
    `)
    .all(targetCmp, row.codigo9)
    .map((s) => ({
      codigo: s.secun_codigo || s.secun9,
      codigoFormatado: formatSigtapCode(s.secun_codigo || s.secun9),
      descricao: s.secun_descricao || `Procedimento ${s.secun9}`,
      qtdMax: s.qtd_max,
      tratamento: s.tratamento,
      valorAmbCents: s.valor_amb_cents || 0,
    }));

  return {
    ...decorateProcedureRow(row),
    regras: paRule
      ? {
          doc: paRule.doc,
          docLabel: DOC_LABELS[paRule.doc] || paRule.doc || "Padrão SIA",
          exigeLaudo: Boolean(paRule.laudo && paRule.laudo !== "00"),
          codigoLaudo: paRule.laudo || "00",
          exigeCbo: paRule.exig_cbo === "S",
          exigeAutorizacao: paRule.exig_aut === "S",
          exigeCpf: paRule.cpf_pcn === "S",
          exigeCns: paRule.cns_pcn === "S",
          exigeBpaIndividualizado: paRule.ide_bpa === "S",
          exigeSecundarioObrigatorio: paRule.sec_obri === "S",
          apacContinuidade: paRule.apac_ont === "S",
          regraSeisMeses: paRule.six_meses === "S",
          principalApac: paRule.princ === "S",
          secundarioApac: paRule.secun === "S",
        }
      : null,
    history,
    allowedCbosCount,
    allowedCbos,
    allowedCidsCount,
    allowedCids,
    compatibleSecondaries,
  };
}

/** Valor SUS do procedimento: ambulatorial; se não houver (AIH), o total de internação. */
function procValorCents(proc) {
  if (proc.valor_amb_cents > 0) return proc.valor_amb_cents;
  if (proc.valor_total_cents > 0) return proc.valor_total_cents;
  return (proc.valor_hosp_cents || 0) + (proc.valor_prof_cents || 0);
}

export function validateAntiGlosa(db, input = {}) {
  const available = getAvailableCompetencias(db);
  if (!available.length) {
    throw new Error("Base DATASUS ainda não foi indexada. Sincronize primeiro.");
  }

  const competencia =
    input.competencia && available.includes(input.competencia)
      ? input.competencia
      : available[0];
  const procDigits = String(input.procedimento || input.codigo || "").replace(/\D/g, "");
  if (!procDigits) {
    throw new Error("Informe o código do procedimento SIGTAP (9 ou 10 dígitos).");
  }

  const cboDigits = String(input.cbo || "").replace(/\D/g, "").slice(0, 6);
  const cidCode = String(input.cid || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4);
  const secDigits = String(input.secundario || input.procedimentoSecundario || "").replace(/\D/g, "");
  const idade =
    input.idade !== undefined && input.idade !== "" && input.idade !== null
      ? Number(input.idade)
      : null;
  const sexo = String(input.sexo || "").trim().toUpperCase().slice(0, 1);
  const quantidade = Math.max(1, parseIntSafe(input.quantidade, 1));
  const cnsInformado = input.cnsInformado !== false;
  const cpfInformado = input.cpfInformado !== false;
  const laudoAnexado = Boolean(input.laudoAnexado);
  const autorizacaoInformada = Boolean(input.autorizacaoInformada);

  const checks = [];
  let failCount = 0;
  let warnCount = 0;
  const addCheck = (code, title, status, message, suggestion = null) => {
    if (status === "fail") failCount++;
    else if (status === "warn") warnCount++;
    checks.push({ code, title, status, message, suggestion });
  };

  // 1. Vigencia na competencia
  const proc = findProcedureRow(db, procDigits, competencia);
  if (!proc) {
    const prevRow = db
      .prepare(`
        SELECT * FROM sus_procedimentos
        WHERE codigo = ? OR codigo9 = ?
        ORDER BY competencia DESC LIMIT 1
      `)
      .get(procDigits, procDigits.slice(0, 9));

    if (prevRow) {
      addCheck(
        "PROC_REVOGADO",
        "Vigência na competência",
        "fail",
        `Procedimento ${formatSigtapCode(prevRow.codigo)} (${prevRow.descricao}) foi REVOGADO após a competência ${formatCompetenciaLabel(prevRow.competencia)} e não existe em ${formatCompetenciaLabel(competencia)}.`,
        "Substitua pelo código SIGTAP vigente antes de fechar o lote BPA/APAC para evitar glosa seca imediata.",
      );
    } else {
      addCheck(
        "PROC_INEXISTENTE",
        "Vigência na competência",
        "fail",
        `Código SIGTAP ${procDigits} não encontrado na competência ${formatCompetenciaLabel(competencia)}.`,
        "Verifique o código de 10 dígitos na busca rápida SIGTAP.",
      );
    }

    return {
      verdict: "GLOSA_PROVAVEL",
      riskScore: 100,
      competencia,
      competenciaLabel: formatCompetenciaLabel(competencia),
      estimatedValueCents: 0,
      procedure: prevRow ? decorateProcedureRow(prevRow) : null,
      cboInfo: null,
      cidInfo: null,
      secondaryInfo: null,
      checks,
      requirements: null,
      allowedCbosSample: [],
      allowedCidsSample: [],
      compatibleSecondariesSample: [],
    };
  }

  addCheck(
    "PROC_VIGENTE",
    "Vigência na competência",
    "ok",
    `Procedimento ${formatSigtapCode(proc.codigo)} vigente em ${formatCompetenciaLabel(competencia)} (Tabela SUS: R$ ${(procValorCents(proc) / 100).toFixed(2).replace(".", ",")}${proc.valor_amb_cents > 0 ? "" : ", valor de internação"}).`,
  );

  const paRule = db
    .prepare("SELECT * FROM sus_pa_regras WHERE competencia = ? AND codigo = ?")
    .get(competencia, proc.codigo);

  // 2. Regra de Sexo do Procedimento
  const effectiveSex = (paRule?.sexo || proc.sexo || "A").toUpperCase();
  if (effectiveSex === "M" || effectiveSex === "F") {
    if (!sexo) {
      addCheck(
        "SEXO_AUSENTE",
        "Restrição de sexo",
        "warn",
        `Este procedimento aceita apenas pacientes do sexo ${SEXO_LABELS[effectiveSex]}. Informe o sexo para validar.`,
      );
    } else if (sexo !== effectiveSex) {
      addCheck(
        "SEXO_INCOMPATIVEL",
        "Restrição de sexo",
        "fail",
        `Sexo informado (${SEXO_LABELS[sexo] || sexo}) incompatível: procedimento exclusivo para sexo ${SEXO_LABELS[effectiveSex]}.`,
        "Corrija o cadastro do paciente ou selecione o procedimento adequado ao sexo.",
      );
    } else {
      addCheck(
        "SEXO_OK",
        "Restrição de sexo",
        "ok",
        `Sexo ${SEXO_LABELS[sexo]} compatível com a regra do procedimento.`,
      );
    }
  } else {
    addCheck("SEXO_OK", "Restrição de sexo", "ok", "Procedimento permitido para ambos os sexos.");
  }

  // 3. Faixa Etaria
  const minAge = proc.idade_min < 999 ? proc.idade_min : null;
  const maxAge = proc.idade_max < 999 ? proc.idade_max : null;
  if (minAge !== null || maxAge !== null) {
    if (idade === null || !Number.isFinite(idade)) {
      addCheck(
        "IDADE_AUSENTE",
        "Faixa etária",
        "warn",
        `Procedimento possui restrição etária (${minAge ?? 0} a ${maxAge ?? "∞"} anos). Informe a idade do paciente.`,
      );
    } else if ((minAge !== null && idade < minAge) || (maxAge !== null && idade > maxAge)) {
      addCheck(
        "IDADE_FORA_FAIXA",
        "Faixa etária",
        "fail",
        `Idade ${idade} anos fora da faixa permitida (${minAge ?? 0} a ${maxAge ?? "∞"} anos).`,
        "Verifique a data de nascimento do paciente ou código SIGTAP compatível com a faixa etária.",
      );
    } else {
      addCheck(
        "IDADE_OK",
        "Faixa etária",
        "ok",
        `Idade ${idade} anos dentro da faixa permitida (${minAge ?? 0} a ${maxAge ?? "∞"} anos).`,
      );
    }
  } else {
    addCheck("IDADE_OK", "Faixa etária", "ok", "Sem restrição de idade na Tabela SIGTAP.");
  }

  // 4. Quantidade Maxima
  const qtdMax = proc.qtd_max > 0 && proc.qtd_max < 9999 ? proc.qtd_max : null;
  if (qtdMax !== null && quantidade > qtdMax) {
    addCheck(
      "QTD_EXCEDIDA",
      "Quantidade máxima",
      "fail",
      `Quantidade informada (${quantidade}) excede o teto permitido pelo SIGTAP (${qtdMax} por competência/registro).`,
      `Reduza para no máximo ${qtdMax} unidade(s) ou divida conforme regra de continuidade.`,
    );
  } else {
    addCheck(
      "QTD_OK",
      "Quantidade máxima",
      "ok",
      qtdMax
        ? `Quantidade ${quantidade} dentro do limite máximo (${qtdMax}).`
        : `Quantidade ${quantidade} permitida (sem teto fixo).`,
    );
  }

  // 5. Compatibilidade Procedimento x CBO
  const cboCount =
    db
      .prepare("SELECT COUNT(*) AS total FROM sus_pacbo WHERE competencia = ? AND codigo9 = ?")
      .get(competencia, proc.codigo9)?.total || 0;

  const allowedCbosSample = db
    .prepare(`
      SELECT p.cbo AS codigo, COALESCE(c.descricao, 'CBO ' || p.cbo) AS descricao
      FROM sus_pacbo p
      LEFT JOIN sus_cbos c ON c.codigo = p.cbo
      WHERE p.competencia = ? AND p.codigo9 = ?
      ORDER BY p.cbo ASC
      LIMIT 12
    `)
    .all(competencia, proc.codigo9);

  let cboInfo = null;
  if (cboDigits) {
    const cboRow = db.prepare("SELECT * FROM sus_cbos WHERE codigo = ?").get(cboDigits);
    cboInfo = {
      codigo: cboDigits,
      descricao: cboRow?.descricao || `CBO ${cboDigits}`,
      known: Boolean(cboRow),
    };
  }

  const requiresCbo = paRule?.exig_cbo === "S" || cboCount > 0;
  if (requiresCbo) {
    if (!cboDigits) {
      addCheck(
        "CBO_OBRIGATORIO",
        "Compatibilidade CBO",
        paRule?.exig_cbo === "S" ? "fail" : "warn",
        `Procedimento exige CBO habilitado (${cboCount} CBOs aceitos nesta competência) e nenhum CBO foi informado.`,
        allowedCbosSample.length
          ? `Exemplos aceitos: ${allowedCbosSample.slice(0, 3).map((x) => `${x.codigo} (${x.descricao})`).join(", ")}.`
          : null,
      );
    } else if (cboCount > 0) {
      const match = db
        .prepare("SELECT 1 AS ok FROM sus_pacbo WHERE competencia = ? AND codigo9 = ? AND cbo = ?")
        .get(competencia, proc.codigo9, cboDigits);
      if (!match) {
        addCheck(
          "CBO_INCOMPATIVEL",
          "Compatibilidade CBO",
          "fail",
          `CBO ${cboDigits} (${cboInfo.descricao}) NÃO está autorizado para o procedimento ${formatSigtapCode(proc.codigo)}.`,
          allowedCbosSample.length
            ? `Use um dos ${cboCount} CBOs permitidos, ex.: ${allowedCbosSample.slice(0, 4).map((x) => `${x.codigo} (${x.descricao})`).join("; ")}.`
            : null,
        );
      } else {
        addCheck(
          "CBO_OK",
          "Compatibilidade CBO",
          "ok",
          `CBO ${cboDigits} (${cboInfo.descricao}) autorizado na tabela S_PACBO (${cboCount} CBOs compatíveis).`,
        );
      }
    } else {
      addCheck(
        "CBO_OK",
        "Compatibilidade CBO",
        "ok",
        `CBO ${cboDigits} informado (sem restrição específica em S_PACBO).`,
      );
    }
  } else {
    addCheck("CBO_LIVRE", "Compatibilidade CBO", "info", "Procedimento sem restrição de CBO registrada.");
  }

  // 6. Compatibilidade Procedimento x CID-10
  const cidRelCount =
    db
      .prepare("SELECT COUNT(*) AS total FROM sus_pacid WHERE competencia = ? AND codigo9 = ?")
      .get(competencia, proc.codigo9)?.total || 0;

  const allowedCidsSample = db
    .prepare(`
      SELECT p.cid AS codigo, p.principal,
             COALESCE(c.descricao, 'CID ' || p.cid) AS descricao
      FROM sus_pacid p
      LEFT JOIN sus_cids c ON c.codigo = p.cid AND c.is_current = 1
      WHERE p.competencia = ? AND p.codigo9 = ?
      ORDER BY p.principal DESC, p.cid ASC
      LIMIT 12
    `)
    .all(competencia, proc.codigo9);

  let cidInfo = null;
  if (cidCode) {
    const cidRow =
      db.prepare("SELECT * FROM sus_cids WHERE codigo = ? AND is_current = 1 LIMIT 1").get(cidCode) ||
      db.prepare("SELECT * FROM sus_cids WHERE codigo = ? ORDER BY cmp_fim DESC LIMIT 1").get(cidCode);
    if (cidRow) {
      cidInfo = {
        codigo: cidRow.codigo,
        descricao: cidRow.descricao,
        restrSexo: cidRow.restr_sexo,
        cmpFim: cidRow.cmp_fim,
      };
      if (sexo && (cidRow.restr_sexo === "M" || cidRow.restr_sexo === "F") && cidRow.restr_sexo !== sexo) {
        addCheck(
          "CID_SEXO_INCOMPATIVEL",
          "CID-10 × Sexo",
          "fail",
          `CID ${cidRow.codigo} (${cidRow.descricao}) restrito ao sexo ${SEXO_LABELS[cidRow.restr_sexo]}, incompatível com paciente ${SEXO_LABELS[sexo]}.`,
        );
      }
    } else {
      addCheck(
        "CID_INEXISTENTE",
        "Validade do CID-10",
        "fail",
        `CID-10 '${cidCode}' não existe na tabela oficial S_CID do DATASUS.`,
      );
    }
  }

  if (cidRelCount > 0) {
    if (!cidCode) {
      addCheck(
        "CID_OBRIGATORIO",
        "Compatibilidade CID-10",
        "fail",
        `Este procedimento exige CID-10 compatível (${cidRelCount} CIDs aceitos na tabela S_PACID) e nenhum CID foi informado.`,
        allowedCidsSample.length
          ? `Exemplos aceitos: ${allowedCidsSample.slice(0, 4).map((x) => `${x.codigo} (${x.descricao})`).join("; ")}.`
          : null,
      );
    } else if (cidInfo) {
      const match =
        db
          .prepare("SELECT principal FROM sus_pacid WHERE competencia = ? AND codigo9 = ? AND cid = ?")
          .get(competencia, proc.codigo9, cidCode) ||
        (cidCode.length === 4
          ? db
              .prepare("SELECT principal FROM sus_pacid WHERE competencia = ? AND codigo9 = ? AND cid = ?")
              .get(competencia, proc.codigo9, cidCode.slice(0, 3))
          : null);
      if (!match) {
        addCheck(
          "CID_INCOMPATIVEL",
          "Compatibilidade CID-10",
          "fail",
          `CID ${cidCode} (${cidInfo.descricao}) NÃO é aceito para o procedimento ${formatSigtapCode(proc.codigo)}.`,
          allowedCidsSample.length
            ? `Use um dos ${cidRelCount} CIDs permitidos, ex.: ${allowedCidsSample.slice(0, 4).map((x) => `${x.codigo} (${x.descricao})`).join("; ")}.`
            : null,
        );
      } else {
        addCheck(
          "CID_OK",
          "Compatibilidade CID-10",
          "ok",
          `CID ${cidCode} (${cidInfo.descricao}) compatível (${match.principal === "S" ? "CID Principal" : "CID Secundário/Aceito"}).`,
        );
      }
    }
  } else if (cidCode && cidInfo) {
    addCheck(
      "CID_OK",
      "Compatibilidade CID-10",
      "ok",
      `CID ${cidCode} (${cidInfo.descricao}) válido (procedimento aceita CID livre no BPA).`,
    );
  } else {
    addCheck("CID_LIVRE", "Compatibilidade CID-10", "info", "Procedimento sem restrição específica de CID em S_PACID.");
  }

  // 7. Compatibilidade Procedimento Principal x Secundario (S_PAPA)
  const compatibleSecondariesSample = db
    .prepare(`
      SELECT pp.secun9, pp.qtd_max, pp.tratamento,
             pr.codigo AS secun_codigo, pr.descricao AS secun_descricao, pr.valor_amb_cents
      FROM sus_papa pp
      LEFT JOIN sus_procedimentos pr
        ON pr.competencia = pp.competencia AND pr.codigo9 = pp.secun9
      WHERE pp.competencia = ? AND pp.princ9 = ?
      ORDER BY pp.secun9 ASC
      LIMIT 10
    `)
    .all(competencia, proc.codigo9)
    .map((s) => ({
      codigo: s.secun_codigo || s.secun9,
      codigoFormatado: formatSigtapCode(s.secun_codigo || s.secun9),
      descricao: s.secun_descricao || `Procedimento ${s.secun9}`,
      qtdMax: s.qtd_max,
      valorAmbCents: s.valor_amb_cents || 0,
    }));

  let secondaryInfo = null;
  if (secDigits) {
    const secProc = findProcedureRow(db, secDigits, competencia);
    const sec9 = secProc ? secProc.codigo9 : secDigits.slice(0, 9);
    secondaryInfo = secProc ? decorateProcedureRow(secProc) : { codigo: secDigits, descricao: "Não localizado" };
    const papaMatch = db
      .prepare("SELECT * FROM sus_papa WHERE competencia = ? AND princ9 = ? AND secun9 = ? LIMIT 1")
      .get(competencia, proc.codigo9, sec9);
    if (!papaMatch) {
      addCheck(
        "SECUNDARIO_INCOMPATIVEL",
        "Compatibilidade Principal × Secundário",
        "fail",
        `Procedimento secundário ${formatSigtapCode(secProc?.codigo || secDigits)} não é compatível com ${formatSigtapCode(proc.codigo)} na tabela S_PAPA.`,
        compatibleSecondariesSample.length
          ? `Secundários aceitos: ${compatibleSecondariesSample.slice(0, 3).map((x) => `${x.codigoFormatado} (${x.descricao})`).join("; ")}.`
          : "Este procedimento não possui secundários vinculados em S_PAPA.",
      );
    } else {
      addCheck(
        "SECUNDARIO_OK",
        "Compatibilidade Principal × Secundário",
        "ok",
        `Secundário ${formatSigtapCode(secProc?.codigo || secDigits)} compatível em S_PAPA (qtd máx: ${papaMatch.qtd_max || "livre"}).`,
      );
    }
  } else if (paRule?.sec_obri === "S") {
    addCheck(
      "SECUNDARIO_OBRIGATORIO",
      "Procedimento secundário obrigatório",
      "fail",
      "Este procedimento exige lançamento conjunto de um procedimento secundário compatível (PA_SECOBRI = S).",
      compatibleSecondariesSample.length
        ? `Associe um secundário compatível, ex.: ${compatibleSecondariesSample.slice(0, 3).map((x) => x.codigoFormatado).join(", ")}.`
        : null,
    );
  }

  // 8. Exigencias Documentais (APAC / Laudo / Autorizacao / CPF / CNS / BPA-I)
  const exigeLaudo = Boolean(paRule?.laudo && paRule.laudo !== "00");
  const exigeAutorizacao = paRule?.exig_aut === "S";
  const exigeCpf = paRule?.cpf_pcn === "S";
  const exigeCns = paRule?.cns_pcn === "S";
  const exigeBpaI = paRule?.ide_bpa === "S";

  if (exigeLaudo) {
    addCheck(
      "EXIGE_LAUDO",
      "Laudo APAC / SIA",
      laudoAnexado ? "ok" : "warn",
      laudoAnexado
        ? `Laudo obrigatório (código ${paRule.laudo}) sinalizado como anexado.`
        : `Procedimento exige Laudo médico/APAC (código ${paRule.laudo}) para autorização sem glosa.`,
      laudoAnexado ? null : "Anexe o laudo APAC/SIA assinado pelo profissional antes do envio.",
    );
  }
  if (exigeAutorizacao) {
    addCheck(
      "EXIGE_AUTORIZACAO",
      "Autorização prévia",
      autorizacaoInformada ? "ok" : "warn",
      autorizacaoInformada
        ? "Autorização prévia do gestor confirmada."
        : "Procedimento exige chave/número de autorização prévia do gestor municipal ou estadual.",
    );
  }
  if (exigeCpf && !cpfInformado) {
    addCheck(
      "EXIGE_CPF",
      "CPF do paciente",
      "fail",
      "Procedimento exige CPF obrigatório do paciente no faturamento (PA_CPFPCN = S).",
    );
  }
  if (exigeCns && !cnsInformado) {
    addCheck(
      "EXIGE_CNS",
      "Cartão Nacional de Saúde (CNS)",
      "fail",
      "Procedimento exige CNS válido do paciente no BPA-I/APAC (PA_CNSPCN = S).",
    );
  }

  // Serviço/classificação (S_PASRV): só quando quem chama informa (o BPA informa sempre).
  if (input.servico !== undefined) {
    const pares = servicosDoProcedimento(db, procDigits, competencia);
    const srv = String(input.servico || "").replace(/\D/g, "");
    const csf = String(input.classificacao || "").replace(/\D/g, "");
    const lista = pares.slice(0, 6).map((p) => `${p.servico}/${p.classificacao}${p.classificacaoNome ? ` (${p.classificacaoNome})` : ""}`).join(", ");
    if (pares.length && !srv) {
      addCheck(
        "SERVICO_OBRIGATORIO",
        "Serviço/classificação",
        "fail",
        `Procedimento exige serviço e classificação no BPA-I. Aceitos: ${lista}${pares.length > 6 ? "…" : ""}.`,
        "Escolha o par na regra do procedimento (BPA → Regras por procedimento). O CNES precisa ter esse serviço habilitado.",
      );
    } else if (pares.length && !pares.some((p) => p.servico === srv && p.classificacao === csf)) {
      addCheck(
        "SERVICO_INCOMPATIVEL",
        "Serviço/classificação",
        "fail",
        `Serviço ${srv}/${csf} não é aceito para este procedimento. Aceitos: ${lista}${pares.length > 6 ? "…" : ""}.`,
        "Troque o par na regra do procedimento.",
      );
    } else if (pares.length) {
      addCheck("SERVICO_OK", "Serviço/classificação", "ok", `Serviço ${srv}/${csf} aceito para o procedimento.`);
    }
  }

  const verdict = failCount > 0 ? "GLOSA_PROVAVEL" : warnCount > 0 ? "ATENCAO" : "APROVADO";
  const riskScore = Math.min(100, failCount * 35 + warnCount * 15);

  return {
    verdict,
    riskScore,
    competencia,
    competenciaLabel: formatCompetenciaLabel(competencia),
    estimatedValueCents: procValorCents(proc) * quantidade,
    procedure: decorateProcedureRow(proc),
    cboInfo,
    cidInfo,
    secondaryInfo,
    checks,
    requirements: {
      instrumento:
        DOC_LABELS[paRule?.doc] ||
        parseInstrumentos(proc.instrumentos).map((i) => i.label).join(", ") ||
        "BPA",
      exigeLaudo,
      codigoLaudo: paRule?.laudo || "00",
      exigeAutorizacao,
      exigeCpf,
      exigeCns,
      exigeCbo: requiresCbo,
      exigeBpaIndividualizado: exigeBpaI,
      exigeSecundarioObrigatorio: paRule?.sec_obri === "S",
      apacContinuidade: paRule?.apac_ont === "S",
      regraSeisMeses: paRule?.six_meses === "S",
    },
    allowedCbosSample,
    allowedCidsSample,
    compatibleSecondariesSample,
  };
}

export function searchSusCatalog(
  db,
  {
    q = "",
    type = "all",
    competencia = null,
    group = "",
    financiamento = "",
    complexidade = "",
    onlyPriced = false,
    limit = 25,
  } = {},
) {
  const available = getAvailableCompetencias(db);
  const targetCmp = competencia && available.includes(competencia) ? competencia : available[0];
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const queryRaw = String(q || "").trim();
  const queryNorm = normalizeText(queryRaw);
  const queryDigits = queryRaw.replace(/\D/g, "");
  const queryUpper = queryRaw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

  const out = {
    competencia: targetCmp || null,
    competenciaLabel: targetCmp ? formatCompetenciaLabel(targetCmp) : null,
    query: queryRaw,
    procedures: [],
    cids: [],
    cbos: [],
  };

  if ((type === "all" || type === "sigtap" || type === "procedures") && targetCmp) {
    const where = ["competencia = ?"];
    const params = [targetCmp];
    if (group) {
      where.push("grupo = ?");
      params.push(String(group).replace(/\D/g, "").slice(0, 2));
    }
    if (financiamento) {
      where.push("financiamento = ?");
      params.push(String(financiamento).trim());
    }
    if (complexidade) {
      where.push("complexidade = ?");
      params.push(String(complexidade).trim());
    }
    if (onlyPriced) {
      where.push("valor_amb_cents > 0");
    }
    if (queryRaw) {
      if (queryDigits && queryDigits.length >= 2 && queryDigits.length === queryRaw.replace(/[.\-\s]/g, "").length) {
        where.push("codigo LIKE ?");
        params.push(`${queryDigits}%`);
      } else {
        const tokens = queryNorm.split(" ").filter(Boolean).slice(0, 5);
        for (const tok of tokens) {
          where.push("(descricao_norm LIKE ? OR codigo LIKE ?)");
          params.push(`%${tok}%`, `%${tok}%`);
        }
      }
    }

    const rows = db
      .prepare(`
        SELECT * FROM sus_procedimentos
        WHERE ${where.join(" AND ")}
        ORDER BY
          CASE WHEN ? != '' AND codigo LIKE ? THEN 0 ELSE 1 END,
          valor_amb_cents DESC,
          codigo ASC
        LIMIT ?
      `)
      .all(...params, queryDigits, `${queryDigits}%`, safeLimit);

    out.procedures = rows.map(decorateProcedureRow);
  }

  if (type === "all" || type === "cid" || type === "cids") {
    const where = ["is_current = 1"];
    const params = [];
    if (queryRaw) {
      const tokens = queryNorm.split(" ").filter(Boolean).slice(0, 4);
      if (queryUpper.length >= 2 && /^[A-Z]\d/.test(queryUpper)) {
        where.push("(codigo LIKE ? OR descricao_norm LIKE ?)");
        params.push(`${queryUpper}%`, `%${queryNorm}%`);
      } else {
        for (const tok of tokens) {
          where.push("(descricao_norm LIKE ? OR codigo LIKE ?)");
          params.push(`%${tok}%`, `${tok.toUpperCase()}%`);
        }
      }
    }
    const rows = db
      .prepare(`
        SELECT codigo, descricao, categoria, subcategoria, restr_sexo, estadio, cmp_ini, cmp_fim
        FROM sus_cids
        WHERE ${where.join(" AND ")}
        ORDER BY
          CASE WHEN ? != '' AND codigo LIKE ? THEN 0 ELSE 1 END,
          codigo ASC
        LIMIT ?
      `)
      .all(...params, queryUpper, `${queryUpper}%`, safeLimit);

    out.cids = rows.map((r) => ({
      codigo: r.codigo,
      descricao: r.descricao,
      restrSexo: r.restr_sexo,
      restrSexoLabel: SEXO_LABELS[r.restr_sexo] || "Ambos",
      estadio: r.estadio === "S",
      cmpIni: r.cmp_ini,
      cmpFim: r.cmp_fim,
    }));
  }

  if (type === "all" || type === "cbo" || type === "cbos") {
    const where = ["1 = 1"];
    const params = [];
    if (queryRaw) {
      if (queryDigits && queryDigits.length >= 2) {
        where.push("(codigo LIKE ? OR descricao_norm LIKE ?)");
        params.push(`${queryDigits}%`, `%${queryNorm}%`);
      } else {
        const tokens = queryNorm.split(" ").filter(Boolean).slice(0, 4);
        for (const tok of tokens) {
          where.push("(descricao_norm LIKE ? OR codigo LIKE ?)");
          params.push(`%${tok}%`, `%${tok}%`);
        }
      }
    }
    const rows = db
      .prepare(`
        SELECT codigo, descricao
        FROM sus_cbos
        WHERE ${where.join(" AND ")}
        ORDER BY
          CASE WHEN ? != '' AND codigo LIKE ? THEN 0 ELSE 1 END,
          codigo ASC
        LIMIT ?
      `)
      .all(...params, queryDigits, `${queryDigits}%`, safeLimit);

    out.cbos = rows;
  }

  return out;
}

export function listMunicipios(
  db,
  { q = "", uf = "", condicao = "", sort = "teto_desc", limit = 40, offset = 0 } = {},
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 40, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const where = ["uf GLOB '[A-Z][A-Z]'", "cod_munic != '0000'"];
  const params = [];

  if (uf) {
    where.push("uf = ?");
    params.push(String(uf).trim().toUpperCase().slice(0, 2));
  }
  if (condicao) {
    where.push("condicao = ?");
    params.push(String(condicao).trim().toUpperCase().slice(0, 2));
  }
  if (q) {
    const norm = normalizeText(q);
    const digits = String(q).replace(/\D/g, "");
    if (digits.length >= 2) {
      where.push("(codigo_ibge LIKE ? OR nome_norm LIKE ?)");
      params.push(`${digits}%`, `%${norm}%`);
    } else {
      where.push("nome_norm LIKE ?");
      params.push(`%${norm}%`);
    }
  }

  const orderMap = {
    teto_desc: "teto_pab_cents DESC, nome ASC",
    teto_asc: "teto_pab_cents ASC, nome ASC",
    nome_asc: "nome ASC",
    uf_asc: "uf ASC, nome ASC",
  };
  const orderBy = orderMap[sort] || orderMap.teto_desc;

  const total =
    db
      .prepare(`SELECT COUNT(*) AS total FROM sus_municipios WHERE ${where.join(" AND ")}`)
      .get(...params)?.total || 0;

  const items = db
    .prepare(`
      SELECT * FROM sus_municipios
      WHERE ${where.join(" AND ")}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `)
    .all(...params, safeLimit, safeOffset)
    .map((m) => ({
      codigoIbge: m.codigo_ibge,
      codUf: m.cod_uf,
      uf: m.uf,
      nome: m.nome,
      condicao: m.condicao,
      condicaoLabel:
        m.condicao === "PG"
          ? "Gestão Plena do Sistema Municipal"
          : m.condicao === "PA"
            ? "Gestão Plena da Atenção Básica"
            : m.condicao,
      tetoPabCents: m.teto_pab_cents,
      calcPabCents: m.calc_pab_cents,
      dtHabil: m.dt_habil,
      cibSas: m.cib_sas === "S",
    }));

  const byUf = db
    .prepare(`
      SELECT uf, COUNT(*) AS municipios, SUM(teto_pab_cents) AS teto_total_cents,
             SUM(CASE WHEN condicao = 'PG' THEN 1 ELSE 0 END) AS gestao_plena
      FROM sus_municipios
      WHERE uf GLOB '[A-Z][A-Z]' AND cod_munic != '0000'
      GROUP BY uf
      ORDER BY teto_total_cents DESC
    `)
    .all()
    .map((r) => ({
      uf: r.uf,
      municipios: r.municipios,
      tetoTotalCents: r.teto_total_cents || 0,
      gestaoPlena: r.gestao_plena || 0,
    }));

  return {
    total,
    limit: safeLimit,
    offset: safeOffset,
    items,
    byUf,
  };
}

export function simulateMunicipalityContract(db, input = {}) {
  const available = getAvailableCompetencias(db);
  if (!available.length) {
    throw new Error("Base DATASUS ainda não foi indexada.");
  }

  const competencia =
    input.competencia && available.includes(input.competencia)
      ? input.competencia
      : available[0];
  const baseCmp = available[available.length - 1];
  const multiplicador = Math.min(Math.max(Number(input.multiplicadorTabela) || 1.5, 0.5), 10);
  const diasUteisMes = Math.min(Math.max(parseIntSafe(input.diasUteisMes, 22), 1), 31);
  const custoOperacionalPct = Math.min(Math.max(Number(input.custoOperacionalPct ?? 35), 0), 95);

  let municipio = null;
  if (input.municipioIbge) {
    const ibge = String(input.municipioIbge).replace(/\D/g, "").slice(0, 6);
    const m = db.prepare("SELECT * FROM sus_municipios WHERE codigo_ibge = ?").get(ibge);
    if (m) {
      municipio = {
        codigoIbge: m.codigo_ibge,
        uf: m.uf,
        nome: m.nome,
        condicao: m.condicao,
        condicaoLabel:
          m.condicao === "PG"
            ? "Gestão Plena do Sistema Municipal"
            : "Gestão Plena da Atenção Básica",
        tetoPabCents: m.teto_pab_cents,
        dtHabil: m.dt_habil,
      };
    }
  }

  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (!rawItems.length) {
    throw new Error("Adicione pelo menos 1 procedimento SIGTAP para simular o edital.");
  }

  const resolvedItems = [];
  const requiredCboMap = new Map();
  const instrumentsSet = new Set();
  const alerts = [];

  let totalSus1xCents = 0;
  let totalCustomCents = 0;
  let totalUnidadesMes = 0;

  for (const raw of rawItems.slice(0, 50)) {
    const qty = Math.max(1, parseIntSafe(raw.quantidadeMensal ?? raw.quantidade, 10));
    const proc = findProcedureRow(db, raw.codigo, competencia);
    if (!proc) {
      alerts.push({
        level: "danger",
        message: `Código ${raw.codigo} não localizado ou revogado em ${formatCompetenciaLabel(competencia)}.`,
      });
      continue;
    }

    const paRule = db
      .prepare("SELECT * FROM sus_pa_regras WHERE competencia = ? AND codigo = ?")
      .get(competencia, proc.codigo);

    const prevProc =
      baseCmp !== competencia
        ? db
            .prepare("SELECT valor_amb_cents FROM sus_procedimentos WHERE competencia = ? AND codigo = ?")
            .get(baseCmp, proc.codigo)
        : null;

    const unitSusCents = proc.valor_amb_cents > 0 ? proc.valor_amb_cents : proc.valor_total_cents;
    const explicitEditalCents =
      raw.valorEditalCents !== undefined && raw.valorEditalCents !== null && raw.valorEditalCents !== ""
        ? Math.max(0, Math.round(Number(raw.valorEditalCents)))
        : null;
    const unitCustomCents =
      explicitEditalCents !== null
        ? explicitEditalCents
        : Math.round(unitSusCents * multiplicador);

    const subSusCents = unitSusCents * qty;
    const subCustomCents = unitCustomCents * qty;
    totalSus1xCents += subSusCents;
    totalCustomCents += subCustomCents;
    totalUnidadesMes += qty;

    const cbos = db
      .prepare(`
        SELECT p.cbo AS codigo, COALESCE(c.descricao, 'CBO ' || p.cbo) AS descricao
        FROM sus_pacbo p
        LEFT JOIN sus_cbos c ON c.codigo = p.cbo
        WHERE p.competencia = ? AND p.codigo9 = ?
        ORDER BY p.cbo ASC
        LIMIT 8
      `)
      .all(competencia, proc.codigo9);

    for (const c of cbos.slice(0, 3)) {
      if (!requiredCboMap.has(c.codigo)) requiredCboMap.set(c.codigo, c.descricao);
    }

    const insts = parseInstrumentos(proc.instrumentos);
    for (const inst of insts) instrumentsSet.add(inst.label);

    const exigeLaudo = Boolean(paRule?.laudo && paRule.laudo !== "00");
    if (exigeLaudo) {
      alerts.push({
        level: "warn",
        message: `${formatSigtapCode(proc.codigo)} (${proc.descricao}) exige Laudo APAC/SIA (cód. ${paRule.laudo}).`,
      });
    }
    if (unitSusCents === 0 && explicitEditalCents === null) {
      alerts.push({
        level: "info",
        message: `${formatSigtapCode(proc.codigo)} tem valor R$ 0,00 na Tabela SUS base (Atenção Básica/PAB). Informe valor negociado no edital se aplicável.`,
      });
    }

    const pctReajuste =
      prevProc && prevProc.valor_amb_cents > 0 && proc.valor_amb_cents !== prevProc.valor_amb_cents
        ? Math.round(((proc.valor_amb_cents - prevProc.valor_amb_cents) / prevProc.valor_amb_cents) * 1000) / 10
        : 0;

    resolvedItems.push({
      ...decorateProcedureRow(proc),
      quantidadeMensal: qty,
      unitSusCents,
      unitCustomCents,
      subtotalSusMonthlyCents: subSusCents,
      subtotalCustomMonthlyCents: subCustomCents,
      subtotalCustomAnnualCents: subCustomCents * 12,
      exigeLaudo,
      exigeAutorizacao: paRule?.exig_aut === "S",
      pctReajustePeriodo: pctReajuste,
      cbosSample: cbos.slice(0, 5),
    });
  }

  const buildScenario = (label, mult, monthlyCents) => {
    const annualCents = monthlyCents * 12;
    const dailyCents = Math.round(monthlyCents / diasUteisMes);
    const netMonthlyCents = Math.round(monthlyCents * (1 - custoOperacionalPct / 100));
    const pabSharePct =
      municipio && municipio.tetoPabCents > 0
        ? Math.round((monthlyCents / municipio.tetoPabCents) * 1000) / 10
        : null;
    return {
      label,
      multiplicador: mult,
      monthlyGrossCents: monthlyCents,
      annualGrossCents: annualCents,
      dailyGrossCents: dailyCents,
      monthlyNetCents: netMonthlyCents,
      annualNetCents: netMonthlyCents * 12,
      pabSharePct,
    };
  };

  const scenarios = [
    buildScenario("1,0× Tabela SUS Pura", 1.0, totalSus1xCents),
    buildScenario("1,5× Consórcio Intermunicipal", 1.5, Math.round(totalSus1xCents * 1.5)),
    buildScenario("2,0× Edital Municipal", 2.0, Math.round(totalSus1xCents * 2.0)),
    buildScenario(`${multiplicador.toFixed(2).replace(".", ",")}× Cenário do Edital`, multiplicador, totalCustomCents),
  ];

  return {
    competencia,
    competenciaLabel: formatCompetenciaLabel(competencia),
    municipio,
    params: {
      multiplicadorTabela: multiplicador,
      diasUteisMes,
      custoOperacionalPct,
    },
    totals: {
      procedimentosCount: resolvedItems.length,
      totalUnidadesMes,
      totalUnidadesDia: Math.round((totalUnidadesMes / diasUteisMes) * 10) / 10,
      monthlySus1xCents: totalSus1xCents,
      monthlyCustomCents: totalCustomCents,
      annualCustomCents: totalCustomCents * 12,
      monthlyNetCents: Math.round(totalCustomCents * (1 - custoOperacionalPct / 100)),
      pabSharePct:
        municipio && municipio.tetoPabCents > 0
          ? Math.round((totalCustomCents / municipio.tetoPabCents) * 1000) / 10
          : null,
    },
    scenarios,
    items: resolvedItems,
    alerts,
    dossier: {
      generatedAt: new Date().toISOString(),
      title: municipio
        ? `Dossiê Técnico de Credenciamento SUS — ${municipio.nome}/${municipio.uf}`
        : "Dossiê Técnico de Credenciamento SUS / Consórcio de Saúde",
      requiredCbos: [...requiredCboMap.entries()].map(([codigo, descricao]) => ({ codigo, descricao })),
      instruments: [...instrumentsSet],
      checklist: [
        "Cadastro Nacional de Estabelecimentos de Saúde (CNES) atualizado com todos os CBOs da cesta",
        "Alvará Sanitário vigente e Certificado de Regularidade Técnica (CRM/CRO/CREFITO)",
        "Certidões Negativas (Federal/INSS, FGTS, Trabalhista, Estadual e Municipal)",
        "Contrato Social + Comprovante de capacidade operacional instalada (salas e equipamentos)",
        "Fluxo de faturamento BPA-I / APAC validado na Attria Anti-Glosa antes da remessa mensal",
      ],
    },
  };
}
