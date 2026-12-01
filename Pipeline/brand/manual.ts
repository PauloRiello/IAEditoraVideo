// Leitura do manual da marca em PDF. O Python (ler_manual.py) só extrai texto, fontes, imagens e
// páginas; aqui se interpreta: códigos de cor escritos (observado, com a página), nomes das
// fontes, candidatas a logo e, sem códigos escritos, cores medidas nas páginas (estimado).

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ErroAplicacao } from "../../src/dominio/erros.ts";
import type { CorDaMarca, PapelDaCor, SugestoesDoManual } from "../../src/dominio/marca.ts";
import { ffmpeg, sondar } from "../analysis/ferramentas.ts";

export interface PaginaDoManual { numero: number; texto: string }
export interface ImagemCandidata { arquivo: string; pagina: number; largura: number; altura: number; transparencia: boolean; fracaoDaPagina: number }

const sem = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
const paraHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Papel pela palavra mais próxima antes do código (até ~60 caracteres). */
function papelPeloContexto(antes: string): PapelDaCor | null {
  const trecho = sem(antes.slice(antes.lastIndexOf("\n") + 1).slice(-60)); // só a mesma linha
  const palavras: [RegExp, PapelDaCor][] = [[/primaria|principal/g, "primaria"], [/secundaria/g, "secundaria"], [/destaque|apoio|acento/g, "destaque"], [/fundo/g, "fundo"], [/texto/g, "texto"]];
  let melhor: PapelDaCor | null = null, posicao = -1;
  for (const [padrao, papel] of palavras) for (const m of trecho.matchAll(padrao)) if ((m.index ?? -1) > posicao) { posicao = m.index ?? -1; melhor = papel; }
  return melhor;
}

