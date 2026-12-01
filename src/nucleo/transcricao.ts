// Liga o Whisper local à aplicação: escolhe GPU ou CPU pela VRAM livre e registra o uso.

import path from "node:path";
import { transcrever, VRAM_POR_MODELO } from "../../Pipeline/transcription/whisper.ts";
import type { Transcricao, Transcritor } from "../dominio/analise.ts";
import { pythonDoAmbiente, type Caminhos } from "../infra/caminhos.ts";
import type { Configuracoes } from "../infra/configuracoes.ts";
import type { ServicoAcervo } from "../servicos/acervo.ts";
import { baixarModeloDoWhisper, modeloDoWhisperDisponivel } from "../servicos/modelos-whisper.ts";
import type { GerenciadorVram } from "../servicos/recursos.ts";

/** Downloads de modelo em andamento: duas análises ao mesmo tempo esperam o mesmo download. */
const baixando = new Map<string, Promise<string>>();

/** O modelo pronto para o Whisper; baixa (com porcentagem) se ainda não estiver no computador. */
async function prepararModelo(c: Caminhos, modelo: string, aoAvancar: (etapa: string, fracao: number) => void): Promise<string> {
  const pronto = modeloDoWhisperDisponivel(c, modelo);
  if (pronto) return pronto;
  let download = baixando.get(modelo);
  if (!download) {
    download = baixarModeloDoWhisper(c, modelo, aoAvancar).finally(() => baixando.delete(modelo));
    baixando.set(modelo, download);
  } else aoAvancar(`Esperando o download do modelo "${modelo}" do Whisper`, 0);
  return download;
}

export interface DependenciasDoTranscritor {
  caminhos: Caminhos;
  configuracoes: Configuracoes;
  acervo: ServicoAcervo;
  vram: GerenciadorVram;
}

/** Devolve a função de transcrição, ou undefined se o Whisper não estiver instalado. */
export function criarTranscritor(d: DependenciasDoTranscritor, operacao: string, projetoId: string | null = null): Transcritor | undefined {
  const python = pythonDoAmbiente(d.caminhos);
  if (!python) return undefined;
  return async (arquivo, aoAvancar = () => undefined): Promise<Transcricao> => {
    const { modelo, idioma } = d.configuracoes.transcricao;
    // Com download, ele ocupa a primeira metade da fração; a transcrição, o resto.
    let inicioDaTranscricao = 0;
    const local = await prepararModelo(d.caminhos, modelo, (etapa, f) => {
      inicioDaTranscricao = 0.5;
      aoAvancar(etapa, 0.5 * f);
    });
    aoAvancar("transcrevendo as falas: carregando o Whisper", inicioDaTranscricao);
    // O Whisper só vai para a GPU se couber na VRAM livre; senão roda na CPU.
    const reserva = `whisper-${modelo}`;
    const dispositivo = d.vram.reservar(reserva, VRAM_POR_MODELO[modelo] ?? 4000);
    const inicio = Date.now();
    const registrar = (sucesso: boolean, usado = dispositivo) =>
      d.acervo.registrarUsoIA({ projetoId, provedor: "whisper-local", modelo, origem: "local", capacidade: "transcricao", operacao, dispositivo: usado, duracaoMs: Date.now() - inicio, sucesso });
    try {
      const { aviso, ...resultado } = await transcrever(arquivo, {
        python, modelo: local, idioma, dispositivo: dispositivo === "gpu" ? "cuda" : "cpu", pastaDeModelos: path.join(d.caminhos.modelos, "whisper"),
        aoAvancar: (f) => aoAvancar(`transcrevendo as falas: ${Math.round(f * 100)}%`, inicioDaTranscricao + (1 - inicioDaTranscricao) * f),
      });
      // A placa foi pedida, mas o Whisper não conseguiu usá-la: fica registrado que rodou pelo processador.
      if (aviso) console.error(`${new Date().toISOString()} ${aviso}`);
      registrar(true, aviso ? "cpu" : dispositivo);
      return resultado;
    } catch (erro) {
      registrar(false);
      throw erro;
    } finally {
      d.vram.liberar(reserva);
    }
  };
}
