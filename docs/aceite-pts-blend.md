# Aceite local: PTS e blend CEF/Vulkan

Em 29/11/2026, com o vendor e helper CEF do projeto principal, o teste `FF_ACCEPT_BLEND_CEF=1 node --test scripts/acceptance/two-video-cef.test.ts` passou nas taxas de 4 e 8 fps, comparando quadros e intervalos com o render integral e exigindo `cef-vulkan`. Uma tentativa anterior terminou com falha do processo GPU; a repetição com o helper explicitamente configurado passou.

A cópia de `out/a001/index.html` e seus recursos foi renderizada com `vram`, `strictVram`, hardware, AV1 standard e um worker. A API informou `cef-vulkan`, 1357 frames, 1357 texturas e zero callbacks software; `ffprobe -count_frames` confirmou 1357 quadros. Artefatos locais em `out/a001-aceite/`. Os callbacks não medem tráfego GPU/host independente. A referência anterior documentada em `docs/aceite-edt108-a001.md` também tinha 1357 quadros e rota `cef-vulkan`.

O teste `CEF preserva PTS anterior em cortes sem blend` falhou com o tratamento indiscriminado de 9b8e088 e passou com o tratamento restrito a blends. Os testes de `media.test.ts`, `layered.test.ts` e `video-blend-plan.test.ts` passaram (20 testes). Não houve gate CI nem push, conforme solicitado.
