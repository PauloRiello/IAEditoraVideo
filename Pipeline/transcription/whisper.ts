// Transcrição local com Whisper (faster-whisper), executado como processo Python separado.

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Transcricao } from "../../src/dominio/analise.ts";
import { executar } from "../analysis/ferramentas.ts";

/** Lê uma linha de andamento do transcrever.py ({"andamento": 0.42}); null se não for uma. */
export function lerAndamentoDoWhisper(linha: string): number | null {
  if (!linha.startsWith('{"andamento"')) return null;
  try {
    const valor = (JSON.parse(linha) as { andamento?: unknown }).andamento;
    return typeof valor === "number" && Number.isFinite(valor) ? Math.max(0, Math.min(1, valor)) : null;
  } catch {
    return null;
  }
}

/** VRAM aproximada exigida por cada modelo, em MB. */
export const VRAM_POR_MODELO: Record<string, number> = { tiny: 1000, base: 1000, small: 2000, medium: 5000, "large-v3": 10000, turbo: 6000 };

export interface OpcoesWhisper {
  /** Interpretador Python com o faster-whisper instalado. */
  python: string;
  /** Nome do modelo ou pasta de um modelo já baixado. */
  modelo: string;
  dispositivo: "cuda" | "cpu";
  /** Código do idioma, ou vazio para detectar. */
  idioma: string;
  /** Onde os modelos baixados ficam guardados. */
  pastaDeModelos: string;
  /** Fração do áudio já transcrita (0 a 1), à medida que os trechos saem. Só avança. */
  aoAvancar?: (fracao: number) => void;
}

/** Python do ambiente virtual do projeto, ou null se não existir. */
export function pythonDoPrograma(programa: string): string | null {
  const caminho = process.platform === "win32" ? path.join(programa, ".venv", "Scripts", "python.exe") : path.join(programa, ".venv", "bin", "python");
  return existsSync(caminho) ? caminho : null;
}

/**
 * Transcreve a fala de um arquivo. Lança erro se o Whisper não puder ser executado.
 * Se a placa de vídeo foi pedida e não pôde ser usada, a transcrição vem do processador e
 * o motivo vem em `aviso`.
 */
export async function transcrever(arquivo: string, opcoes: OpcoesWhisper): Promise<Transcricao & { aviso?: string }> {
  const roteiro = path.join(path.dirname(fileURLToPath(import.meta.url)), "transcrever.py");
  let feito = 0;
  const saida = await executar(opcoes.python, [
    roteiro, arquivo, opcoes.modelo, opcoes.dispositivo,
    opcoes.dispositivo === "cuda" ? "float16" : "int8", opcoes.idioma, opcoes.pastaDeModelos,
  ], (linha) => {
    const fracao = lerAndamentoDoWhisper(linha);
    // Se a placa falhar no meio, o Python recomeça pelo processador: a fração não volta.
    if (fracao !== null && fracao > feito) opcoes.aoAvancar?.((feito = fracao));
  });
  return JSON.parse(saida.toString("utf8").trim().split(/\r?\n/).pop() as string) as Transcricao & { aviso?: string };
}
