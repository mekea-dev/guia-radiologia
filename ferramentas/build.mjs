#!/usr/bin/env node
// Painel de Estudos · Odontologia — monta as páginas protegidas por senha.
//
//   node ferramentas/build.mjs            gera index.html e <guia>/index.html (cifrados)
//   node ferramentas/build.mjs --servir   gera e serve em http://localhost:8080, refazendo ao salvar em src/
//   node ferramentas/build.mjs --extrair  decifra as páginas publicadas para src-recuperado/ (resgate das fontes)
//
// Fontes em texto claro:  src/          (fora do Git: o repositório é público)
// Usuários e senhas:      senhas.json   (fora do Git)
//   { "gabi": { "senha": "...", "papel": "admin", "token": "github_pat_..." }, "estudo": { "senha": "...", "papel": "estudo" } }
//   "token" é opcional e só vale para o admin: vai dentro do envelope cifrado dele, então qualquer aparelho que entrar
//   como admin já consegue enviar imagens sem colar nada. Como o site é público, esse token só fica protegido pela senha
//   do admin: por isso, com token, a senha precisa ter pelo menos 14 caracteres.
// Variáveis opcionais: PAINEL_SENHAS (outro arquivo de senhas), PAINEL_SAIDA (gravar as páginas em outra pasta, para
//   testes sem mexer nas publicadas), PAINEL_USUARIO / PAINEL_SENHA (para --extrair sem senhas.json).
//
// Como funciona: cada página é cifrada com uma chave aleatória (AES-256-GCM). Essa chave é guardada uma vez
// por usuário, "embrulhada" com a chave derivada da senha dele (PBKDF2-SHA256). O navegador repete a derivação,
// abre o envelope (que também traz o papel e, no admin, o token) e decifra a página.
// Papel `estudo` só vê; escrever no site exige o token do GitHub, que só o admin recebe.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, watch } from "node:fs";
import { createServer } from "node:http";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import assert from "node:assert/strict";

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(RAIZ, "src");
const SAIDA = process.env.PAINEL_SAIDA ? resolve(process.env.PAINEL_SAIDA) : RAIZ;
const ARQ_SENHAS = process.env.PAINEL_SENHAS ? resolve(process.env.PAINEL_SENHAS) : join(RAIZ, "senhas.json");
const ITER = 600_000; // PBKDF2-SHA256 (recomendação OWASP); o navegador refaz a conta a cada login
const SENHA_MIN_COM_TOKEN = 14;
const b64 = (b) => Buffer.from(b).toString("base64");
const sai = (m) => { console.error("ERRO: " + m); process.exit(1); };

function lerUsuarios() {
  if (!existsSync(ARQ_SENHAS)) sai('falta o arquivo senhas.json, ex.: { "gabi": { "senha": "...", "papel": "admin" }, "estudo": { "senha": "...", "papel": "estudo" } }');
  let cru;
  // o Bloco de Notas e o PowerShell podem gravar uma marca invisível (BOM) no começo do arquivo: ignora
  try { cru = JSON.parse(readFileSync(ARQ_SENHAS, "utf8").replace(/^﻿/, "")); } catch { sai("senhas.json não é um JSON válido (confira vírgulas e aspas)"); }
  const lista = Object.entries(cru).map(([nome, u]) => ({
    nome: nome.trim().toLowerCase(),
    senha: String(u.senha ?? "").trim().normalize("NFC"),
    papel: u.papel,
    token: u.token ? String(u.token).trim() : "",
  }));
  const vistos = new Set();
  for (const u of lista) {
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(u.nome)) sai(`usuário "${u.nome}": comece com letra ou número e use só letras minúsculas, números, ponto, hífen ou sublinhado`);
    if (vistos.has(u.nome)) sai(`usuário repetido: ${u.nome}`);
    vistos.add(u.nome);
    if (!["admin", "estudo"].includes(u.papel)) sai(`usuário "${u.nome}": o papel deve ser "admin" ou "estudo"`);
    if (!u.senha) sai(`usuário "${u.nome}" está sem senha`);
    if (u.token) {
      if (u.papel !== "admin") sai(`usuário "${u.nome}": só o perfil admin pode ter token`);
      if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(u.token)) sai(`usuário "${u.nome}": o token não parece um token do GitHub (começa com github_pat_ ou ghp_)`);
      if (u.senha.length < SENHA_MIN_COM_TOKEN) sai(`usuário "${u.nome}": com token embutido a senha precisa ter pelo menos ${SENHA_MIN_COM_TOKEN} caracteres (de preferência uma frase de 4 ou 5 palavras). O token fica dentro do site público, protegido só por essa senha; se ela for curta, qualquer pessoa a descobre offline e ganha acesso de escrita ao repositório.`);
    } else if (u.senha.length < 8) console.warn(`AVISO: a senha de "${u.nome}" é curta; como o site é público, qualquer pessoa pode tentar adivinhá-la offline.`);
  }
  if (!lista.some((u) => u.papel === "admin")) sai('é preciso pelo menos um usuário com papel "admin"');
  return lista;
}

