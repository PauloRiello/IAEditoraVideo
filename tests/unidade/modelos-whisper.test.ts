// Modelos do Whisper baixados pelo programa (com porcentagem, conferidos e continuando de onde
// pararam) e a porcentagem durante a transcrição.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { lerAndamentoDoWhisper, transcrever } from "../../Pipeline/transcription/whisper.ts";
import { montarCaminhos } from "../../src/infra/caminhos.ts";
import {
  baixarModeloDoWhisper, lerCatalogoDoWhisper, modeloDoWhisperDisponivel, pastaDoModeloDoWhisper, type CatalogoDoWhisper,
} from "../../src/servicos/modelos-whisper.ts";

const RAIZ = path.resolve(import.meta.dirname, "..", "..");
const temporarias: string[] = [];
after(() => {
  for (const pasta of temporarias) rmSync(pasta, { recursive: true, force: true });
});
function novaPasta(): string {
  const pasta = mkdtempSync(path.join(os.tmpdir(), "iaev-whisper-"));
  temporarias.push(pasta);
  return pasta;
}

function cenario(conteudos: Record<string, string> = { "config.json": "{}", "model.bin": "pesos ".repeat(20000) }) {
  const pasta = novaPasta();
  const caminhos = montarCaminhos(path.join(pasta, "dados"), path.join(pasta, "bib"), RAIZ);
  const arquivos = Object.entries(conteudos).map(([arquivo, conteudo]) => ({ arquivo, tamanho: Buffer.byteLength(conteudo), sha256: createHash("sha256").update(conteudo).digest("hex") }));
  const catalogo: CatalogoDoWhisper = { endereco: "-", modelos: { small: { repositorio: "teste/whisper-small", revisao: "abc", licenca: "mit", arquivos } } };
  return { pasta, caminhos, catalogo };
}

