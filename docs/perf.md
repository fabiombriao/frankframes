# Desempenho de captura (EDT-62)

## Aparo e divisão de estabilização normal (EDT-121, EDT-152)

No A001, RTX 4060, reprodução 1,5× a 30000/1001 fps, offset 0,137 s, voz e música, cor e sem denoise,
o aparo de 0,25 s manteve a amostra da prévia idêntica. O quadro exportado pela rota CEF/Vulkan diferiu
4,14 níveis RGB em 64×36, contra 15,37 antes da preservação de fase; 12.000 amostras de áudio diferiram
301,92 para sinal médio 5.772,39. A cena sintética teve diferenças de 0,19–0,22 após divisão e 0,22 após
aparo. Amostras limitadas não comprovam audição, decoder do Chrome, cópias internas nem pico de VRAM.

## Prévia interpolada com estabilização (EDT-152)

Em 2026-12-01, RTX 4060, um clipe sintético com tremor foi estabilizado por análise e proxy Vulkan;
cinco quadros da prévia comparados ao render CEF/Vulkan completo tiveram diferença média RGB entre
1,92 e 2,11 em amostras 64×64. O controle sem estabilização diferiu 35,16. Render de quadro único
versus quadro do render completo diferiu 0,215. O teste cobre desligamento e desfazer.

No A001 com rotação, offset 0,5 s, velocidade 0,5×, estabilização 60%, denoise 4 e ajuste de cor,
cinco amostras 64×36 tiveram diferença média RGB de 3,25–4,74; 12.000 amostras do áudio da prévia e
do AAC exportado diferiram em média 33,47 para sinal médio 6.810,85, sem normalização. A análise
de movimento devolve ao host 16 bytes por par de quadros; as comparações visuais leram 13.824 bytes
por quadro. Não foi medido pico de VRAM nem carga; não se comprova ausência de cópias internas do
driver, decoder efetivo do Chrome ou sincronismo perceptivo. Outros formatos, reversão e fades
ancorados ainda precisam de suporte e validação.

## Waveform e avaliação inicial de GPU (EDT-138)

Em 2026-11-30, `node scripts/bench-waveform.ts out/video-3/assets/fala.mp4` leu um vídeo local de
79.492.862 bytes com 39,448 s de áudio. A análise fria levou 795 ms e a consulta com cache 77 ms;
foram produzidos 3.945 picos. A execução teve checagem de tipos em paralelo e é apenas uma amostra,
sem controle de cache do sistema nem medição de CPU, RAM ou VRAM do FFmpeg. A medição anterior, antes
de verificar o hash em todas as chamadas, foi 162 ms fria e 1 ms em cache, em condições de carga não
controladas; não serve como comparação rigorosa. PCM mono de 8 kHz e 16 bits representa cerca de
16.000 bytes/s entre FFmpeg e Node. O cache evita repetir a decodificação, mas exige leitura integral
para identificar mudanças de conteúdo.

O inventário local de filtros FFmpeg apresentou `equalizer` e `afftdn` como filtros de áudio e os
filtros CUDA/Vulkan disponíveis como filtros de vídeo. Isso não prova que não exista backend externo
de áudio em GPU. Ainda faltam integração de GPU, comparação controlada de latência ponta a ponta e uso
de memória e avaliação de isolamento de voz; nenhum deles é declarado implementado.

Protótipo isolado em `scripts/bench-waveform-webgpu.ts`: em origem local segura, Chrome do sistema
158 e WebGPU identificaram `nvidia lovelace`. No mesmo áudio, 3.945 picos corresponderam exatamente
à referência; decodificação FFmpeg levou 91 ms, referência JS 8 ms, abertura do navegador 877 ms e
upload/cálculo/leitura GPU 6 ms; tempo total 1.227 ms. O total inclui também a referência e a
serialização, portanto não é comparação justa entre rotas de produto. Um teste opt-in cobre extremos
e janela final parcial. O áudio ainda é decodificado na CPU e enviado ao navegador; não foram medidos
CPU/RAM do FFmpeg, VRAM ou transferências internas do driver. O Chrome headless pinado identificou a
NVIDIA mas falhou ao criar o dispositivo com erro de carregamento de `dxcompiler.dll`. Não houve
alteração da rota de produção, e desempenho ou compatibilidade em outras máquinas não foram provados.

Na mesma máquina, o Faster Whisper `base` local e offline, com CTranslate2 CUDA/float16, transcreveu o
áudio real de 39,45 s em teste do adaptador. O modelo retornou uma palavra de 116 com duração zero;
antes a resposta inteira era recusada e, depois da correção, a palavra recebeu um intervalo estimado.
O aceite opt-in do Studio para um trecho de 8 s também passou, incluindo geração de legendas karaokê.
Esses testes não medem acurácia por palavra, tempo isolado de inferência ou uso máximo de VRAM, nem
comparam com CPU ou outros modelos.

### Protótipo de equalizador CUDA

`scripts/bench/cuda-audio-eq.cu` é um experimento isolado de três bandas, PCM estéreo float32 a
48 kHz, filtros FIR simétricos de 129 coeficientes e ganhos de −12 a +12 dB. O modo neutro preservou
bit a bit 240.000 quadros sintéticos; o impulso permaneceu no quadro 96.000 e a diferença máxima
contra convolução NumPy independente foi 9,81×10⁻⁸. Na RTX 4060, com 39,448 s de fala real,
decodificar para PCM no FFmpeg levou 79 ms; o processo do protótipo levou 237 ms, incluindo
inicialização, leitura e escrita. Os eventos CUDA reportaram upload 3,275 ms, kernel 2,022 ms e
download 3,157 ms, com 15.149.200 bytes enviados e 15.148.168 recebidos. A execução neutra foi
idêntica ao PCM de entrada. Uma única rodada não caracteriza desempenho sustentado, uso de CPU/RAM
ou pico de VRAM; o áudio é decodificado e os arquivos trafegam pela memória do host.

Com graves +6 dB e agudos −6 dB, o pico absoluto do exemplo subiu de 1,008 para 1,464. O protótipo
não limita picos nem faz loudness e não implementa redução de ruído. A integração posterior ao Studio
é experimental; ainda faltam tratamento de pico, distribuição do helper e cobertura ampliada de
sincronismo com cortes, palavras e automação. A resposta de frequência é aproximada e não equivale
a um equalizador paramétrico. A compilação exige CUDA Toolkit, MSVC e NumPy para o teste; depois de
compilar o helper, rode `FF_TEST_CUDA_AUDIO_EQ=<executável> node --test packages/cli/test/cuda-audio-eq-experiment.test.ts`.

Na revisão seguinte, o protótipo passou a ler blocos de 48.000 quadros com 64 quadros de contexto de
cada lado e escreve apenas a região central. A comparação independente cobriu 240.001 quadros,
incluindo impulso na emenda e bloco final de um quadro: neutralidade bit a bit e erro máximo 9,81×10⁻⁸.
No mesmo áudio real, 40 blocos reservaram 771.080 bytes de buffers CUDA explicitamente alocados,
transferiram 15.189.136 bytes à GPU e 15.148.168 de volta; eventos CUDA registraram 3,677 ms de
upload, 3,360 ms de kernel e 5,949 ms de download. Decodificação levou 70 ms e o processo completo
161 ms. É uma rodada isolada, com inicialização, arquivos PCM e memória do driver não detalhados;
os buffers declarados não equivalem ao pico total de VRAM. A saída parcial pode permanecer se o
protótipo falhar e ainda não há publicação transacional ou suporte a cancelamento.

Uma API interna experimental posterior envolve o helper com cópia temporária, verificação de SHA-256,
saída nova publicada sem sobrescrita e cancelamento com espera pelo encerramento. A API valida tamanho,
valores finitos e pico; não limita o sinal. Os testes cobrem origem alterada, destino existente, saída
inválida, limpeza, cancelamento e helper CUDA real. A execução direta do binário continua sujeita à
limitação de saída parcial acima. O mixer usa a API indiretamente no preview e no render.

`experimentalCudaEqMedia` acrescenta decodificação de mídia para PCM e conversão para WAV float,
ambas em FFmpeg, ao redor da API de EQ. O teste com helper CUDA real preservou integralmente as amostras
neutras de uma senoide estéreo de 96.001 quadros e do áudio real de um vídeo de 39,448 s; ganho de
graves alterou o áudio e preservou o número de amostras. A cópia de entrada não foi alterada. Uma fonte
com lacuna de 0,2 s inicialmente perdeu silêncio após a conversão; ao aplicar a janela do clip antes de
reconstruir timestamps, os testes de cortes antes, dentro e depois da lacuna ficaram próximos do mixer
(diferença média inferior a 10 unidades s16). Três cortes em fonte com início deslocado também passaram.
Não foram validados todos os tipos de descontinuidade, taxas, fades ou emendas de clips filtrados.

Um agrupador experimental aplica o EQ uma vez a janelas contíguas da mesma fonte WAV PCM estéreo de
48 kHz e devolve offsets relativos. Em áudio sintético com dois cortes, o PCM filtrado correspondeu à
janela inteira amostra por amostra; o mixer produziu o mesmo resultado ao usar os offsets compartilhados,
inclusive nos cenários testados com fades e velocidade 1,5×. Fonte de 44,1 kHz e janelas com lacuna
foram recusadas. A conclusão vale para esses testes; áudio de vídeo, fontes descontínuas e efeitos de EQ
diferentes entre clipes ainda não foram cobertos pelo agrupador. O mixer agrupa automaticamente os
cortes contíguos elegíveis e recusa fontes incompatíveis para essa operação.

