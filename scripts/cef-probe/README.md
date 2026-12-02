# Captura em VRAM com CEF (EDT-103)

A sonda usa CEF fora da tela com BeginFrame externo e a página compilada pelo produtor.
No Windows, copia a textura BGRA compartilhada do CEF enquanto o callback está ativo.
Importa a cópia D3D11 em um dispositivo Vulkan criado pelo FFmpeg e sincroniza os dois
com um keyed mutex. Uma cópia Vulkan alimenta o `buffer` do libavfilter, que passa pelo
libplacebo e devolve `AVFrame` em Vulkan com o PTS da composição.

A sonda mantém o viewport da composição dentro de um iframe e desenha dois marcadores na faixa
de quatro pixels abaixo do quadro. Lê oito bytes dos marcadores por callback candidato, descarta
pinturas atrasadas, confere o alfa pré-multiplicado e passa só o retângulo da composição ao filtro.
Reutiliza a última textura quando o inspetor do render por camadas encontra a mesma assinatura visual.
Use o executável com HTML local confiável, pois o SDK minimal pinado usa CEF sem sandbox.

## Compilar no Windows x64

Use Visual Studio 2022 Build Tools com C++ para Desktop, CMake e o loader Vulkan do driver.
Descompacte os três SDKs sob `out/cef-probe` após conferir o SHA-256 de cada arquivo.

