# Aceite local de GPU — EDT-146

Em 2026-11-29, no worktree `fbea` em `57cab2f`, a API real do Studio exportou uma composição sintética de 256×256, 12 fps e 2 s, com vídeo H.264, áudio senoidal e elemento CSS animado. O helper foi `C:/Users/rober/Sync/FrankFrames/frankframes/out/cef-probe/edt146-isolated-fbea/Release/ff-cef-probe.exe`; `FRANKFRAMES_HOME` apontou para `C:/Users/rober/Sync/FrankFrames/frankframes/vendor`.

Os dois POSTs para `/api/export` usaram `preset: high`, `vram: true` e `strictVram: true`. O master retornou 24 quadros e a seleção `[6, 18)` retornou 12 quadros; ambos terminaram sem avisos, com áudio e `videoRoute: cef-vulkan`. O ffprobe confirmou AV1 e AAC de 1 s no corte. A rota estrita exige CEF/Vulkan, sem fallback de quadros pela RAM; o resultado identifica a rota efetiva, não uma medição independente do tráfego PCIe.

Comparando os vídeos decodificados com o filtro `psnr` do FFmpeg vendorizado, os quadros 6 e 17 do master contra os quadros 0 e 11 do corte resultaram em 42,51 e 40,18 dB, respectivamente. O áudio decodificado em mono a 48 kHz foi comparado com amostras 24000–71999 do master: RMS do sinal 0,215655, RMS da diferença 0,000588 (0,27%). As diferenças incluem a codificação com perdas.

Os insumos, MP4s e roteiro de reprodução local estão em `out/edt146-acceptance/` neste worktree. Para repetir, definir as duas variáveis acima e executar `node scripts/acceptance/edt146-gpu.ts`; o roteiro cria os arquivos sintéticos nessa pasta e verifica o resultado da API. As comparações usam FFmpeg `select`, `setpts` e `psnr` para os quadros e PCM `f32le` para áudio. A prova não executou a suíte ampla, gate, CI ou push, conforme instrução do titular.