/** Códigos de cor escritos no texto: #RRGGBB/#RGB, RGB r g b, R: G: B:, CMYK c m y k (convertido). */
export function extrairCores(paginas: PaginaDoManual[]): CorDaMarca[] {
  const cores: CorDaMarca[] = [];
  const achados: { indice: number; hex: string; cmyk: boolean }[] = [];
  const byte = (s: string) => { const n = Number(s); return n >= 0 && n <= 255 ? n : null; };
  for (const { numero, texto } of paginas) {
    achados.length = 0;
    for (const m of texto.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/gi)) {
      const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
      achados.push({ indice: m.index ?? 0, hex: `#${h.toUpperCase()}`, cmyk: false });
    }
    for (const m of texto.matchAll(/\bRGB\s*[:-]?\s*\(?\s*(\d{1,3})[\s,;/]+(\d{1,3})[\s,;/]+(\d{1,3})/gi)) {
      const [r, g, b] = [byte(m[1]), byte(m[2]), byte(m[3])];
      if (r !== null && g !== null && b !== null) achados.push({ indice: m.index ?? 0, hex: paraHex(r, g, b), cmyk: false });
    }
    for (const m of texto.matchAll(/\bR\s*[:=]\s*(\d{1,3})\s*[,;]?\s*G\s*[:=]\s*(\d{1,3})\s*[,;]?\s*B\s*[:=]\s*(\d{1,3})/g)) {
      const [r, g, b] = [byte(m[1]), byte(m[2]), byte(m[3])];
      if (r !== null && g !== null && b !== null) achados.push({ indice: m.index ?? 0, hex: paraHex(r, g, b), cmyk: false });
    }
    for (const m of texto.matchAll(/\bCMYK\s*[:-]?\s*\(?\s*(\d{1,3})%?[\s,;/]+(\d{1,3})%?[\s,;/]+(\d{1,3})%?[\s,;/]+(\d{1,3})%?/gi)) {
      const [c, mg, y, k] = [m[1], m[2], m[3], m[4]].map(Number);
      if ([c, mg, y, k].some((v) => v > 100)) continue;
      achados.push({ indice: m.index ?? 0, hex: paraHex(255 * (1 - c / 100) * (1 - k / 100), 255 * (1 - mg / 100) * (1 - k / 100), 255 * (1 - y / 100) * (1 - k / 100)), cmyk: true });
    }
    achados.sort((a, b) => a.indice - b.indice);
    for (const a of achados) {
      if (cores.some((c) => c.hex === a.hex)) continue;
      cores.push({ hex: a.hex, papel: papelPeloContexto(texto.slice(0, a.indice)), base: "observado", fonte: `manual, página ${numero}${a.cmyk ? " (convertido de CMYK)" : ""}` });
    }
  }
  return cores;
}

const FONTES_DO_SISTEMA = /^(arial|helvetica|times|timesnewroman|symbol|zapfdingbats|courier|couriernew)$/i;
const PESO = /[-,](thin|extralight|light|regular|book|medium|semibold|demibold|bold|extrabold|black|heavy|italic|oblique|condensed|[a-z]*italic)+.*$/i;

/** Nomes das fontes: do texto ("Tipografia: Montserrat") e das fontes usadas no PDF. */
export function extrairNomesDeFontes(paginas: PaginaDoManual[], fontesDoPdf: { nome: string; pagina: number }[]): { nome: string; pagina: number; papel: "titulos" | "texto" | null }[] {
  const lista: { nome: string; pagina: number; papel: "titulos" | "texto" | null }[] = [];
  const chave = (n: string) => sem(n).replace(/[^a-z0-9]/g, "");
  const juntar = (nome: string, pagina: number, papel: "titulos" | "texto" | null) => {
    const limpo = nome.trim().replace(/\s+/g, " ");
    if (!limpo || FONTES_DO_SISTEMA.test(chave(limpo)) || lista.some((f) => chave(f.nome) === chave(limpo))) return;
    lista.push({ nome: limpo, pagina, papel });
  };
  for (const { numero, texto } of paginas) {
    for (const m of texto.matchAll(/([Tt]ipografia|[Ff]onte|[Ff]am[ií]lia tipogr[aá]fica)([^:\n–-]{0,30})[:–-]\s*([A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*){0,3})/g)) {
      const contexto = sem(m[2]);
      const papel = /titul|display|principal/.test(contexto) ? "titulos" : /texto|corpo|apoio|secundaria/.test(contexto) ? "texto" : null;
      juntar(m[3], numero, papel);
    }
  }
  for (const { nome, pagina } of fontesDoPdf) {
    // "OpenSans,Regular" e "Montserrat-Bold": tira o peso; "OpenSans" vira "Open Sans" só para comparar.
    juntar(nome.replace(PESO, "").replace(/([a-z])([A-Z])/g, "$1 $2"), pagina, null);
  }
  return lista;
}

/** Candidatas a logo: sem miniaturas e sem fotos de página inteira, as mais prováveis primeiro. */
export function ordenarCandidatasALogo(imagens: ImagemCandidata[]): ImagemCandidata[] {
  const uteis = imagens.filter((i) => Math.min(i.largura, i.altura) >= 48 && i.fracaoDaPagina <= 0.85);
  const repeticoes = (i: ImagemCandidata) => uteis.filter((o) => o.largura === i.largura && o.altura === i.altura).length;
  const proporcaoBoa = (i: ImagemCandidata) => { const p = i.largura / i.altura; return p >= 0.2 && p <= 5; };
  return [...uteis].sort((a, b) =>
    Number(b.transparencia) - Number(a.transparencia) || Number(proporcaoBoa(b)) - Number(proporcaoBoa(a)) || a.pagina - b.pagina || repeticoes(b) - repeticoes(a));
}

/** Até 5 cores dominantes das imagens, sem quase branco nem quase preto (estimado). */
export async function coresMedidas(arquivos: string[]): Promise<CorDaMarca[]> {
  const grupos = new Map<string, { r: number; g: number; b: number; n: number }>();
  for (const arquivo of arquivos) {
    const pixels = await ffmpeg(["-i", arquivo, "-vf", "scale=64:64", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    for (let i = 0; i + 2 < pixels.length; i += 3) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      if ((r > 235 && g > 235 && b > 235) || (r < 20 && g < 20 && b < 20)) continue;
      const chave = `${r >> 5}-${g >> 5}-${b >> 5}`;
      const grupo = grupos.get(chave) ?? { r: 0, g: 0, b: 0, n: 0 };
      grupo.r += r; grupo.g += g; grupo.b += b; grupo.n += 1;
      grupos.set(chave, grupo);
    }
  }
  return [...grupos.values()].sort((a, b) => b.n - a.n).slice(0, 5)
    .map((g) => ({ hex: paraHex(g.r / g.n, g.g / g.n, g.b / g.n), papel: null, base: "estimado" as const, fonte: "medida nas páginas" }));
}

// --- Manual sem texto (páginas exportadas como imagem) ---------------------------------------

/** O PDF não tem texto selecionável: cada página é uma imagem (comum ao exportar do Canva). */
export function manualSemTexto(paginas: PaginaDoManual[]): boolean {
  return paginas.reduce((soma, p) => soma + p.texto.replace(/\s+/g, "").length, 0) < 5;
}

/** O que a IA local transcreveu das páginas: cores com código escrito e nomes de fontes. */
export interface LeituraDasPaginas {
  cores: { pagina?: unknown; nome?: unknown; hex?: unknown; rgb?: unknown }[];
  fontes: { pagina?: unknown; nome?: unknown; uso?: unknown }[];
}

const hexLido = (v: unknown): string | null => {
  const m = typeof v === "string" ? /#?([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(v.trim()) : null;
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return `#${h.toUpperCase()}`;
};
const rgbLido = (v: unknown): string | null => {
  const numeros = Array.isArray(v) ? v.map(Number) : typeof v === "string" ? (v.match(/\d{1,3}/g) ?? []).map(Number) : [];
  return numeros.length === 3 && numeros.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? paraHex(numeros[0], numeros[1], numeros[2]) : null;
};
const distancia = (a: string, b: string) => Math.max(...[1, 3, 5].map((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))));

/** Fração dos pixels da página com esta cor (tolerância de 10 por canal): a amostra desenhada. */
export async function fracaoDaCorNaPagina(arquivo: string, hex: string): Promise<number> {
  const pixels = await ffmpeg(["-i", arquivo, "-vf", "scale=200:-2:flags=neighbor", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  let iguais = 0;
  for (let i = 0; i + 2 < pixels.length; i += 3) if (Math.abs(pixels[i] - r) <= 10 && Math.abs(pixels[i + 1] - g) <= 10 && Math.abs(pixels[i + 2] - b) <= 10) iguais += 1;
  return iguais / Math.max(1, pixels.length / 3);
}

const nomeDeFonte = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const limpo = v.replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
  if (limpo.length < 2 || limpo.length > 40) return null;
  // "INTER" (escrito em caixa alta na página) vira "Inter".
  return limpo === limpo.toUpperCase() ? limpo.split(" ").map((p) => p.charAt(0) + p.slice(1).toLowerCase()).join(" ") : limpo;
};

/**
 * Transforma o que a IA local leu em sugestões. Cor só entra se o código lido aparecer desenhado
 * na própria página (a amostra de cor) ou se HEX e RGB lidos concordarem: o modelo pode errar
 * um dígito. Tudo é estimado: foi lido por modelo, não extraído do texto do PDF.
 */
export async function sugestoesDaLeitura(leitura: LeituraDasPaginas, paginas: { arquivo: string; pagina: number }[]): Promise<{ cores: CorDaMarca[]; fontes: SugestoesDoManual["fontes"]; descartadas: number }> {
  const cores: CorDaMarca[] = [];
  let descartadas = 0;
  for (const lida of leitura.cores) {
    const hex = hexLido(lida.hex), rgb = rgbLido(lida.rgb);
    const codigo = hex ?? rgb;
    if (!codigo || cores.some((c) => c.hex === codigo)) continue;
    const numero = Number(lida.pagina);
    const pagina = paginas.find((p) => p.pagina === numero);
    const naAmostra = pagina ? (await fracaoDaCorNaPagina(pagina.arquivo, codigo)) >= 0.003 : false;
    const concordam = hex !== null && rgb !== null && distancia(hex, rgb) <= 2;
    if (!naAmostra && !concordam) { descartadas += 1; continue; }
    const nome = typeof lida.nome === "string" ? lida.nome.trim().slice(0, 40) : "";
    cores.push({
      hex: codigo, papel: papelPeloContexto(nome), base: "estimado",
      fonte: `manual${pagina ? `, página ${numero}` : ""}${nome ? ` (${nome})` : ""}, lido pela IA local${naAmostra ? " e conferido na amostra da página" : ""}`,
    });
  }
  const fontes: SugestoesDoManual["fontes"] = [];
  for (const lida of leitura.fontes) {
    const nome = nomeDeFonte(lida.nome);
    if (!nome || FONTES_DO_SISTEMA.test(nome.replace(/\s/g, "")) || fontes.some((f) => sem(f.nome) === sem(nome))) continue;
    const uso = typeof lida.uso === "string" ? sem(lida.uso) : "";
    const papel = /titul|headline|display|chamada/.test(uso) ? "titulos" : /texto|corpo|body|apoio|leitura/.test(uso) ? "texto" : null;
    fontes.push({ nome, pagina: Number(lida.pagina) || 0, papel });
  }
  return { cores, fontes, descartadas };
}

// --- Logo recortado da página ----------------------------------------------------------------

async function pixelsRgb(arquivo: string, largura: number): Promise<{ dados: Buffer; largura: number; altura: number }> {
  const { altura: alturaOriginal, largura: larguraOriginal } = await sondar(arquivo);
  const altura = Math.max(2, Math.round((alturaOriginal / larguraOriginal) * largura / 2) * 2);
  const dados = await ffmpeg(["-i", arquivo, "-vf", `scale=${largura}:${altura}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return { dados, largura, altura };
}
const lum = (d: Buffer, i: number) => 0.299 * d[i * 3] + 0.587 * d[i * 3 + 1] + 0.114 * d[i * 3 + 2];

export interface AreaDeLogo { x: number; y: number; largura: number; altura: number; pontuacao: number }

/**
 * Procura numa página o letreiro de destaque: um bloco de alto contraste com o fundo, grande,
 * sem linhas vazias no meio (parágrafos têm) e afastado das bordas. Frações de 0 a 1 da página.
 */
export function acharLogoNaPagina(dados: Buffer, L: number, A: number): AreaDeLogo | null {
  const borda: number[] = [];
  for (let x = 0; x < L; x++) borda.push(lum(dados, x), lum(dados, (A - 1) * L + x));
  for (let y = 0; y < A; y++) borda.push(lum(dados, y * L), lum(dados, y * L + L - 1));
  borda.sort((a, b) => a - b);
  const fundo = borda[borda.length >> 1];
  const marca = new Uint8Array(L * A);
  for (let i = 0; i < L * A; i++) marca[i] = Math.abs(lum(dados, i) - fundo) > 70 ? 1 : 0;
  // Dilatação: junta as letras de uma palavra num bloco só.
  const raio = Math.max(2, Math.round(L * 0.012));
  const junto = new Uint8Array(L * A);
  for (let y = 0; y < A; y++) for (let x = 0; x < L; x++) {
    if (!marca[y * L + x]) continue;
    for (let dy = -raio; dy <= raio; dy++) for (let dx = -raio; dx <= raio; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < A && xx >= 0 && xx < L) junto[yy * L + xx] = 1;
    }
  }
  const visto = new Uint8Array(L * A);
  let melhor: AreaDeLogo | null = null;
  for (let inicio = 0; inicio < L * A; inicio++) {
    if (!junto[inicio] || visto[inicio]) continue;
    let x0 = L, y0 = A, x1 = -1, y1 = -1;
    const pilha = [inicio];
    visto[inicio] = 1;
    while (pilha.length) {
      const i = pilha.pop() as number;
      const x = i % L, y = (i / L) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const j of [i - 1, i + 1, i - L, i + L]) {
        if (j < 0 || j >= L * A || visto[j] || !junto[j] || (Math.abs((j % L) - x) > 1)) continue;
        visto[j] = 1;
        pilha.push(j);
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (x0 <= 1 || y0 <= 1 || x1 >= L - 2 || y1 >= A - 2) continue; // encosta na borda: fundo ou moldura
    if (w < L * 0.12 || h < A * 0.08 || w * h > L * A * 0.5 || w / h > 8 || h / w > 4) continue;
    let pintados = 0, linhasComTinta = 0, linhasCheias = 0;
    for (let y = y0; y <= y1; y++) {
      let naLinha = 0;
      for (let x = x0; x <= x1; x++) naLinha += marca[y * L + x];
      pintados += naLinha;
      if (naLinha > 0) linhasComTinta += 1;
      if (naLinha > w * 0.9) linhasCheias += 1;
    }
    const densidade = pintados / (w * h);
    // Letreiro: tinta em quase todas as linhas, mas nunca linhas inteiras (isso é painel ou faixa).
    if (densidade < 0.08 || densidade > 0.75 || linhasComTinta / h < 0.8 || linhasCheias / h > 0.15) continue;
    const centro = Math.hypot((x0 + w / 2) / L - 0.5, (y0 + h / 2) / A - 0.5);
    const pontuacao = (w * h) / (L * A) * (1 - centro);
    if (!melhor || pontuacao > melhor.pontuacao) melhor = { x: x0 / L, y: y0 / A, largura: w / L, altura: h / A, pontuacao };
  }
  return melhor;
}

/**
 * Recorta o logo das páginas que o apresentam (manual exportado como imagem) e grava PNG com o
 * fundo transparente: a transparência vem da distância de cada pixel até a cor do fundo.
 */
export async function recortarLogosDasPaginas(paginas: { arquivo: string; pagina: number; original?: string }[], pasta: string): Promise<ImagemCandidata[]> {
  const achados: (AreaDeLogo & { arquivo: string; pagina: number })[] = [];
  for (const p of paginas) {
    const { dados, largura, altura } = await pixelsRgb(p.arquivo, 320);
    const area = acharLogoNaPagina(dados, largura, altura);
    if (area) achados.push({ ...area, arquivo: p.original ?? p.arquivo, pagina: p.pagina });
  }
  achados.sort((a, b) => b.pontuacao - a.pontuacao);
  // O mesmo logo aparece em várias páginas: fica o maior de cada formato (largo, compacto).
  const escolhidos: typeof achados = [];
  for (const a of achados) {
    const formato = a.largura / a.altura;
    if (escolhidos.some((e) => Math.abs(e.largura / e.altura - formato) / formato < 0.15)) continue;
    escolhidos.push(a);
    if (escolhidos.length === 3) break;
  }
  mkdirSync(pasta, { recursive: true });
  const candidatas: ImagemCandidata[] = [];
  for (const [n, a] of escolhidos.entries()) {
    const fonte = await pixelsRgb(a.arquivo, Math.min(2400, (await sondar(a.arquivo)).largura));
    const { dados, largura: L, altura: A } = fonte;
    const folga = 0.02;
    const x0 = Math.max(0, Math.floor((a.x - folga * a.largura) * L)), y0 = Math.max(0, Math.floor((a.y - folga * 2 * a.altura) * A));
    const x1 = Math.min(L, Math.ceil((a.x + a.largura * (1 + folga)) * L)), y1 = Math.min(A, Math.ceil((a.y + a.altura * (1 + folga * 2)) * A));
    const w = x1 - x0, h = y1 - y0;
    // Cor do fundo: a mediana da moldura do recorte.
    const moldura: number[] = [];
    for (let x = x0; x < x1; x++) moldura.push((y0 * L + x), ((y1 - 1) * L + x));
    for (let y = y0; y < y1; y++) moldura.push((y * L + x0), (y * L + x1 - 1));
    const fundo = [0, 1, 2].map((c) => moldura.map((i) => dados[i * 3 + c]).sort((p, q) => p - q)[moldura.length >> 1]);
    let maior = 1;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * L + x) * 3;
      maior = Math.max(maior, Math.max(...[0, 1, 2].map((c) => Math.abs(dados[i + c] - fundo[c]))));
    }
    const rgba = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((y0 + y) * L + x0 + x) * 3, o = (y * w + x) * 4;
      const diferenca = Math.max(...[0, 1, 2].map((c) => Math.abs(dados[i + c] - fundo[c])));
      const alfa = Math.max(0, Math.min(1, (diferenca - maior * 0.12) / (maior * 0.8)));
      for (let c = 0; c < 3; c++) rgba[o + c] = alfa > 0 ? Math.max(0, Math.min(255, Math.round(fundo[c] + (dados[i + c] - fundo[c]) / Math.max(alfa, 0.01)))) : 0;
      rgba[o + 3] = Math.round(alfa * 255);
    }
    const bruto = path.join(pasta, `recorte-${n + 1}.rgba`);
    const destino = path.join(pasta, `logo-recortado-${a.pagina}-${n + 1}.png`);
    writeFileSync(bruto, rgba);
    await ffmpeg(["-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${w}x${h}`, "-i", bruto, "-frames:v", "1", destino]);
    rmSync(bruto, { force: true });
    candidatas.push({ arquivo: destino, pagina: a.pagina, largura: w, altura: h, transparencia: true, fracaoDaPagina: a.largura * a.altura });
  }
  return candidatas;
}

interface Extracao {
  paginas: PaginaDoManual[];
  fontes: { nome: string; pagina: number }[];
  imagens: ImagemCandidata[];
  renderizadas: { arquivo: string; pagina: number }[];
}

const MENSAGENS: Record<string, string> = {
  senha: "O manual está protegido por senha. Envie uma versão sem senha ou cadastre a marca à mão.",
  invalido: "Esse arquivo não é um PDF válido (ou está corrompido). Envie o manual em PDF ou cadastre a marca à mão.",
};

/** Roda o extrator em Python, com a porcentagem por página. */
function extrair(pdf: string, pasta: string, python: string, aoAvancar: (etapa: string, fracao: number) => void): Promise<Extracao> {
  const roteiro = path.join(path.dirname(fileURLToPath(import.meta.url)), "ler_manual.py");
  return new Promise((resolver, rejeitar) => {
    const processo = spawn(python, [roteiro, pdf, pasta], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } });
    processo.stdout.setEncoding("utf8");
    let resto = "", resultado: Extracao | null = null, erro: { erro: string; mensagem: string } | null = null, saidaDeErro = "";
    processo.stdout.on("data", (bloco: string) => {
      const linhas = (resto + bloco).split(/\r?\n/);
      resto = linhas.pop() ?? "";
      for (const linha of linhas) {
        if (!linha.trim()) continue;
        const m = JSON.parse(linha) as { pagina?: number; total?: number; erro?: string; mensagem?: string } & Partial<Extracao>;
        if (m.erro) erro = { erro: m.erro, mensagem: m.mensagem ?? "" };
        else if (m.paginas) resultado = m as Extracao;
        else if (m.pagina && m.total) aoAvancar(`Lendo o manual: página ${m.pagina} de ${m.total}`, 0.05 + 0.8 * (m.pagina / m.total));
      }
    });
    processo.stderr.on("data", (bloco: Buffer) => (saidaDeErro = (saidaDeErro + bloco.toString()).slice(-2000)));
    processo.on("error", (falha) => rejeitar(new ErroAplicacao("leitor-de-pdf-ausente", `O leitor de PDF não pôde ser aberto (${falha.message}). Feche e abra o programa com internet para terminar a preparação.`)));
    processo.on("close", () => {
      if (resultado) return resolver(resultado);
      const tipo = erro?.erro ?? "outro";
      rejeitar(new ErroAplicacao(`manual-${tipo}`, MENSAGENS[tipo] ?? `Não foi possível ler o manual: ${erro?.mensagem || saidaDeErro.trim().split(/\r?\n/).pop() || "erro desconhecido"}. Cadastre a marca à mão.`));
    });
  });
}