| SDK | Arquivo | SHA-256 |
| --- | --- | --- |
| CEF (BSD-3-Clause) | [158.0.6+g23f1736, win64 minimal](https://cef-builds.spotifycdn.com/cef_binary_158.0.6%2Bg23f1736%2Bchromium-158.0.8127.89_windows64_minimal.tar.bz2) | `1da0b9fe0e915bd41448939f944003d848f8d9e4d15c7d85d7a17cce656b1a9a` |
| Vulkan-Headers (Apache-2.0 ou MIT) | [v1.3.296](https://codeload.github.com/KhronosGroup/Vulkan-Headers/tar.gz/refs/tags/v1.3.296) | `e204e0b3c19f622d197df945737f5db913d6621830999b8578d34e80a7c90585` |
| FFmpeg compartilhado (LGPL) | [N-129308-g17de9f8597, win64 LGPL shared](https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-26-12-56/ffmpeg-N-129308-g17de9f8597-win64-lgpl-shared.zip) | `7c7627690848a4de59f342012d973f00107df6595a7ae2bfc559a764a4a1ed8c` |

```powershell
$cefRoot = (Resolve-Path 'out/cef-probe/cef_binary_158.0.6+g23f1736+chromium-158.0.8127.89_windows64_minimal').Path.Replace('\','/')
$vkRoot = (Resolve-Path 'out/cef-probe/Vulkan-Headers-1.3.296').Path.Replace('\','/')
$ffRoot = (Resolve-Path 'out/cef-probe/ffmpeg-N-129308-g17de9f8597-win64-lgpl-shared').Path.Replace('\','/')
cmake -S scripts/cef-probe -B out/cef-probe/repro -A x64 "-DCEF_ROOT=$cefRoot" "-DVULKAN_HEADERS=$vkRoot" "-DFFMPEG_SDK=$ffRoot"
cmake --build out/cef-probe/repro --config Release
node scripts/cef-probe/run.mjs out/cef-probe/repro/Release/ff-cef-probe.exe out/a001/index.html 12
```

Omita o limite `12` para testar toda a composição. A aprovação exige o mesmo número de
frames capturados e filtrados em Vulkan, PTS sequencial e zero callbacks em software.

## Render completo

```powershell
$env:FRANKFRAMES_CEF_EXE = (Resolve-Path out/cef-probe/repro/Release/ff-cef-probe.exe).Path
node packages/cli/src/cli.ts render out/a001/index.html --vram --gpu hardware --workers 1 -o out/a001/a001-cef-vram.mp4
```

O `--vram` também encontra o executável em `cef/win64/ff-cef-probe.exe` abaixo de `FRANKFRAMES_HOME`
(ou do diretório de assets padrão). No monorepo, instale o binário e os recursos com
`cmake --install out/cef-probe/repro --config Release --prefix vendor/cef`.
Ao atualizar uma instalação antiga, reconstrua os dois executáveis e repita a instalação no mesmo prefixo; `setup` e `doctor` avisam se o supervisor estiver ausente. O CEF é opcional nesses comandos. Uma execução CEF iniciada falha se não puder usar GPU.

O helper que anuncia `FF_CEF_ISOLATED_ROOT_V1` cria uma raiz de cache exclusiva para cada processo
sob seu diretório de trabalho, em vez de compartilhar o diretório padrão do CEF com outros aplicativos.
No render, essa raiz fica nos temporários e é removida após o encerramento confirmado do supervisor;
`--keep` a conserva para diagnóstico. Executando a sonda diretamente, a pasta `cef-root-*` fica no
diretório de trabalho e pode ser removida após o término do processo. Instalações antigas continuam
usando o comportamento anterior até reconstruir e instalar o helper atualizado. Isolamento de cache
não impede disputa por VRAM ou falhas do driver.
`frankframes doctor` e `frankframes setup --check` avisam quando o helper não anuncia essa capacidade
ou quando a verificação falha; o aviso não testa a GPU nem transforma o CEF opcional em requisito do setup.

Para vídeo com opacidade sobre fundo JPEG, PNG ou WebP local estático, o helper precisa anunciar `FF_CEF_BACKGROUND_READY_V1`: ele aguarda a leitura e decodificação da imagem antes da captura. Um helper anterior retorna erro solicitando atualização. APNG e WebP animado são recusados. Essas operações da imagem usam memória do navegador; a composição de vídeo testada segue em CEF/Vulkan. O executável instalado em `vendor/cef` é local e não acompanha os arquivos versionados: outro computador precisa obter ou compilar e instalar um helper atualizado.

Para composições sem fonte de vídeo, o helper que anuncia `FF_CEF_HTML_ONLY_V1` recebe um plano
com zero fontes. O grafo consome apenas a textura da composição. Há um único passe de captura e
encode Vulkan. A área transparente do documento recebe o branco da captura integral, com os
marcadores mantidos fora desse fundo. O teste opt-in `studio-cef-html-gpu.test.ts` cobre MP4 com
áudio, capa AVIF e um intervalo que atravessa uma troca visual.

Nas composições com vídeo, o primeiro passe em CEF transmite só os metadados de vídeo e layout. O segundo entrega texturas
para o grafo libavfilter nativo, que decodifica, compõe vídeo, vidro, gradiente e HTML e codifica AV1
na mesma GPU. A barra usa um shader alimentado por valores numéricos. O processo principal monta o
áudio e o MP4. Use `--keep` para guardar o plano e os shaders. Com `FRANKFRAMES_CEF_TRACE=1` essa
pasta também contém os logs nativos. Helpers antigos limitam o trecho a 16.384 frames; o helper atualizado anuncia suporte a marcador RGB24. O limite teórico do marcador não garante que trechos próximos desse tamanho possam ser processados, pois a saída do supervisor, a memória e o tempo também impõem limites. Reconstrua e instale o helper para usar o novo protocolo.
A integração Linux depende da importação e sincronização de superfícies DMA-BUF.

Para abrir uma fonte, o helper seleciona um decoder do codec que anuncie suporte ao dispositivo e
ao formato de quadro Vulkan. As informações iniciais vêm do contêiner. Formatos que não exponham
os dados necessários no momento da abertura podem ser recusados. A análise opt-in de
`packages/cli/test/studio-reframe.test.ts` cobre render de fontes H.264 e AV1 na RTX 4060.

### Perfil de captura

Use `FRANKFRAMES_CEF_PROFILE=1` com um helper reconstruído para receber eventos `perfil-cef`
das fases `scan` e `encode` no progresso do produtor. O perfil agrega os tempos de seek,
espera do compositor, inspeção de estilos e geometria, chegada do paint, cópia D3D11, cópia
Vulkan, fence e envio ao grafo e encoder. Também conta os callbacks descartados e os bytes
lidos do buffer dos marcadores. A fence faz parte da cópia Vulkan, e a espera pelo paint
inclui o tempo dos candidatos descartados. Esses números são tempos de parede observados
pelo helper.

O laboratório aceita `FRANKFRAMES_CEF_SETTLE_FRAMES=0` ou `1` para comparar a espera
apenas em composições com vídeo sem scripts autorais. A rota normal mantém dois quadros
de espera. Veja as diferenças encontradas no [A001](../../docs/perf.md#perfil-da-captura-cefvulkan-edt-111).

O build gera também `ff-cef-supervisor.exe`, que deve permanecer ao lado do helper. Ele controla
um Job Object por execução e aguarda seus processos terminarem antes da limpeza. Para executar os
testes Windows de cancelamento e captura GPU sintética, informe o helper compilado:

```powershell
$env:FRANKFRAMES_CEF_TEST_EXE = (Resolve-Path out/cef-probe/repro/Release/ff-cef-probe.exe).Path
$env:FRANKFRAMES_CEF_SUPERVISOR = (Resolve-Path out/cef-probe/repro/Release/ff-cef-supervisor.exe).Path
node --test packages/producer/test/cef-supervisor.test.ts
```
