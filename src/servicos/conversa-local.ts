// Conversa com um servidor de modelos no próprio computador (IA local, Ollama, LM Studio)
// recebendo a resposta aos poucos. O fetch do Node desiste de um pedido que leva mais de 5
// minutos para começar a responder ("fetch failed"), e um modelo grande, com parte rodando pelo
// processador, passa disso. Aqui não há esse teto: o pedido só desiste se o servidor ficar
// calado por INATIVIDADE_MS. Pelo caminho, informa a fração já feita.

import http from "node:http";

/** Sem nenhum byte do servidor por este tempo, o pedido é encerrado. */
export const INATIVIDADE_MS = 10 * 60_000;
/** Tamanho típico de uma resposta, em pedaços (tokens), para estimar a fração da escrita. */
const PEDACOS_ESPERADOS = 900;

interface PedacoDaResposta {
  choices?: { delta?: { content?: string | null }; message?: { content?: string } }[];
  prompt_progress?: { total?: number; processed?: number; cache?: number };
  error?: { message?: string } | string;
}

const mensagemDeErro = (dados: PedacoDaResposta | null): string => {
  const erro = dados?.error;
  return (typeof erro === "string" ? erro : erro?.message) ?? "";
};

/**
 * Envia o pedido de conversa com `stream: true` e devolve o texto completo. `aoAvancar` recebe
 * de 0 a 1: a leitura do pedido pelo modelo (quando o servidor informa) e depois a escrita.
 */
export function conversarAosPoucos(
  url: string, cabecalhos: Record<string, string>, corpo: Record<string, unknown>, quem: string,
  aoAvancar: (fracao: number) => void = () => undefined, inatividadeMs = INATIVIDADE_MS,
): Promise<string> {
  const endereco = new URL(url);
  const dados = JSON.stringify({ ...corpo, stream: true });
  return new Promise<string>((resolver, rejeitar) => {
    let texto = "";
    let pedacos = 0;
    let feito = 0;
    let terminou = false;
    const avancar = (fracao: number) => {
      if (fracao > feito) aoAvancar((feito = Math.min(1, fracao)));
    };
    const falhar = (motivo: string) => {
      if (terminou) return;
      terminou = true;
      pedido.destroy();
      rejeitar(new Error(motivo));
    };
    const pedido = http.request(endereco, { method: "POST", headers: { ...cabecalhos, "content-length": Buffer.byteLength(dados) } }, (resposta) => {
      resposta.setEncoding("utf8");
      let bruto = "";
      let resto = "";
      const sse = String(resposta.headers["content-type"] ?? "").includes("text/event-stream");
      const lerLinha = (linha: string) => {
        if (!linha.startsWith("data:")) return;
        const conteudo = linha.slice(5).trim();
        if (!conteudo || conteudo === "[DONE]") return;
        let pedaco: PedacoDaResposta;
        try {
          pedaco = JSON.parse(conteudo) as PedacoDaResposta;
        } catch {
          return;
        }
        if (mensagemDeErro(pedaco)) return falhar(`${quem} recusou o pedido: ${mensagemDeErro(pedaco)}`);
        const leitura = pedaco.prompt_progress;
        if (leitura?.total) avancar(0.3 * Math.min(1, (leitura.processed ?? 0) / leitura.total));
        const parte = pedaco.choices?.[0]?.delta?.content;
        if (parte) {
          texto += parte;
          pedacos += 1;
          avancar(0.3 + 0.65 * Math.min(1, pedacos / PEDACOS_ESPERADOS));
        }
      };
      resposta.on("data", (bloco: string) => {
        if (!sse || resposta.statusCode !== 200) { bruto += bloco; return; }
        const linhas = (resto + bloco).split(/\r?\n/);
        resto = linhas.pop() ?? "";
        for (const linha of linhas) lerLinha(linha);
      });
      resposta.on("aborted", () => falhar(`${quem} parou no meio da resposta (o programa do modelo fechou; pode ter faltado memória).`));
      resposta.on("end", () => {
        if (terminou) return;
        if (resposta.statusCode !== 200) {
          let lido: PedacoDaResposta | null = null;
          try { lido = JSON.parse(bruto) as PedacoDaResposta; } catch { /* sem JSON */ }
          return falhar(`${quem} respondeu ${resposta.statusCode}${mensagemDeErro(lido) ? `: ${mensagemDeErro(lido)}` : "."}`);
        }
        if (sse) lerLinha(resto);
        else {
          // Servidor que ignora "stream": a resposta veio inteira.
          try {
            texto = (JSON.parse(bruto) as PedacoDaResposta).choices?.[0]?.message?.content ?? "";
          } catch {
            texto = "";
          }
        }
        if (!texto) return falhar(`${quem} devolveu resposta sem texto.`);
        terminou = true;
        avancar(1);
        resolver(texto);
      });
    });
    // Conta o silêncio, não o tempo total: um modelo lento que segue respondendo não é cortado.
    pedido.setTimeout(inatividadeMs, () => falhar(`${quem} ficou ${Math.round(inatividadeMs / 60_000)} minutos sem responder; o pedido foi encerrado.`));
    pedido.on("error", (erro: NodeJS.ErrnoException) => {
      const fechado = erro.code === "ECONNREFUSED" || erro.code === "ECONNRESET";
      falhar(fechado ? `${quem} não está atendendo em ${endereco.host} (o programa do modelo fechou ou não ligou).` : `${quem} não pôde ser consultado: ${erro.message}`);
    });
    pedido.end(dados);
  });
}
