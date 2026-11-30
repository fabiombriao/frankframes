# Aceite local de GPU — EDT-146

Em 2026-11-29, no worktree `fbea` em `57cab2f`, a API real do Studio exportou uma composição sintética de 256×256, 12 fps e 2 s, com vídeo H.264, áudio senoidal e elemento CSS animado. O helper foi `C:/Users/rober/Sync/FrankFrames/frankframes/out/cef-probe/edt146-isolated-fbea/Release/ff-cef-probe.exe`; `FRANKFRAMES_HOME` apontou para `C:/Users/rober/Sync/FrankFrames/frankframes/vendor`.

Os dois POSTs para `/api/export` usaram `preset: high`, `vram: true` e `strictVram: true`. O master retornou 24 quadros e a seleção `[6, 18)` retornou 12 quadros; ambos terminaram sem avisos, com áudio e `videoRoute: cef-vulkan`. O ffprobe confirmou AV1 e AAC de 1 s no corte. A rota estrita exige CEF/Vulkan, sem fallback de quadros pela RAM; o resultado identifica a rota efetiva, não uma medição independente do tráfego PCIe.

Comparando os vídeos decodificados com o filtro `psnr` do FFmpeg vendorizado, os quadros 6 e 17 do master contra os quadros 0 e 11 do corte resultaram em 42,51 e 40,18 dB, respectivamente. O áudio decodificado em mono a 48 kHz foi comparado com amostras 24000–71999 do master: RMS do sinal 0,215655, RMS da diferença 0,000588 (0,27%). As diferenças incluem a codificação com perdas.

Para repetir, configurar o diretório de assets e executar `node scripts/acceptance/edt146-gpu.ts`; o roteiro cria uma pasta temporária exclusiva, verifica o resultado da API e exige PSNR mínimo de 35 dB nos quadros extremos. A comparação de áudio descrita acima foi feita separadamente em PCM `f32le`. A prova não executou a suíte ampla, gate, CI ou push, conforme instrução do titular.

## Fila pelo Studio

O teste local `packages/cli/test/studio-export-queue-gpu.test.ts` usou o A001 existente como fonte e exportou um master de 24 quadros e a seleção `[6, 10)` de 4 quadros, ambos com `videoRoute: cef-vulkan`. O terceiro item chegou à publicação, encontrou um destino ocupado durante o render e retornou `E_EXPORT_EXISTS`. O arquivo externo permaneceu intacto e a pasta ficou sem arquivos parciais. O teste usou um contador para verificar que as chamadas reais ao produtor foram sequenciais. Execute com `FRANKFRAMES_GPU_ACCEPTANCE=1` e `FRANKFRAMES_GPU_TEST_VIDEO` apontando para uma fonte compatível com CEF/Vulkan.

Com a opção de legendas, o mesmo teste exporta o master com a faixa visível e o trecho com `omitCaptions: true`. A comparação do quadro 6 do master com o quadro 0 do trecho usa decodificação Vulkan e baixa apenas uma amostra de 2×2 pixels por saída. A amostra confirma o magenta do host de legendas no master e o verde do gráfico debaixo desse host no trecho, com o HTML autoral intacto.

O trecho também usou a taxa alvo configurada de 900.000 bits/s em AV1 CEF/Vulkan. O teste do plano CEF verifica o valor exato enviado ao helper. O arquivo final tem taxa variável.

O trecho redimensionado usa canvas autoral quadrado de 256 × 256 e saída de 384 × 256. O ffprobe sem sondagem de stream confirmou dimensões e SAR 1:1. O teste amostrou 2 × 2 pixels em duas regiões com decodificação Vulkan, confirmando a barra lateral preta e o gráfico na posição transladada em 64 px.

Na validação de FPS, a seleção `[6, 10)` na timeline de 12 FPS começa em 0,500 s. O MP4 tem cinco quadros a 15 FPS. A camada verde existe só entre 0,490 e 0,515 s, o que detecta deslocamento para qualquer um dos instantes vizinhos da nova grade. O áudio AAC tem duração de aproximadamente 1/3 s e já contém o tom na primeira décima de segundo. A prova inclui outro trecho com dez quadros a 30000/1001 FPS e verifica a fração no arquivo. Ambos seguem `cef-vulkan`.

O trecho a 30000/1001 também exercitou Rec.709 SDR. O grafo de saída contém a conversão Vulkan, o ffprobe sem sondagem confirmou matriz, transferência, primárias e nível de vídeo, e `trace_headers` confirmou os três códigos Rec.709 no AV1 em cópia de stream. A comparação leu duas amostras 2 × 2 decodificadas em Vulkan e normalizadas ao mesmo sRGB. A diferença do gráfico ficou abaixo do limite de 22 níveis por canal. O master manteve a sinalização legada.

A capa enfileirada do quadro 6 gerou AVIF com um pacote AV1 de 256 × 256 e sem trilha de áudio. O relatório registrou `cef-vulkan`; uma amostra de 2 × 2 pixels decodificada em Vulkan confirmou o gráfico verde que só aparece nesse ponto da composição. O mux usou cópia do pacote comprimido.

O lote enviou dois HTMLs distintos no mesmo POST enquanto o master estava em execução. Ambos renderizaram
um quadro na rota `cef-vulkan`, um pelas marcas salvas e outro pelo intervalo explícito. As amostras 2 × 2
em Vulkan distinguiram o gráfico azul da sequência alternativa e o laranja da principal. O teste também
verificou os HTMLs autorais intactos, a serialização dos renders e a continuação após um conflito de publicação.

Com o helper `FF_CEF_HTML_ONLY_V1`, o Studio também exportou um trecho de quatro quadros e uma capa de
uma composição gráfica de 256 × 256, sem fonte de vídeo. O trecho saiu em AV1 com áudio AAC. O relatório
confirmou `cef-vulkan`, zero callbacks em software e ausência da passagem de geometria de vídeo.
As amostras 2 × 2 em Vulkan confirmaram fundo branco, troca de verde para magenta e capa no quadro 6.
A sondagem reconheceu o helper anterior como incompatível com esta rota e recusou mídia incorporada fora da timeline.

Uma rodada da sonda com textura de entrada de 32 × 32, 12 quadros e preset `draft` levou 1,19 s em 1920 × 1080
e 1,07 s em 1080 × 1920, a 30 FPS na RTX 4060. São tempos pontuais da sondagem, sem comparação de latência
com a versão anterior. O teste com mídia A001 passou pelo mesmo helper instalado.