async function servir(conteudos: Record<string, string>) {
  const pedidos: string[] = [];
  const servidor = createServer((pedido, resposta) => {
    pedidos.push(pedido.url ?? "");
    const nome = decodeURIComponent((pedido.url ?? "").split("/").pop() ?? "");
    if (!(nome in conteudos)) { resposta.writeHead(404).end(); return; }
    resposta.writeHead(200).end(conteudos[nome]);
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", () => r()));
  return { endereco: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`, pedidos, fechar: () => new Promise<void>((r) => servidor.close(() => r())) };
}

test("o catálogo cobre todos os modelos oferecidos, com revisão, tamanho e SHA-256 fixados", () => {
  const catalogo = lerCatalogoDoWhisper(montarCaminhos(novaPasta(), novaPasta(), RAIZ));
  const rotas = readFileSync(path.join(RAIZ, "src", "interface", "rotas.ts"), "utf8");
  const oferecidos = JSON.parse((/MODELOS_DE_TRANSCRICAO = (\[[^\]]+\])/.exec(rotas) as RegExpExecArray)[1]) as string[];
  assert.deepEqual(Object.keys(catalogo.modelos).sort(), [...oferecidos].sort());
  for (const [nome, m] of Object.entries(catalogo.modelos)) {
    assert.match(m.revisao, /^[0-9a-f]{40}$/, nome);
    assert.equal(m.licenca, "mit", nome);
    assert.ok(m.arquivos.some((a) => a.arquivo === "model.bin") && m.arquivos.some((a) => a.arquivo === "config.json"), nome);
    for (const a of m.arquivos) assert.ok(/^[0-9a-f]{64}$/.test(a.sha256) && a.tamanho > 0, `${nome}/${a.arquivo}`);
  }
});

test("baixa o modelo com a porcentagem só avançando e não baixa de novo", async () => {
  const conteudos = { "config.json": "{}", "model.bin": "pesos ".repeat(20000) };
  const c = cenario(conteudos);
  const servidor = await servir(conteudos);
  try {
    assert.equal(modeloDoWhisperDisponivel(c.caminhos, "small", c.catalogo), null);
    const eventos: [string, number][] = [];
    const pasta = await baixarModeloDoWhisper(c.caminhos, "small", (e, f) => eventos.push([e, f]), { catalogo: c.catalogo, origem: servidor.endereco });
    assert.equal(pasta, pastaDoModeloDoWhisper(c.caminhos, "small"));
    assert.equal(readFileSync(path.join(pasta, "model.bin"), "utf8"), conteudos["model.bin"]);
    assert.equal(modeloDoWhisperDisponivel(c.caminhos, "small", c.catalogo), pasta);
    const fracoes = eventos.map(([, f]) => f);
    for (let i = 1; i < fracoes.length; i++) assert.ok(fracoes[i] >= fracoes[i - 1]);
    assert.equal(fracoes.at(-1), 1);
    assert.ok(eventos.some(([e]) => /Baixando o modelo "small" do Whisper: .* de /.test(e)), eventos.map(([e]) => e).join(" | "));

    const pedidos = servidor.pedidos.length;
    await baixarModeloDoWhisper(c.caminhos, "small", () => undefined, { catalogo: c.catalogo, origem: servidor.endereco });
    assert.equal(servidor.pedidos.length, pedidos);
  } finally {
    await servidor.fechar();
  }
});

test("arquivo que não confere é descartado e o modelo não fica marcado como pronto", async () => {
  const c = cenario();
  const servidor = await servir({ "config.json": "{}", "model.bin": "outro conteúdo" });
  try {
    await assert.rejects(baixarModeloDoWhisper(c.caminhos, "small", () => undefined, { catalogo: c.catalogo, origem: servidor.endereco }), /não conferem|diferente/);
    assert.equal(modeloDoWhisperDisponivel(c.caminhos, "small", c.catalogo), null);
    assert.equal(existsSync(path.join(pastaDoModeloDoWhisper(c.caminhos, "small"), "model.bin")), false);
  } finally {
    await servidor.fechar();
  }
});

test("instalação antiga: o modelo já no cache do faster-whisper é usado sem baixar", () => {
  const c = cenario();
  const instantaneo = path.join(c.caminhos.modelos, "whisper", "models--teste--whisper-small", "snapshots", "abc");
  mkdirSync(instantaneo, { recursive: true });
  writeFileSync(path.join(instantaneo, "model.bin"), "x");
  assert.equal(modeloDoWhisperDisponivel(c.caminhos, "small", c.catalogo), "small");
  assert.equal(modeloDoWhisperDisponivel(c.caminhos, "fora-do-catalogo", c.catalogo), "fora-do-catalogo");
});

test("lê as linhas de andamento do transcrever.py", () => {
  assert.equal(lerAndamentoDoWhisper('{"andamento": 0.42}'), 0.42);
  assert.equal(lerAndamentoDoWhisper('{"andamento": 1.7}'), 1);
  assert.equal(lerAndamentoDoWhisper('{"idioma": "pt", "texto": "andamento"}'), null);
  assert.equal(lerAndamentoDoWhisper('{"andamento": "x"}'), null);
  assert.equal(lerAndamentoDoWhisper("não é JSON"), null);
});

test("a transcrição informa a fração à medida que os trechos saem, sem voltar", { skip: process.platform === "win32" }, async () => {
  // Um "python" falso que fala como o transcrever.py (inclusive recomeçando, como na volta para o processador).
  const pasta = novaPasta();
  const python = path.join(pasta, "python");
  const resultado = { idioma: "pt", texto: "olá", tempoDeFalaSeg: 1, segmentos: [{ inicioSeg: 0, fimSeg: 1, texto: "olá" }] };
  writeFileSync(python, `#!/bin/sh\nprintf '%s\\n' '{"andamento": 0.25}' '{"andamento": 0.6}' '{"andamento": 0.1}' '{"andamento": 1}' '${JSON.stringify(resultado)}'\n`, { mode: 0o755 });
  const fracoes: number[] = [];
  const r = await transcrever("qualquer.mp4", { python, modelo: "small", dispositivo: "cpu", idioma: "", pastaDeModelos: pasta, aoAvancar: (f) => fracoes.push(f) });
  assert.deepEqual(fracoes, [0.25, 0.6, 1]);
  assert.deepEqual(r, resultado);
});
