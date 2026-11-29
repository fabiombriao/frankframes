# Aceite sintético de legendas na GPU

Em 29/11/2026, uma transcrição simulada foi aplicada a um clipe com início em 1 s, offset de 1 s e velocidade 2×. A palavra deveria aparecer de 1,5 s a 2,0 s. Uma fonte de vídeo preta sintética foi adicionada para atender à rota CEF/Vulkan.

O Studio exportou os formatos 640×360 e 360×640 com AV1, áudio, 150 quadros a 30 fps e rota reportada `cef-vulkan`. No preview e nos MP4s, a legenda do modelo `classic` apareceu nos quadros 45, 51 e 59, e não apareceu nos quadros 42, 60 e 63. Os limites dos pixels claros coincidiram em cada par: x=295–343, y=291–304 na horizontal; x=152–207, y=497–512 na vertical.

Este aceite cobre uma palavra e os quadros amostrados, com provedor simulado. Não comprova reconhecimento de fala real nem mede transferências GPU/host. Os artefatos locais ficaram em `%TEMP%/ff-caption-cef-YKs0Xc` e são temporários. A regressão automatizada do preview está em `packages/cli/test/studio-transcribe.test.ts`.