O contrato e o inspetor passaram a enviar o EQ ao mesmo mixer usado por preview e render. Em aceite
opt-in, uma senoide com +6 dB nos graves alterou o preview; o áudio AAC do MP4 CEF/Vulkan teve
correlação superior a 0,98 e nível a menos de 10% do preview. Outro teste aplicou e desfez o ajuste
pelo Studio e confirmou que o áudio de origem permaneceu intacto. Pedidos simultâneos para a mesma
chave de preview passaram a aguardar um único mix no mesmo processo. A fonte de EQ é um helper externo
configurado explicitamente; os limites de fonte, emendas, picos e efeitos ainda se aplicam.

## A001 — três rodadas CEF em modo estrito (EDT-109)

Em 2026-11-28, a composição `out/a001/index.html` foi renderizada três vezes na RTX 4060,
driver 610.88, com AV1 standard, um worker e rota estrita CEF/Vulkan. A condição de cache
existente foi mantida, sem limpeza. Os relatórios e vídeos estão em
`out/a001/bench-edt109-20261128/`, fora do Git.

| Rodada | Tempo total | Tempo CEF | Quadros | Texturas | Callbacks software |
|---|---:|---:|---:|---:|---:|
| 1 | 104,34 s | 74,10 s | 1357 | 1357 | 0 |
| 2 | 104,26 s | 74,10 s | 1357 | 1357 | 0 |
| 3 | 103,90 s | 73,87 s | 1357 | 1357 | 0 |

A mediana foi 104,26 s. A terceira rodada contra `out/a001/a001-swoosh.mp4` teve PSNR
médio 44,45 dB e mínimo 41,73 dB em 1357 quadros. Ambos os arquivos têm AV1 com 45,233333 s,
AAC com 45,300000 s e início das duas trilhas em zero. A sincronia percebida não foi avaliada
ouvindo o arquivo. Esta rodada tem 1357 texturas, enquanto a medição histórica abaixo tinha 555;
não se atribui a diferença de tempo a uma única causa. Faltam ensaios de cache frio, medição de
transferências e memória ao longo do render e conferência perceptiva do áudio.

Medição antes de otimizar. Este documento registra a máquina, o método, os comandos e o **baseline**. As
tabelas por hipótese (antes/depois) e o número final entram aqui quando as otimizações forem feitas.

Nada em `packages/` mudou para medir: os scripts usam só API pública.

## Máquina do baseline

| item | valor |
|---|---|
| CPU | AMD Ryzen 5 5600X 6-Core Processor, 12 threads |
| RAM | 15,9 GiB |
| GPU (renderer do Chrome) | ANGLE (NVIDIA GeForce RTX 4060, Direct3D11) — `hardware` |
| SO | Windows 11 Pro 10.0.26200 |
| Node | v24.14.1 |
| Chrome | headless shell 158.0.8127.36 (pinado) |
| FFmpeg | vendor `n8.1.3-39-g660b5aa7db-20261120` (LGPL) |
| Workers (`default`) | 6 = `max(2, min(8, floor(12/2), floor(15,9 GiB / 768 MB)))`, a fórmula da época. Desde o EDT-91 o padrão conta a memória livre ([contrato](contract.md)) |

Medido em 2026-11-23, sem outra carga de CPU/GPU na máquina durante as execuções (o `ci --fast` só rodou depois das medições).

## Método

- **Cenários** (1920×1080, 30 fps, 10 s = 300 frames), em `scripts/bench/`:
  - `motion-1080p.html`: 6 cenas com texto em fontes do catálogo, gradiente, `transform`/`opacity`/`clip-path`/`filter: blur`.
  - `video-1080p.html`: vídeo de 10 s (`testsrc2`, MJPEG, gerado na hora pelo FFmpeg vendorizado) + título por cima.
    `data-has-audio="false"` no `<video>`, porque a origem MJPEG não tem faixa de áudio e o mix falhava alto.
- **Estágios** carimbados pelo `onProgress` de `renderComposition` (compile 5, probe 10, extract 20, capture 25→75,
  audio 78, encode 80→90, assemble 92→100). `s_capture` vai do evento "capture 25" ao "capture 75" e
  **inclui subir o servidor, abrir o Chrome e a prontidão da página**; `captureFps = frames / s_capture`.
  `s/min = s_total / (duração em min)`. **Desde o H2+H3 (`h23`)** captura e encode andam juntos: `s_capture`/`captureFps`
  incluem o encode em andamento e `s_encode` é só a cauda depois do último frame; as tabelas anteriores ao `h23` têm o
  encode inteiro depois da captura. O pico de disco passou a ser amostrado a cada 100 ms durante o render.
- **Codec** AV1 nos três presets (`draft`, `standard`, `high`). 3 execuções por combinação; tabela em mediana (mín–máx).
- **GPU**: `auto` e `software`. Composição com `<video>` força software em `auto` (contract §9), então para o cenário
  `video` `auto` ≡ `software` e a combinação duplicada é pulada (registrado no log).
- **Cache de frames do vídeo**: execução 1 é fria (a entrada `cache/frames/<frameCacheKey>` é apagada antes; a
  presença do `.complete` no mesmo caminho é conferida, falha alto se a chave não bate). Execuções 2 e 3 são quentes.
  Extração fria ≈ 1,6–1,8 s; quente ≈ 0,04 s.
- **`bench-frame`**: uma sessão Chrome (cenário `motion`), 120 frames, 5 de aquecimento descartados (115 medidos).
  Frames pares medem `seekFrame` (seek + settle em um `evaluate`); frames ímpares medem `seekOnly` e depois
  `settleAfterSeek`; todos medem o segundo `settlePaint`, `captureScreenshot`, base64 + SHA-256 e três variantes de
  screenshot em ordem rotativa (padrão, `optimizeForSpeed: true`, `optimizeForSpeed: false`). Como `Session` não expõe
  CDP, o script abre o Chrome pelas peças públicas (`resolveChrome`, `chromeArgs`, `startServer`, `prepare`) e usa
  `puppeteer-core` direto.
- **Saída fora do Sync**: `--out C:/Users/rober/AppData/Local/Temp/ff-bench` (JSON, HTMLs e MKV de origem não vão
  para a pasta sincronizada nem para o repositório). Os JSON abaixo estão resumidos neste documento.

## Comandos

```powershell
node scripts/bench-capture.ts --label baseline --runs 3 --out C:/Users/rober/AppData/Local/Temp/ff-bench
node scripts/bench-frame.ts --gpu software --out C:/Users/rober/AppData/Local/Temp/ff-bench
node scripts/bench-frame.ts --gpu hardware --out C:/Users/rober/AppData/Local/Temp/ff-bench
```

Verificação rápida: `node scripts/bench-capture.ts --runs 1 --seconds 1 --presets draft --gpu software`.

Arquivos: `baseline-20261123-1828.json`, `frame-software-20261123-1844.json`, `frame-hardware-20261123-1846.json`.

## Baseline — `bench-capture` (workers = 6)

| cenário | GPU efetiva | preset | cache | s_total | s_capture | captureFps | s/min | s_encode |
|---|---|---|---|---|---|---|---|---|
| motion | hardware | draft | — | 26,6 (26,3–27,1) | 22,6 | 13,3 (13,1–13,3) | 159,4 | 3,8 (3,7–4,1) |
| motion | hardware | standard | — | 27,3 (27,1–27,3) | 22,7 | 13,2 | 163,7 | 4,5 (4,4–4,6) |
| motion | hardware | high | — | 27,9 (27,5–28,2) | 22,4 | 13,4 (13,3–13,7) | 167,4 | 5,5 (5,4–5,6) |
| motion | software | draft | — | 35,2 (34,8–36,2) | 31,3 | 9,6 (9,4–9,7) | 211,4 | 3,8 |
| motion | software | standard | — | 36,5 (35,9–43,7) | 31,5 (31,3–39,0) | 9,5 (7,7–9,6) | 218,8 (215,1–262,3) | 4,6 (4,3–5,0) |
| motion | software | high | — | 38,0 (37,3–38,8) | 32,2 | 9,3 (9,2–9,5) | 228,2 | 5,8 |
| video | software | draft | frio (n=1) | 21,4 | 15,4 | 19,4 | 128,3 | 4,3 |
| video | software | draft | quente (n=2) | 20,4 (19,6–21,1) | 16,2 | 18,6 | 122,4 | 4,0 |
| video | software | standard | frio | 22,9 | 15,4 | 19,4 | 137,5 | 5,5 |
| video | software | standard | quente | 21,4 (21,0–21,8) | 15,7 | 19,1 | 128,3 | 5,4 |
| video | software | high | frio | 25,4 | 15,4 | 19,5 | 152,4 | 8,2 |
| video | software | high | quente | 23,7 (23,6–23,7) | 15,4 | 19,5 | 142,0 | 8,1 |

Observações:

- Uma execução de `motion/software/standard` ficou fora da curva (43,7 s total, 7,7 fps); as outras duas ficaram em 36 s.
  Mediana não é afetada; o máximo aparece na tabela.
- `captureFps` do `motion` é ~1,4× maior em hardware (13,3) do que em software (9,6).
- O vídeo captura mais rápido que o `motion` em software (~19 vs ~9,5 fps): a cena de `motion` custa mais por frame
  do que um `<img>` de frame extraído.
- Extração fria do vídeo: 1,55–1,82 s; quente: 0,03–0,06 s (≤ 1% do total nos dois casos).
- `s_encode` por preset: `draft` 3,8–4,3 s, `standard` 4,5–5,5 s, `high` 5,5–8,2 s (12–25% do `s_total`),
  hoje inteiramente **depois** da captura (até o H1; desde o H2+H3 ele é só a cauda, veja a seção "H2 + H3").

