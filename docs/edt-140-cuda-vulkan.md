# EDT-140 — sonda CUDA/Vulkan

Em 2026-11-29, Windows 11, RTX 4060, driver 610.88, FFmpeg 9.0.2 Gyan instalado localmente: duas fontes locais H.264 e HEVC, decodificação CUDA, primeiro quadro de cada, `hwmap` com `mode=read+direct`, libplacebo e download somente depois da composição. O teste real falhou no primeiro mapeamento com `Failed to map frame: -40` / `Function not implemented`; nenhum resultado foi produzido. O FFmpeg pinado do projeto não estava disponível neste checkout. Isso não demonstra que toda interoperabilidade CUDA/Vulkan seja impossível.

Para reproduzir em PowerShell, aponte os três caminhos locais e execute:

```powershell
$env:FF_CUDA_TEST_FFMPEG = 'C:/caminho/ffmpeg.exe'
$env:FF_CUDA_TEST_VIDEO = 'C:/caminho/base.mp4'
$env:FF_CUDA_TEST_VIDEO_2 = 'C:/caminho/topo.mp4'
node --test packages/producer/test/video-cuda-vulkan-probe.test.ts
```

O teste de hardware falha explicitamente na barreira e fica desabilitado sem os três caminhos. O grafo é apenas uma sonda de interoperabilidade: ainda não aplica o shader de opacidade do planejador, nem valida pixels ou sincronização entre APIs. Mesmo se passar, não comprova o blend requerido; isso exige verificação do resultado contra uma referência e sincronização comprovada. Não há fallback nem codificação de vídeo.
