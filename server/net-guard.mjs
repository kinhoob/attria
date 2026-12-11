// Porteiro das requisições que o servidor faz para endereços configurados pelas clínicas
// (gateways de WhatsApp): impede que alguém use a Attria para alcançar a rede interna (SSRF):
// o próprio computador, roteador, outros serviços da VPS e os metadados da nuvem (169.254.169.254).
//
// Como protege:
// - Lista de faixas bloqueadas montada com net.BlockList, que entende qualquer jeito de escrever o IP
//   (::ffff:7f00:1, ::ffff:127.0.0.1, 0x7f.1, 2130706433… tudo é 127.0.0.1).
// - A checagem do DNS acontece na hora de conectar (lookup próprio), então um domínio que responde
//   um IP público na checagem e um IP interno na conexão (DNS rebinding) também é barrado.
// - Cada redirecionamento passa de novo pelo porteiro; cabeçalhos de login não vão para outro site.
// - Só http/https, sem usuário:senha na URL, e com limite de tamanho da resposta.
//
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

// Duas listas separadas: o BlockList mistura IPv4 com regras IPv6 (::/96 pegaria 8.8.8.8).
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], // "esta rede"
  ['10.0.0.0', 8], // rede privada
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // o próprio computador
  ['169.254.0.0', 16], // link-local e metadados da nuvem
  ['172.16.0.0', 12], // rede privada (inclui a rede do Docker)
  ['192.0.0.0', 24], // reservado
  ['192.0.2.0', 24], // documentação
  ['192.88.99.0', 24], // relay 6to4
  ['192.168.0.0', 16], // rede privada
  ['198.18.0.0', 15], // testes de rede
  ['198.51.100.0', 24], // documentação
  ['203.0.113.0', 24], // documentação
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reservado e broadcast
]) blocked4.addSubnet(addr, bits, 'ipv4');
for (const [addr, bits] of [
  ['::', 96], // :: , ::1 e IPv4 "compatível" (::a.b.c.d)
  ['::ffff:0:0', 96], // IPv4 escrito como IPv6 (::ffff:127.0.0.1 / ::ffff:7f00:1)
  ['64:ff9b::', 96], // NAT64: leva para um IPv4 qualquer
  ['64:ff9b:1::', 48], // NAT64 local
  ['100::', 64], // descarte
  ['2001::', 32], // Teredo: túnel para IPv4
  ['2001:db8::', 32], // documentação
  ['2002::', 16], // 6to4: túnel para IPv4
  ['fc00::', 7], // rede privada IPv6
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (antigo)
  ['ff00::', 8], // multicast
]) blocked6.addSubnet(addr, bits, 'ipv6');

/** true se o IP for interno, reservado ou de túnel (ou nem for um IP válido). */
export function isPrivateAddress(ip) {
  const v = String(ip || '').trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  const family = net.isIP(v);
  if (family === 4) return blocked4.check(v, 'ipv4');
  if (family === 6) return blocked6.check(v, 'ipv6');
  return true;
}

function guardError(msg = 'Endereço interno ou privado não é permitido.') {
  const err = new Error(msg);
  err.code = 'PULSO_SSRF_BLOCKED';
  return err;
}

// Só para testes: trocar o DNS e marcar IPs como "públicos" sem depender da internet.
export const __netGuardTest = { lookup: null, allow: new Set() };

const isBlocked = (ip) => !__netGuardTest.allow.has(ip) && isPrivateAddress(ip);

/** Resolve o nome e só devolve se TODOS os endereços forem públicos. */
function resolvePublic(hostname, callback) {
  const lookup = __netGuardTest.lookup || dns.lookup;
  lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err);
    const list = (Array.isArray(addrs) ? addrs : [{ address: addrs, family: net.isIP(addrs) }]).filter((a) => a?.address);
    if (!list.length) return callback(guardError('Não foi possível resolver o endereço.'));
    if (list.some((a) => isBlocked(a.address))) return callback(guardError());
    callback(null, list);
  });
}

// lookup usado na hora da conexão: o IP conferido é o mesmo IP conectado.
function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  resolvePublic(hostname, (err, list) => {
    if (err) return callback(err);
    const wanted = options?.family === 4 || options?.family === 6 ? list.filter((a) => a.family === options.family) : list;
    const pick = wanted.length ? wanted : list;
    if (options?.all) return callback(null, pick);
    callback(null, pick[0].address, pick[0].family);
  });
}

function parseChecked(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw guardError('URL inválida.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw guardError('Só endereços http(s) são permitidos.');
  if (u.username || u.password) throw guardError('URL com usuário e senha não é permitida.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw guardError('URL sem endereço.');
  if (net.isIP(host) && isBlocked(host)) throw guardError();
  return u;
}

/** Lança erro se a URL não for http(s) pública. Confere também o DNS (a conexão confere de novo). */
export async function assertPublicUrl(raw) {
  const u = parseChecked(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(host)) {
    await new Promise((resolve, reject) => resolvePublic(host, (err) => (err ? reject(err) : resolve())));
  }
  return u;
}

const SENSITIVE_HEADERS = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'apikey'];

function requestOnce(u, { method, headers, body, signal, maxBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method, headers, lookup: guardedLookup, signal, timeout: timeoutMs, agent: false }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          const err = guardError(`Resposta grande demais (limite de ${Math.round(maxBytes / 1024)} KB).`);
          reject(err);
          req.destroy(err);
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ res, buffer: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(guardError('Tempo esgotado ao acessar o endereço.')));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

/**
 * fetch seguro para URL vinda de fora. Só acessa endereço público, confere o IP na hora da conexão,
 * confere cada redirecionamento e limita o tamanho da resposta.
 * Devolve { res, url }: res é um Response normal (res.ok, res.status, res.headers, res.text(), res.json()).
 * Opções extras: maxRedirects (5), maxBytes (5 MB), timeoutMs (15 s), allowHosts (lista de hosts permitidos).
 */
export async function safeFetch(url, init = {}) {
  const { maxRedirects = 5, maxBytes = 5 * 1024 * 1024, timeoutMs = 15000, allowHosts = null, signal } = init;
  let method = String(init.method || 'GET').toUpperCase();
  let body = init.body ?? null;
  let headers = Object.fromEntries(new Headers(init.headers || {}).entries());
  let current = parseChecked(url);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (allowHosts && !allowHosts.includes(current.hostname)) throw guardError(`Endereço fora do permitido: ${current.hostname}.`);
    const { res, buffer } = await requestOnce(current, { method, headers, body, signal, maxBytes, timeoutMs });
    const status = res.statusCode || 0;
    const location = res.headers.location;
    if (status >= 300 && status < 400 && location) {
      res.resume();
      const next = parseChecked(new URL(location, current).toString());
      if (next.origin !== current.origin) {
        for (const h of SENSITIVE_HEADERS) delete headers[h];
      }
      if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
        method = 'GET';
        body = null;
        delete headers['content-type'];
        delete headers['content-length'];
      }
      current = next;
      continue;
    }
    const outHeaders = new Headers();
    for (const [k, v] of Object.entries(res.headers)) {
      if (v == null) continue;
      for (const item of Array.isArray(v) ? v : [v]) outHeaders.append(k, String(item));
    }
    const nullBody = [101, 204, 205, 304].includes(status) || method === 'HEAD';
    const response = new Response(nullBody ? null : buffer, {
      status: status >= 200 && status <= 599 ? status : 502,
      statusText: res.statusMessage || '',
      headers: outHeaders,
    });
    return { res: response, url: current.toString() };
  }
  throw guardError('Redirecionamentos demais.');
}