## Baseline — `bench-frame` (ms por frame, mediana; 115 frames, `motion` 1080p)

| fase | software | hardware |
|---|---|---|
| `seekFrame` (seek + settle, frames pares) | 12,38 | 9,72 |
| `seekOnly` | 1,06 | 1,09 |
| `settleAfterSeek` | 27,68 | 25,38 |
| `settlePaint` (segundo settle, todos os frames) | 33,28 | 33,27 |
| `captureScreenshot` (PNG padrão) | 362,66 | 257,36 |
| base64 decode | 0,24 | 0,21 |
| SHA-256 | 0,49 | 0,34 |
| variante: padrão | 351,60 | 237,63 |
| variante: `optimizeForSpeed: true` | 112,69 | 97,39 |
| variante: `optimizeForSpeed: false` | 354,09 | 235,54 |

- Settle no teto de 80 ms: **0 de 173 medições** nos dois modos.
- Tamanho mediano do PNG: software padrão 816.222 B vs `optimizeForSpeed: true` 1.565.385 B; hardware padrão
  586.507 B vs 1.315.073 B.
- `optimizeForSpeed: false` é byte a byte igual ao padrão (115/115); `true` nunca é igual (0/115) → os SHA-256 de
  `catalog/goldens/<plataforma>/goldens.json` mudariam; PSNR contra os PNG antigos precisa ser conferido.

## Leitura das hipóteses (proposta do executor; a ordem final é do planejador)

Ordem a priori do plano: H0, H1, H2, H3, H4, H5, H6.

| hipótese | veredito dos números | peso medido |
|---|---|---|
| **H0** rAF não dispara, settle no teto de 80 ms | **Falsa.** `settlePaint` ≈ 33 ms, 0 de 173 no teto. | — |
| **H1** settle duplicado | Real, mas pequeno: o 2º settle custa ~33 ms de ~410 ms/frame (software) e ~290 ms (hardware), ≈ 8–11%. Juntar seek + settle num `evaluate` ganha ~1 ms. | ~8–11% do frame |
| **H4** `optimizeForSpeed: true` | **Dominante.** `captureScreenshot` é 85–90% do custo por frame (363 ms software, 257 ms hardware) e a variante rápida cai para 113 / 97 ms (3,2× / 2,6×). Preço: PNG ~1,9–2,2× maior e bytes diferentes (goldens regenerados; checar PSNR ≥ 50 dB). | até ~65% do frame |
| **H2** encode em série | Moderada: `s_encode` = 12–25% do `s_total` (3,8–8,2 s). Sobrepor captura e encode tende a `max(captura, encode)`; o ganho é o `s_encode` quase inteiro no `high`. | 12–25% do total |
| **H3** PNG em disco | Medido junto com H2 (seção "H2 + H3"): o pico de disco cai de 382/453 MB para < 1 MB e deixa de crescer com os frames. | disco, não tempo |
| **H5** workers | **Não medido** (só `default` = 6). Precisa de varredura 2/4/6/8/12 por modo de GPU. Como a captura é CPU/GPU-bound no screenshot, a curva pode mudar depois de H4. | a medir |
| **H6** BeginFrame | Fora de escopo: o settle não é o gargalo (H0 falsa). | — |

Ordem fixada pelo planejador: **H4 → H1 → (EDT-61) → H2 + H3 → H5**; H6 fica fora da 1.0.

## H4 — `optimizeForSpeed: true` (entregue)

Mudança: `packages/engine/src/capture.ts` (`SCREENSHOT_PARAMS`, usado na captura descartada de abertura e em todo frame).
Medido com `--label h4` (mesmos parâmetros do baseline, `--out` fora do Sync, máquina parada) e `bench-frame`.

**Pixels e determinismo**
- Os 240 frames dos goldens (48 blocos × 5), decodificados, têm **diferença zero** contra os PNG antigos (RGBA, todos os
  canais); nenhum é igual byte a byte (esperado). Goldens regenerados com `scripts/generate-goldens.ts`.
- `determinism.test.ts` verde em `auto` (→ hardware) e `software`: 2 execuções + ordem invertida, 60 frames,
  mesmo SHA-256 por frame.
- `meta.json` dos blocos: o `sha256` é do `index.html` (instalação remota), não do PNG; não muda. `thumb.png` só é exigido como PNG
  real (> 10 KB); não foi regenerado.

**Velocidade** (3 execuções, workers = 6, mediana; `motion` 300 frames)

| GPU | preset | captureFps antes → depois | s_total antes → depois | s/min antes → depois |
|---|---|---|---|---|
| hardware | draft | 13,3 → 21,7 (1,63×) | 26,6 → 17,6 s | 159 → 106 |
| hardware | standard | 13,2 → 21,6 | 27,3 → 18,8 s | 164 → 113 |
| hardware | high | 13,4 → 22,6 | 27,9 → 19,4 s | 167 → 116 |
| software | draft | 9,6 → 16,8 (1,75×) | 35,2 → 22,1 s | 211 → 132 |
| software | standard | 9,5 → 16,6 | 36,5 → 22,8 s | 219 → 137 |
| software | high | 9,3 → 15,8 | 38,0 → 25,4 s | 228 → 153 |
| video (software), quente | draft | 18,6 → 23,8 | 20,4 → 16,4 s | 122 → 98 |
| video (software), quente | standard | 19,1 → 22,7 | 21,4 → 18,3 s | 128 → 110 |
| video (software), quente | high | 19,5 → 24,1 | 23,7 → 19,7 s | 142 → 119 |
| video (software), frio | draft / standard / high | 19,4 / 19,4 / 19,5 → 23,1 / 24,0 / 24,2 | 21,4 / 22,9 / 25,4 → 18,5 / 19,2 / 21,4 s | 128 / 138 / 152 → 111 / 115 / 128 |

`s_encode` não mudou (3,6–7,3 s): o encode lê PNG maior, mas continua limitado pelo AV1.

**`bench-frame`** (ms por frame, mediana; `captureScreenshot` agora é o screenshot do produto)

| fase | software antes → depois | hardware antes → depois |
|---|---|---|
| `captureScreenshot` | 362,7 → 108,2 | 257,4 → 93,6 |
| `seekFrame` | 12,4 → 13,0 | 9,7 → 10,0 |
| `settlePaint` (2º settle) | 33,3 → 33,2 | 33,3 → 33,2 |
| base64 + SHA-256 | 0,7 → 1,3 | 0,6 → 1,1 |

Custo por frame ≈ 155 ms (software) e ≈ 138 ms (hardware); o 2º settle passou a ~21–24% do frame (era 8–11%) e o
screenshot caiu de 85–90% para ~70%. O decode base64 + hash ficou ~2× maior (PNG ~2× maior), ainda ~1 ms.

**Disco** (pico do `workDir` no fim do render: frames PNG + vídeo + áudio; `motion` 1080p, 300 frames, draft)

| GPU | antes | depois | por frame depois |
|---|---|---|---|
| hardware | 162 MB | 382 MB (2,36×) | ~1,27 MB |
| software | 230 MB | 453 MB (1,97×) | ~1,51 MB |

Os frames ficam no disco até o fim do encode, então o pico é o total. Extrapolação linear para ~2000 frames 1080p
(aceite do EDT-64): **~2,5 GB (hardware) a ~3 GB (software)** com este conteúdo; conteúdo com mais detalhe fotográfico
pesa mais por frame. H2/H3 (pipe em ordem, sem PNG em disco) reduzem isso.

## H1 — uma espera de paint por frame (entregue em software; em hardware desde o EDT-77, opção D)

Mudança: `packages/engine/src/capture.ts`. Em software, `capture()` não repete o `settle` que o `seekFrame` já fez; em
**hardware as duas esperas continuaram na entrega do H1** (decisão do planejador: hardware com vários workers já não reproduzia hash
na mesma máquina, e tirar a espera piorou). **Atualização (EDT-77, opção D):** hardware passou a rodar com `--disable-gpu-compositing`
e a segunda espera saiu; hoje é uma espera por frame em hardware e em software (0/240 instáveis em 5 rodadas, ~55 fps contra ~46). Contador de teste:
`FRANKFRAMES_CAPTURE_PROFILE=1` expõe `__ff.settleCount`; `determinism.test.ts` exigia 1 espera por frame não-primeiro
em software e 2 em hardware; hoje exige 1 nos dois.

**Pixels e determinismo** (`examples/cena-dupla`, 240 frames, `render` com hashes por frame)
- Software: **240/240 hashes iguais** antes e depois (e estável entre rodadas).
- Hardware (`auto`, 6 workers): comportamento já instável antes do H1 (95 frames com 2 variantes em 5 rodadas);
  a primeira versão do H1 (sem espera em hardware) subiu para 207 frames instáveis, por isso hardware manteve as duas
  esperas. Versão final: 37 frames instáveis em 5 rodadas (≤ baseline; ruído do EDT-77, caminho de código idêntico ao antigo).
  Com `--workers 1` hardware é estável e idêntico antes/depois.
- `determinism.test.ts` verde em `auto` e `software` (várias execuções).

**Velocidade** (3 execuções, workers = 6, mediana; `motion` 300 frames; só as linhas de software mudam)

