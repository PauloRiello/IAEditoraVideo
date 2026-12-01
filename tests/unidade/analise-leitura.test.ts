// Correções da leitura das referências: transição mista, regras sem cópia da fala, leitura
// visual sem repetição, grade de medição na orientação do vídeo e proporção legível.

import assert from "node:assert/strict";
import { test } from "node:test";
import { proporcaoLegivel } from "../../Pipeline/analysis/ferramentas.ts";
import { semCopiaDaFala, semRepeticoes } from "../../Pipeline/analysis/interpretacao.ts";
import { derivarRegras } from "../../Pipeline/analysis/regras.ts";
import { gradeDeMedicao } from "../../Pipeline/analysis/visual.ts";

const vazio = { valor: null, base: "nao-avaliado", confianca: 0, metodo: "" };

function regraDeTransicao(cortes: number, graduais: number, fades: number) {
  const visual = new Proxy({ tiposDeTransicao: { valor: { "corte-seco": cortes, gradual: graduais, "fade-preto": fades }, base: "observado", confianca: 0.75, metodo: "" }, transicoes: [] }, {
    get: (alvo, chave) => (chave in alvo ? (alvo as Record<string | symbol, unknown>)[chave] : vazio),
  });
  const narrativa = new Proxy({}, { get: () => vazio });
  const regras = derivarRegras({ tecnico: { duracaoSeg: 60 }, visual, audio: null, narrativa } as never);
  return regras.find((r) => r.categoria === "transicoes" && r.chave === "tipo-predominante");
}

test("transição mista não manda usar dissoluções como padrão (o caso real: 6 cortes, 2 suaves)", () => {
  const misto = regraDeTransicao(6, 1, 1);
  assert.equal(misto?.valor, "misto");
  assert.match(misto?.exemplo ?? "", /^Usar corte seco na maior parte/);
  assert.match(regraDeTransicao(10, 0, 0)?.exemplo ?? "", /^Usar corte seco como padrão/);
  assert.match(regraDeTransicao(2, 3, 1)?.exemplo ?? "", /^Usar dissoluções ou fades/);
});

test("regras sem frases copiadas da fala da referência", () => {
  const falas = ["Salve rapaziada! Se liga só nesse sistema completo de HUD aqui na Nacional.", "Se liga na novidade que acabou de chegar aqui na Lisboa", "E aí, tá esperando o que pra adquirir?"];
  assert.equal(
    semCopiaDaFala("Comece o vídeo com uma frase direta e envolvente para capturar atenção imediatamente. Exemplo: 'Salve rapaziada!' + produto destacado.", falas),
    "Comece o vídeo com uma frase direta e envolvente para capturar atenção imediatamente.",
  );
  assert.equal(semCopiaDaFala("Use frases como 'Se liga na novidade que acabou de chegar' para criar curiosidade e engajamento no início.", falas), "");
  assert.equal(semCopiaDaFala("Use perguntas retóricas como “E aí, tá esperando o que pra adquirir?” para criar pressão positiva.", falas), "");
  // Sem aspas, seis palavras seguidas iguais às faladas também é cópia.
  assert.equal(semCopiaDaFala("Abra dizendo se liga só nesse sistema completo de HUD. Depois mostre o menu.", falas), "Depois mostre o menu.");
  // Princípio sem cópia fica como está, inclusive com aspas que não vêm da fala.
  const principio = "Termine com uma chamada para ação direta. Use um verbo como 'garanta' no final.";
  assert.equal(semCopiaDaFala(principio, falas), principio);
  assert.equal(semCopiaDaFala(principio, []), principio);
});

test("leitura visual: cada observação aparece uma vez", () => {
  assert.equal(semRepeticoes("Câmera fixa em plano médio. Câmera fixa em plano médio. Câmera fixa em plano médio."), "Câmera fixa em plano médio.");
  assert.equal(semRepeticoes("Texto em destaque. texto em destaque! Legenda amarela"), "Texto em destaque. Legenda amarela.");
  assert.equal(semRepeticoes(["Close do personagem", "Plano geral", "Close do personagem."]), "Close do personagem. Plano geral.");
  assert.equal(semRepeticoes("   "), null);
  assert.equal(semRepeticoes(42), null);
});

test("grade de medição na orientação do vídeo", () => {
  assert.deepEqual(gradeDeMedicao({ largura: 540, altura: 960 }), { L: 36, A: 64 });
  assert.deepEqual(gradeDeMedicao({ largura: 1920, altura: 1080 }), { L: 64, A: 36 });
  assert.deepEqual(gradeDeMedicao({ largura: 1080, altura: 1080 }), { L: 64, A: 36 });
});

test("proporção legível", () => {
  assert.equal(proporcaoLegivel(1276, 720), "≈16:9");
  assert.equal(proporcaoLegivel(1920, 1080), "16:9");
  assert.equal(proporcaoLegivel(540, 960), "9:16");
  assert.equal(proporcaoLegivel(2560, 1080), "≈21:9");
  assert.equal(proporcaoLegivel(1080, 1350), "4:5");
  assert.equal(proporcaoLegivel(1000, 313), "3.19:1");
  assert.equal(proporcaoLegivel(0, 720), "?");
});
