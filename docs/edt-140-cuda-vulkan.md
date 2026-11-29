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

## Sonda D3D11VA → Vulkan

Em 2026-11-29, na RTX 4060 com o FFmpeg vendor da instalação principal, duas fontes H.264 locais escolheram `d3d11` no decoder. O `hwmap=derive_device=vulkan:mode=read+direct` falhou já na configuração do primeiro filtro: `Failed to created derived device context: -40` / `Function not implemented`. Não houve quadro composto nem cópia intermediária ao host. Esta sonda testa o caminho implementado pelo FFmpeg, não a importação nativa de textura D3D11 existente no CEF.

```powershell
$env:FF_D3D11_TEST_FFMPEG = 'C:/caminho/ffmpeg.exe'
$env:FF_D3D11_TEST_VIDEO = 'C:/caminho/base.mp4'
$env:FF_D3D11_TEST_VIDEO_2 = 'C:/caminho/topo.mp4'
node --test packages/producer/test/video-d3d11-vulkan-probe.test.ts
```

A próxima etapa nativa precisa copiar cada sub-recurso do array de superfícies do decoder D3D11 para uma textura compartilhável, sincronizá-la com Vulkan e tratar NV12/P010 e cores; a ponte CEF atual importa BGRA, não prova esses requisitos. A sonda não verifica pixels de blend nem sincronização e não habilita produção. O teste de regressão da futura ponte deve usar duas fontes com cores conhecidas e quadros distintos, comparar a composição final com referência e verificar a ordem dos quadros e a ausência de download intermediário.