| GPU | preset | captureFps h4 → h1 | s_total h4 → h1 | s/min h4 → h1 |
|---|---|---|---|---|
| software | draft | 16,8 → 18,8 (1,12×) | 22,1 → 19,9 s | 132 → 119,5 |
| software | standard | 16,6 → 18,8 | 22,8 → 20,4 s | 137 → 122 |
| software | high | 15,8 → 18,9 | 25,4 → 21,7 s | 153 → 130 |
| video (software), quente | draft | 23,8 → 25,1 | 16,4 → 15,9 s | 98 → 95,5 |
| video (software), quente | standard | 22,7 → 24,8 | 18,3 → 16,9 s | 110 → 102 |
| video (software), quente | high | 24,1 → 25,5 | 19,7 → 19,3 s | 119 → 116 |
| hardware | draft / standard / high | 21,7 / 21,6 / 22,6 → 22,1 / 22,4 / 22,8 | — | 106 / 113 / 116 → 104 / 106 / 112 (ruído, caminho igual) |

`bench-frame` mede as fases isoladas (não o produto): em software o `settlePaint` de ~33 ms (mediana 33,0) deixou de
fazer parte do frame; o resto não mudou (seekFrame 17,1 incl. settle, captureScreenshot 122, base64 0,5, sha256 0,8).
O ganho medido no render (~12% em captureFps) é menor que os ~21% do frame porque o frame inclui custo fora dessas fases
(abrir Chrome, prontidão, workers disputando CPU).

JSON: `h1-20261123-1938.json`, `frame-software-20261123-1949.json`, `frame-hardware-20261123-1950.json`.

## Tabela por hipótese (antes/depois)

| hipótese | rótulo | captureFps motion (hw / sw) | s/min draft/standard/high | observação |
|---|---|---|---|---|
| baseline | `baseline` | 13,3 / 9,6 | 159 / 164 / 167 (hw); 211 / 219 / 228 (sw) | este documento |
| H4 | `h4` | 21,7 / 16,8 | 106 / 113 / 116 (hw); 132 / 137 / 153 (sw) | pixels idênticos; PNG ~2× maior |
| H1 | `h1` | 22,1 / 18,8 | 104 / 106 / 112 (hw, igual); 119,5 / 122 / 130 (sw) | software na entrega; hardware desde o EDT-77/D (1 espera) |
| H2+H3 | `h23` | 22,2 / 16,6² | 83,3 / 87,5 / 89,6 (hw); 110,5 / 109,4 / 120,5 (sw) | encode junto da captura, sem PNG em disco; disco 382/453 MB → < 1 MB; vídeo sem ganho claro |
| H5 | `h5` / `h5d` | 20,2 / 15,9 (6 workers, standard) | 92,5 (hw) / 116,1 (sw) com 6 workers, standard; 81,9 / 113,4 em draft | sem mudança: 6 workers é o joelho em hardware (6 ≈ 8, 4 e 12 pioram 10–22%); em software 4 ≈ 6 (≤ 4%); `defaultWorkerCount` mantido |

² `captureFps` do `h23` inclui o encode rodando junto: não é comparável com as linhas anteriores (use `s/min`).

Comandos do `h4`: os mesmos do baseline com `--label h4` e `bench-frame` nos dois modos (JSON
`h4-20261123-1855.json`, `frame-software-20261123-1906.json`, `frame-hardware-20261123-1907.json`).

## H2 + H3 — encode enquanto captura, sem PNG em disco (entregue)

Mudança: `packages/engine/src/parallel.ts` (fila dinâmica de lotes de 8 frames no lugar de `splitIntoChunks`;
`orderedFeeder` com buffer de reordenação limitado e backpressure), `packages/encode/src/policy.ts`
(`buildFramePipeArgs`, entrada `-f image2pipe -c:v png -i -`), `packages/producer/src/pipe-encode.ts` (FFmpeg vivo
durante a captura, falha alta nos dois sentidos) e `packages/producer/src/render.ts`. Com `--keep` os PNG também são
gravados em `frames/`. Spec em `docs/contract.md` §8 ("Captura e encode andam juntos").

**Mudança de significado das colunas (leia antes de comparar com as tabelas acima).** Até o H1, `s_capture` era só a
captura e `s_encode` o encode inteiro, depois dela. Agora os dois andam juntos: `s_capture` (e `captureFps`) é a captura
**com o encode em andamento**, e `s_encode` é só a **cauda** depois do último frame (o FFmpeg fechando o vídeo).
`s_encode` de 0,2–3,1 s não é mais "o custo do encode"; compare `s_total` e `s/min`, que continuam significando a
mesma coisa. O estágio `capture 75` do `onProgress` passa a querer dizer "todos os frames entregues", e `encode 80→90`
é a cauda.

**Pixels e determinismo** (`examples/cena-dupla`, 240 frames, hash por frame; mesma sonda do H1)
- Software: **240/240 hashes iguais** ao antes do H2+H3 (3 rodadas, 0 instáveis).
- Hardware (`auto`, 6 workers): 24 frames instáveis em 5 rodadas, contra 74 na medição de referência feita logo antes
  (37 no H1, 95 antes do H1). **Não piorou**; o ruído do EDT-77 continua e varia de uma medição para outra.
- Vídeo decodificado: `pipe-encode.test.ts` compara `framemd5` do encode por pipe com o da sequência em disco, entregando
  os frames fora de ordem: igual.
- `determinism.test.ts` verde em `auto` e em `software`.

**Velocidade** (3 execuções, workers = 6, mediana; `motion` 300 frames; "antes" = `h1`/`h4` das tabelas acima)

| GPU | preset | captureFps antes → depois¹ | s_total antes → depois | s/min antes → depois | s_encode antes → depois |
|---|---|---|---|---|---|
| hardware | draft | 22,1 → 22,2 | 17,3 → 13,9 s | 104 → 83,3 | 3,8 → 0,2 |
| hardware | standard | 22,4 → 21,2 | 17,7 → 14,6 s | 106 → 87,5 | 4,5 → 0,4 |
| hardware | high | 22,8 → 21,5 | 18,7 → 14,9 s | 112 → 89,6 | 5,5 → 0,9 |
| software | draft | 18,8 → 16,6 | 19,9 → 18,4 s | 119,5 → 110,5 | 3,8 → 0,2 |
| software | standard | 18,8 → 16,8 | 20,4 → 18,2 s | 122 → 109,4 | 4,6 → 0,3 |
| software | high | 18,9 → 15,9 | 21,7 → 20,1 s | 130 → 120,5 | 5,8 → 1,0 |
| video (software), quente | draft | 25,1 → 19,5 | 15,9 → 15,9 s | 95,5 → 95,5 | 4,0 → 0,4 |
| video (software), quente | standard | 24,8 → 17,2 | 16,9 → 18,5 s | 102 → 110,7 | 5,4 → 0,8 |
| video (software), quente | high | 25,5 → 19,0 | 19,3 → 18,7 s | 116 → 112,4 | 8,1 → 2,7 |

¹ `captureFps` agora inclui o encode rodando junto (ver acima); não é comparável linha a linha.

Leitura:
- **Hardware: −20% no `s_total`** nos três presets (a cauda de 3,8–5,5 s some; a captura em si não desacelera).
- **Software: ganho de 8–11%**, bem menor que a cauda eliminada: a captura em software é CPU-bound com 6 workers e o
  AV1 do FFmpeg disputa os mesmos núcleos enquanto ela roda (`s_capture` subiu de ~15,9 s para 17,8–18,9 s). O encode
  deixou de ser serial, mas não deixou de custar CPU.
- **Vídeo (software): sem ganho claro** (±: 15,9 → 15,9 s no `draft`, 16,9 → 18,5 s no `standard`, 19,3 → 18,7 s no
  `high`; as faixas mín–máx das duas medições se sobrepõem). A captura desse cenário já era a mais rápida e o encode
  compete com ela do mesmo jeito.
- Esse é o ponto de partida do H5: com o encode no mesmo conjunto de núcleos, o número ótimo de workers pode ser
  menor que 6 em software. Não foi mexido aqui.
- Medição feita com a máquina de uso normal do titular ligada (CPU ~20–40% em amostras de 2 s antes de começar, sem
  nenhum Chrome/FFmpeg meu rodando); trate diferenças de poucos por cento como ruído.

**Disco** (pico do `workDir`, `motion` 1080p, 300 frames, draft; antes = frames PNG + vídeo + áudio lidos no fim do render
com `keepWorkDir`; agora amostrado a cada 100 ms durante o render, sem `keepWorkDir`)

| GPU | antes (H4) | depois | frames em disco |
|---|---|---|---|
| hardware | 382 MB | < 1 MB (vídeo + áudio) | nenhum |
| software | 453 MB | < 1 MB | nenhum |
| `motion` `high` | — | 1 MB | nenhum |
| vídeo (software), `draft`/`standard`/`high` | — | 2 / 7 / 9 MB | nenhum |

O pico deixa de crescer com o número de frames: a extrapolação do EDT-64 (~2,5–3 GB para ~2000 frames 1080p) cai para
o tamanho do vídeo parcial. Em memória, o `orderedFeeder` segura no máximo `max(16, 6 × 8) = 48` frames PNG
(~1,3–1,5 MB cada, ~70 MB) mais o que o pipe do FFmpeg bufferiza.

JSON: `h23-20261123-2258.json` (`bench-capture`, `--label h23 --runs 3`).

Comando: `node scripts/bench-capture.ts --label h23 --runs 3 --out C:/Users/rober/AppData/Local/Temp/ff-bench`.
`scripts/bench-capture.ts` passou a medir o pico do `workDir` por amostragem (`ff-render-*` no temporário), porque os
frames não existem mais ao fim do render nem o `keepWorkDir` pode ficar ligado sem mudar o que se mede.

