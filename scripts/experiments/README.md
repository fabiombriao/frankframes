# Experimento: duas fontes Vulkan

Execute no Windows com GPU NVIDIA, FFmpeg com decodificação Vulkan, libplacebo, h264_nvenc e av1_vulkan:

```powershell
$env:FFMPEG_PATH = 'C:\caminho\ffmpeg.exe'
node scripts/experiments/vulkan-two-sources.mjs
```

O teste gera duas fontes animadas de 256×256 em H.264 com NVENC, decodifica ambas em Vulkan, atrasa a segunda em 0,5 s, aplica alfa 0,5 com shader e compõe no libplacebo. A saída é limitada a oito quadros e codificada com AV1 Vulkan. Para comparar, o teste decodifica as duas fontes e o resultado em Vulkan, reduz cada quadro para 64×64 no libplacebo e só então transfere os pixels ao host. A checagem do log do compositor detecta `hwdownload` ou `auto_scale` registrados pelo FFmpeg; não mede cópias internas do driver. O grafo não é usado pela produção.

Para testar a ponte com o shader e o grafo experimentais do produtor, execute o mesmo comando com `--producer-blend`. O teste automatizado mantém os mesmos limites e verifica o início anterior à segunda fonte, a mistura, as entradas Vulkan e o encoder Vulkan. Em 2026-11-29, com FFmpeg 9.0.2 Gyan local e RTX 4060, o grafo original passou (erro médio da mistura 11,08); a variante do produtor falhou no limite de 12 (erro 13,83, contra 60,58 sem mistura). A diferença ainda não foi diagnosticada; não relaxar o limite nem ativar a rota no render. Repetir com o FFmpeg fixado e investigar conversões de cor e alfa antes de avaliar equivalência. O download das amostras ocorre apenas na verificação, depois da redução; os logs não demonstram ausência de cópias internas do driver.

Execução em 2026-11-29: RTX 4060, driver 610.88, FFmpeg n8.1.3-39-g660b5aa7db-20261123, SHA-256 `51f05f24611d447de5b562ed2f0daf72327f7f1413ca0e83086324b9d00f74dd`. O erro médio RGB foi 2,62 antes da entrada, 11,43 na mistura e 66,71 comparando a saída à fonte sem mistura. Alterar alfa para 1 fez o teste falhar. Este executável não corresponde ao hash do manifesto do checkout; repetir com o FFmpeg fixado antes de considerar a rota validada para o produto. A negociação e o log não provam ausência de cópias internas do driver.

Execução com FFmpeg do manifesto em 2026-11-29: SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`, RTX 4060, driver 610.88. Os logs mostram entradas Vulkan no compositor e nas três verificações, e quadros Vulkan no encoder AV1. Erros RGB: 1,10 no início, 3,36 na mistura e 56,30 sem mistura. Com alfa 1,0 o teste falhou (erro 56,66); sem atraso, falhou no primeiro quadro (erro 58,03). As amostras são transferidas explicitamente após a redução; o log não comprova ausência de cópias internas do driver.

Investigação com o FFmpeg fixado (SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`), RTX 4060, 2026-11-29: a variante do produtor produz RGBA com matriz GBR e a conversão final para NV12 sem matriz explícita foi seguida por falha do encoder ao criar os parâmetros da sessão. A herança de metadados GBR é uma hipótese para essa falha, ainda não isolada. Ao especificar `colorspace=bt709:range=tv` na conversão final, o encoder abriu e os erros médios RGB foram 1,76 no início e 3,40 na mistura (56,70 contra a fonte sem mistura). Isso demonstra o efeito da conversão e dos metadados nesta entrada; não isola a causa da diferença medida com o outro FFmpeg nem estabelece equivalência para outras matrizes, gamas ou fontes HDR. As fontes de teste têm metadados de cor desconhecidos, e a referência usa imagens reduzidas e codificação com perdas.

