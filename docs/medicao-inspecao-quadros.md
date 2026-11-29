# Inspeção de quadros: concorrência e recursos (EDT-112)

Em 29/11/2026, foi comparada a inspeção sequencial com um protótipo de até dois FFmpegs simultâneos, usando a mesma mídia sintética e seis rodadas válidas alternadas após aquecimento. Os resultados de imagem e estatísticas produziram o mesmo hash.

| Mediana | Sequencial | Concorrente |
|---|---:|---:|
| Tempo | 1,237 s | 0,757 s |
| CPU acumulada da árvore | 2,812 s | 3,078 s |
| Pico de memória residente da árvore | 153,4 MiB | 211,9 MiB |
| Pico da soma dos FFmpegs | 56,4 MiB | 108,3 MiB |

A concorrência foi mais rápida nessa amostra, mas aumentou o consumo de CPU e memória; por isso, não foi incorporada. A amostragem da GPU não comprovou uso atribuível à inspeção. A memória foi amostrada aproximadamente a cada 10 ms, podendo subestimar picos curtos, e a soma pode contar páginas compartilhadas mais de uma vez. O tempo exclui a inicialização do Node, enquanto a CPU total a inclui. Resultados brutos temporários: `%TEMP%/frankframes-edt112-measure/results.json`.

## Decodificação CUDA com download (29/11/2026)

Na RTX 4060 (driver 610.88, Windows), com o FFmpeg de `FRANKFRAMES_HOME=C:/Users/rober/Sync/FrankFrames/frankframes/vendor`, foi ensaiada a fonte local `video-teste.mp4` (H.264 Main, yuv420p, 1080×1920, 30 fps). A rota de referência é o mesmo grafo de `inspectFrames`, com um processo por instante. A variante solicita `-hwaccel cuda -hwaccel_output_format cuda` antes da entrada e acrescenta `hwdownload,format=nv12` antes do split. O log verbose mostrou `pix_fmt: cuda` e entrada do filtro `pixfmt:cuda`; o download para o host é explícito. O PNG e a redução de luminância continuam no host. Não foi medido tráfego PCIe nem eventuais cópias internas; não há alegação de zero cópia.

Após uma rodada de aquecimento, três rodadas na ordem CPU/CUDA tiveram medianas de **0,56/0,75 s** para 1 instante e **2,71/3,60 s** para 5 instantes (0,5; 1,5; 3; 5; 7 s). Os tempos incluem inicialização do FFmpeg e consulta de memória livre antes de cada processo, excluem probe e cálculo de estatísticas do Node, e não isolam o custo da consulta; são indicativos, não benchmark controlado. As miniaturas cinza de 2304 bytes foram idênticas por hash nos cinco instantes; os PNGs e seus pixels diferiram. Para 1,5 s, o PSNR RGB entre PNGs foi 45,01 dB. Outros codecs, conteúdo, GPUs e condições não foram avaliados.

Para reproduzir cada extração, substitua `<ffmpeg>`, `<entrada>`, `<png>` e `<gray>` por caminhos próprios, usando saídas novas. Referência:

```text
<ffmpeg> -hide_banner -loglevel error -nostdin -ss 1.5 -i <entrada> -an -filter_complex "[0:v]split=2[png][thumb];[thumb]scale=64:36,format=gray[gray]" -map "[png]" -frames:v 1 -y <png> -map "[gray]" -frames:v 1 -f rawvideo -y <gray>
```

Variante: inserir `-hwaccel cuda -hwaccel_output_format cuda` antes de `-i` e substituir o começo do grafo `[0:v]split` por `[0:v]hwdownload,format=nv12,split`. Para verificar a rota, executar uma extração com `-loglevel verbose` e verificar o formato de entrada CUDA do grafo; falha de CUDA deve ser informada, sem repetição automática por CPU. Comparar bytes cinza e pixels decodificados, além de medir tempos em rodadas alternadas. Artefatos desta rodada permanecem em `%TEMP%/edt112-gpu-ef789b32ee8c49a2b487d626ec5e9405`.

**Decisão:** não incorporar esta variante: não mostrou ganho nesta amostra e muda pixels. O comportamento padrão permanece intacto. Uma implementação futura deverá automatizar, pela entrada pública de inspeção, a comparação de PNG, luminância e seleção temporal com o caminho existente, testar indisponibilidade de CUDA e assegurar erro explícito ou fallback somente quando solicitado. Deve medir também um e muitos instantes, codecs suportados e transferências reais ao host antes de reivindicar melhoria.

Validação da rota existente: `node --test packages/producer/test/frames.test.ts`, com o `FRANKFRAMES_HOME` acima: 7 testes passaram. O teste compara o PNG e as estatísticas com extrações independentes. Não houve alteração de código nem execução do gate.