## H5 — varredura de workers (sem mudança no padrão)

Pergunta do plano: com o encode agora no mesmo conjunto de núcleos da captura, o número ótimo de workers mudou?
`defaultWorkerCount` (metade dos núcleos, teto 8, 768 MB por browser) = **6** nesta máquina (12 threads, 15,9 GiB).
Regra de decisão: só muda se a curva mostrar um joelho claramente diferente (ganho > 5% além do ruído).

Método: `bench-capture --workers 2,4,6,8,12`, `standard`, 3 execuções, mediana (faixa mín–máx entre parênteses),
`motion` 1080p 300 frames. Vídeo: só software, 1 rodada fria + 2 quentes (cache de extração). Mesma máquina de uso normal
do titular (CPU de fundo ~20–40%).

`s/min` (menor é melhor):

| workers | motion hardware | motion software | vídeo software (quente) |
|---|---|---|---|
| 2 | 156,4 (154,6–158,7) | 151,3 (148,9–159,8) | 126,6 (124,6–128,7) |
| 4 | 101,9 (100,0–104,1) | **114,3** (112,8–116,4) | **96,2** (92,7–99,7) |
| **6 (padrão)** | **92,5** (85,2–97,6) | 116,1 (113,7–116,6) | 100,2 (98,3–102,0) |
| 8 | **92,1** (89,3–92,2) | 125,1 (121,7–125,6) | 105,6 (104,1–107,1) |
| 12 | 105,0 (102,7–107,8) | 137,3 (129,6–141,0) | 114,2 (113,2–115,1) |

`captureFps` (inclui o encode junto; hardware / software motion / vídeo): 2 → 11,7 / 12,1 / 14,7; 4 → 18,2 / 16,1 / 19,7;
6 → 20,2 / 15,9 / 19,0; 8 → 20,2 / 14,8 / 17,9; 12 → 17,7 / 13,4 / 16,5. Pico de disco do `workDir`: 0 MB (motion) e 7 MB
(vídeo) em todos os pontos: o número de workers não mexe nele.

Leitura:
- **Hardware:** o joelho está em 6–8 (92,5 e 92,1 são iguais dentro do ruído); 4 perde ~10% e 12 perde ~14% (browsers demais
  disputando a GPU e a CPU). O padrão 6 já é o ponto ótimo.
- **Software `motion`:** 4 e 6 empatam (114,3 contra 116,1, 1,6%, dentro da faixa); 8 e 12 pioram (+8% e +18%).
- **Vídeo (software):** 4 contra 6 dá 96,2 contra 100,2 (4%), abaixo dos 5% e com faixas que se tocam; 8 e 12 pioram.
  Uma rodada fria só (1 amostra por ponto) mostra a mesma ordem (101,1 / 111,2 / 112,2 / 122,4 para 4 / 6 / 8 / 12).
- **Conclusão: `defaultWorkerCount` não muda.** Nenhum joelho passa de 5% além do ruído; mexer na regra por 4% de
  um cenário só seria ajustar a esta máquina. A regra continua uma só para os dois modos de GPU.
- Os 6 workers de hoje também são a metade dos núcleos: dobrar (12) é sempre pior, o que confirma o teto de 8 e
  a regra "metade dos núcleos".
- Comparação cruzada com o `h23` (mesmos pontos, 6 workers, `standard`): hardware 87,5 → 92,5 e software 109,4 → 116,1.
  A diferença (6%) é o ruído de outra sessão de medição com a máquina em uso (o `h23` inteiro foi medido em outro
  horário); compare dentro de uma varredura, não entre elas.

JSON: `h5-20261123-2317.json` (`--label h5`), `h5d-*.json` (varredura `draft`, abaixo).

**Mesma curva em `draft`** (`motion`, 3 execuções, mediana; `s/min`, faixa mín–máx):

| workers | hardware | software |
|---|---|---|
| 4 | 100,3 (97,2–100,6) | 114,0 (113,6–114,1) |
| **6 (padrão)** | **81,9** (81,4–84,8) | 113,4 (109,5–118,8) |
| 8 | 82,7 (81,0–83,0) | 111,6 (108,7–113,3) |

Hardware repete o `standard` (6 ≈ 8, 4 perde 22%). Em software 4, 6 e 8 ficam a ~2% entre si, dentro do ruído: não há joelho.
O 6 em `draft` hardware (81,9) bate com o `h23` (83,3), o que dá confiança de que a curva do `standard` é só deslocada
pelo ruído de sessão.

**Lote (`--concurrency`).** `workersPerJob(concurrency, default)` divide os workers entre trabalhos (`floor(6 / c)`); a
curva acima já mostra que 2 workers por trabalho (concurrency 3) rende ~156 s/min por trabalho, contra ~92 s/min de um
trabalho com 6 — duas sessões de 3 workers somam mais que uma de 6, mas cada vídeo demora mais. Não foi medido o
lote de ponta a ponta (decisão do plano: "se barato"; o ganho depende do tamanho do lote e não muda o padrão).

## Número final do EDT-62

`s/min` e `captureFps` do `motion` 1080p, 300 frames, workers = 6, mediana de 3, baseline → `h23` (estado final; o H5 não
mudou código nem padrão). `captureFps` do `h23` inclui o encode andando junto e **não é comparável** com o do baseline
(use `s/min`).

| modo | preset | s/min baseline → final | Δ | captureFps baseline → final |
|---|---|---|---|---|
| hardware | draft | 159 → 83,3 | −48% | 13,3 → 22,2 |
| hardware | standard | 164 → 87,5 | −47% | — → 21,2 |
| hardware | high | 167 → 89,6 | −46% | — → 21,5 |
| software | draft | 211 → 110,5 | −48% | 9,6 → 16,6 |
| software | standard | 219 → 109,4 | −50% | — → 16,8 |
| software | high | 228 → 120,5 | −47% | — → 15,9 |

Por hipótese: H4 −33% (hardware) / −37% (software) em `s/min` `draft`, H1 só em software (−10%), H2+H3 −20% (hardware) e −8 a −11%
(software), H5 sem mudança (padrão confirmado). Disco: 382/453 MB de PNG → < 1 MB. Falta H6 (fora da 1.0).

## A001 — filtro CSS do vídeo (EDT-100)

Em 2026-11-26, o A001 foi renderizado antes e depois da correção com `--gpu hardware --workers 1 --preset standard`.
Os dois renders usaram a mesma fonte, cache de quadros já preenchido e o FFmpeg vendorizado.

| Render integral | Frames | Duração do vídeo | Tempo de parede | Tamanho |
|---|---:|---:|---:|---:|
| Antes, `4d3e455` | 1357 | 45,23 s | 306,0 s | 10.601.920 B |
| Com correção, `3cd0a6b` | 1357 | 45,23 s | 288,0 s | 10.428.578 B |

Cada valor vem de uma execução. A RAM livre no início era 2,53 GiB antes e 5,04 GiB depois e variou durante
a captura. Os tempos registram as condições dessas duas rodadas.

## A001 — render por camadas (EDT-102)

O mesmo HTML de 1080×1920 a 30 fps foi renderizado com um worker, `--gpu hardware --preset standard`,
com e sem `--layered`. A rodada por camadas manteve a pasta de trabalho (`--keep`) e começou com
3,85 GiB de RAM livre. A referência integral usou SVT-AV1 e a saída por camadas usou AV1 NVENC.

| Caminho | Fotos do Chrome | Frames | Tempo de parede | Tamanho | PSNR contra o integral |
|---|---:|---:|---:|---:|---:|
| Integral, com EDT-100 | 1357 | 1357 | 288,0 s | 10.428.578 B | referência |
| Por camadas | 550 | 1357 | 164,5 s | 9.815.720 B | **40,75 dB** |

No render por camadas, a captura e o gradiente levaram 81,7 s, o áudio 7,6 s e a composição com encode 75,1 s.
O tamanho caiu 5,9%. A comparação usou `psnr` do FFmpeg sobre os 1357 frames decodificados em
`yuv420p` e teve mínimo de 37,95 dB por frame.

## A001 — decodificação NVDEC (EDT-103, etapa 1)

As duas rodadas reutilizaram as mesmas camadas, máscaras e grafo do EDT-102 e codificaram com AV1 NVENC
(`p5`, `cq 38`). A diferença entre elas foi a decodificação das três janelas da mesma fonte H.264 Main.
O tempo abaixo cobre a composição e o encode do vídeo, usando os arquivos intermediários já gravados.

| Decodificação | Tempo | Tamanho do vídeo sem áudio | RAM livre no início |
|---|---:|---:|---:|
| CPU | 77,6 s | 8.696.811 B | 2,34 GiB |
| NVDEC | 62,3 s | 8.655.135 B | 2,96 GiB |

O codec de origem selecionou CUDA. A saída NVDEC teve 45,89 dB contra a saída decodificada em CPU
e 40,62 dB contra o render integral corrigido. Cada valor de tempo vem de uma execução.

As sondas para a etapa de composição em GPU passaram com 12 frames em CUDA → `scale_cuda` → NVENC
e D3D11 → NVENC. O FFmpeg pinado devolveu `Function not implemented` no mapeamento direto
CUDA → Vulkan e `80070057` na criação da textura de saída do `scale_d3d11` em NV12.
As sondas usaram o vídeo sem autorrotação e mediram a passagem de superfícies entre estágios.

## A001 — composição em VRAM (EDT-103, etapa 2)

