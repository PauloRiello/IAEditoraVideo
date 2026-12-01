// Leitura do manual da marca: interpretação do texto (sem Python) e leitura real do PDF (com o
// Python do ambiente de desenvolvimento, pulada se ele não existir).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { execFileSync as rodar } from "node:child_process";
import {
  acharLogoNaPagina, extrairCores, extrairNomesDeFontes, lerManual, manualSemTexto, ordenarCandidatasALogo, recortarLogosDasPaginas, sugestoesDaLeitura,
} from "../../Pipeline/brand/manual.ts";
import { pythonDoAmbiente, montarCaminhos } from "../../src/infra/caminhos.ts";
import { manualDeMarca, manualSemCodigos, manualSoImagem, paginaComoImagem } from "./apoio/pdf.ts";

const RAIZ = path.resolve(import.meta.dirname, "..", "..");
const PYTHON = pythonDoAmbiente(montarCaminhos(path.join(os.tmpdir(), "iaev-sem-dados"), os.tmpdir(), RAIZ));
const temPdf = PYTHON !== null && (() => {
  try {
    execFileSync(PYTHON, ["-c", "import pypdfium2, pypdf"]);
    return true;
  } catch {
    return false;
  }
})();
const temporarias: string[] = [];
after(() => {
  for (const pasta of temporarias) rmSync(pasta, { recursive: true, force: true });
});
function novaPasta(): string {
  const pasta = mkdtempSync(path.join(os.tmpdir(), "iaev-manual-"));
  temporarias.push(pasta);
  return pasta;
}

test("extrai cores escritas, com papel e página", () => {
  const cores = extrairCores([
    { numero: 1, texto: "Cor primária: #1A2B3C\nCor de destaque RGB 255 200 0\nR: 10 G: 20 B: 30" },
    { numero: 2, texto: "Cor secundária CMYK 0 100 100 0 e de novo #1a2b3c, Pantone 286 C" },
  ]);
  assert.deepEqual(cores, [
    { hex: "#1A2B3C", papel: "primaria", base: "observado", fonte: "manual, página 1" },
    { hex: "#FFC800", papel: "destaque", base: "observado", fonte: "manual, página 1" },
    { hex: "#0A141E", papel: null, base: "observado", fonte: "manual, página 1" },
    { hex: "#FF0000", papel: "secundaria", base: "observado", fonte: "manual, página 2 (convertido de CMYK)" },
  ]);
  assert.deepEqual(extrairCores([{ numero: 1, texto: "#ABC e cor 300 0 0 não é RGB" }]).map((c) => c.hex), ["#AABBCC"]);
});

test("nomes de fontes sem peso e sem fontes do sistema", () => {
  const fontes = extrairNomesDeFontes(
    [{ numero: 3, texto: "Tipografia de títulos: Montserrat\nFonte de texto: Open Sans." }],
    [{ nome: "Montserrat-Bold", pagina: 3 }, { nome: "Helvetica", pagina: 1 }, { nome: "OpenSans,Regular", pagina: 3 }, { nome: "Lato-Italic", pagina: 5 }, { nome: "ZapfDingbats", pagina: 1 }],
  );
  assert.deepEqual(fontes, [
    { nome: "Montserrat", pagina: 3, papel: "titulos" },
    { nome: "Open Sans", pagina: 3, papel: "texto" },
    { nome: "Lato", pagina: 5, papel: null },
  ]);
});

test("ordena candidatas a logo e descarta miniaturas e fotos de página inteira", () => {
  const base = { transparencia: false, fracaoDaPagina: 0.05 };
  const ordem = ordenarCandidatasALogo([
    { arquivo: "foto.png", pagina: 1, largura: 2000, altura: 1500, ...base, fracaoDaPagina: 0.95 },
    { arquivo: "icone.png", pagina: 1, largura: 32, altura: 32, ...base },
    { arquivo: "tarde.png", pagina: 7, largura: 400, altura: 200, ...base },
    { arquivo: "logo.png", pagina: 2, largura: 400, altura: 160, ...base, transparencia: true },
    { arquivo: "faixa.png", pagina: 1, largura: 3000, altura: 100, ...base },
    { arquivo: "cedo.png", pagina: 1, largura: 300, altura: 300, ...base },
  ]);
  assert.deepEqual(ordem.map((i) => i.arquivo), ["logo.png", "cedo.png", "tarde.png", "faixa.png"]);
});