// sal fixo por usuário: quem já entrou continua logado depois de um novo deploy
const derivar = (u) => {
  const salt = createHash("sha256").update("painel-estudos-odontologia|" + u.nome).digest().subarray(0, 16);
  return { salt, chave: pbkdf2Sync(u.senha, salt, ITER, 32, "sha256") };
};

// AES-256-GCM com IV aleatório; "c" = cifrado + etiqueta de 16 bytes (mesmo formato do WebCrypto no navegador)
function cifrar(chave, dados) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", chave, iv);
  return { i: b64(iv), c: b64(Buffer.concat([c.update(dados), c.final(), c.getAuthTag()])) };
}
function decifrar(chave, { i, c }) {
  const buf = Buffer.from(c, "base64");
  const d = createDecipheriv("aes-256-gcm", chave, Buffer.from(i, "base64"));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]);
}

// <!--include:arquivo--> (relativo a src/, sem sair dela) e {{raiz}} (caminho até a raiz do site)
function incluir(texto, vars) {
  return texto
    .replace(/<!--include:([\w./-]+)-->/g, (_, nome) => {
      const alvo = resolve(SRC, nome), rel = relative(SRC, alvo);
      if (rel.startsWith("..") || isAbsolute(rel)) sai(`include fora de src/: ${nome}`);
      return incluir(readFileSync(alvo, "utf8"), vars);
    })
    .replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));
}

// cada pasta de src/ com um index.html vira uma página; arquivos e pastas começando com "_" são só peças
function paginas(dir = SRC, base = "") {
  const achadas = [];
  for (const nome of readdirSync(dir)) {
    const p = join(dir, nome);
    if (statSync(p).isDirectory()) { if (!nome.startsWith("_")) achadas.push(...paginas(p, base + nome + "/")); }
    else if (nome === "index.html") achadas.push(base + "index.html");
  }
  return achadas;
}

function montar(pagina, us, ks, gate) {
  const prof = pagina.split("/").length - 1;
  const vars = { raiz: prof ? "../".repeat(prof) : "./" };
  const html = incluir(readFileSync(join(SRC, pagina), "utf8"), vars);
  const portao = incluir(gate, vars);
  if (!portao.includes("/*DADOS*/null")) sai("ferramentas/login.html perdeu o marcador /*DADOS*/null");
  const K = randomBytes(32);
  const envelopes = {};
  for (const u of us) {
    const conteudo = { k: b64(K), papel: u.papel, ...(u.token ? { token: u.token } : {}) };
    envelopes[u.nome] = { s: b64(ks[u.nome].salt), ...cifrar(ks[u.nome].chave, JSON.stringify(conteudo)) };
  }
  const saida = portao.replace("/*DADOS*/null", () => JSON.stringify({ iter: ITER, u: envelopes, p: cifrar(K, html) }));

  // auto-verificação sobre o TEXTO QUE SERÁ GRAVADO: cada usuário abre a página e recebe o papel (e o token) certos
  const m = /var D = (\{.*?\});\r?\n/.exec(saida);
  assert.ok(m, `${pagina}: a saída não tem os dados de acesso (var D)`);
  const D = JSON.parse(m[1]);
  assert.equal(D.iter, ITER, "iterações");
  for (const u of us) {
    assert.equal(D.u[u.nome].s, b64(ks[u.nome].salt), `sal de ${u.nome}`);
    const env = JSON.parse(decifrar(ks[u.nome].chave, D.u[u.nome]));
    assert.equal(env.papel, u.papel, `papel de ${u.nome}`);
    assert.equal(env.token ?? "", u.token, `token de ${u.nome}`);
    assert.equal(decifrar(Buffer.from(env.k, "base64"), D.p).toString("utf8"), html, `conteúdo de ${pagina} para ${u.nome}`);
  }
  // nada em texto claro: nenhuma linha própria da página (que não esteja no portão) nem token algum pode aparecer na saída
  const proprias = html.split("\n").filter((l) => l.length > 60 && !portao.includes(l));
  assert.ok(proprias.length > 0 && !proprias.some((l) => saida.includes(l)), `${pagina}: texto claro na saída`);
  for (const u of us) if (u.token) assert.ok(!saida.includes(u.token), `${pagina}: token em texto claro`);

  mkdirSync(dirname(join(SAIDA, pagina)), { recursive: true });
  writeFileSync(join(SAIDA, pagina), saida);
  return saida.length;
}

