/**
 * BPA automático por contrato com prefeitura.
 *
 * O contrato é o do módulo Contratos (convênio do tipo prefeitura: CNPJ,
 * serviços com preço, teto, vigência). Aqui ficam só os dados que o BPA pede a
 * mais: órgão de destino do arquivo (nome, M/E) e o MAPEAMENTO dos campos do
 * BPA-I, no mesmo espírito do bpa_automatico (regra por campo: vem da Attria,
 * valor fixo ou vazio). No bpa_automatico a fonte era a planilha; aqui a fonte é
 * o próprio sistema, então o mapeamento já nasce pronto e o dono só mexe se a
 * prefeitura pedir algo diferente.
 *
 * De quem é o atendimento: o "Pago por" da consulta (appointments.contract_id).
 * Evolução sem consulta usa a prefeitura padrão do paciente (patients.contract_id).
 */

/**
 * Campos do BPA-I que a prefeitura pode mapear (os do cabeçalho do profissional
 * e a folha/sequência são do sistema). `pulso` diz de onde a Attria tira o valor.
 * `fixo` = aceita valor fixo; `vazio` = pode ficar em branco.
 */
export const CAMPOS_MAPEAVEIS = [
  { key: "cns", label: "CNS do paciente", bloco: "Paciente", pulso: "Ficha do paciente → CNS", fixo: false, vazio: false },
  { key: "cpf", label: "CPF do paciente", bloco: "Paciente", pulso: "Ficha do paciente → CPF (só vai sem CNS)", fixo: false, vazio: true },
  { key: "nome", label: "Nome", bloco: "Paciente", pulso: "Ficha do paciente → nome", fixo: false, vazio: false },
  { key: "sexo", label: "Sexo", bloco: "Paciente", pulso: "Ficha do paciente → sexo (M/F)", fixo: false, vazio: false },
  { key: "data_nascimento", label: "Data de nascimento", bloco: "Paciente", pulso: "Ficha do paciente → nascimento", fixo: false, vazio: false },
  { key: "nacionalidade", label: "Nacionalidade", bloco: "Paciente", pulso: "Ficha do paciente → nacionalidade", fixo: true, vazio: true, max: 3, num: true },
  { key: "raca_cor", label: "Raça/cor", bloco: "Paciente", pulso: "Ficha do paciente → raça/cor", fixo: true, vazio: true, max: 2, num: true },
  { key: "etnia", label: "Etnia", bloco: "Paciente", pulso: "Ficha do paciente (só indígena)", fixo: true, vazio: true, max: 4, num: true },
  { key: "situacao_rua", label: "Situação de rua", bloco: "Paciente", pulso: "Não há campo na Attria", fixo: true, vazio: true, max: 1, opcoes: ["S", "N"] },
  { key: "cep", label: "CEP", bloco: "Endereço", pulso: "Ficha do paciente → endereço", fixo: false, vazio: true },
  { key: "municipio_residencia", label: "Município (IBGE)", bloco: "Endereço", pulso: "Ficha do paciente → cidade (IBGE)", fixo: true, vazio: true, max: 7, num: true },
  { key: "codigo_logradouro", label: "Tipo de logradouro", bloco: "Endereço", pulso: "Não há campo na Attria", fixo: true, vazio: true, max: 3, num: true },
  { key: "endereco", label: "Logradouro", bloco: "Endereço", pulso: "Ficha do paciente → rua", fixo: false, vazio: true },
  { key: "numero", label: "Número", bloco: "Endereço", pulso: "Ficha do paciente → número", fixo: false, vazio: true },
  { key: "complemento", label: "Complemento", bloco: "Endereço", pulso: "Ficha do paciente → complemento", fixo: false, vazio: true },
  { key: "bairro", label: "Bairro", bloco: "Endereço", pulso: "Ficha do paciente → bairro", fixo: false, vazio: true },
  { key: "telefone", label: "Telefone", bloco: "Contato", pulso: "Ficha do paciente → celular", fixo: false, vazio: true },
  { key: "email", label: "E-mail", bloco: "Contato", pulso: "Ficha do paciente → e-mail", fixo: false, vazio: true },
  { key: "data_atendimento", label: "Data do atendimento", bloco: "Procedimento", pulso: "Evolução → dia do atendimento", fixo: false, vazio: false },
  { key: "codigo_procedimento", label: "Procedimento (SIGTAP)", bloco: "Procedimento", pulso: "Evolução → procedimento SIGTAP", fixo: false, vazio: false },
  { key: "quantidade", label: "Quantidade", bloco: "Procedimento", pulso: "Regra do procedimento", fixo: true, vazio: false, max: 6, num: true },
  { key: "cid", label: "CID", bloco: "Procedimento", pulso: "Evolução → CID-10", fixo: true, vazio: true, max: 4 },
  { key: "carater_atendimento", label: "Caráter do atendimento", bloco: "Procedimento", pulso: "Regra do procedimento", fixo: true, vazio: true, max: 2, num: true },
  { key: "servico", label: "Serviço", bloco: "Procedimento", pulso: "Regra do procedimento", fixo: true, vazio: true, max: 3, num: true },
  { key: "classificacao", label: "Classificação", bloco: "Procedimento", pulso: "Regra do procedimento", fixo: true, vazio: true, max: 3, num: true },
  { key: "numero_autorizacao", label: "Nº de autorização", bloco: "Procedimento", pulso: "Consulta → nº da autorização/guia da prefeitura", fixo: true, vazio: true, max: 13 },
  { key: "cnpj", label: "CNPJ (OPM)", bloco: "Procedimento", pulso: "Só para órtese/prótese", fixo: true, vazio: true, max: 14, num: true },
];
const CAMPO = new Map(CAMPOS_MAPEAVEIS.map((c) => [c.key, c]));