Para repetir, defina `FFMPEG_PATH` para o executável fixado e execute `node --test scripts/experiments/vulkan-two-sources.test.mjs`. O teste roda o grafo do produtor e exige falha por erro de pixels ao substituir alfa 0,5 por 1 ou eliminar o atraso. As opções `--negative-alpha` e `--negative-delay` são controles de teste, usadas com `--producer-blend`. Nenhuma alteração ativa o caminho em produção; a verificação dos logs não exclui transferências internas do driver.

Na etapa anterior, a variante do produtor exercitou o plano de cena para um quadro: calcula os índices independentes dos dois clips, seleciona esses quadros com `trim` e os compõe em Vulkan. Essa prova usou geometria e alfa declarados para fontes sintéticas e não validou a inspeção real do navegador nem uma sequência de transição.

Em 29/11/2026, com o FFmpeg fixado acima, a prova planejou os quadros 2 a 5 a 4 fps, com opacidade do topo 0,25, 0,50, 0,75 e 1. O segundo clip começa em 0,5 s e tem offset de 0,25 s; os índices das fontes são respectivamente (2,1), (3,2), (4,3), (5,4). Cada plano usa o planejador real e seu grafo, com um render AV1 Vulkan de um quadro por vez. As comparações RGB reduzidas tiveram erros médios 3,21, 3,44, 3,21 e 2,50 (limite 12). Os controles que forçam alfa 1 ou adiantam um quadro da segunda fonte falharam na comparação, como esperado; os controles anteriores de alfa e atraso também falharam. `node --test scripts/experiments/vulkan-two-sources.test.mjs` passou. O FFmpeg foi o executável indicado acima, hash `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`.

Esta prova não gera um fluxo contínuo: cada quadro é codificado separadamente, portanto não verifica concatenação, PTS de saída ou sincronização de uma execução contínua. A sessão simulada fornece opacidades e geometria; não testa animação ou inspeção real do navegador. As fontes sintéticas mudam pouco entre quadros, a comparação é reduzida e com perdas, e os logs não excluem cópias internas do driver. O download ocorre apenas para verificação de pixels. A rota de produção permanece intacta.


Em 29/11/2026, com o mesmo FFmpeg fixado, a sequência dos quadros 2 a 5 passou a usar um único processo e uma única instância do encoder AV1 Vulkan. O grafo divide cada entrada, seleciona os índices planejados, aplica um shader de opacidade por quadro e intercala os resultados com PTS explícitos. O ffprobe verifica PTS 0, 0,25, 0,5 e 0,75 s; o log registra quatro quadros codificados. Erros RGB respectivos: 3,21, 3,46, 3,23 e 2,51. O teste direcionado passou, incluindo controles negativos de alfa, atraso, índice da fonte e PTS. Fontes são geradas com NVENC; a transferência ao host ocorre na verificação reduzida. A inspeção do log não prova ausência de cópias internas do driver.

Limite concreto: o grafo é construído previamente com um ramo e um shader por quadro, usando split e trim; não é um mecanismo de alimentação contínua escalável nem aceita opacidade arbitrária em tempo de execução. Assim, demonstra uma sequência codificada em uma sessão para quatro quadros, mas não conclui a implementação de um fluxo contínuo geral. A produção permanece intacta.

### Contador do shader em fluxo contínuo (EDT-140)

Em 29/11/2026, foi testado um grafo de tamanho constante: dois fluxos Vulkan, `trim` e `setpts`, um único shader `continuous.hook` com `float(frame + 1) / 4.0`, composição libplacebo e encoder `av1_vulkan`. Os quatro quadros saem de uma única execução, com PTS 0, 0,25, 0,5 e 0,75 s. Fontes H.264 são geradas em série com NVENC; a verificação baixa apenas imagens reduzidas de 64 × 64. O log confirma entradas Vulkan e encoder com frames Vulkan, sem `hwdownload`, `hwupload` ou `auto_scale` no grafo de composição; isso não demonstra ausência de cópias internas do driver.

