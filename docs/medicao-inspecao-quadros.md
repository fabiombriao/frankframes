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

## Redução de luminância em Vulkan (30/11/2026)

Na mesma RTX 4060, `frames` agora verifica o decodificador Vulkan e recebe um pacote RGBA de 2×2 com média, desvio padrão e marcadores do shader. Isso reduz de 2304 para 16 os bytes de dados de análise devolvidos pelo FFmpeg por quadro. Na captura de PNG, o quadro RGBA segue para a compressão do arquivo solicitado. Sem PNG, as superfícies de vídeo ficam na placa até a redução.

Medição pontual com `video-teste.mp4`, incluindo sondagem do arquivo e da GPU. Exclui a inicialização do Node. Os cinco instantes são 0,5, 1,5, 3, 5 e 7 segundos. As medições com PNG nesta tabela ocorreram antes da unificação da seleção por PTS.

| Rota medida | Um instante | Cinco instantes | Bytes de análise para cinco |
|---|---:|---:|---:|
| Vulkan, PNG por instante | 1,69 s | 6,56 s | 80 |
| Vulkan, apenas métricas antes do agrupamento | 1,12 s | 3,74 s | 80 |
| Vulkan, apenas métricas após o agrupamento | 1,10 s | 1,29 s | 80 |

Os cinco conjuntos de média, desvio e classificação coincidiram nessa fonte. O A001 original também passou em H.264, com rotação pela placa, PNG de 1080×1920 e métricas iguais com e sem o PNG nos instantes 0,5, 6 e 13,5. Em outro ensaio no A001, sete pedidos próximos geraram seis extrações e 96 bytes. Cada resultado agrupado coincidiu com a seleção individual após a unificação por PTS. O teste sintético passou com preto uniforme e quadro metade preto, metade branco, além de pontos dos dois lados de uma troca a 30 fps. São ensaios da rota e do tráfego explícito de análise. O tempo histórico em software acima usa metodologia diferente.

```powershell
$env:FRANKFRAMES_HOME = (Resolve-Path vendor).Path
$env:FRANKFRAMES_FFMPEG_MODE = 'distribution'
node --test --test-concurrency=1 packages/producer/test/frames.test.ts packages/cli/test/frames-cli.test.ts packages/cli/test/studio-scene-gpu.test.ts
node packages/cli/src/cli.ts frames out/a001/assets/a001.mov --at 0.5,1.5,3,5,7 --stats-only --json
```

Regressões locais na RTX 4060. Treze testes passaram.

## PNG e luminância agrupados (30/11/2026)

A inspeção com PNG agora compartilha a seleção de até 64 instantes em uma janela de oito segundos. Para cada PTS distinto, um único FFmpeg decodifica em Vulkan, calcula luminância na placa e envia o quadro RGBA para compressão PNG. Pedidos que apontam ao mesmo quadro recebem cópias do mesmo PNG. Os 16 bytes de estatísticas são contados por quadro único, não por pedido. Os PNGs ainda exigem transferência de quadros completos para o host; a métrica de análise não inclui essa transferência nem cópias internas do driver.

Em uma medição pontual no A001, na RTX 4060, os instantes 0,5; 1,5; 1,51 e 1,52 s produziram os mesmos hashes de PNG e os mesmos valores de luminância nas duas rotas. Quatro extrações individuais levaram 6,01 s e o agrupamento levou 2,97 s; os bytes explícitos de análise passaram de 64 para 48 porque houve três quadros distintos. O tempo inclui os processos FFmpeg e não inclui sondagem da mídia, compilação do shader ou inicialização do Node. Foi uma rodada, sem alternância e sem controle de carga: não é garantia de ganho em outros vídeos. Para 1080×1920, o conteúdo RGBA equivale a aproximadamente 8,3 MB por quadro único enviado à compressão, sem medir alinhamento ou tráfego do driver.