test("lê o manual inteiro com porcentagem por página", { skip: !temPdf }, async () => {
  const pasta = novaPasta();
  const pdf = path.join(pasta, "manual.pdf");
  writeFileSync(pdf, manualDeMarca());
  const eventos: [string, number][] = [];
  const s = await lerManual(pdf, { pasta: path.join(pasta, "saida"), python: PYTHON as string, aoAvancar: (e, f) => eventos.push([e, f]) });
  assert.deepEqual(s.cores.map((c) => [c.hex, c.papel]), [["#1A2B3C", "primaria"], ["#FFC800", "destaque"], ["#FF0000", "secundaria"]]);
  assert.ok(s.cores.every((c) => c.base === "observado"));
  assert.ok(s.fontes.some((f) => f.nome === "Montserrat"), JSON.stringify(s.fontes));
  assert.ok(s.logos.length >= 1 && existsSync(s.logos[0].arquivo) && s.logos[0].pagina === 1 && s.logos[0].base === "estimado", JSON.stringify(s.logos));
  assert.deepEqual(s.avisos, []);
  const fracoes = eventos.map(([, f]) => f);
  for (let i = 1; i < fracoes.length; i++) assert.ok(fracoes[i] >= fracoes[i - 1]);
  assert.ok(eventos.some(([e]) => /página 2 de 2/.test(e)), eventos.map(([e]) => e).join(" | "));
  assert.equal(fracoes.at(-1), 1);
});

test("manual sem códigos de cor: cores medidas, estimadas, com aviso", { skip: !temPdf }, async () => {
  const pasta = novaPasta();
  const pdf = path.join(pasta, "manual.pdf");
  writeFileSync(pdf, manualSemCodigos());
  const s = await lerManual(pdf, { pasta: path.join(pasta, "saida"), python: PYTHON as string, aoAvancar: () => undefined });
  assert.ok(s.cores.length >= 1);
  assert.ok(s.cores.every((c) => c.base === "estimado" && c.fonte === "medida nas páginas"));
  assert.equal(s.cores[0].hex, "#FF0000");
  assert.deepEqual(s.avisos, ["Nenhum código de cor escrito no manual: cores medidas nas páginas.", "Nenhuma imagem do manual parece um logo: envie o arquivo do logo."]);
});

test("PDF com senha ou que não é PDF: erro claro, sem exceção crua", { skip: !temPdf }, async () => {
  const pasta = novaPasta();
  const aberto = path.join(pasta, "aberto.pdf");
  writeFileSync(aberto, manualSemCodigos());
  const cifrado = path.join(pasta, "cifrado.pdf");
  execFileSync(PYTHON as string, ["-c", `from pypdf import PdfReader, PdfWriter\nw = PdfWriter(clone_from=PdfReader(${JSON.stringify(aberto)}))\nw.encrypt("segredo")\nw.write(${JSON.stringify(cifrado)})`]);
  const falso = path.join(pasta, "falso.pdf");
  writeFileSync(falso, "isto é um texto, não um PDF");
  const opcoes = { pasta: path.join(pasta, "saida"), python: PYTHON as string, aoAvancar: () => undefined };
  await assert.rejects(lerManual(cifrado, opcoes), (e: Error & { codigo?: string }) => e.codigo === "manual-senha" && /senha/.test(e.message) && /à mão/.test(e.message));
  await assert.rejects(lerManual(falso, opcoes), (e: Error & { codigo?: string }) => e.codigo === "manual-invalido" && /não é um PDF/.test(e.message));
});