/** Mapeamento que já vem pronto: tudo da Attria, com padrão onde o BPA costuma exigir. */
export function mapeamentoPadrao() {
  const m = {};
  for (const c of CAMPOS_MAPEAVEIS) m[c.key] = { origem: "pulso", valor: "" };
  m.carater_atendimento = { origem: "pulso", valor: "01" };
  m.quantidade = { origem: "pulso", valor: "1" };
  m.nacionalidade = { origem: "pulso", valor: "010" };
  m.situacao_rua = { origem: "fixo", valor: "N" };
  m.cnpj = { origem: "vazio", valor: "" };
  return m;
}

export const DESTINO_PADRAO = { nome: "SECRETARIA MUNICIPAL DE SAUDE", indicador: "M" };

/**
 * Dados do BPA de cada contrato com prefeitura (o contrato em si mora em
 * `contracts`, módulo Contratos: nome, CNPJ, serviços com preço, teto, vigência).
 */
export function ensurePrefeiturasSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bpa_contratos (
      contract_id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL,
      destino_nome TEXT NOT NULL DEFAULT '',
      destino_indicador TEXT NOT NULL DEFAULT 'M',
      municipio_ibge TEXT NOT NULL DEFAULT '',
      mapeamento_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
  `);
  for (const [table, col, def] of [
    ["appointments", "contract_id", "TEXT DEFAULT NULL"],
    ["appointments", "sus_autorizacao", "TEXT NOT NULL DEFAULT ''"],
    ["patients", "contract_id", "TEXT DEFAULT NULL"],
    ["bpa_remessas", "contract_id", "TEXT DEFAULT NULL"],
  ]) {
    const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
    if (exists && !db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
  }
}

function safeJson(v, fallback) {
  try { return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}

/** Junta o salvo com o padrão: campo novo no BPA já entra configurado. */
export function lerMapeamento(json) {
  const salvo = typeof json === "string" ? safeJson(json, {}) : json || {};
  const out = mapeamentoPadrao();
  for (const [k, v] of Object.entries(salvo)) {
    if (!CAMPO.has(k) || !v || typeof v !== "object") continue;
    out[k] = { origem: ["pulso", "fixo", "vazio"].includes(v.origem) ? v.origem : "pulso", valor: String(v.valor ?? "") };
  }
  return out;
}

const hasContracts = (db) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contracts'").get());
const SQL_PREFEITURA = "kind = 'convenio' AND client_type = 'prefeitura' AND status != 'cancelado'";

function formatPrefeitura(c, cfg) {
  const items = safeJson(c.items_json, []);
  const procedimentos = [...new Set(items.map((i) => String(i.sigtapCode || "").replace(/\D/g, "")).filter((x) => x.length === 10))];
  const destinoNome = cfg?.destino_nome || DESTINO_PADRAO.nome;
  const destinoIndicador = cfg?.destino_indicador || DESTINO_PADRAO.indicador;
  return {
    id: c.id,
    numero: c.number,
    nome: c.client_name || c.title,
    cnpj: c.client_doc || "",
    status: c.status,
    vigenciaInicio: c.starts_on || "",
    vigenciaFim: c.ends_on || "",
    tetoMensalCents: c.monthly_cap_cents || 0,
    procedimentos,
    destinoNome,
    destinoIndicador,
    municipioIbge: cfg?.municipio_ibge || "",
    mapeamento: lerMapeamento(cfg?.mapeamento_json),
    configurado: Boolean(cfg),
  };
}

/** Contratos com prefeitura (módulo Contratos), com os dados do BPA de cada um. */
export function listarPrefeituras(db, clinicId) {
  ensurePrefeiturasSchema(db);
  if (!hasContracts(db)) return [];
  const cfgs = new Map(db.prepare("SELECT * FROM bpa_contratos WHERE clinic_id = ?").all(clinicId).map((r) => [r.contract_id, r]));
  return db
    .prepare(`SELECT * FROM contracts WHERE clinic_id = ? AND ${SQL_PREFEITURA} ORDER BY status = 'ativo' DESC, client_name COLLATE NOCASE`)
    .all(clinicId)
    .map((c) => formatPrefeitura(c, cfgs.get(c.id)));
}

export function prefeituraPorId(db, clinicId, id) {
  ensurePrefeiturasSchema(db);
  if (!id || !hasContracts(db)) return null;
  const c = db.prepare(`SELECT * FROM contracts WHERE clinic_id = ? AND id = ? AND ${SQL_PREFEITURA}`).get(clinicId, String(id));
  if (!c) return null;
  return formatPrefeitura(c, db.prepare("SELECT * FROM bpa_contratos WHERE contract_id = ?").get(c.id));
}

const latin1 = (t) => [...t].every((c) => { const n = c.codePointAt(0) || 0; return n >= 32 && n <= 255; });
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Grava destino, município e mapeamento do BPA de um contrato com prefeitura. */
export function salvarConfigPrefeitura(db, clinicId, contractId, body) {
  const atual = prefeituraPorId(db, clinicId, contractId);
  if (!atual) return { error: "Contrato com prefeitura não encontrado.", status: 404 };
  const pick = (k, fallback) => (body[k] !== undefined ? body[k] : fallback);
  const destinoNome = semAcento(String(pick("destinoNome", atual.destinoNome)).trim()).toUpperCase();
  if (!destinoNome || destinoNome.length > 40 || !latin1(destinoNome)) {
    return { error: "Órgão de destino: até 40 letras, como no BPA Magnético (ex.: SECRETARIA MUNICIPAL DE SAUDE)." };
  }
  const destinoIndicador = String(pick("destinoIndicador", atual.destinoIndicador)).toUpperCase();
  if (!["M", "E"].includes(destinoIndicador)) return { error: "Gestão do destino: M (municipal) ou E (estadual)." };
  const municipioIbge = String(pick("municipioIbge", atual.municipioIbge)).replace(/\D/g, "");
  if (municipioIbge && ![6, 7].includes(municipioIbge.length)) return { error: "Código IBGE do município: 6 ou 7 números." };

  const mapeamento = lerMapeamento(pick("mapeamento", atual.mapeamento));
  for (const [k, v] of Object.entries(mapeamento)) {
    const c = CAMPO.get(k);
    if (v.origem === "fixo") {
      if (!c.fixo) return { error: `${c.label}: este campo vem de cada paciente/atendimento e não aceita valor fixo.` };
      const valor = String(v.valor || "").trim().toUpperCase();
      if (!valor) return { error: `${c.label}: informe o valor fixo.` };
      if (c.num && !/^\d+$/.test(valor)) return { error: `${c.label}: só números.` };
      if (c.max && valor.length > c.max) return { error: `${c.label}: no máximo ${c.max} caracteres.` };
      if (c.opcoes && !c.opcoes.includes(valor)) return { error: `${c.label}: use ${c.opcoes.join(" ou ")}.` };
      v.valor = valor;
    } else if (v.origem === "vazio") {
      if (!c.vazio) return { error: `${c.label} é obrigatório no BPA-I e não pode ficar vazio.` };
      v.valor = "";
    } else {
      const valor = String(v.valor || "").trim().toUpperCase();
      if (valor && ((c.num && !/^\d+$/.test(valor)) || (c.max && valor.length > c.max))) return { error: `${c.label}: valor padrão inválido.` };
      v.valor = c.fixo ? valor : "";
    }
  }
  db.prepare(`
    INSERT INTO bpa_contratos (contract_id, clinic_id, destino_nome, destino_indicador, municipio_ibge, mapeamento_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(contract_id) DO UPDATE SET destino_nome = excluded.destino_nome, destino_indicador = excluded.destino_indicador,
      municipio_ibge = excluded.municipio_ibge, mapeamento_json = excluded.mapeamento_json, updated_at = excluded.updated_at
  `).run(atual.id, clinicId, destinoNome, destinoIndicador, municipioIbge, JSON.stringify(mapeamento), new Date().toISOString());
  return { prefeitura: prefeituraPorId(db, clinicId, atual.id) };
}

/** Prefeitura padrão do paciente: contrato ativo e dentro da vigência no dia, ou null. */
export function contratoPadraoDoPaciente(db, clinicId, patientId, day) {
  ensurePrefeiturasSchema(db);
  if (!patientId || !hasContracts(db)) return null;
  const p = db.prepare("SELECT contract_id FROM patients WHERE id = ? AND clinic_id = ?").get(patientId, clinicId);
  if (!p?.contract_id) return null;
  const c = db.prepare("SELECT id, starts_on, ends_on FROM contracts WHERE id = ? AND clinic_id = ? AND kind = 'convenio' AND status = 'ativo'").get(p.contract_id, clinicId);
  if (!c) return null;
  if (day && ((c.starts_on && day < c.starts_on) || (c.ends_on && day > c.ends_on))) return null;
  return c.id;
}

/**
 * Aplica o mapeamento da prefeitura nos valores que a Attria montou.
 * Devolve os campos que ficaram por conta do mapeamento (as pendências deles saem).
 */
export function aplicarMapeamento(values, mapeamento) {
  const decididos = new Set();
  for (const [k, regra] of Object.entries(mapeamento || {})) {
    if (regra.origem === "vazio") {
      values[k] = null;
      decididos.add(k);
    } else if (regra.origem === "fixo") {
      values[k] = regra.valor;
      decididos.add(k);
    } else if (regra.valor && !values[k]) {
      values[k] = regra.valor;
    }
  }
  return decididos;
}

/** Auditoria do contrato: vigência, procedimento contratado. */
export function auditarContrato(prefeitura, { day, procedure }) {
  const issues = [];
  const alerts = [];
  if (prefeitura.vigenciaInicio && day < prefeitura.vigenciaInicio) {
    issues.push({ field: "contrato", label: "Vigência do contrato", message: `Atendimento antes do início do contrato (${prefeitura.vigenciaInicio.split("-").reverse().join("/")})`, fix: "contrato" });
  }
  if (prefeitura.vigenciaFim && day > prefeitura.vigenciaFim) {
    issues.push({ field: "contrato", label: "Vigência do contrato", message: `Atendimento depois do fim do contrato (${prefeitura.vigenciaFim.split("-").reverse().join("/")})`, fix: "contrato" });
  }
  if (procedure && prefeitura.procedimentos.length && !prefeitura.procedimentos.includes(procedure)) {
    alerts.push({ code: "FORA_DO_CONTRATO", severity: "glosa", title: "Fora do contrato", message: "Procedimento fora da tabela de serviços do contrato com esta prefeitura" });
  }
  return { issues, alerts };
}