**Obstáculo reproduzido:** a rampa esperada (0,25, 0,5, 0,75, 1) não se confirmou: erros RGB médios 28,79, 28,82, 29,09 e 2,49, limite 12. O contador `frame` é [contador de execuções do estágio](https://libplacebo.org/custom-shaders/), não PTS nem garantia de uma execução por frame de saída. Não se concluiu por que ele diverge nesta configuração, nem que toda abordagem contínua seja inviável. Os controles de alfa e índice também falham no comparador, mas como o caso correto já falha, não demonstram sensibilidade independente; o controle de PTS alterado é rejeitado. Não há equivalência nem ativação em produção. Investigar transporte explícito de opacidade por timestamp, com sincronização e controles que passem no caso correto, antes de adotar a rota.

Reprodução no PowerShell, com a GPU disponível e pelo menos 1,5 GB livres:

```powershell
$env:FFMPEG_PATH='C:/Users/rober/Sync/FrankFrames/frankframes/vendor/ffmpeg/bin/ffmpeg.exe'
node --test scripts/experiments/vulkan-continuous.test.mjs
```

O teste passa quando reproduz o obstáculo e os controles; executar `node scripts/experiments/vulkan-two-sources.mjs --producer-blend --continuous` diretamente termina com erro de comparação de cor. O experimento não verifica animação real do navegador, VFR, seek ou equivalência de produção.

### Transição Vulkan por tempo (EDT-140)

Em 29/11/2026, testou-se `xfade_vulkan=transition=fade:duration=1:offset=0` como alternativa ao contador do shader. As duas fontes Vulkan são selecionadas com os mesmos índices da prova anterior; seus PTS recebem deslocamento de 0,25 s antes do filtro e a saída é deslocada de volta. A expectativa é alfa 0,25, 0,50, 0,75 e 1, com PTS 0, 0,25, 0,5 e 0,75 s. O grafo tem tamanho constante e um encoder AV1 Vulkan; as fontes são codificadas sequencialmente com NVENC. O FFmpeg fixado tem SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`.

Resultado: os quatro PTS esperados foram observados, mas os erros RGB médios foram 28,25, 27,37, 25,75 e 23,36, acima do limite 12. Esta configuração não demonstra a rampa desejada; não foi isolado se o filtro normaliza o tempo inicial, se há diferença de fórmula ou de cor, ou outra causa. Os controles que alteram deslocamento de tempo/opacidade e índice também são rejeitados pela comparação; como a prova principal falha, eles não estabelecem sensibilidade independente. O controle de PTS alterado é rejeitado. A verificação usa amostras reduzidas e codificação com perdas; o log exclui `hwdownload`, `hwupload` e `auto_scale` no grafo, não cópias internas do driver. Esta transição fixa também não transporta valores arbitrários de opacidade. Nenhuma rota de produção foi ativada.

Reprodução, com GPU disponível e pelo menos 1,5 GB livres:

```powershell
$env:FFMPEG_PATH='C:/Users/rober/Sync/FrankFrames/frankframes/vendor/ffmpeg/bin/ffmpeg.exe'
node --test scripts/experiments/vulkan-timed-xfade.test.mjs
```

O teste passa ao reproduzir a falha e os controles, não indica sucesso visual. Para observar os erros individuais, execute `node scripts/experiments/vulkan-two-sources.mjs --producer-blend --timed-xfade`; o comando deve terminar com erro de comparação.

### Parâmetro de shader via `extra_opts` (EDT-140)

Em 29/11/2026, com o FFmpeg fixado (SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`), `libplacebo=extra_opts=opacity=0.5` foi rejeitado na inicialização com `Unrecognized option 'opacity', in 'opacity=0.5'`, inclusive ao informar um shader que declara `opacity` como parâmetro dinâmico. O filtro falhou antes de produzir quadros. Isso não prova que comandos em tempo de execução ou outras interfaces sejam inviáveis, nem fornece prova de pixels ou sincronização. Nenhuma rota de produção foi ativada.