test("o pypdf falhar (ex.: AES-256 sem a biblioteca de criptografia) não vira 'não é PDF'", { skip: !temPdf }, async () => {
  const pasta = novaPasta();
  const pdf = path.join(pasta, "manual.pdf");
  writeFileSync(pdf, manualDeMarca());
  // Um pypdf falso no caminho do Python, que falha como o verdadeiro falha com AES-256.
  const falso = path.join(pasta, "falsos", "pypdf");
  mkdirSync(path.join(falso, "errors"), { recursive: true });
  writeFileSync(path.join(falso, "__init__.py"), "class PdfReader:\n    def __init__(self, *a, **k):\n        raise Exception('cryptography>=3.1 is required for AES algorithm')\n");
  writeFileSync(path.join(falso, "errors", "__init__.py"), "class PdfReadError(Exception):\n    pass\n");
  const antes = process.env.PYTHONPATH;
  process.env.PYTHONPATH = path.join(pasta, "falsos");
  try {
    const s = await lerManual(pdf, { pasta: path.join(pasta, "saida"), python: PYTHON as string, aoAvancar: () => undefined });
    assert.equal(s.cores[0].hex, "#1A2B3C");
  } finally {
    if (antes === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = antes;
  }
});

/** Grava a página sintética como PNG (FFmpeg), para os testes sem Python. */
function paginaPng(pasta: string): string {
  const bruto = path.join(pasta, "pagina.rgb"), png = path.join(pasta, "pagina.png");
  writeFileSync(bruto, paginaComoImagem());
  rodar("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "960x540", "-i", bruto, "-frames:v", "1", png]);
  return png;
}

test("manual sem texto selecionável é reconhecido", () => {
  assert.equal(manualSemTexto([{ numero: 1, texto: "" }, { numero: 2, texto: " \n " }]), true);
  assert.equal(manualSemTexto([{ numero: 1, texto: "Cor primária: #1A2B3C" }]), false);
});

test("cores lidas pela IA local só entram conferidas na amostra da página (ou com HEX e RGB iguais)", async () => {
  const pasta = novaPasta();
  const paginas = [{ arquivo: paginaPng(pasta), pagina: 8 }];
  const r = await sugestoesDaLeitura({
    cores: [
      { pagina: 8, nome: "Grafite", hex: "#262628", rgb: "38 / 38 / 40" },
      { pagina: 8, nome: "Cinza Apoio", hex: "BDBDBA" },
      { pagina: 8, nome: "Inventada", hex: "#FF00AA" },
      { pagina: 8, nome: "Escrita duas vezes", hex: "#123456", rgb: [18, 52, 86] },
      { pagina: 8, nome: "Grafite de novo", hex: "#262628" },
      { pagina: 8, nome: "Sem código" },
    ],
    fontes: [{ pagina: 11, nome: "INTER", uso: "Tipografia de apoio" }, { pagina: 11, nome: "Helvetica" }, { pagina: 11, nome: "Inter" }, { nome: 42 }],
  }, paginas);
  assert.deepEqual(r.cores.map((c) => c.hex), ["#262628", "#BDBDBA", "#123456"]);
  assert.ok(r.cores.every((c) => c.base === "estimado"));
  assert.match(r.cores[0].fonte, /página 8 \(Grafite\), lido pela IA local e conferido na amostra da página/);
  assert.match(r.cores[2].fonte, /lido pela IA local$/);
  assert.equal(r.cores[1].papel, "destaque", "\"apoio\" no nome dá o papel");
  assert.equal(r.descartadas, 1, "o código que a página não mostra e não foi escrito duas vezes fica de fora");
  assert.deepEqual(r.fontes, [{ nome: "Inter", pagina: 11, papel: "texto" }]);
});

test("logo recortado da página: o letreiro, não o parágrafo nem as amostras, com fundo transparente", async () => {
  const pasta = novaPasta();
  const area = acharLogoNaPagina(paginaComoImagem(320, 180).length ? (() => {
    const bruto = path.join(pasta, "p.rgb");
    rodar("ffmpeg", ["-v", "error", "-y", "-i", paginaPng(pasta), "-vf", "scale=320:180:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", bruto]);
    return readFileSync(bruto);
  })() : Buffer.alloc(0), 320, 180);
  assert.ok(area, "achou um letreiro");
  assert.ok(area.x > 0.2 && area.x < 0.35 && area.y > 0.1 && area.y < 0.2 && area.largura > 0.4 && area.altura > 0.15, JSON.stringify(area));

  const [logo] = await recortarLogosDasPaginas([{ arquivo: paginaPng(pasta), pagina: 1 }], path.join(pasta, "logos"));
  assert.ok(logo && existsSync(logo.arquivo) && logo.transparencia && logo.pagina === 1, JSON.stringify(logo));
  // Canto do recorte (fundo) transparente; centro de uma "letra" opaco e branco.
  const bruto = path.join(pasta, "logo.rgba");
  rodar("ffmpeg", ["-v", "error", "-y", "-i", logo.arquivo, "-f", "rawvideo", "-pix_fmt", "rgba", bruto]);
  const px = readFileSync(bruto);
  assert.equal(px[3], 0, "fundo transparente");
  const largura = logo.largura;
  const alfaMaximo = Math.max(...Array.from({ length: px.length / 4 }, (_, i) => px[i * 4 + 3]));
  assert.equal(alfaMaximo, 255);
  const opaco = Array.from({ length: px.length / 4 }, (_, i) => i).find((i) => px[i * 4 + 3] === 255) as number;
  assert.deepEqual([px[opaco * 4], px[opaco * 4 + 1], px[opaco * 4 + 2]], [255, 255, 255], `largura ${largura}`);
});

test("manual só de imagem: IA local lê cores e fontes; logo recortado da página", { skip: !temPdf }, async () => {
  const pasta = novaPasta();
  const pdf = path.join(pasta, "manual.pdf");
  writeFileSync(pdf, manualSoImagem());
  const pedidos: number[][] = [];
  const eventos: [string, number][] = [];
  const s = await lerManual(pdf, {
    pasta: path.join(pasta, "saida"), python: PYTHON as string, aoAvancar: (e, f) => eventos.push([e, f]),
    lerPaginas: async (paginas) => {
      pedidos.push(paginas.map((p) => p.pagina));
      return { cores: [{ pagina: 1, nome: "Grafite", hex: "#262628" }, { pagina: 1, nome: "Errada", hex: "#00FF00" }], fontes: [{ pagina: 1, nome: "INTER", uso: "títulos" }] };
    },
  });
  assert.deepEqual(pedidos, [[1]]);
  assert.deepEqual(s.cores.map((c) => [c.hex, c.base]), [["#262628", "estimado"]]);
  assert.deepEqual(s.fontes, [{ nome: "Inter", pagina: 1, papel: "titulos" }]);
  assert.equal(s.logos.length, 1);
  assert.match(s.logos[0].arquivo, /logo-recortado-1-1\.png$/);
  assert.ok(s.avisos.some((a) => /não tem texto selecionável/.test(a)));
  assert.ok(s.avisos.some((a) => /1 código\(s\) de cor/.test(a)));
  assert.ok(s.avisos.some((a) => /Logo recortado/.test(a)));
  const fracoes = eventos.map(([, f]) => f);
  for (let i = 1; i < fracoes.length; i++) assert.ok(fracoes[i] >= fracoes[i - 1], eventos.map(([e, f]) => `${e} ${f}`).join(" | "));

  // Sem a IA local: o logo ainda é recortado e o aviso diz o que fazer.
  const semIa = await lerManual(pdf, { pasta: path.join(pasta, "saida2"), python: PYTHON as string, aoAvancar: () => undefined });
  assert.equal(semIa.logos.length, 1);
  assert.ok(semIa.avisos.some((a) => /Sem a IA local/.test(a)));
  assert.ok(semIa.cores.every((c) => c.fonte === "medida nas páginas"));
});