function construir(us, ks) {
  const gate = readFileSync(join(RAIZ, "ferramentas", "login.html"), "utf8");
  const lista = paginas();
  if (!lista.includes("index.html")) sai("falta src/index.html");
  for (const p of lista) console.log(`  ${p.padEnd(26)} ${(montar(p, us, ks, gate) / 1024).toFixed(0)} KB`);
}

// resgate: se src/ se perder, as páginas publicadas se abrem de volta com usuário e senha do admin
// (PAINEL_USUARIO e PAINEL_SENHA dispensam o senhas.json, que se perderia junto com src/)
function extrair() {
  let nome, senha;
  if (process.env.PAINEL_SENHA) { nome = (process.env.PAINEL_USUARIO || "gabi").trim().toLowerCase(); senha = process.env.PAINEL_SENHA.trim().normalize("NFC"); }
  else { const u = lerUsuarios().find((x) => x.papel === "admin"); nome = u.nome; senha = u.senha; }
  const achadas = [];
  (function andar(dir, base) {
    for (const n of readdirSync(dir)) {
      if ([".git", "src", "src-recuperado", "ferramentas", "node_modules", ".impeccable", ".claude"].includes(n)) continue;
      const p = join(dir, n);
      if (statSync(p).isDirectory()) andar(p, base + n + "/");
      else if (n === "index.html") achadas.push(base + n);
    }
  })(RAIZ, "");
  for (const pagina of achadas) {
    const m = /var D = (\{.*?\});\r?\n/.exec(readFileSync(join(RAIZ, pagina), "utf8"));
    if (!m) { console.warn(`  ignorado (não é uma página cifrada): ${pagina}`); continue; }
    const D = JSON.parse(m[1]);
    const e = Object.hasOwn(D.u, nome) ? D.u[nome] : null;
    if (!e) { console.warn(`  ignorado: ${pagina} não tem o usuário "${nome}"`); continue; }
    let env;
    try { env = JSON.parse(decifrar(pbkdf2Sync(senha, Buffer.from(e.s, "base64"), D.iter, 32, "sha256"), e)); }
    catch { console.warn(`  ignorado: senha não abre ${pagina}`); continue; }
    const destino = join(RAIZ, "src-recuperado", pagina);
    mkdirSync(dirname(destino), { recursive: true });
    writeFileSync(destino, decifrar(Buffer.from(env.k, "base64"), D.p));
    console.log("  recuperado: src-recuperado/" + pagina);
  }
}

// servidor de desenvolvimento: só entrega as páginas geradas (lista fechada), só para localhost
function servir(porta) {
  const host = new RegExp(`^(localhost|127\\.0\\.0\\.1):${porta}$`);
  createServer((req, res) => {
    try {
      if (!host.test(req.headers.host ?? "")) { res.writeHead(403).end("host não permitido"); return; }
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p.endsWith("/")) p += "index.html";
      const rel = p.slice(1);
      if (!paginas().includes(rel)) { res.writeHead(404).end("não encontrado"); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(readFileSync(join(SAIDA, rel)));
    } catch { res.writeHead(400).end("pedido inválido"); }
  }).listen(porta, "127.0.0.1", () => console.log(`\nAbra http://localhost:${porta}/  (Ctrl+C para parar; refaz sozinho ao salvar em src/)`));
}

const args = new Set(process.argv.slice(2));
if (args.has("--extrair")) extrair();
else {
  const us = lerUsuarios();
  console.log("Usuários: " + us.map((u) => `${u.nome} (${u.papel}${u.token ? ", com token embutido" : ""})`).join(", ") + "\nPáginas:");
  const ks = Object.fromEntries(us.map((u) => [u.nome, derivar(u)]));
  construir(us, ks);
  if (args.has("--servir")) {
    let t;
    const refazer = () => { clearTimeout(t); t = setTimeout(() => { try { construir(us, ks); } catch (e) { console.error(e.message); } }, 150); };
    watch(SRC, { recursive: true }, refazer);
    watch(join(RAIZ, "ferramentas", "login.html"), refazer);
    servir(8080);
  }
}