O A001 de 1080×1920 e 30 fps foi renderizado com `--vram --gpu hardware --workers 1 --preset standard`,
no FFmpeg LGPL `N-129308-g17de9f8597` e no driver NVIDIA 610.88. A rodada começou com 3,72 GiB de RAM livre.
O FFmpeg negociou superfícies Vulkan da decodificação até o encoder. O Chrome produziu 550 PNGs de
sobreposição e a GPU recebeu essas camadas por upload. A comparação decodificou os 1357 frames do MP4
com o FFmpeg anterior e usou o mesmo render integral do EDT-100 como referência.

| A001 | Total | Composição e encode | Tamanho do MP4 | PSNR contra o integral |
|---|---:|---:|---:|---:|
| Camadas com decodificação em CPU (EDT-102) | 164,5 s | 75,1 s | 9.815.720 B | 40,75 dB |
| Compositor Vulkan (EDT-103) | 106,7 s | 20,5 s | 10.994.811 B | 42,22 dB |

O MP4 Vulkan ficou 5,4% maior que o render integral de 10.428.578 B. O menor PSNR por frame foi 38,96 dB.
O FFmpeg anterior produziu AV1 inválido em VBR na RTX 4060. O novo pin passou pela sonda com
decodificação do bitstream e pela comparação dos 1357 frames. A rotação no libplacebo respeitou a
largura visível da superfície H.264 alinhada a macroblocos.

## A001 — sonda de captura CEF (EDT-103, etapa 3)

A [sonda Windows](../scripts/cef-probe/README.md) abriu o A001 compilado a 1080×1920 e 30 fps com CEF
158.0.6, BeginFrame externo e textura D3D11 compartilhada na RTX 4060. A rodada começou com 2,71 GiB
de RAM livre e durou **55,7 s** do primeiro BeginFrame até a drenagem do libplacebo. Houve **550 texturas
distintas aceitas**, **1.357 frames Vulkan** entregues ao filtro com PTS sequencial e zero callbacks em
software. A sonda descartou sete callbacks com o marcador de um seek anterior.

O FFmpeg importou a textura D3D11 em um dispositivo Vulkan com o mesmo LUID. O retângulo da composição
ficou na GPU durante a cópia e a filtragem. A sonda leu oito bytes por candidato, fora do quadro,
para validar o seek e o alfa pré-multiplicado. Esse tempo cobre captura e filtragem da camada HTML.
Na integração com `--vram --gpu hardware --workers 1 --preset standard` no Windows x64, o mesmo
dispositivo Vulkan recebe o vídeo decodificado, as 555 texturas distintas do CEF e o gradiente.
A barra é calculada por shader. O grafo entregou 1.357 frames ao encoder AV1 e registrou zero
callbacks em software. A inspeção de layout levou 21,38 s, a captura com composição e encode
levou 59,89 s e a execução completa levou **91,46 s**, incluindo o áudio AAC e a montagem do MP4.

A edição atual do A001 (com swoosh) foi a referência visual da comparação. O MP4 de 11.146.097 B
atingiu **43,82 dB** de PSNR em média e **40,20 dB** no pior frame. O teste do bitstream decodificou
todos os frames de vídeo e a trilha AAC estéreo. O caminho CEF acelerado no Linux segue pendente.

## Roteiro reproduzível A001 CEF/VRAM (EDT-109)

Com a máquina sem outro render ou gate, CEF e FFmpeg instalados, use a mesma edição local do A001 e um MP4 de referência existente. A entrada e suas mídias permanecem locais; não as adicione ao Git. O diretório de saída deve ser novo e seu diretório pai já existir:

```powershell
node scripts/bench-a001.ts --entry out/a001/index.html --comparison out/a001/referencia.mp4 --out out/a001/bench-quente-01 --cache "quente; condições anotadas"
```

O roteiro executa três renders AV1 standard, hardware, um worker, exigindo CEF/Vulkan, e escreve um MP4 e JSON por rodada, além de `summary.json` com mediana. Para outra condição, use outro diretório e descreva a preparação do cache; o roteiro não limpa nem aquece cache. Ele recusa diretório existente, exige 1,5 GiB livres antes de cada rodada e depende de `nvidia-smi` para registrar GPU e driver. Uma falha deixa a pasta parcial para inspeção; escolha outro nome para repetir.

Cada JSON registra eventos e tempos entre a primeira ocorrência de cada estágio, tempo total, RAM livre inicial, rota retornada, quadros, resumo CEF (texturas e callbacks software), avisos e caminho da comparação. Captura e encode podem se sobrepor; os intervalos não são medições independentes. A rota estrita e o resumo CEF validam a entrega Vulkan e zero callbacks software, mas o roteiro não mede diretamente transferências completas ao host, pico de VRAM, CPU, RAM máxima, ordem dos quadros, áudio ou PSNR por cena. Compare os MP4s com a referência e verifique esses itens separadamente conforme o aceite; registrar caminho não é executar comparação. Confira os 1.357 quadros para a edição de referência e documente condições e resultados antes de concluir o cartão. O JSON contém caminhos locais e pode revelar informações privadas; revise antes de compartilhar.

Teste sem GPU: `node --test packages/producer/test/bench-a001.test.ts` usa dependências simuladas e não comprova desempenho nem hardware.

#### Comparação de fidelidade na GPU

```powershell
node scripts/bench/a001-quality.ts --candidate out/a001/bench-quente-01/run-1.mp4 --comparison out/a001/a001-swoosh.mp4 --scene-start-frames 0,405,918
```

O comparador exige a mesma dimensão, cadência, contagem e os mesmos PTS em ordem. Decodifica ambos
os vídeos em Vulkan, calcula a diferença em RGB sRGB com primárias BT.709 e reduz a raiz do erro
quadrático médio em shader. Lê 16 bytes por quadro para calcular PSNR global e por trecho. Guarde
o relatório com `--out JSON_NOVO`. O áudio é verificado por hash dos pacotes e offsets das faixas.

Na referência registrada em 2026-11-28 (`bench-edt109-20261128`), com cache existente e
driver 610.88, o tempo total foi 104,34 s, 104,26 s e 103,90 s. Mediana de 104,26 s, com
74,10 s de CEF na rodada mediana, 1.357 quadros e zero callbacks em software nas três rodadas.
A RAM livre no início ficou entre 3.778 e 4.117 MiB.

Em 2026-11-30 foram comparados os três resultados com `a001-swoosh.mp4`. Cada comparação
levou entre 3,76 e 4,14 s e leu 21.712 bytes de métricas de vídeo. As três bateram em todos os
PTS e produziram os mesmos valores em RGB:

| Intervalo de quadros [início, fim) | PSNR | Menor PSNR por quadro |
|---|---:|---:|
| 0–405 | 36,28 dB | 34,97 dB |
| 405–918 | 35,92 dB | 34,87 dB |
| 918–1357 | 35,96 dB | 35,09 dB |
| Composição inteira | 36,04 dB | 34,87 dB |

As duas rotas de decodificação foram confirmadas como NVIDIA Vulkan. O valor usa RGB
normalizado segundo os metadados de cada entrada. Use a mesma métrica para comparar novas
rodadas. Os três arquivos têm hash de pacotes de áudio idêntico ao da referência, faixa
iniciando junto com o vídeo e cauda de 0,066667 s compartilhada com a referência.
O aceite ainda requer as três repetições em condição fria controlada.

#### Perfil da captura CEF/Vulkan (EDT-111)

Em 2026-11-30 o helper instrumentado renderizou a mesma edição A001 com um worker,
preset standard, RTX 4060 e cache existente. O primeiro render manteve os dois quadros
de espera. Sua saída foi idêntica byte a byte à referência CEF de 2026-11-28.
O segundo render solicitou a pintura pelo marcador assim que terminou a inspeção.

| A001 completo · 1.357 quadros | Espera padrão | Sem espera prévia |
|---|---:|---:|
| Tempo de parede | 104,69 s | 74,81 s |
| Captura com composição e encode | 73,75 s | 44,36 s |
| Espera da página antes de pedir a pintura | 17,87 s | 0,02 s |
| Pedido de pintura até callback válido | 38,33 s | 27,85 s |
| Inspeção na captura | 3,69 s | 3,59 s |
| Cópia Vulkan, incluindo fence | 3,02 s | 1,74 s |
| Envio ao grafo e encoder | 8,15 s | 7,79 s |
| Marcadores lidos | 15.208 B | 18.680 B |
| Pico de VRAM do dispositivo, amostrado | 2.406 MiB | 2.378 MiB |

As duas saídas têm PTS em ordem, os mesmos pacotes de áudio e zero callbacks em software.
A variante sem espera ganhou 29,87 s e alterou a imagem, com PSNR RGB de 40,87 dB e mínimo
de 38,39 dB. Num segundo teste com os quadros 870 a 969, a espera de um quadro ficou em
37,87 dB contra o padrão. Nesse trecho isolado, a variante sem espera foi idêntica.
O teste sintético de 12 quadros manteve fundo e cursor translúcido nas três variantes.
A combinação mostra que um trecho ou fixture simples é insuficiente para liberar essa
alteração. A rota de produção mantém o padrão de dois quadros.

O maior intervalo medido foi a entrega de paint do Chromium. A espera da fence foi
2,80 s na rodada padrão e o custo acumulado da inspeção no primeiro passe foi 3,55 s.
O perfil mede o caminho visível no helper e as transferências explícitas. A qualificação
de reuso adicional de geometria e de várias superfícies em voo continua pendente.

### Dispositivo, plataforma e codecs (EDT-113)

