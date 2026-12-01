"""Transcreve a fala de um arquivo de áudio ou vídeo com o faster-whisper.

Uso: python transcrever.py ARQUIVO MODELO DISPOSITIVO TIPO_DE_CALCULO IDIOMA PASTA_DE_MODELOS
MODELO é o nome (o faster-whisper procura em PASTA_DE_MODELOS) ou a pasta de um modelo já
baixado pelo programa. Imprime linhas JSON {"andamento": fração do áudio transcrita} e, por
último, o resultado. IDIOMA vazio = detectar automaticamente.
Chamado por whisper.ts; roda inteiramente no computador do usuário.

Se a placa de vídeo for pedida e não puder ser usada (bibliotecas ausentes, memória
insuficiente, driver), a transcrição é refeita pelo processador e o motivo vai no campo
"aviso": a falta de GPU nunca impede a transcrição.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gpu  # noqa: E402  (módulo desta pasta)


def falar(objeto):
    sys.stdout.write(json.dumps(objeto, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def transcrever(arquivo, modelo, dispositivo, calculo, idioma, pasta):
    from faster_whisper import WhisperModel

    whisper = WhisperModel(modelo, device=dispositivo, compute_type=calculo, download_root=pasta or None)
    # O filtro de voz evita que o modelo "invente" frases sobre música ou ruído.
    segmentos, info = whisper.transcribe(arquivo, language=idioma or None, vad_filter=True)
    # Os segmentos saem aos poucos: cada um informa até onde o áudio já foi transcrito.
    lista = []
    for s in segmentos:
        if info.duration:
            falar({"andamento": round(min(1.0, s.end / info.duration), 3)})
        if s.text.strip():
            lista.append({"inicioSeg": round(s.start, 2), "fimSeg": round(s.end, 2), "texto": s.text.strip()})
    return {
        "idioma": info.language if lista else "",
        "texto": " ".join(s["texto"] for s in lista),
        "tempoDeFalaSeg": round(sum(s["fimSeg"] - s["inicioSeg"] for s in lista), 2),
        "segmentos": lista,
    }


def main() -> int:
    arquivo, modelo, dispositivo, calculo, idioma, pasta = sys.argv[1:7]
    sys.stdout.reconfigure(encoding="utf-8")
    gpu.preparar()
    try:
        resultado = transcrever(arquivo, modelo, dispositivo, calculo, idioma, pasta)
    except Exception as erro:
        if dispositivo != "cuda":
            raise
        resultado = transcrever(arquivo, modelo, "cpu", "int8", idioma, pasta)
        resultado["aviso"] = f"A placa de vídeo não pôde ser usada ({type(erro).__name__}: {erro}); a transcrição foi feita pelo processador."[:400]
    falar(resultado)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as erro:  # a mensagem vai para o chamador decidir o que fazer
        print(f"{type(erro).__name__}: {erro}", file=sys.stderr)
        sys.exit(1)
