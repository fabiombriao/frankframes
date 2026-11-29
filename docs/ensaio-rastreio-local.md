# Rastreio facial — investigação local (2026-11-29)

O backlog identifica reenquadramento como EDT-132; EDT-131 é montagem por transcrição. A investigação atende ao pedido de rastreio associado a EDT-131, sem marcar cartão como concluído.

## Ensaio

Com `FRANKFRAMES_HOME` apontando para o `vendor` do repositório principal, foi analisado localmente `out/ci-face-7a1666/amostra/assets/source.mp4` daquele repositório. A fonte é um vídeo horizontal de quatro segundos com duas imagens de uma pessoa e áudio; não foi versionada nem enviada a serviço externo. O modelo já existia localmente. A origem e a natureza da montagem não foram verificadas, e não foi identificada oclusão. Não serve como aceite de movimento ou oclusão reais.

O comando `node packages/cli/src/cli.ts reframe <fonte> -o <pasta-nova> --duration 4` produziu 16 detecções por lado em 16 amostras. O adaptador reportado foi ANGLE NVIDIA GeForce RTX 4060 / Direct3D11; isso verifica o adaptador WebGL e a configuração do delegado GPU, não a rota de decodificação nem as transferências ao host. A exportação `node packages/cli/src/cli.ts render <pasta-nova>/index.html -o <pasta-nova>/result.mp4 --preset draft` gerou 120 quadros, quatro segundos e uma faixa de áudio. FFprobe mostrou início zero em vídeo e áudio na fonte e na saída, áudio de quatro segundos em ambos; a saída apresentou áudio não silencioso. Isso não comprova sincronismo labial nem identidade de conteúdo sonoro. Não foi verificada rota de GPU da exportação.

Em `out/cena-dupla.mp4`, os primeiros cinco segundos produziram zero detecções em 20 amostras; o primeiro quadro inspecionado era preto. Dois arquivos em Downloads com dimensões codificadas 1920×1080 foram recusados como verticais após rotação. Nenhuma dessas observações demonstra defeito no rastreio.

Uma nova execução usou o FFmpeg LGPL do vendor, com hashes dos binários conferidos pelo manifesto, e repetiu o rastreio na RTX 4060: 16 detecções por lado em 16 amostras. Um keyframe de foco foi editado pelo Studio e permaneceu após reabertura. A composição resultante foi exportada com `strictVram: true`: rota `cef-vulkan`, 120 quadros, uma textura e zero callbacks em software. O arquivo `out/face-real-vendor-20261129/result-vram-1795987039371.mp4` na worktree de ensaio contém AV1 1080×1920 e AAC, ambos com quatro segundos. A rota informada e os callbacks não medem cópias internas do driver. O enquadramento e o sincronismo ainda não foram conferidos visualmente.

## Regressão repetível

`node --test packages/producer/test/face-tracks.test.ts packages/producer/test/face-analysis.test.ts packages/cli/test/studio-reframe.test.ts`: 14 testes passaram. Incluem perda simulada de detecção, trajetória, inversão e preservação de uma trilha de áudio. São testes sintéticos e não substituem uma gravação real com movimento, oclusão e fala sincronizada. Não houve alteração de comportamento nem correção identificada para testar antes e depois.

Falta obter uma gravação local horizontal adequada, testar movimento e oclusão, conferir visualmente o reenquadramento e comparar fala e sincronismo na exportação. O gate completo não foi executado por instrução do usuário.