Reprodução no PowerShell (a fonte sintética é enviada à GPU; o encoder escolhido é `av1_vulkan`, mas não chega a executar):

```powershell
$shaderPath = Join-Path $env:TEMP ("ff-edt140-" + [guid]::NewGuid().ToString() + ".hook")
@'
//!PARAM opacity
//!TYPE DYNAMIC float
//!MINIMUM 0.0
//!MAXIMUM 1.0
0.25
//!HOOK MAIN
//!BIND HOOKED
vec4 hook() { vec4 c = HOOKED_tex(HOOKED_pos); return vec4(c.rgb, c.a * opacity); }
'@ | Set-Content -Encoding ascii $shaderPath
$filter = "hwupload,libplacebo=custom_shader_path='" + ($shaderPath -replace '\\','/' -replace ':','\:') + "':extra_opts=opacity=0.5"
& 'C:/Users/rober/Sync/FrankFrames/frankframes/vendor/ffmpeg/bin/ffmpeg.exe' -hide_banner -loglevel error -init_hw_device vulkan=ffgpu:NVIDIA -filter_hw_device ffgpu -f lavfi -i 'testsrc2=size=64x64:rate=4:duration=1' -vf $filter -c:v av1_vulkan -frames:v 1 -f null -
Remove-Item -LiteralPath $shaderPath
```

### Avaliação da sincronização CEF — 29/11/2026

No checkout `7727b1e`, com RTX 4060 e driver 610.88, um recorte dos quadros 0–29 do A001 foi renderizado com VRAM estrita, GPU de hardware, um worker e AV1. Uma execução levou 16,295 s no total; o resumo CEF indicou 3,427 s, 30 texturas, 30 quadros e zero callbacks de software. O resultado informou `cef-vulkan`. É uma única linha de base, sem comparação visual nem medição posterior; os indicadores não excluem cópias internas do driver.

A cópia D3D11, o keyed mutex, o `Flush` e a leitura de marcadores precedem a aceitação do quadro. Os marcadores detectam pintura atrasada e alfa incorreto. Não foi comprovado que alterar essas operações preserve sincronização e pixels. Antes de otimizar, testar quadros atrasados, alfa e equivalência visual e comparar execuções sequenciais com a mesma entrada e rota estrita.

### Repetição e verificação de uploads (EDT-111)

Em 29/11/2026, na RTX 4060 com driver 610.88 e FFmpeg fixado SHA-256
`B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`,
`node --test scripts/experiments/vulkan-two-sources.test.mjs` passou em 25,61 s
com os controles negativos. A execução principal registrou erros RGB 1,76 no início,
3,40 na mistura e 3,21, 3,46, 3,23 e 2,51 nos quatro quadros da sequência.
O teste agora rejeita também `hwupload` explícito no log do grafo de composição,
além de `hwdownload` e `auto_scale`. A verificação de pixels continua baixando
amostras reduzidas; os logs não medem cópias internas nem quantificam transferências.
A medição inclui fontes sintéticas, verificações e controles, não é benchmark de
render nem demonstra melhoria de tempo ou fidelidade em produção. O cenário de
regressão do cursor CEF de EDT-111 foi testada na seção seguinte.

### Cursor sobre vídeo em CEF/Vulkan (EDT-111)

Em 29/11/2026, RTX 4060, driver 610.88, com FFmpeg e helper CEF do vendor local, `node --test scripts/acceptance/cef-cursor-gpu.test.ts` passou. A fonte `testsrc2` é gerada com `h264_nvenc`, sem usar ou alterar mídia do usuário. O render estrito usa hardware, um worker, AV1 e 12 quadros. A rota retornada foi `cef-vulkan`; o resumo informou 12 quadros, quatro texturas e zero callbacks software. O cursor magenta aparece nas posições esperadas em todos os quadros, inclusive os primeiros após mudanças nos quadros 3, 6 e 9, e está ausente das demais posições. O fundo varia entre os quadros 0 e 11 (soma de diferenças do canal vermelho na região: 337647). Controles no próprio teste substituem o quadro 3 pelo anterior e congelam a região do fundo no quadro 11; ambos são rejeitados. Não foi identificado defeito nesse cenário.

