# Aceite local: PTS e blend CEF/Vulkan

Em 29/11/2026, com o vendor e helper CEF do projeto principal, o teste `FF_ACCEPT_BLEND_CEF=1 node --test scripts/acceptance/two-video-cef.test.ts` passou nas taxas de 4 e 8 fps, comparando quadros e intervalos com o render integral e exigindo `cef-vulkan`. Uma tentativa anterior terminou com falha do processo GPU; a repetição com o helper explicitamente configurado passou.

A cópia de `out/a001/index.html` e seus recursos foi renderizada com `vram`, `strictVram`, hardware, AV1 standard e um worker. A API informou `cef-vulkan`, 1357 frames, 1357 texturas e zero callbacks software; `ffprobe -count_frames` confirmou 1357 quadros. Artefatos locais em `out/a001-aceite/`. Os callbacks não medem tráfego GPU/host independente. A referência anterior documentada em `docs/aceite-edt108-a001.md` também tinha 1357 quadros e rota `cef-vulkan`.

O teste `CEF preserva PTS anterior em cortes sem blend` falhou com o tratamento indiscriminado de 9b8e088 e passou com o tratamento restrito a blends. Os testes de `media.test.ts`, `layered.test.ts` e `video-blend-plan.test.ts` passaram (20 testes). Não houve gate CI nem push, conforme solicitado.

## Validação adicional em 29/11/2026

Hardware: Windows, NVIDIA GeForce RTX 4060, driver 610.88. No PowerShell, configurar:

```powershell
$env:FRANKFRAMES_HOME='C:\Users\rober\Sync\FrankFrames\frankframes\vendor'
$env:FRANKFRAMES_CEF_EXE='C:\Users\rober\.codex\worktrees\4dbd\frankframes\out\cef-probe\drenagem\Release\ff-cef-probe.exe'
$env:FF_ACCEPT_BLEND_CEF='1'
node --test scripts/acceptance/video-frame-independence.test.ts
node --test scripts/acceptance/push-video-cef.test.ts
node --test packages/producer/test/translation-threshold.test.ts
node --test --test-name-pattern='VRAM aplica a máscara' packages/producer/test/layered.test.ts
```

Todos passaram executados separadamente. O primeiro gera fonte de 4 fps com oito bits do número de quadro em faixas e compara cada quadro decodificado com `planVideoFrames`: velocidades 0,75 e 1,25, offset 0,5 s, quadros 0–7 em `camadas` e corte 1–7 em `cef-vulkan`, incluindo o último. A rota sem CEF rejeita corte por contrato. O teste de translação usa Chrome e cobre ±0,0009, ±0,001, ±0,0011 px, soma de `transform` e `translate`, porcentagem, rotação e escala neutras e escala incompatível. O teste de empurrar conserva as comparações de cada quadro entre render integral e recortes para 30000/1001 e 24000/1001. Também decodifica independentemente os oito bits do índice e o identificador de cada fonte durante a região central da sobreposição (1,35–1,65 s), tanto no integral quanto nos recortes que a incluem. As fontes são geradas na grade racional da saída; os índices esperados vêm de `planVideoFrames`, com offsets de 0,5 e 0,25 s e velocidades 1,25 e 0,75. O teste exige que ambas sejam visíveis e verifica amostras a cada 8 pixels. Passou nas duas taxas. Em controles separados, somar 1 temporariamente ao índice esperado de cada fonte causou falha nas duas taxas; a alteração foi removida. O teste não verifica independentemente os índices nas bordas da transição nem em outras taxas, codecs ou frequências de origem; `planVideoFrames` é o oráculo, não uma medição independente do contrato temporal.

O teste VRAM reportou `cef-vulkan`, 12 frames, 3 texturas e zero callbacks software, além da mensagem de Vulkan da decodificação ao encode. O plano de composição também verifica ausência de `hwdownload`/`hwupload`; isso e os callbacks não constituem medição independente de transferências GPU/host. A execução simultânea de testes CEF falhou com conflito de cache e processo GPU; os testes afetados passaram isolados. Não foram executados gate, commit ou push.

Em 29/11/2026, após a integração local das alterações de subcomposição, volume e GPU, a API do Studio exportou novamente o A001 em AV1 standard com VRAM estrita: `cef-vulkan`, 1.357 quadros e áudio presente. O SHA-256 do MP4 `out/a001/a001-aceite-studio-1795980632492.mp4` é idêntico ao de `out/a001/edt110-studio-gpu.mp4`: `724C6FA4E0B6C184E4DB3822526ADA1BE76C29591BBC6F116A4B82EE490EE05A`. Esta execução não mediu independentemente transferências GPU/host.

Após migrar a verificação AV1 da sonda para decodificação e reencodificação Vulkan, o A001 foi novamente exportado em AV1 standard, um worker e VRAM estrita. A rota informada foi `cef-vulkan`, com 1.357 quadros, 1.357 texturas, zero callbacks em software e áudio presente; a captura levou 74,071 s. O SHA-256 de `out/a001/a001-probe-vulkan-1795986892865.mp4` é `724c6fa4e0b6c184e4db3822526ada1be76c29591bbc6f116a4b82ee490ee05a`, igual à referência anterior. Não foi feita medição independente das transferências internas do driver.