export interface OpcoesDaLeitura {
  /** Pasta (dentro da pasta da marca) para as imagens extraídas. */
  pasta: string;
  python: string;
  aoAvancar: (etapa: string, fracao: number) => void;
  /** IA local, opcional: devolve a ordem preferida das candidatas a logo (índices). */
  ia?: (imagens: string[]) => Promise<number[]>;
  /** IA local, opcional: transcreve cores e fontes de páginas que são só imagem (até 4 por vez). */
  lerPaginas?: (paginas: { arquivo: string; pagina: number }[]) => Promise<LeituraDasPaginas>;
}

const PAGINAS_POR_PEDIDO = 4;

export async function lerManual(pdf: string, o: OpcoesDaLeitura): Promise<SugestoesDoManual> {
  o.aoAvancar("Abrindo o manual", 0);
  const extracao = await extrair(pdf, o.pasta, o.python, o.aoAvancar);
  const avisos: string[] = [];
  let cores = extrairCores(extracao.paginas);
  let fontes = extrairNomesDeFontes(extracao.paginas, extracao.fontes);
  const soImagem = manualSemTexto(extracao.paginas);
  if (soImagem) avisos.push("O manual não tem texto selecionável (as páginas são imagens).");
  if (soImagem && o.lerPaginas) {
    // A IA local lê as páginas como imagem; cada código lido é conferido na amostra da página.
    const paginas = extracao.renderizadas;
    const leitura: LeituraDasPaginas = { cores: [], fontes: [] };
    let falhou = false;
    for (let i = 0; i < paginas.length; i += PAGINAS_POR_PEDIDO) {
      const lote = paginas.slice(i, i + PAGINAS_POR_PEDIDO);
      o.aoAvancar(`A IA local está lendo as páginas ${lote[0].pagina} a ${lote[lote.length - 1].pagina} de ${paginas.length}`, 0.86 + 0.08 * (i / paginas.length));
      try {
        const lida = await o.lerPaginas(lote);
        leitura.cores.push(...(Array.isArray(lida.cores) ? lida.cores : []));
        leitura.fontes.push(...(Array.isArray(lida.fontes) ? lida.fontes : []));
      } catch {
        falhou = true;
      }
    }
    const daLeitura = await sugestoesDaLeitura(leitura, paginas);
    if (cores.length === 0) cores = daLeitura.cores;
    if (fontes.length === 0) fontes = daLeitura.fontes;
    if (daLeitura.cores.length || daLeitura.fontes.length) avisos.push("Cores e fontes lidas das imagens das páginas pela IA local: confira antes de confirmar.");
    if (daLeitura.descartadas) avisos.push(`${daLeitura.descartadas} código(s) de cor lido(s) pela IA local não batia(m) com a amostra da página e ficou(aram) de fora.`);
    if (falhou) avisos.push("A IA local não conseguiu ler algumas páginas.");
  } else if (soImagem) {
    avisos.push("Sem a IA local, cores e fontes escritas nas imagens não podem ser lidas: instale a IA local em Configurações ou preencha à mão.");
  }
  if (cores.length === 0) {
    o.aoAvancar("Medindo as cores das páginas", 0.94);
    cores = await coresMedidas(extracao.renderizadas.map((r) => r.arquivo));
    avisos.push("Nenhum código de cor escrito no manual: cores medidas nas páginas.");
  }
  let candidatas = ordenarCandidatasALogo(extracao.imagens).slice(0, 6);
  if (candidatas.length === 0) {
    o.aoAvancar("Procurando o logo nas páginas", 0.95);
    // Página inteira como imagem: recorta da imagem original, em resolução maior que a página renderizada.
    const paginas = extracao.renderizadas.map((r) => ({ ...r, original: extracao.imagens.find((i) => i.pagina === r.pagina && i.fracaoDaPagina > 0.85)?.arquivo }));
    candidatas = await recortarLogosDasPaginas(paginas, path.join(o.pasta, "logos"));
    if (candidatas.length) avisos.push("Logo recortado das páginas do manual: confira o recorte, ou envie o arquivo original do logo (PNG transparente ou SVG).");
  }
  if (o.ia && candidatas.length > 1) {
    o.aoAvancar("A IA local está olhando as candidatas a logo", 0.93);
    try {
      const ordem = await o.ia(candidatas.map((c) => c.arquivo));
      const reordenadas = ordem.filter((i) => candidatas[i]).map((i) => candidatas[i]);
      candidatas = [...reordenadas, ...candidatas.filter((c) => !reordenadas.includes(c))];
    } catch {
      avisos.push("A IA local não conseguiu ajudar a escolher o logo; a ordem é a das regras simples.");
    }
  }
  if (candidatas.length === 0) avisos.push("Nenhuma imagem do manual parece um logo: envie o arquivo do logo.");
  o.aoAvancar("Manual lido", 1);
  return { cores, fontes, logos: candidatas.map((c) => ({ arquivo: c.arquivo, pagina: c.pagina, base: "estimado" as const })), avisos };
}