Reprodução no PowerShell, com GPU NVIDIA, helper instalado e pelo menos 1,5 GB livres:

```powershell
$env:FRANKFRAMES_HOME='C:/Users/rober/Sync/FrankFrames/frankframes/vendor'
$env:FRANKFRAMES_CEF_EXE='C:/Users/rober/Sync/FrankFrames/frankframes/vendor/cef/win64/ff-cef-probe.exe'
node --test scripts/acceptance/cef-cursor-gpu.test.ts
```

O teste exige hardware e falha se a rota não estiver disponível; não é uma suíte portátil. A verificação lê pixels do MP4 decodificado no host apenas para análise, com limites de cor tolerantes à codificação; não mede PSNR, fidelidade de bordas, alfa, cursor real do sistema operacional, outras animações ou fontes. A rota reportada e os contadores não medem diretamente transferências de quadros nem cópias internas do driver. Não se conclui ausência de transferências ao host. Nenhum gate, CI ou push foi executado nesta rodada.

### Diagnóstico de custo do aceite curto CEF (EDT-111)

Em 29/11/2026, no checkout `15950c6`, RTX 4060 e driver 610.88, o aceite de cursor acima foi executado três vezes em série, sem outros renders FFmpeg identificados antes da medição. O FFmpeg local tinha SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`. Memória livre no início: 5.427.652, 5.736.340 e 5.707.932 KiB.

| Rodada | Ensaio completo | Resumo CEF | Quadros / texturas / software |
|---|---:|---:|---|
| 1 | 4,249 s | 1,128 s | 12 / 4 / 0 |
| 2 | 4,301 s | 1,174 s | 12 / 4 / 0 |
| 3 | 3,975 s | 1,189 s | 12 / 4 / 0 |

Todas retornaram `cef-vulkan` e passaram nos testes de posição, evolução do vídeo e controles de congelamento descritos acima. O intervalo fora do resumo CEF foi de 2,786 a 3,127 s: inclui geração da fonte, preparação, inspeção, demais etapas do produtor, decodificação e análise dos pixels no teste. Não é uma medida isolada de inicialização nem identifica qual dessas etapas domina. A medição curta indica que comparar somente o resumo CEF ocultaria parcela significativa do custo deste ensaio; não demonstra economia em produção. O cenário não mede áudio, PSNR ou tráfego PCIe; os contadores não excluem cópias internas do driver. Não foi alterada a sincronização nem ativada otimização. Próximo passo: instrumentar tempos individuais de preparação e inspeção e comparar com composições longas, preservando os controles visuais e incluindo áudio.

Reprodução: use os comandos de ambiente da seção anterior e execute o teste três vezes **sequencialmente**, conferindo ao menos 1,5 GiB livres antes de cada execução. Os tempos de ensaio são os valores do teste individual, não a duração total do processo Node. Não houve gate, CI ou push nesta rodada.
# Proxy interpolado em Vulkan — prova local

O teste opt-in `packages/producer/test/interpolation-proxy-gpu.test.ts` processa A001 e uma cena sintética: decodificação Vulkan, `fruc_vulkan`, redução em `libplacebo` e AV1 Vulkan, sem `hwdownload`, `hwupload` ou `auto_scale` explícitos no grafo de produção do proxy. A amostra sintética reduzida a 64×64 mostrou diferença média de luma 0 entre quadros repetidos e 1,24/1,30 entre quadros interpolados consecutivos. A inspeção leu 36.864 bytes ao host; o log não prova ausência de cópias internas do driver. O derivado foi conectado posteriormente à prévia para clipes compatíveis; os testes de player e as limitações atuais constam no handoff. Medições de carga, pico de VRAM e fidelidade ampla ainda faltam.