Inventário local em 2026-11-30. O único adaptador físico disponível é a RTX 4060
com driver 610.88. O Ubuntu x64 em WSL 2 expôs `/dev/dxg` e retornou a mesma RTX
no `/usr/lib/wsl/lib/nvidia-smi`. A classe de vídeo PCI no Ubuntu apresentou o
fabricante virtual 1414. O dispositivo DXG é o canal de acesso à GPU do Windows.
[Documentação do WSL](https://learn.microsoft.com/en-us/windows/wsl/faq)

| Ambiente | Entrada → saída | Resultado observado |
|---|---|---|
| Windows x64 · RTX 4060 | H.264 → AV1 | CEF/D3D11, decode, composição e encoder Vulkan no A001. 1.357 quadros com zero callbacks em software. |
| Windows x64 · RTX 4060 | AV1 → AV1 | CEF/Vulkan confirmado na exportação de composição com fontes e na fila do Studio. |
| Windows x64 · RTX 4060 | AV1 → H.264 High 4.1 | Revisão do Studio com NVDEC, CUDA e NVENC. Opt-in AVC, áudio AAC e preservação da origem aprovados. |
| Ubuntu x64 no WSL 2 · RTX 4060 | AV1 → AV1 | Três quadros NVDEC → `scale_cuda` → `av1_nvenc` em 360×640. O log confirmou `pixfmt:cuda` no grafo e contexto CUDA no encoder. |
| Ubuntu x64 no WSL 2 · RTX 4060 | AV1 → H.264 | A mesma sonda de três quadros passou com `h264_nvenc`. Este ensaio é do FFmpeg; o fluxo de revisão no Studio foi validado no Windows. |
| Ubuntu x64 no WSL 2 · RTX 4060 | AV1 → AV1 Vulkan | `-init_hw_device vulkan=ffgpu:NVIDIA` encerrou com `Unable to find device "NVIDIA"` antes de decodificar. |
| Ubuntu x64 no WSL 2 · RTX 4060 | Proxies de AV1 e H.264 | `generateProxy` publicou AV1 pela rota CUDA/NVENC para amostras de 3 s, validou o arquivo e reutilizou o cache. SHA-256 de ambas as origens preservado. A análise `FRAMES` e `SCENES` devolveu o diagnóstico de DXG/Vulkan. |
| Linux nativo · CEF | CEF/DMA-BUF → AV1 | Qualificação pendente em instalação Linux com compositor e helper próprios. |
| AMD e Intel | Decodificação, composição e encode | Qualificação pendente em hardware de cada fabricante. |

O aceite `packages/cli/test/studio-export-button-gpu.test.ts` abre o Studio e aciona o botão de exportação com GPU estrita e uma cópia local de vídeo com áudio. Na RTX 4060, em 2026-11-30, gerou 12 quadros com áudio, rota `cef-vulkan`, mensagem de rota no diálogo e zero callbacks CEF em software. Para repetir, defina `FRANKFRAMES_GPU_ACCEPTANCE=1` e `FRANKFRAMES_GPU_TEST_VIDEO` para um arquivo local compatível com áudio, então execute `node --test packages/cli/test/studio-export-button-gpu.test.ts`. Sem essas opções, o teste informa que foi pulado. A contagem de callbacks não mede todas as cópias internas de driver nem substitui a comparação de fidelidade do A001.

No Ubuntu, use o FFmpeg binário Linux do mesmo build LGPL `N-129308-g17de9f8597` para
repetir a sonda, substituindo o caminho de entrada pelo master local:

```bash
ffmpeg -hide_banner -loglevel verbose -xerror -hwaccel cuda -hwaccel_output_format cuda \
  -nofind_stream_info -i a001-swoosh.mp4 -map 0:v:0 -an -frames:v 3 \
  -vf scale_cuda=w=360:h=640:format=nv12 -pix_fmt cuda -c:v av1_nvenc -f null -
```

Para AVC, a sonda troca o encoder por `h264_nvenc`. Para a tentativa Vulkan, use
`-init_hw_device vulkan=ffgpu:NVIDIA -filter_hw_device ffgpu` antes da entrada,
`-hwaccel vulkan -hwaccel_device ffgpu -hwaccel_output_format vulkan`, retire o
`scale_cuda` e use `-pix_fmt vulkan -c:v av1_vulkan`. A presença de NVENC no inventário de encoders
e a enumeração CUDA por si só comprovam capacidades diferentes da importação do CEF em Vulkan.


### Áudio de intervalo normalizado — Windows, 2026-11-29

Medição local com FFmpeg vendorizado, seno de 30 s, 48 kHz, AAC: mix integral 4,95 s e 726.914 bytes; exportação dos segundos 10–15, incluindo mix integral, corte, recodificação e medições de pico, 6,72 s e 122.019 bytes. O arquivo AAC integral temporário ocupa 726.914 bytes; a análise PCM estéreo de 30 s ocupa aproximadamente 5,76 MB. Resultados dependem da máquina e das fontes; não são benchmark de vídeo nem medição da rota GPU.

### Leitura de pacotes do rastreio facial (EDT-133)

Em 2026-12-01, Windows/RTX 4060, a composição local AV1 horizontal `analysis-two-faces-72s.mp4`
foi medida no trecho de 1 a 61 s, com duas execuções por rota e modelo BlazeFace full range.
A rota antiga por seeks levou 13,39 e 13,29 s; a rota sequencial atual levou 4,38 e 4,33 s,
com cache de análise frio por cópia da fonte. Cada execução teve 240 amostras e 480 caixas,
sem diferença de contagem por instante; a diferença média de centro das caixas ordenadas por X
foi aproximadamente zero. Ambas reportaram D3D11VideoDecoder e adaptador NVIDIA. Comando:
`node scripts/bench/face-seek-vs-sequential.ts out/bench/proxy-video3-0c4ae2a3/analysis-two-faces-72s.mp4 1 60`.
O resultado desta máquina está em `out/bench/face-seek-vs-sequential-20261201.json`.
São duas rodadas na mesma fonte derivada, sem controle do cache do sistema, e não comprovam
identidade de pessoas ou comportamento com oclusões reais. Os tempos não separam o custo do
decoder do delegado GPU; o tempo da rota sequencial inclui fechamento do navegador e da antiga
não, e não foram medidos picos de VRAM nem cópias internas. Pacotes comprimidos e resultados
das caixas passam pelo host. A rota antiga confere a evidência do decoder antes da inferência;
essa verificação posterior à primeira decodificação não garante a rota antes dela.

Em 2026-12-01, a listagem do FFprobe passou a ser lida em fluxo, conservando apenas os GOPs selecionados e interrompendo após o segundo keyframe posterior. No vídeo AV1 local de 64,6 s, a listagem integral tinha 1.938 linhas e 97.788 bytes; três trechos de 0,75 s nos instantes 1, 30 e 60 s conservaram os mesmos pacotes da seleção integral. A listagem integral isolada levou 66,2 ms; as chamadas em fluxo, incluindo sondagem de metadados, levaram 76,4–95,1 ms. Esses tempos não são comparáveis diretamente e não comprovam aceleração nem pico de RAM. AVC real em quatro trechos também coincidiu com a seleção anterior, e análises AVC e AV1 em cópias novas confirmaram `D3D11VideoDecoder` e adaptador NVIDIA. Pacotes comprimidos e metadados passam pelo host; o índice selecionado tem limite de um milhão de pacotes. Não foram medidas cópias internas nem perdas em oclusão prolongada.

Medição local em 2026-11-30, Windows e RTX 4060. O A001 foi remuxado com cópia de pacotes AVC e rotação de contêiner zerada. Em duas execuções com cache de análise frio, `analyzeFaces(mov, 1, 60)` levou 6,579 s com uma requisição por pacote e 6,402 s com requisições agrupadas. O índice do trecho listou 1.467 pacotes e o agrupamento os acomodou em 68 intervalos planejados. O analisador pode encerrar a leitura antes de consumir todo o índice. As duas execuções confirmaram `D3D11VideoDecoder` e produziram 240 amostras e 223 detecções com SHA-256 idêntico das amostras serializadas (`e5fa39fab0968e0d227d56e1cc8ecb369819bfa73e9bbb891093cd3c85e4e1cf`). Essa comparação mede o tempo de parede da rota sequencial antes e depois do agrupamento. Ela não isola os tempos de decodificação e inferência nem compara a antiga rota de buscas no player.

### Sobreposição em VRAM (EDT-144)

Medição local no Windows com a RTX 4060. Três renders via CEF/Vulkan estrito, AV1 `draft`, 720×1280 a
24 FPS, com 36 quadros em cada saída e áudio desativado. A fonte sintética AV1 foi gerada com
`testsrc2` e `av1_vulkan`. Nas sobreposições, a mesma fonte começa em offsets de 0,25 s e 0,50 s.
A primeira usa máscara elíptica de borda suave e a segunda, Multiplicar a 75%.

| Vídeos simultâneos | Tempo total | Tempo informado pelo CEF | Callbacks em software |
|---|---:|---:|---:|
| 1 | 5,475 s | 2,036 s | 0 |
| 2 | 5,550 s | 2,176 s | 0 |
| 3 | 5,624 s | 2,195 s | 0 |

Cada caso é uma execução. O plano da composição não emite `hwupload` ou `hwdownload` para acrescentar
as sobreposições. A medida de callbacks cobre a captura do CEF. As cópias internas do driver ficam fora
dessa medida. O teste `packages/cli/test/studio-video-overlay.test.ts`, com `FRANKFRAMES_GPU_ACCEPTANCE=1`,
compara as amostras da prévia e do MP4, incluindo a borda suave, áreas transparentes, mesclagem e desfoque.

### Entrega e pós-produção no Studio (2026-11-30)

Aceite no Windows com RTX 4060 e FFmpeg vendorizado. As entradas de vídeo foram codificadas em
`av1_vulkan` ou `av1_nvenc`. As sondas compararam amostras pequenas das saídas produzidas em GPU.

| Cenário | Evidência observada |
|---|---|
| Fila e trecho (EDT-146) | Fila serial em CEF/Vulkan, cancelamento sem arquivo, destino ocupado preservado. Primeiro e último quadro do trecho comparados com os mesmos instantes do master. O áudio teve correlação acima de 0,98 nos dois pontos amostrados. |
| Revisão iPhone (EDT-147) | O A001 conservou 1080×1920 a 30 fps. O master de 1440×2560 a 60 fps produziu 1080×1920 a 30 fps com CUDA/NVENC. H.264/AAC, faststart, seek com NVDEC e hash do original aprovados. Reprodução em iPhone físico pendente. |
| Fundo, legendas e mix (EDT-148) | Cópia do Vídeo 3 reaberta no Studio. Fundo recolorido e região externa preservada no AV1 CEF/Vulkan. Legendas preservadas. A amplitude medida no trecho acompanhou o ganho 0,5 configurado. |
| Multicâmera e cenas (EDT-150, EDT-151) | Duas câmeras sintéticas com atraso conhecido e fala contínua. Trocas conferidas no MP4. Flashes, dissolução e cortes conferidos em 60 s, com detecção Vulkan. |
| Estabilização, segmentação e retoque (EDT-152) | Tremor translacional sintético de 3,71 px para 0,00 px na imagem de análise. Desvio de luma de 13,53 para 1,55 em área plana, com borda móvel preservada após oclusão. No A001, a máscara manteve fase entre trecho e edição completa, com diferença média de 0,97 nas amostras. O áudio manteve o mesmo hash. |
| Interpolação (EDT-153) | Fluxo óptico Vulkan no cruzamento de objetos, com verificação de cadência, emenda e áudio. O CEF entregou 72 frames com zero callbacks em software nos casos repetido e interpolado. |
| Identidade (EDT-154) | Kit aplicado a outro projeto. Verificadas a fonte local, a procedência e a edição independente das cópias. |

Em 2026-11-30, repetição local dos três testes de efeitos e seus controles: 10 testes passaram na
RTX 4060. No A001, a diferença média da máscara entre seleção e quadros equivalentes do vídeo completo
foi 0,61 na amostragem reduzida; o áudio manteve hash igual. Uma execução adicional do teste de máscara
amostrou a VRAM **global** com `nvidia-smi` aproximadamente a cada 500 ms: 1.265 MiB antes e máximo
observado de 1.616 MiB em 41 amostras. Os valores incluem outros processos, não isolam a memória do
FrankFrames nem garantem capturar o pico entre amostras. A prévia sem interpolação continua sem os três efeitos;
oclusão e estabilidade temporal de segmentação em cenas variadas ainda exigem aceite específico.
Com as variáveis de GPU e mídia descritas abaixo, a rodada usou `node --test --test-concurrency=1`
com `packages/cli/test/studio-stabilization.test.ts`, `studio-denoise.test.ts` e
`studio-person-matte.test.ts` (os dois últimos no mesmo diretório).

A suíte de pós-produção passou em 27 testes, em 142,6 s. A VRAM do dispositivo começou em
1.205 MiB e atingiu 2.131 MiB em 549 amostras de `nvidia-smi` a cada 250 ms. Essa leitura inclui
o desktop e demais processos, e representa o pico amostrado da rodada.

Para repetir a suíte, configure `FRANKFRAMES_HOME` para `vendor`, `FRANKFRAMES_FFMPEG_MODE=distribution`,
`FRANKFRAMES_GPU_ACCEPTANCE=1` e `FRANKFRAMES_GPU_SEGMENT_TEST_VIDEO` para uma cópia local dos primeiros
3,5 s do A001 vertical sem gráficos. Na rodada, a cópia usou NVDEC → `scale_cuda` → `av1_nvenc`, mantendo
o áudio em cópia direta. Execute os testes com concorrência 1:

```powershell
$ffTests = @('multicam', 'stabilization', 'denoise', 'person-matte', 'interpolation', 'brand', 'scene-gpu', 'scenes') |
  ForEach-Object { "packages/cli/test/studio-$_.test.ts" }
node --test --test-concurrency=1 --test-skip-pattern 'FFV1 real|preview distingue vídeo mudo' @ffTests packages/producer/test/video-scdet-vulkan.test.ts
```

O filtro seleciona a rodada acelerada. Os dois casos excluídos usam fixtures de vídeo em software
e pertencem à suíte de compatibilidade.

## Proxy interpolado — reserva de superfícies, 2026-12-01

Em RTX 4060, fonte A001 1920×1080 com rotação de exibição, o teste opt-in
`packages/producer/test/interpolation-proxy-gpu.test.ts` executou três vezes cada grafo Vulkan,
alternando zero e oito superfícies extras, amostrando `nvidia-smi` a cada 200 ms. Os tempos incluem
processo e espera final do amostrador. A memória é **global**, inclui desktop/outros processos e não
garante capturar o pico real; não atribui o delta exclusivamente ao FrankFrames.

| Fonte processada | Filtro | Superfícies extras | Tempos observados | VRAM global inicial → pico amostrado |
|---|---|---:|---|---|
| 1 s, 60 fps | interpolação | 0 | 1,26–1,28 s | 1.534–1.543 → 2.132–2.143 MiB |
| 1 s, 60 fps | interpolação | 8 | 1,25–1,29 s | 1.534–1.539 → 2.134 MiB |
| 2 s, 60 fps | interpolação | 0 | 1,81–1,82 s | 1.523–1.578 → 2.127–2.181 MiB |
| 2 s, 60 fps | interpolação | 8 | 1,79–1,86 s | 1.524–1.558 → 2.130–2.158 MiB |
| 3 s, 60 fps | interpolação | 0 | 2,17–2,38 s | 1.525–1.558 → 2.126–2.160 MiB |
| 3 s, 60 fps | interpolação | 8 | 2,33–2,36 s | 1.519–1.556 → 2.121–2.159 MiB |
| 1 s, 60 fps | interpolação + ruído 10 | 0 | 2,35–2,42 s | 1.524–1.558 → 2.365–2.398 MiB |
| 1 s, 60 fps | interpolação + ruído 10 | 8 | 2,35–2,40 s | 1.518–1.556 → 2.359–2.398 MiB |

Nessas amostras não houve aumento global distinguível associado às oito superfícies; isso não prova
ausência de custo nem generaliza para 4K, outros drivers ou pressão de VRAM. O teste sintético de
256×144 reproduziu parada sem reserva e completou com oito. Permanecem medições por processo,
carga concorrente, projetos longos e comparação de fidelidade e seeks no Studio.

Para repetir, definir `FRANKFRAMES_GPU_ACCEPTANCE=1`, `FRANKFRAMES_VRAM_BENCHMARK=1` e
`FRANKFRAMES_ACCEPTANCE_VIDEO` para A001. `FRANKFRAMES_VRAM_DURATION` seleciona até 3 segundos;
`FRANKFRAMES_VRAM_DENOISE=10` ativa o filtro. Executar:

```powershell
node --test --test-name-pattern='mede VRAM global de proxy' packages/producer/test/interpolation-proxy-gpu.test.ts
```

No teste de player com `FRANKFRAMES_SEEK_BENCHMARK=1` e uma composição de 1 s com A001, 30 seeks
sequenciais em ordem variada tiveram mediana 33,28 ms, p95 35,06 ms e máximo 35,10 ms, incluindo
a espera de pintura e automação do navegador. O Chrome headless iniciou com `--enable-gpu`, identificou
a RTX 4060 e reportou composição e decodificação habilitadas. Os eventos consultados não identificaram
o decoder efetivo do AV1; isso não prova decodificação na GPU nem ausência de cópias internas. O teste
não inclui projeto longo, carga adicional, reprodução contínua ou múltiplos vídeos. Antes dessa opção,
o Chrome headless reportou SwiftShader e decodificação por software: medições antigas de player nesse
navegador não demonstram aceleração do player, embora o render CEF/Vulkan tenha rota própria.

### EDT-111 — espera condicional de paint, experiência isolada

Em 01/12/2026 foi compilado um helper separado em `out/cef-probe/defer-settle-experiment`.
Com `FRANKFRAMES_CEF_DEFER_SETTLE=1`, somente no modo esparso com duas esperas, a inspeção
precede o paint e a espera é dispensada quando a assinatura visual não muda. O recurso exige
helper com `FF_CEF_DEFER_SETTLE_V1`, falha se ele não existir e permanece desligado por padrão.

O teste CEF/Vulkan de cursor e fundo animado passou com a experiência ligada (12 quadros,
quatro texturas na rodada principal e zero callbacks em software). Em uma rodada do A001
com 1.357 quadros, AV1 standard e um worker, ambos os arquivos resultantes informaram rota
`cef-vulkan` e tiveram SHA-256 idêntico; o padrão levou 150,61 s e o experimental 145,63 s.
São medições únicas, sujeitas à carga da máquina, e não demonstram ganho geral ou preservação
de todas as composições. Falta testar projetos diferentes, scripts e seletores que observem
mutações de estilo, repetição sob condições controladas e memória/transferências; não habilitar
por padrão com base nesse resultado. CPU e RAM continuam utilizadas na coordenação e no áudio.
