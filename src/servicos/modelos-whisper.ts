// Modelos do Whisper: baixados pelo programa, com porcentagem e continuando de onde pararam,
// com revisão, tamanho e SHA-256 fixados em IA/Ambiente/whisper.json. Ficam na pasta de dados
// (Caminhos.modelos), que a atualização não substitui. Antes disto o faster-whisper baixava o
// modelo escondido, no meio da primeira transcrição, sem nenhuma porcentagem.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Caminhos } from "../infra/caminhos.ts";
import { baixar, tamanhoLegivel, type ArquivoBaixavel } from "../infra/download.ts";

export interface ModeloDoWhisper { repositorio: string; revisao: string; licenca: string; arquivos: ArquivoBaixavel[] }
export interface CatalogoDoWhisper { endereco: string; modelos: Record<string, ModeloDoWhisper> }

/** Marca gravada só depois de todos os arquivos conferidos. */
const MARCA = ".conferido";

export function lerCatalogoDoWhisper(c: Caminhos): CatalogoDoWhisper {
  return JSON.parse(readFileSync(path.join(c.programa, "IA", "Ambiente", "whisper.json"), "utf8")) as CatalogoDoWhisper;
}

const pastaDosModelos = (c: Caminhos) => path.join(c.modelos, "whisper");
export const pastaDoModeloDoWhisper = (c: Caminhos, modelo: string): string => path.join(pastaDosModelos(c), modelo);

/** Tamanho total do download de um modelo, em bytes. */
export const tamanhoDoModelo = (m: ModeloDoWhisper): number => m.arquivos.reduce((s, a) => s + a.tamanho, 0);

/**
 * O que passar ao Whisper: a pasta do modelo baixado pelo programa, ou o nome do modelo se ele
 * já estiver no cache antigo do faster-whisper (instalações anteriores), ou null se faltar.
 */
export function modeloDoWhisperDisponivel(c: Caminhos, modelo: string, catalogo?: CatalogoDoWhisper): string | null {
  const pasta = pastaDoModeloDoWhisper(c, modelo);
  if (existsSync(path.join(pasta, MARCA))) return pasta;
  let lido = catalogo;
  try {
    lido ??= lerCatalogoDoWhisper(c);
  } catch {
    return modelo; // sem catálogo (cópia antiga do programa): fica com o faster-whisper
  }
  const repositorio = lido.modelos[modelo]?.repositorio;
  if (repositorio) {
    const instantaneos = path.join(pastaDosModelos(c), `models--${repositorio.replace("/", "--")}`, "snapshots");
    const completo = existsSync(instantaneos) && readdirSync(instantaneos).some((r) => existsSync(path.join(instantaneos, r, "model.bin")));
    if (completo) return modelo;
    return null;
  }
  // Fora do catálogo: fica com o faster-whisper, como antes.
  return modelo;
}

/**
 * Baixa o modelo, com a fração de 0 a 1 sobre o total de bytes. Devolve a pasta. Arquivos já
 * baixados e conferidos não são baixados de novo; um download interrompido continua.
 */
export async function baixarModeloDoWhisper(
  c: Caminhos, modelo: string, aoProgredir: (etapa: string, fracao: number) => void,
  o: { catalogo?: CatalogoDoWhisper; origem?: string; sinal?: AbortSignal } = {},
): Promise<string> {
  const catalogo = o.catalogo ?? lerCatalogoDoWhisper(c);
  const m = catalogo.modelos[modelo];
  if (!m) throw new Error(`o modelo "${modelo}" do Whisper não está no catálogo`);
  const pasta = pastaDoModeloDoWhisper(c, modelo);
  if (existsSync(path.join(pasta, MARCA))) return pasta;
  const total = tamanhoDoModelo(m);
  const endereco = (o.origem ?? catalogo.endereco).replace("{repositorio}", m.repositorio).replace("{revisao}", m.revisao);
  let antes = 0;
  for (const arquivo of m.arquivos) {
    await baixar(`${endereco}${encodeURIComponent(arquivo.arquivo)}`, path.join(pasta, arquivo.arquivo), arquivo, (bytes) => {
      const feitos = antes + bytes;
      aoProgredir(`Baixando o modelo "${modelo}" do Whisper: ${tamanhoLegivel(feitos)} de ${tamanhoLegivel(total)}`, Math.min(1, feitos / total));
    }, o.sinal);
    antes += arquivo.tamanho;
  }
  writeFileSync(path.join(pasta, MARCA), `${m.repositorio}@${m.revisao}\n`);
  aoProgredir(`Modelo "${modelo}" do Whisper pronto`, 1);
  return pasta;
}
