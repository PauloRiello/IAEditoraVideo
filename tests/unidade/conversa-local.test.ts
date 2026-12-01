// Conversa com servidor de modelos local recebendo a resposta aos poucos: sem o teto de 5
// minutos do fetch, com porcentagem e com erros ditos em português.

import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { conversarAosPoucos } from "../../src/servicos/conversa-local.ts";

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evento = (r: ServerResponse, dados: unknown) => r.write(`data: ${JSON.stringify(dados)}\n\n`);
const pedaco = (texto: string) => ({ choices: [{ delta: { content: texto } }] });

async function servidor(responder: (r: ServerResponse, corpo: Record<string, unknown>) => Promise<void> | void) {
  const corpos: Record<string, unknown>[] = [];
  const s = createServer((pedido, resposta) => {
    let bruto = "";
    pedido.on("data", (b) => (bruto += b));
    pedido.on("end", () => {
      const corpo = JSON.parse(bruto) as Record<string, unknown>;
      corpos.push(corpo);
      void responder(resposta, corpo);
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/chat/completions`;
  return { url, corpos, fechar: () => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}
const sse = (r: ServerResponse) => r.writeHead(200, { "content-type": "text/event-stream" });

test("junta a resposta, pede stream e informa a fração só avançando até 1", async () => {
  const s = await servidor(async (r) => {
    sse(r);
    evento(r, { prompt_progress: { total: 100, processed: 40 } });
    evento(r, { prompt_progress: { total: 100, processed: 100 } });
    for (const parte of ['{"a"', ": 1", "}"]) { evento(r, pedaco(parte)); await esperar(5); }
    r.end("data: [DONE]\n\n");
  });
  try {
    const fracoes: number[] = [];
    const texto = await conversarAosPoucos(s.url, {}, { messages: [] }, "A IA local", (f) => fracoes.push(f));
    assert.equal(texto, '{"a": 1}');
    assert.equal(s.corpos[0].stream, true);
    assert.ok(fracoes[0] > 0 && fracoes[0] <= 0.3, String(fracoes));
    for (let i = 1; i < fracoes.length; i++) assert.ok(fracoes[i] > fracoes[i - 1]);
    assert.equal(fracoes.at(-1), 1);
  } finally {
    await s.fechar();
  }
});

test("um modelo lento que segue respondendo não é cortado; um calado é, com motivo", async () => {
  // Demora 3 vezes o limite de silêncio no total, mas nunca fica calado por ele inteiro.
  const lento = await servidor(async (r) => {
    await esperar(150);
    sse(r);
    for (let i = 0; i < 6; i++) { evento(r, pedaco("x")); await esperar(150); }
    r.end("data: [DONE]\n\n");
  });
  const calado = await servidor(() => undefined);
  try {
    assert.equal(await conversarAosPoucos(lento.url, {}, {}, "A IA local", undefined, 300), "xxxxxx");
    await assert.rejects(conversarAosPoucos(calado.url, {}, {}, "A IA local", undefined, 200), /A IA local ficou \d+ minutos sem responder/);
  } finally {
    await lento.fechar();
    await calado.fechar();
  }
});

test("erros em português: recusa com motivo, fechou no meio, não atende", async () => {
  const recusa = await servidor((r) => { r.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "the request exceeds the available context size" } })); });
  const caiu = await servidor((r) => { sse(r); evento(r, pedaco("meio")); setTimeout(() => r.destroy(), 20); });
  try {
    await assert.rejects(conversarAosPoucos(recusa.url, {}, {}, "A IA local"), /A IA local respondeu 400: the request exceeds/);
    await assert.rejects(conversarAosPoucos(caiu.url, {}, {}, "A IA local"), /parou no meio da resposta|não está atendendo/);
  } finally {
    await recusa.fechar();
    await caiu.fechar();
  }
  await assert.rejects(conversarAosPoucos(recusa.url, {}, {}, "A IA local"), /A IA local não está atendendo em 127\.0\.0\.1/);
});

test("servidor que ignora stream e responde tudo de uma vez também serve", async () => {
  const s = await servidor((r) => { r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "ok" } }] })); });
  try {
    const fracoes: number[] = [];
    assert.equal(await conversarAosPoucos(s.url, {}, {}, "O Ollama", (f) => fracoes.push(f)), "ok");
    assert.deepEqual(fracoes, [1]);
  } finally {
    await s.fechar();
  }
});
