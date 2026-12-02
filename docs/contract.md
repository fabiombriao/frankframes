# Contrato FrankFrames

> Este documento é a **fonte de verdade**. O código é a implementação dele; `_lab/` e o dossiê de
> engenharia reversa não são consultados durante o desenvolvimento (ver `PROVENANCE.md`).

## 1. Princípio

Um vídeo é um arquivo HTML. O autor declara tempo com atributos `data-*`; o motor nunca "toca" o
vídeo — ele pergunta "como é o frame 90?", fotografa a tela e passa para o frame seguinte.

Consequências que o contrato assume:

- **Seek, não play.** O mesmo frame tem a mesma resposta em qualquer ordem e em qualquer worker.
- **Falhar alto.** Contrato inválido bloqueia o render. Nenhum caminho "renderiza com sucesso um
  vídeo errado".
- **Nada é estimado.** Duração desconhecida é `unresolved` com a lista exata do que falta.

## 2. Raiz

| Atributo | Regra |
|---|---|
| `data-composition-id` | obrigatório na raiz; identifica a composição |
| `data-root="true"` | desempata quando existe mais de um `data-composition-id`; senão vale o primeiro em ordem de documento |
| `data-width`, `data-height` | pixels inteiros > 0. Ausente = dimensão do viewport do render |
| `data-fps` | inteiro (`30`) ou racional exato (`30000/1001`). `29.97` é **inválido** — é ambíguo para o encoder |
| `data-duration` | segundos > 0. Tem precedência sobre qualquer derivação |
| `data-start` na raiz | ignorado; a raiz começa em 0 (aviso `W_ROOT_START_IGNORED`) |

**Tamanho do quadro (EDT-87).** `data-width` × `data-height` da raiz são a **única fonte** do viewport: o render
abre o navegador nesse tamanho (padrão 1920×1080 se faltar) e o preview do Studio também (§9d). O CSS da página não
define o quadro: o `init` gera o `#stage` com `width: 100vw; height: 100vh`, então mudar a raiz (pelo inspetor de
Composição, §9d) muda o quadro sem editar CSS. Composição com tamanho fixo em CSS diferente da raiz é do autor.

## 3. Tempo

`data-start` aceita exatamente quatro formas:

| Forma | Significado |
|---|---|
| ausente / vazio | `0` |
| `2.5` | absoluto, em segundos |
| `intro` | quando o clip `intro` **termina** |
| `intro + 1`, `intro-0.5` | fim do alvo, deslocado |

Referência sempre aponta para o **fim** do alvo, nunca para o início. Um identificador que não existe
é `E_REF_UNKNOWN`; uma forma que não é número nem identificador é `E_START_INVALID`. Não há fallback.

Ids podem ter hífen, então `clip-1` também lê como `clip − 1`. **O id exato vence**: quando o valor inteiro,
sem espaços, é o `data-clip-id` de um clip da composição, é referência a esse clip com deslocamento 0. Só
se não houver clip com esse id vale `id ± n` (`a-0.25` sem clip `a-0.25` é o fim de `a` menos 0,25 s). Com
os dois ids existindo (`clip` e `clip-1`), `clip-1` é o fim de `clip-1`. Com espaços (`clip - 1`) é sempre
`id ± n`, sem ambiguidade. A escolha é feita uma vez, na resolução; todo consumidor de `startExpr` vê a
referência já normalizada.

`data-duration` é segundos ≥ 0. `data-end` não existe no vocabulário: o fim é sempre derivado.

## 4. O que é um clip

Uma linha de timeline, nesta ordem de decisão:

1. **host de sub-composição** — tem `data-composition-src` ou `data-composition-id` (fora a raiz);
2. **elemento temporizado** — tem `data-start`, ou tem `data-track` e `data-duration`, ou é `<video>`, `<audio>`, `<img>`.

Wrapper sem tempo é atravessado: `div > section > clip` produz um clip, não três. Um container que só
tem `data-track` (sem duração) **não** é clip. A varredura para no primeiro clip: um `data-start` dentro de
um clip comum não cria outro clip e avisa (`W_NESTED_START_IGNORED`, §7b.2).

| Atributo | Regra |
|---|---|
| `data-clip-id` | identidade estável, alvo de `data-start`; padrão `<tag>#<n>` |
| `data-animation-elapsed` / `data-animation-duration` | Segundos finitos não negativos: tempo decorrido no início visível e duração original do motion. Decorrido positivo exige duração explícita; o intervalo visível deve caber nela, inclusive após probe. Valores inválidos geram `E_ANIMATION_ANCHOR_INVALID`. O motion usa a duração original e sua origem antecede o início visível pelo tempo decorrido. |
| `data-offset` | instante dentro da fonte, segundos ≥ 0. **Nome único** para esse conceito |
| `data-audio-eq` | Em áudio ou vídeo com `src`, JSON `[graves,médios,agudos]` em dB, três números finitos de −12 a 12. EQ ativo exige helper NVIDIA CUDA instalado ou configurado em `FRANKFRAMES_AUDIO_EQ_CUDA`. Valores inválidos impedem o render. |
| `data-playback-rate` | `[0.1, 10]`; fora da faixa é aviso + clamp |
| `data-preserve-pitch` | Áudio ou vídeo. `true` (padrão) conserva o tom ao mudar velocidade. `false` deixa a frequência acompanhar a taxa. |
| `data-freeze-frame` | Vídeo com duração explícita e interpolação desligada. `true` mantém o quadro da fonte em `data-offset` e silencia o clip. |
| `data-playback-reverse` | Áudio ou vídeo com duração explícita. `true` reproduz a janela do fim para o começo. `data-offset` continua sendo o menor tempo da janela na fonte. |
| `data-speed-curve` | Áudio ou vídeo com `src` e duração explícita. JSON `{"points":[{"time":0,"rate":0.5},{"time":2,"rate":1.5}],"elapsed":0}`. Aceita de 2 a 32 pontos em segundos locais crescentes, com taxas de `0.1` a `10`. `elapsed` desloca a janela visível sobre a curva original. A curva define a velocidade da mídia enquanto estiver ativa. Congelamento e interpolação óptica exigem clips próprios. |
| `data-frame-interpolation` | Em `<video>` com velocidade de `0.25` até menos de `1`, aceita `fast`, `medium` e `slow`. Ausente desliga a interpolação. |
| `data-video-denoise` | Intensidade de `0` a `10` em `<video src>`. Zero ou ausência desliga. |
| `data-video-stabilize` | Intensidade de `0` a `100` em `<video src>`. Zero ou ausência desliga. |
| `data-video-matte` | Intensidade de remoção do fundo de pessoas de `0` a `100` em `<video src>`. Zero ou ausência desliga. |
| `data-video-grade` | Objeto JSON de correção de cor de `<video src>`. A LUT usa um arquivo `.cube` dentro da pasta do projeto. |
| `data-video-overlay` | Objeto JSON de sobreposição de `<video src>`. Configura posição, tamanho, opacidade, máscara, desfoque e mesclagem. |
| `data-volume` | ganho linear; `1` = 0 dB, `0` = silêncio. Negativo é erro; acima de `4` avisa (+12 dB) |
| `data-audio-role` | `voice`, `music` ou `sfx`. Música (`music`) abaixa 9 dB sob qualquer `voice`, com 80 ms de ataque e 250 ms de release |
| `data-fade-in` / `data-fade-out` | segundos ≥ 0; entram no mixer. Fade maior que a duração é ajustado com aviso |

| `data-enter` / `data-exit` / `data-emphasis` / `data-camera` / `data-transition` | movimento declarativo do clip ou de um descendente; ver §7b |
| `data-keyframes` | JSON com pontos de volume (só no clip) e de propriedades visuais (clip ou descendente); ver §7b.7 |
| `data-track` | inteiro. Num clip **visual**, define a camada: o compilador acrescenta `z-index:<n>` ao `style` do clip, salvo se o autor já declarou `z-index` nele. Faixa maior fica por cima. Só tem efeito em elemento posicionado (ou item de flex/grid). Não mexe em tempo. Em `<audio>` é só organização. Clip sem `data-track` segue a ordem do documento |
| `class="clip"` | convenção de autoria. **Nunca** governa visibilidade — o runtime usa o atributo `data-start` |

O inspetor do Studio permite editar ou remover os fades em segundos, preservando valores não alterados.

Em **Curva de velocidade**, escolha um preset ou edite os pontos. A curva interpola a velocidade linearmente
entre os pontos e mantém a velocidade da borda fora deles. A integral define o avanço da mídia. O tempo
do clip na timeline fica fixo, e o painel mostra quanto da fonte a nova curva consome. Dividir e aparar
conservam a fase da imagem e a janela original do áudio. Os modos de tom usam janelas de áudio que se
sobrepõem. O vídeo na exportação CEF/Vulkan usa as amostras determinadas pela curva.

Em **Correção de cor**, selecione um preset ou ajuste exposição (`exposure`, −3 a 3 EV), contraste,
saturação, temperatura e matiz (`contrast`, `saturation`, `temperature`, `tint`, −1 a 1). Use `hsl` para
ajustar famílias de cor (`red`, `yellow`, `green`, `cyan`, `blue`, `magenta`) com `hue` em graus de −180 a 180 e
`saturation` e `lightness` de −1 a 1. Em `wheels`, use vetores RGB de −1 a 1 para `shadows`, `midtones` e
`highlights`. Em `curves`, `rgb`, `red`, `green` e `blue` recebem de 2 a 16 pares `[entrada, saída]` de 0 a 1,
em ordem crescente de entrada e com extremos em 0 e 1.

`lut` recebe `src` relativo à raiz do projeto e `strength` de 0 a 1. São aceitas LUTs `.cube` 1D, 3D e 1D
seguida de 3D. `strength: 0` dentro de `lut` preserva os ajustes anteriores à LUT. O `strength` geral
mistura a correção inteira com a fonte. O shader trabalha em sRGB na prévia NVIDIA e no render CEF/Vulkan.
Ao remover uma LUT no diálogo, a intensidade da próxima LUT volta a 100%; trocar o arquivo sem removê-lo mantém a intensidade escolhida.
Em uma máquina onde a sondagem confirma ausência de GPU, a rota de software aproxima a mesma função
com uma LUT de 33³ pontos.

Em **Sobreposição**, use um vídeo em uma faixa acima do vídeo de fundo. `rect` recebe `[x,y,largura,altura]`
em fração da composição, e `opacity` vai de 0 a 1. Com `mask`, o `rect` interno usa fração da área do B-roll.
`shape` aceita `rectangle` e `ellipse`, `feather` vai de 0 a 1 e `invert` troca a área visível pela área
complementar. `blur` desfoca a imagem do B-roll antes da máscara, em pixels da composição. Para desfocar
um trecho do próprio vídeo, sobreponha uma cópia com o mesmo tempo de fonte e aplique a máscara na cópia.

`blend` aceita `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `difference`, `exclusion`,
`hard-light` e `soft-light`. O CEF/Vulkan compõe os vídeos pela ordem das faixas e aplica a camada HTML em
seguida. Use as sobreposições diretamente na composição com um vídeo de fundo cobrindo os trechos. Os
modelos salvos são reutilizáveis nos clips do projeto e ficam em `.frankframes-overlay-presets.json`.

## 5. Sub-composições

- Inline: `<template>` dentro do host **ou** filhos diretos do host. Um host de sub-composição é uma
  fronteira de escopo: o conteúdo interno é outra composição, com tempo local, e **não** vaza para a raiz.
- Externa: `data-composition-src="card.html"`.
- O compilador remove `data-composition-src` depois de inlinar o arquivo e preserva internamente a fronteira do host, mesmo sem `data-composition-id`. Só o conteúdo da raiz interna entra no host: a classe e o `style` da raiz interna
  não são copiados, e o `<style>`/`<script>` do `<head>` do arquivo valem para a página inteira.
- Exceção para legendas geradas com CSS assinado: ao achatar, a família de `#stage` é aplicada ao host, salvo fonte explícita no estilo do host; a regra de fonte é removida da cópia compilada para não afetar a raiz externa. O arquivo original e sua assinatura não mudam.
- Profundidade máxima 20; ids de clip são **únicos em toda a árvore** (referências atravessam escopos).
- Duração do host: `data-duration` do host; senão `data-duration` da raiz interna; senão indefinida.

## 6. Mídia

O contrato puro não abre arquivos. Duração de `<video>`/`<audio>` vem de:

1. `data-duration` no elemento; ou
2. `mediaDurations` medido por probe (`loadComposition(html, { mediaDurations })`).

Sem nenhum dos dois, o clip fica **pendente** e a composição é `unresolved` (`pending-clips`).
O render nunca começa com duração pendente.

O Chrome nunca decodifica `<video>`: o render troca cada um por uma `<img>` com os frames extraídos pelo
FFmpeg (§9). A `<img>` substituta:

- **herda os valores computados das propriedades visuais do vídeo** no primeiro seek: `object-fit`,
  `object-position`, `filter`, `backdrop-filter`, `opacity`, `mix-blend-mode`, `isolation`, `clip-path`,
  `mask-*` (`mask-image`, `mask-size`, `mask-position`, `mask-repeat`, `mask-origin`, `mask-clip`,
  `mask-mode`, `mask-composite`), `border-radius`, `border`, `padding` (com `box-sizing:border-box` na
  caixa medida), `box-shadow`, `outline`, `background-*`, `overflow`, `image-rendering`, `z-index`
  (quando posicionado ou item flex/grid) e `transform`/`transform-origin`/`translate`/`rotate`/`scale`
  (com medição da caixa sem transform antes de aplicá-los à `<img>`). Por copiar os valores computados,
  regras por classe, inline e por tipo (`video { … }`, `video.fill { … }`) chegam ao render sem expor a
  `<img>` a regras soltas de `img { … }` (EDT-100);
- leva o `data-ff-start`/`data-ff-end` (janela de visibilidade), o `data-ff-comp-start` e o
  `data-ff-motion` do vídeo: `data-enter`, `data-exit`, `data-emphasis`, `data-camera` e `data-keyframes`
  em `<video>` animam a `<img>` (§7b.12);
- é `position:fixed` na caixa medida do vídeo. **Limites:** (1) motion num **ancestral** do `<video>` não
  move a `<img>`; ponha o motion no próprio `<video>` ou num elemento que não seja ancestral dele; (2) a
  cópia dos estilos computados ocorre uma vez, na substituição (primeiro seek), exceto `opacity`, atualizada
  em cada seek; outras animações CSS `@keyframes` ou mudanças dinâmicas de classe/estilo no `<video>` não acompanham a `<img>` (use os
  atributos de motion no próprio `<video>`).

**Rotação do contêiner (EDT-86).** Vídeo de celular em retrato costuma ser gravado em paisagem (ex.: 1920x1080)
com uma Display Matrix de rotação (`-90`), e aparece em 1080x1920. A regra é uma só para todos os caminhos:

- o probe (`probeVideo`) reporta as dimensões gravadas (`width`/`height`), a `rotation` (convenção do ffprobe:
  anti-horário positivo, em [-180, 180); o retrato do celular dá `-90`), `mirrored` (espelhamento) e as
  dimensões de exibição `displayWidth`/`displayHeight` (as gravadas, trocadas quando a rotação é ±90). O
  manifesto de mídia leva essa `orientation` em cada clip;
- as dimensões de exibição são as que valem onde dimensão importa; `object-fit`/`object-position` da `<img>`
  agem sobre o tamanho já girado;
- na prévia convencional, a extração confere as dimensões de exibição. Com NVIDIA detectada, a fonte comum é
  decodificada e orientada em Vulkan, inclusive espelhamento; um proxy compatível usa CUDA independentemente
  da rota em que foi criado, ou Vulkan se o próprio proxy for espelhado. Falha GPU não autoriza extração em CPU;
  CPU exige ausência comprovada de GPU física. Os quadros reduzidos são transferidos ao host para gerar JPEGs,
  portanto essa prévia ainda usa RAM e CPU. A prévia interpolada compatível usa outra rota de reprodução;
- só rotação de 0, 90, 180 ou 270 graus, com ou sem espelhamento, é aceita. Outro ângulo ou matriz com
  cisalhamento falha alto com **`E_MEDIA_ROTATION`** (estágio `probe`; `extract` se o FFmpeg não aplicar a
  rotação), com `hint`: o FFmpeg giraria com cantos pretos e o navegador ignoraria o ângulo, e preview e render
  divergiriam. Vale mesmo com `data-duration` no `<video>`;
- fora do escopo: proporção de pixel anamórfica (SAR) e a tag legada `rotate` do stream.

## 7. Duração da composição

1. `data-duration` da raiz > 0 → `authored`.
2. senão, se algum clip não tem início resolvível → `unresolved` (`invalid-start`).
3. senão, se algum clip não tem duração → `unresolved` (`pending-clips`) com a lista.
4. senão → `derived` = maior `start + duration`, com piso de `1/60` s.

Um projeto criado vazio pelo Studio declara `data-ff-empty-preview="true"` na raiz. Se essa raiz
está sem clips e sem duração autoral, a duração derivada é um quadro no FPS da composição. A inserção
de clips volta a usar o maior fim conforme a regra acima. Uma duração explícita continua com precedência.

**`data-duration` da raiz manda e corta (EDT-84).** Em `authored` o fim da composição é o valor escrito, mesmo que
um clip termine depois: o preview, o playhead e o render param ali. Para o corte nunca ser silencioso, todo clip de
topo cujo fim (`start + duration`) passa do fim autoral gera o aviso **`W_CLIP_PAST_END`** (`warning`, não bloqueia o
render: cortar na duração declarada é legítimo, por exemplo uma vinheta de 4 s sobre uma mídia longa), com o id do
clip (`clipId`) e os dois instantes na mensagem (fim do clip × fim da composição) e um `hint` que aponta a saída:
aumentar `data-duration` ou removê-lo para derivar do conteúdo. A tolerância é de 1 µs. Clips dentro de
sub-composição não entram (o fim deles é local ao host); a raiz sem `data-duration` (`derived`) nunca dispara o
aviso, porque a duração já acompanha o maior fim.

## 7b. Motion

### 7b.1 Princípio

Movimento é declarado em atributos `data-` com tempo **relativo ao clip**. O compilador (producer)
converte para animações WAAPI com tempo do escopo (o mesmo de `data-ff-comp-start`). O runtime só
reproduz. CSS `@keyframes` continua permitido; os atributos de motion são a forma recomendada.
`lint`, Studio e render passam pelo mesmo módulo puro do contrato e veem os mesmos erros.

### 7b.2 Alvos

- **Clip**: o próprio elemento temporizado (§4).
- **Descendente**: qualquer elemento dentro de um clip; o tempo dele é relativo ao clip dono. Num clip
  comum o parser não enxerga clips internos (um `data-start` aninhado não cria clip), então todo
  descendente pertence ao clip de fora. Como isso é fácil de errar (o autor espera um clip e o motion
  do elemento passa a contar do início do clip dono), cada descendente de clip comum que declara
  `data-start` gera um aviso `W_NESTED_START_IGNORED` (por elemento, `clipId` = o clip dono, nunca
  bloqueia o render). Não avisa dentro de host de sub-composição, onde o temporizado é clip do escopo;
  hosts aninhados num clip comum avisam pelo próprio `data-start` e não são atravessados. O critério é o
  atributo `data-start`: descendente só com `data-enter` e mídia sem `data-start` não avisam. Num host de sub-composição (§5), elementos temporizados e hosts
  internos são clips do próprio escopo e levam o próprio motion.
- Erros `E_MOTION_TARGET`:
  - motion na raiz, fora de qualquer clip, ou em `<audio>`;
  - `data-camera` fora de `<img>` e `<video>`;
  - `data-transition` fora de um clip, ou em descendente (vale só no clip que entra).

`<video>` aceita todo o motion: ele vai para a `<img>` que substitui o vídeo no render (§6, §7b.12).

### 7b.3 Atributos

| Atributo | Onde | Valor |
|---|---|---|
| `data-enter` | clip ou descendente | `<preset> [chave=valor ...]` |
| `data-exit` | clip ou descendente | `<preset> [chave=valor ...]` |
| `data-emphasis` | clip ou descendente | `<preset> [chave=valor ...]` |
| `data-camera` | `<img>` ou `<video>` (clip ou descendente) | `<preset> [chave=valor ...]`: §7b.9 |
| `data-transition` | clip que **entra** (B) | `<preset> [chave=valor ...]`, com `data-start="<id de A> - <d>"`: §7b.10 |
| `data-split` | elemento com texto | `word` ou `letter`, mais `stagger=<s>` e `order=forward\|reverse\|center`: §7b.8 |
| `data-unit` | descendente de um `data-split` | vazio ou âncora em segundos; marca a unidade à mão: §7b.8 |

Atributo reservado aceita só a gramática de §7b.4: qualquer valor dá `E_MOTION_PRESET_UNKNOWN`.

Os presets de `data-enter`, `data-exit` e `data-emphasis` estão em [`docs/motion.md`](motion.md).

`data-keyframes` (clip ou descendente) tem formato próprio, em JSON: §7b.7.

### 7b.4 Gramática

```
valor      = preset { ws+ param } ;            (* espaços nas pontas são ignorados *)
preset     = minúscula { minúscula | dígito | "-" } ;
param      = chave "=" texto ;                 (* texto: sem espaço nem "=" *)
chave      = minúscula { minúscula } ;
segundos   = dígito+ [ "." dígito+ ] ;
âncora     = segundos | "-" segundos | segundos "%" | "end" | "end-" segundos ;
curva      = "linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out"
           | "suave" | "freio" | "arranque" | "vaivem" | "mola" | "mola-firme"
           | "cubic-bezier(" num "," num "," num "," num ")"      (* sem espaços *)
           | "spring(" num "," num ")" ;                           (* ζ, ω; sem espaços *)
num        = [ "-" ] dígito+ [ "." dígito+ ] ;
distância  = num [ "px" | "%" ] ;              (* sem unidade = px *)
```

Chaves comuns a todo preset; cada preset acrescenta as dele:

| Chave | Tipo | Regra |
|---|---|---|
| `dur` | segundos > 0 | duração do movimento (por ciclo, na ênfase) |
| `at` | âncora | §7b.5 |
| `curve` | curva | substitui a curva padrão do preset em todos os trechos |

Chaves de uso geral nos presets que as declaram: `distance` (distância), `amount` (número; unidade
depende do preset), `dir` (`left|right|up|down`), `repeat` (inteiro 1..20), `fx`/`fy` (número em [0,1]).

Presets disponíveis: 26, sendo 12 de `data-enter`, 8 de `data-exit` e 6 de `data-emphasis`. A lista (nome, label,
movimento, `dur` e curva padrão, chaves e miniatura de cada um) é a de [`docs/motion.md`](motion.md), que é a fonte
de verdade; esta seção fixa só as regras comuns:

- Entrada vai do deslocamento até o neutro; saída vai do neutro até o deslocamento; ênfase sai do neutro e volta a
  ele (neutros em §7b.6). `dur` é por ciclo na ênfase; a duração total é `dur × repeat`.
- Nomes ASCII em `kebab-case`; o `label` em português com acento serve só à UI.
- `curve=` do autor substitui todas as curvas do preset, inclusive as de dois trechos (`saltar`, `quicar`).
- Faixas das chaves de uso geral (valor fora da faixa é `E_MOTION_PARAM`, e o hint traz a faixa):

| Chave | Tipo | Faixa | Padrão |
|---|---|---|---|
| `distance` | distância (`px` ou `%`, com sinal) | \|n\| ≤ 2000 px ou ≤ 200 % | por preset (16, 32 ou 48 px) |
| `amount` de escala (`crescer`, `assentar`, `recuar`, `saltar`, `respirar`) | número | [0.05,5] | por preset |
| `amount` de escala em `pulsar` (já existente) | número | [0.5,3] | 1.08 |
| `amount` em graus (`girar`, `balancar`) | número | [0,180] | por preset |
| `amount` em px (`focar`, `desfocar`: blur; `tremer`: deslocamento) | número | blur [0,100]; `tremer` [0,200] | 12, 12 e 6 |
| `amount` de opacidade (`piscar`) | número | [0,1] | 0.2 |
| `dir` (`abrir`, `fechar`) | `left`, `right`, `up` ou `down` | — | `abrir` right, `fechar` left |
| `repeat` (ênfase) | inteiro | [1,20] | 1 |

- Uma chave que o preset não declara é `E_MOTION_PARAM` (`surgir distance=10`, `focar dir=left`).
- Mola em preset: `saltar` usa `mola` na escala e `suave` na opacidade; com `dur=0.3` a mola não assenta
  e dá `E_CURVE_INVALID` (mínimo de 0.59 s por trecho; o padrão de 0.7 s assenta). Em `quicar` cada meio ciclo é
  um trecho, então `curve=mola` pede `dur` ≥ 1.18 s.

Diagnósticos de gramática (todos `error`, com `clipId` e `hint`):

| Código | Quando | Hint |
|---|---|---|
| `E_MOTION_SYNTAX` | valor vazio, token sem `=`, chave repetida ou caractere inválido | `use data-enter="subir dur=0.6 at=0.2"` (com um preset existente) |
| `E_MOTION_PRESET_UNKNOWN` | preset inexistente para aquele atributo | lista os presets válidos do atributo |
| `E_MOTION_PARAM` | chave que o preset não tem, ou valor fora do tipo ou da faixa (`dur=-1`, `at=-1` fora de `data-enter`) | lista as chaves aceitas, ou mostra a faixa |
| `E_CURVE_INVALID` | `curve` desconhecida; `cubic-bezier` com x1 ou x2 fora de [0,1] ou y fora de [-5,5]; `spring` com ζ fora de [0.05,1] ou ω fora de [1,100]; mola que não assenta no trecho (§7b.11) | `use cubic-bezier(0.3,0,0.2,1) ou um nome: linear, ease, suave, freio, arranque, vaivem, mola, mola-firme`; na mola que não assenta, `mola precisa de dur ≥ <mín> s` |

### 7b.5 Tempo

`D` é a duração do clip (`end − start`, no escopo do clip). A âncora `T` resolve assim:

- `n` → n;
- `-n` → −n (só em `data-enter`);
- `p%` → p/100·D;
- `end` → D;
- `end-n` → D − n.

Intervalo de cada atributo:

| Atributo | `at` padrão | Intervalo do movimento |
|---|---|---|
| enter | `0` | [T, T+dur] |
| exit | `end` | [T−dur, T]: a âncora marca o **fim** |
| emphasis | fim da entrada (`0` se não houver entrada) | [T, T+dur·repeat] |
| camera | `0` | [T, T+dur]; `dur` padrão = D − T |

Regras de faixa (`E_MOTION_OUT_OF_RANGE`; o hint mostra o intervalo calculado e D):

- todo intervalo precisa terminar em ≤ D;
- nenhum intervalo pode começar antes de 0; a exceção é a entrada, que pode começar antes (o trecho
  anterior a 0 não aparece, porque o clip ainda está invisível).

D conhecida:

- Âncoras `%`, `end`, `end-n` e câmera sem `dur` exigem D. Sem D, a faixa de um movimento só é checada
  quando D existe.
- Se a duração da composição ainda é `unresolved`, a validação espera: o diagnóstico de duração já bloqueia o
  render e nada de motion é resolvido para o que depende de D.
- Se a composição resolveu mas o clip não tem fim, o que depende de D é `E_MOTION_OUT_OF_RANGE` com hint
  `defina data-duration no clip`.

### 7b.6 Propriedades, valores neutros e posse

| Propriedade | CSS animado | Neutro | Faixa |
|---|---|---|---|
| `opacity` | `opacity` | 1 | [0,1] |
| `x`, `y` | `--ff-x`, `--ff-y` → `translate` | 0 | px ou % da própria caixa |
| `scaleX`, `scaleY` | `--ff-sx`, `--ff-sy` → `scale` | 1 | [0,20] |
| `rotate` | `--ff-rot` → `rotate` | 0 | graus, [-3600,3600] |
| `blur` | `--ff-blur` → `filter: blur()` | 0 | px, [0,200] |
| `clip` | `clip-path` | `inset(0% 0% 0% 0%)` | `inset(t% r% b% l%)` ou `circle(r% at x% y%)` |
| `zoom` | `--ff-zoom` → `object-view-box` | 1 | [1,4], só `<img>` e `<video>`; zoom ≥ 1 (câmera, §7b.9) |
| `focusX`, `focusY` | `--ff-fx`, `--ff-fy` → `object-view-box` | 0.5 | [0,1], fração da imagem; só `<img>` e `<video>` |

- `scale` é atalho para `scaleX` e `scaleY` iguais.
- O alvo com motion passa a ser **dono** das propriedades CSS que o movimento usa (`opacity`, `translate`,
  `scale`, `rotate`, `filter`, `clip-path`, `object-view-box`).
- O `transform` do autor continua valendo e compõe depois: `translate`, `rotate`, `scale` e então
  `transform`. `transform-origin` vale para escala e rotação.
- Conflitos (`E_MOTION_CONFLICT`):
  - declarar no `style` inline uma propriedade possuída que o movimento usa (estático). Exceção:
    `opacity` inline é permitida: a animação sobrepõe o valor estático sem ambiguidade;
  - uma animação CSS do autor que anima, no mesmo elemento, uma propriedade possuída: detectado no runtime, e
    o render falha com `E_MOTION_RUNTIME`.
- Num mesmo alvo, dois movimentos da mesma propriedade não podem se sobrepor no tempo
  (`E_MOTION_OVERLAP`); encostar nas pontas é permitido.
- Entre movimentos, o valor fica parado; antes do primeiro, vale o valor inicial dele; depois do último, o
  valor final.
- Se um movimento começa num valor diferente do que estava parado, o salto é aplicado e o contrato avisa
  com `W_MOTION_JUMP`.

### Automação de volume separada

O atributo `data-volume-elapsed` é o tempo decorrido da automação de volume no início visível do clip, em segundos finitos não negativos (padrão zero), independente de `data-animation-elapsed` e do offset da mídia. O mixer avalia os pontos no tempo original: instante local mais elapsed; pontos fora da janela permanecem relevantes para interpolação. Valor inválido causa `E_NUMBER_INVALID`.

No próprio clip, `data-volume-keyframes` aceita um array JSON de pontos `{time, volume}` com os mesmos limites numéricos e de quantidade de `data-keyframes`. Sua ordem e pontos duplicados são preservados em `clip.keyframes` para o mixer. Não aceita propriedades visuais ou curva. Usá-lo junto com pontos de volume em `data-keyframes` é erro `E_KEYFRAME_INVALID`; pontos visuais podem coexistir. O formato legado misto continua válido. No Studio, a trilha de volume separada converte tempo local usando `data-volume-elapsed`; a visual respeita `data-animation-elapsed`. Ao mover ou remover um ponto, a propriedade selecionada determina a trilha. A API aceita `track: "visual" | "volume"`; sem ela, pontos coincidentes são recusados. Edição de volume fora de ordem ou com tempos duplicados é recusada sem alterar o arquivo. Ao aparar pela esquerda, a automação legada é separada, seus pontos originais são preservados e `data-volume-elapsed` acompanha o deslocamento; estender antes da âncora original é recusado.

A função pura `migrateVolumeKeyframes(source, clipId, direction)` do produtor separa (`separate`) ou reúne (`merge`) as trilhas preservando seus valores e comportamento, inclusive ordem e duplicatas de volume; a representação textual pode mudar. O editor usa essa conversão para o formato separado e recusa edição quando a automação está fora de ordem ou tem tempos duplicados, pois sua edição canônica não preservaria esses pontos.

### 7b.7 Keyframes visuais (`data-keyframes`)

`data-keyframes` é um array JSON de pontos, no clip ou em qualquer descendente. O mesmo atributo carrega o
volume do clip (EDT-40) e as propriedades visuais (§7b.6):

```
ponto = { "time": s, "volume"?, "opacity"?, "x"?, "y"?, "scale"? | "scaleX"? | "scaleY"?,
          "rotate"?, "blur"?, "clip"?, "zoom"?, "focusX"?, "focusY"?, "curve"? }
```

```html
<div data-start="0" data-duration="3"
     data-keyframes='[{"time":0,"opacity":0,"x":0,"curve":"mola"},
                      {"time":1,"opacity":1,"x":400}]'>…</div>
```

- `time` é em segundos ≥ 0, relativo ao início do clip dono (o mesmo dos pontos de volume). A ordem dos
  pontos no JSON não importa: as trilhas usam a ordem de `time`.
- Valores aceitos (faixas de §7b.6):

  | Chave | Valor |
  |---|---|
  | `opacity` | número em [0,1] |
  | `x`, `y` | número (px) ou texto `"<n>px"` / `"<n>%"` (% da própria caixa) |
  | `scale`, `scaleX`, `scaleY` | número em [0,20]; `scale` é atalho de `scaleX` e `scaleY` iguais |
  | `rotate` | número em graus, [-3600,3600] |
  | `blur` | número em px, [0,200] |
  | `clip` | `inset(t r b l)` (1 a 4 valores, todos em `%`, [0,100]) ou `circle(r% at x% y%)` (r em [0,150], x e y em [0,100]) |
  | `zoom` | só em `<img>` e `<video>`; número em [1,4] (fator; 1 = imagem inteira) |
  | `focusX`, `focusY` | só em `<img>` e `<video>`; número em [0,1] (fração da imagem sob o centro do quadro) |
  | `volume` | só no clip; número ≥ 0, como em §4 |
  | `curve` | curva de §7b.4 |

- Cada propriedade forma uma **trilha** com os pontos que a têm. O intervalo da trilha é [primeiro `time`,
  último `time`]. Um ponto único é uma trilha constante: o valor vale o clip inteiro.
- `curve` vale para os trechos que **começam** no ponto, em todas as propriedades dele; o padrão é `linear`.
  Um trecho de uma trilha vai do ponto ao próximo ponto que **tem aquela propriedade**, com a curva do
  ponto de partida. A duração do trecho (`time` seguinte − `time`) decide a emissão da mola (§7b.11).
- A trilha entra nas mesmas regras de posse, sobreposição e salto de §7b.6 contra presets e outras trilhas
  da mesma propriedade no mesmo alvo (`E_MOTION_OVERLAP`, `W_MOTION_JUMP`). Exemplo:
  `opacity` de 0 a 1 em `[0,1]` mais `data-enter="surgir"` no mesmo alvo dá `E_MOTION_OVERLAP`.
- `volume` mantém o formato e o resultado de sempre: `RawClip.keyframes` traz só `{time, volume}` dos
  pontos que têm `volume`, sempre lineares. No mixer, os limites do clip são interpolados entre os pontos
  vizinhos, inclusive pontos fora do intervalo; antes do primeiro e depois do último vale o ganho mais próximo.
  Pontos internos preservam a expressão anterior. O FFmpeg aplica o ganho por bloco de áudio. Ponto só de
  volume não cria alvo de motion.
- `zoom`, `focusX` e `focusY` são a câmera (§7b.9) e só valem em `<img>` e `<video>`: em qualquer outro
  elemento dão `E_KEYFRAME_INVALID` com o hint `zoom e foco só valem em img ou video`; nunca um movimento
  que não aparece. Num `<video>` o movimento vai para a `<img>` que o substitui (§6).

Diagnósticos (todos com `clipId`; os erros têm `hint`):

| Código | Severidade | Quando | Hint |
|---|---|---|---|
| `E_NUMBER_INVALID` | error | JSON malformado, não é array, ou `time`/`volume` não finito ou negativo (como antes) | o de hoje |
| `E_KEYFRAME_INVALID` | error | chave desconhecida; valor fora do tipo ou da faixa; `scale` junto com `scaleX`/`scaleY` no mesmo ponto; dois pontos com o mesmo `time`; ponto sem nenhuma propriedade; `clip` misturando `inset` e `circle` na mesma trilha; `zoom`/`focusX`/`focusY` fora de `<img>`/`<video>` ou fora da faixa (`zoom` em [1,4], foco em [0,1]); `volume` em descendente | diz o ponto (índice), a chave e a faixa válida |
| `E_KEYFRAME_LIMIT` | error | mais de 256 pontos | `divida em elementos ou reduza para ≤ 256 pontos` |
| `W_KEYFRAME_OUT_OF_RANGE` | warning | `time` maior que a duração D do clip; o ponto é mantido | `o ponto em t=<n> s nunca aparece: o clip termina em <D> s` |
| `W_KEYFRAME_CURVE_IGNORED` | warning | `curve` num ponto só de volume (o volume é sempre linear) | `remova curve ou acrescente uma propriedade visual ao ponto` |

### 7b.8 Tipografia cinética (`data-split`)

`data-split` divide o texto de um elemento em **unidades** (palavras ou letras) e aplica `data-enter`,
`data-exit` e `data-emphasis` do mesmo elemento a **cada unidade**, com um atraso escalonado.

```
split   = modo { ws+ param } ;
modo    = "word" | "letter" ;
param   = "stagger=" segundos | "order=" ( "forward" | "reverse" | "center" ) ;
```

```html
<h1 data-start="0" data-duration="4" data-split="word stagger=0.08" data-enter="subir dur=0.5">
  Coração, ação e emoção
</h1>
```

- `stagger` (segundos ≥ 0, no máximo 10): padrão `0.06` em `word` e `0.03` em `letter`. `order` padrão
  `forward`.
- O elemento precisa ter `data-enter`, `data-exit` ou `data-emphasis`; sem nenhum dá `E_MOTION_TARGET` com
  hint `data-split precisa de data-enter, data-exit ou data-emphasis`. Os três valem por unidade, com a
  gramática, os presets e as faixas de §7b.4 a §7b.6.
- `data-keyframes` no mesmo elemento continua valendo para o **elemento inteiro** (não por unidade).
- `data-split` não combina com `data-camera` nem `data-transition` (`E_MOTION_TARGET`).

**Segmentação** (`Intl.Segmenter` com locale fixo `und`, nunca o do sistema). O texto alvo são os nós de
texto descendentes do elemento (ignora `script`, `style`, `textarea`, `title`, `svg`, `math`, `noscript` e
sub-composições); cada nó é segmentado sozinho. A soma dos pedaços reconstrói o texto byte a byte.

- `word`: cada palavra é uma unidade; espaço e quebra de linha ficam soltos, fora das unidades. Pontuação
  colada ao fim gruda na palavra anterior (`Olá,` é uma unidade); a do começo (`“Sim`, `¿Qué`) gruda na
  seguinte. Pontuação ou emoji isolado entre espaços vira unidade própria.
- `letter`: cada grafema é uma unidade (`é` decomposto, `👍🏽` e `👨‍👩‍👧` são uma só). Espaços ficam soltos e
  cada palavra vai num `<span>` com `white-space:nowrap`, para a linha nunca quebrar no meio dela.
- Elemento com motion próprio dentro do alvo (`data-enter`, `data-exit`, `data-emphasis`, `data-keyframes`,
  `data-split`) dá `E_MOTION_TARGET`: o split anima o texto, não dois níveis de movimento. Sem nenhuma
  unidade, `E_MOTION_TARGET` com hint `data-split sem texto: ponha texto no elemento ou marque as unidades
  com data-unit`.

**Tempo por unidade.** Com `n` unidades, a unidade `i` tem posto `r`: `forward` = i, `reverse` = n−1−i,
`center` = ⌊|i−(n−1)/2|⌋. Seja `R` o maior posto. Cada preset usa a âncora `T` de §7b.5 e ganha o
deslocamento:

| Atributo | Intervalo da unidade |
|---|---|
| enter | começa em `T + r·stagger` |
| exit | termina em `T − (R−r)·stagger` (a última a sair termina em `T`) |
| emphasis | começa em `T + r·stagger`; sem `at`, `T` = fim da última entrada |

Cada intervalo passa pelas regras de faixa de §7b.5; estourar dá `E_MOTION_OUT_OF_RANGE` dizendo qual unidade
(`unidade 3 de 8`) e com hint sugerindo reduzir `stagger` ou `dur`. Sobreposição de trilhas de **uma mesma
unidade** segue §7b.6 (`E_MOTION_OVERLAP`); unidades diferentes nunca conflitam entre si.

**Modo explícito** (`data-unit`). Se há descendentes com `data-unit`, só eles são unidades, na ordem do
documento, e o texto não é reescrito. Valor vazio segue o escalonamento; um número em segundos (aceita
negativo) fixa o **início da entrada** daquela unidade, no tempo do clip; `data-exit` e `data-emphasis`
seguem sempre o escalonamento pelo posto. Valor inválido dá `E_MOTION_PARAM`. `data-unit` fora de um `data-split`, ou
dentro de outro `data-unit`, é `E_MOTION_TARGET`. `style` inline de uma unidade com propriedade possuída
(§7b.6) dá `E_MOTION_CONFLICT` com o número da unidade.

**Compilação.** O producer reescreve o texto como `<span data-ff-unit="<i>" style="display:inline-block">`
(o `transform` não vale em elemento `inline`) e grava `data-ff-motion` (§7b.12) em cada unidade, usando o
serializer do HTML, que escapa o texto. Unidades explícitas só ganham `data-ff-unit` e
`display:inline-block` (a não ser que o autor já declare `display`). O `textContent` do elemento não muda;
a fonte, o tamanho e a cor continuam herdados.

**Legendas.** `buildCaptionComposition(segments, { motion: { enter, exit? } })` e a flag
`frankframes captions --motion "<preset de entrada>"` ligam o split nas legendas: o bloco de cada legenda
recebe `data-split="word"`, `data-enter` e `data-exit`. Com palavras temporizadas o segmento sai dividido em
legendas curtas (`docs/transcribe.md`), cada palavra leva `data-unit="<início da palavra − início da legenda>"`
e o `stagger` é 0, de modo que a entrada acompanha a fala. Depois das quebras, a legenda mais curta que a
duração mínima é juntada à seguinte do mesmo segmento (a última, à anterior) até nenhuma ficar abaixo, mesmo
que passe de `maxWords`. A mínima é o maior valor entre 0,4 s e o que as molas do motion pedem: para a entrada
mais a saída, a menor `dur` em que cada trecho com mola assenta (§7b.11; `saltar`: 0,59 s), do preset ou de
`curve=`; sem mola, 0,4 s. Um segmento inteiro mais curto que a mínima fica como uma legenda só, sem erro da
divisão. A `dur` do autor abaixo do que a mola pede não é corrigida: continua `E_CURVE_INVALID`. A mínima não
reserva sozinha o espaço da saída depois da entrada da última palavra. Sem palavras com tempo, a legenda é o segmento
inteiro, as palavras do texto entram em sequência e o `stagger` encolhe (até 0.06 s) para a última terminar
dentro dela. A duração do preset é limitada à duração da legenda (`D`) e as âncoras são limitadas a `D − dur`.
O gerador passa o resultado pelo contrato: o que ainda não couber (mola curta demais para a legenda, saída sem
espaço depois da última entrada) falha na geração com o diagnóstico, nunca vira legenda inválida.

**Legendas: layout (EDT-89).** A caixa `.caption` é centralizada por `left:0; right:0; margin-inline:auto;
width:fit-content` e cresce até `max-width: 84%` do quadro (`box-sizing: border-box`, padding incluído). Não usa
`left:50%` nem `transform`: uma caixa absoluta com `left:50%` encolhe até a largura que sobra a partir dali e
parava em 50% do quadro (540 px no 1080×1920), e o `transform` colidiria com o `data-enter` do próprio bloco. A
fonte padrão é `round(min(altura × 0,055, largura × 0,065))` (1920×1080 → 59 px, igual ao que sempre foi;
1080×1920 → 70 px em vez de 106); `fontSize` explícito manda. `maxCharsPerLine` continua `largura × 0,84 ÷
(fonte × 0,55)`, agora coerente com a caixa que de fato chega a 84%.

**Modelos visuais de legendas.** `buildCaptionComposition` aceita `style: "classic" | "box" | "karaoke" | "outline" | "glow"`; a CLI aceita `--caption-style` com os mesmos nomes. São CSS original incorporado e editável no HTML, sem assets proprietários. Os modelos reservam por padrão 18% da altura abaixo da legenda em quadros verticais e 12% nos demais; interfaces e textos longos variam, portanto ajuste `bottom`, fonte e CSS para a plataforma. `font`, `fontSize`, `bottom` e `highlight` continuam sobrepondo os padrões. Sem estilo explícito, o visual anterior é preservado. Tempos, texto e edição seguem os mesmos contratos; sem tempos por palavra, o destaque acompanha a frase sem inventar sincronização.

`changeCaptionFontSize(html, fontSize)` altera a fonte base da faixa em pixels inteiros entre 1 e a menor dimensão do quadro. Recalcula o tamanho inline de cada cue com as regras de ajuste existentes, sem reescrever texto ou tempos. Recusa CSS não reconhecido e tamanhos de cue que divergem do cálculo gerado. O Studio persiste a alteração com revisão da legenda e da composição, histórico e atualização do preview.

`changeCaptionStroke(html, color, width)` altera apenas o contorno no CSS assinado: cor #RRGGBB e espessura inteira de 0 a 100 px; revisões e histórico do Studio protegem a operação. CSS não reconhecido é recusado. O preview é recarregado após aplicar.

A sombra personalizada é uma única `text-shadow` com deslocamento fixo de 0 px horizontal e 2 px vertical, cor #RRGGBB, opacidade inteira de 0 a 100 e desfoque inteiro de 0 a 50 px. A aplicação explícita registra esses valores nos metadados e assina o CSS; o Studio identifica as demais sombras como “modelo original”, sem inferir parâmetros. Reaplicar um preset restaura sua sombra original. Edições exigem revisões atuais e integram undo/redo; CSS não reconhecido é recusado.

`changeCaptionPreset(html, preset)` troca o fundo, sombra, contorno e cor de destaque pelos valores de `CAPTION_STYLES`, atualizando `highlight` na meta. Os elementos de legenda, texto escapado, tempos e animações permanecem byte a byte; reaplicar o mesmo preset é idempotente. Fonte, tamanho e posição permanecem como estavam, inclusive opções explícitas. O gerador registra uma assinatura do CSS em `frankframes:caption-css`: arquivo anterior sem assinatura, CSS alterado, estilo adicional ou inline incompatível é recusado com `E_CAPTIONS_LEGACY` e orientação para gerar novamente. A assinatura detecta alterações acidentais, não é uma garantia de autenticidade. Preset desconhecido produz `E_ATTRIBUTE_INVALID`.

**Legendas: destaque da palavra (EDT-95, EDT-99).** No karaokê, cada palavra é
`<span class="w" [data-unit="…"] style="animation-delay:<início>s,<fim>s">`, com o início e o fim do destaque no
tempo da própria sub-composição, em milissegundos inteiros escritos com três casas (`14.100s,14.440s`). O span não
leva `animation-duration`. No CSS gerado, `.w` é branca e roda `animation-name: hl-on, hl-off`, com
`animation-duration: 0s` e `animation-fill-mode: forwards`: `hl-on` pinta a cor de destaque no 1º atraso e `hl-off`
volta ao branco no 2º (a última da lista vence). Antes do início a palavra é branca; do fim em diante, também. Cada
palavra fica acesa até o início da seguinte (a última, até o fim da legenda), e o fim de uma é gravado com o
**mesmo texto** do início da seguinte: o navegador faz a mesma comparação para as duas, então no instante da troca
acende só a que começa, nunca duas nem nenhuma. Com duração no lugar do fim, o arredondamento no Chrome deixava a
palavra que termina acesa junto da nova em parte das trocas. `forwards` é obrigatório: sem ele a animação terminada
sai de `document.getAnimations()`, o relógio virtual deixa de movê-la e um seek para trás não reacende a palavra.
Arquivo já gerado guarda o próprio CSS: para receber esta correção, precisa ser gerado de novo com `captions`.

**Legendas: opções gravadas e edição do texto (EDT-97).** A composição gerada leva no `<head>` a
`<meta name="frankframes:captions" content='{JSON}'>`, com o JSON escapado como atributo. O JSON tem `v: 1` e as
opções de layout **já resolvidas**: `width`, `height`, `fontSize` (a fonte base), `maxChars`, `maxLines`, `bottom`,
`highlight`, `maxWords` e, quando há motion, `motion: {enter, exit?}` como o autor pediu. É o que permite desenhar
de novo uma legenda igual ao `captions`: gerador e edição usam a mesma função (`renderCue`).

- `readCaptionFile(html)` devolve `{options, cues: [{id, start, end, text, words}]}`, com tempos em segundos da
  própria sub-composição. `words` é `null` na legenda por frase; no karaokê, cada `.w` vira `{start, end, word}`
  (`start` e `end` = o 1º e o 2º `animation-delay`). Na legenda por frase `text` é o texto das linhas, juntadas por
  um espaço.
- `editCaptionText(html, id, text)` troca **só o elemento daquela legenda**, pela posição no arquivo: o resto
  continua byte a byte. `data-clip-id`, `data-start` e `data-duration` não mudam; a quebra de linha e o
  `font-size` são recalculados. O elemento é redesenhado por inteiro: atributo que alguém tenha acrescentado à
  mão nele não sobrevive.
  - **Mesmo número de palavras** (separadas por espaço): cada uma mantém o início, o fim e, com motion, o
    instante de onde sai o `data-unit` (o gravado: refazê-lo dos tempos arredondados erraria por 1 ms).
    Reaplicar o mesmo texto não muda o arquivo.
  - **Número diferente** (EDT-98): só o trecho trocado muda de tempo. As palavras iguais no começo e, no que
    sobra, as iguais no fim (comparadas pelo texto exato) mantêm o início, o fim e a âncora do `data-unit`. As palavras novas do trecho repartem o intervalo das antigas que elas substituem, do
    início da primeira ao fim da última, pelo número de caracteres de cada uma, em milissegundos inteiros
    encadeados (uma acaba onde a outra começa), cada uma com pelo menos 1 ms. O início da 1ª palavra da legenda,
    o fim da última e o encadeamento não mudam. Com duas mudanças separadas na mesma edição, tudo entre elas é
    repartido.
    - **Só inserção** (nenhuma palavra antiga trocada) ou **só remoção** (nenhuma nova no lugar): a palavra
      anterior ao ponto entra no trecho; sem anterior, a seguinte. A inserida divide o intervalo dela pelo tamanho
      das duas, e o intervalo das removidas passa para ela.
    - Trecho com menos milissegundos que palavras novas é `E_ATTRIBUTE_INVALID`.
  - **Por frase:** só o texto muda.
  - Texto vazio ou só com espaços é `E_ATTRIBUTE_INVALID`. O texto é sempre texto: `<`, `&` e aspas são escapados.
  - Com motion, `data-split`, `data-enter`, `data-exit` e os `data-unit` passam pelo mesmo ajuste da geração
    (a âncora gravada vale para o instante que não mudou; a palavra que passa a começar em outro instante parte do
    novo início); o que não couber é `E_ATTRIBUTE_INVALID`.
- Arquivo sem a meta (gerado por versão anterior), com a meta ilegível ou com legenda fora do formato gerado é
  `E_CAPTIONS_LEGACY` (`hint`: gere de novo com `frankframes captions`). Fora do formato inclui a palavra no
  formato antigo (um `animation-delay` mais `animation-duration`; os dois formatos não são lidos) e a de fim antes
  do início. `id` que não existe é `E_CAPTIONS_CUE_NOT_FOUND`.

**Limitações.** Em escritas cursivas (árabe) o modo `letter` perde a ligação entre letras, porque cada
grafema vira uma caixa; use `word`. Ligaduras entre unidades vizinhas e o kerning entre elas se perdem. O
resultado do `letter` depende da tabela Unicode do ICU: o teste de segmentação imprime a versão do Node e do
ICU quando falha.

### 7b.9 Câmera (`data-camera`)

`data-camera="<preset> [dur=] [at=] [curve=] [amount=] [fx=] [fy=]"` move o **enquadramento** de uma
imagem ou de um vídeo: zoom e deslocamento do foco, sem mexer na caixa do elemento. Só vale em `<img>` e
`<video>` (clip ou descendente); em outro elemento é `E_MOTION_TARGET`. A gramática e os erros de
parâmetro são os de §7b.4; o tempo é o da linha `camera` de §7b.5 (`at` padrão `0`).

**Ligação.** As propriedades animadas são `zoom` (`--ff-zoom`, ≥ 1) e o foco `focusX`/`focusY`
(`--ff-fx`/`--ff-fy`, em [0,1]). O alvo recebe, com `m = (100% − 100% / var(--ff-zoom))`:

```
object-view-box: inset(calc(var(--ff-fy) * m) calc((1 − var(--ff-fx)) * m)
                       calc((1 − var(--ff-fy)) * m) calc(var(--ff-fx) * m))
```

O recorte visível tem `1/zoom` da imagem em cada eixo; o foco diz **onde** a janela fica dentro da folga
`m`: `focusX = 0` encosta na borda esquerda, `1` na direita, `0.5` centra. **zoom ≥ 1**: nunca se vê
além da imagem, então não há borda vazia. O `object-fit` do elemento continua valendo sobre o recorte.

**Tempo.** Sem `dur=`, a câmera ocupa **do `at` até o fim do clip** (`D − at`, §7b.5): é movimento de
fundo, e o fim dele é o fim da imagem. `at` no fim do clip ou depois dele não deixa duração: dá
`E_MOTION_OUT_OF_RANGE` com o hint `sem dur, a câmera ocupa do at até o fim do clip`. Com `dur=`, vale o
que o autor escreveu (e a regra de faixa de §7b.5).

| Preset | Movimento | Curva | `amount` (padrão) | Outros |
|---|---|---|---|---|
| `aproximar` | zoom 1 → `amount` | `suave` | [1,4] (1.15) | `fx`, `fy` (0.5) |
| `afastar` | zoom `amount` → 1 | `suave` | [1,4] (1.15) | `fx`, `fy` (0.5) |
| `panoramica-esquerda` | `focusX` 0.75 → 0.25 com zoom fixo `amount` | `linear` | [1,4] (1.12) | `fy` (0.5) |
| `panoramica-direita` | `focusX` 0.25 → 0.75 com zoom fixo `amount` | `linear` | [1,4] (1.12) | `fy` (0.5) |
| `deriva` | zoom 1.06 → 1.10, `focusX` 0.45 → 0.55, `focusY` 0.48 → 0.52 | `linear` | n/d | n/d |

- `fx` e `fy` fora de [0,1] e `amount` fora de [1,4] dão `E_MOTION_PARAM`; panorâmica não tem `fx` (o foco
  horizontal é o próprio movimento) e `deriva` não tem parâmetros.
- Foco em 0.5 (o neutro registrado) não gera trilha: só sai trilha de `fx`/`fy` quando o valor é outro.
  Zoom e foco também podem ser animados à mão em `data-keyframes` (§7b.7); misturar os dois no mesmo alvo
  e no mesmo intervalo é `E_MOTION_OVERLAP`.
- `object-view-box` inline no alvo com câmera é `E_MOTION_CONFLICT` (§7b.6).
- Em `<video>`, a câmera anima a `<img>` que o substitui (§6) e **não** decodifica nada no Chrome: o recorte
  é aplicado ao frame já extraído. A mesma `<img>` também recebe entrada, saída e ênfase do vídeo.

### 7b.10 Transições (`data-transition`)

Uma transição liga **dois clips adjacentes** do mesmo escopo: A sai, B entra, e os dois se sobrepõem por `d`
segundos. É o único movimento que escreve trilhas em dois elementos.

```html
<div data-clip-id="a" data-start="0" data-duration="4">…</div>
<div data-clip-id="b" data-start="a - 0.5" data-duration="4" data-transition="empurrar dir=left">…</div>
```

**Representação.** O clip que entra (B) carrega `data-transition="<preset> [chave=valor ...]"` e o
`data-start="<id de A> - <d>"` de §3. Sem referências de janela, a duração da transição é a sobreposição `d`, e é
`data-start` quem a decide (o 0.5 s da tabela abaixo é só a sobreposição sugerida nos exemplos). `dur`
dá `E_MOTION_PARAM` com o hint `a duração da transição é a sobreposição em data-start`; `at` e qualquer outra
chave que o preset não tem dão `E_MOTION_PARAM` listando o que ele aceita (`curve` e as chaves da tabela). A
gramática e `curve` são as de §7b.4; as curvas, as de §7b.11.

**Janela original opcional.** B pode trazer juntos `data-transition-duration` (duração original positiva, em segundos) e `data-transition-elapsed` (tempo não negativo já decorrido no início da sobreposição visível). A soma deste tempo com a sobreposição atual não pode ultrapassar a duração original. Valores ausentes em par preservam o comportamento antigo; par incompleto, inválido ou sem `data-transition` produz `E_ANIMATION_ANCHOR_INVALID`. As curvas completas dos dois parceiros mantêm a duração original e são deslocadas para coincidir com a janela visível, inclusive com as âncoras `data-animation-elapsed` dos clips. O aparo da entrada conserva a janela original. Quando a saída começa dentro da sobreposição, B registra `data-transition-partner-trim-offset`, distância em segundos entre o início de B e o novo início de A, validada contra o parceiro e sua âncora de animação. A entrada permanece no mesmo instante e as curvas dos quadros restantes são preservadas. A extensão da saída ou novo aparo da entrada atualiza essa distância; o atributo acompanha duplicações e é removido com a transição. Cortes que eliminam a sobreposição ou não preservam conteúdo são recusados.

Ao dividir o clip de entrada durante a transição, cada parte conserva a referência ao mesmo parceiro e uma janela da curva original. A primeira parte pode terminar antes do fim da sobreposição quando possui as duas referências de janela; a seguinte registra o tempo decorrido no ponto da divisão. Janelas consecutivas que representam a mesma curva compartilham o movimento do parceiro, enquanto transições simultâneas conflitantes continuam sendo rejeitadas. A divisão da saída dentro da sobreposição preserva a janela original da entrada. Para presets que animam a saída, como empurrar, o movimento também é aplicado às partes contíguas que mantêm a mesma âncora de animação. Uma cadeia quebrada é recusada; exclusões que a invalidariam são recusadas antes da gravação.

**Validação** (`E_TRANSITION_PARTNER`, com `clipId` de B e hint `use data-start="<id-anterior> - 0.5"`):

- o `data-start` de B não é uma referência com deslocamento negativo (`"a - 0.5"`);
- A não é um clip **irmão** de B (mesmo escopo, §5) ou não vem **antes** de B no documento.

Dois outros erros valem como em §7b.5: `E_MOTION_OUT_OF_RANGE` quando `d` passa da duração do menor dos dois clips
(a transição precisa caber nos dois), e quando B não tem duração. Sem tempo resolvido (referência ou duração
pendente), a validação espera, como em §7b.5. `data-transition` em descendente, fora de um clip, ou junto de
`data-split` segue §7b.2 e §7b.8 (`E_MOTION_TARGET`).

**Intervalos sem janela original.** `D_A` e `D_B` são as durações dos clips. A transição ocupa `[0, d]` em B e `[D_A − d, D_A]` em
A, que é o mesmo trecho da linha do tempo. A duração total da composição passa a contar a partir do início
de B: `d` segundos a menos do que dois clips em fila.

| Preset | B (entra) | A (sai) | Curva | Chaves (padrão) |
|---|---|---|---|---|
| `dissolver` | `opacity` 0 → 1 | nenhuma | `suave` | — |
| `cortina` | `clip-path` de `inset(...)` fechado do lado de `dir` até aberto | nenhuma | `vaivem` | `dir` (`right`) |
| `empurrar` | `x` (ou `y`) de ±100 % até 0, vindo do lado de `dir` | `x` (ou `y`) de 0 até ∓100 % | `vaivem` | `dir` (`left`) |
| `zoom` | `opacity` 0 → 1 e escala 1.2 → 1 | nenhuma | `freio` | — |
| `iris` | `clip-path` `circle(0% at fx% fy%)` até o círculo que cobre o quadro (75 % com `fx`=`fy`=0.5, senão 150 %) | nenhuma | `arranque` | `fx`, `fy` ([0,1], 0.5) |

- `dir` é `left`, `right`, `up` ou `down`; em `empurrar`, `up` e `down` usam `y`. `empurrar` com `dir=left`
  traz B da direita para a esquerda e A sai pela esquerda.
- **Empilhamento.** B está acima de A pela ordem do documento (§7b.1): `dissolver`, `cortina`, `zoom` e `iris`
  só animam B e A fica parado por baixo, visível até o último frame da sobreposição.
- **Posse.** A recebe trilhas só em `empurrar`. As propriedades de A são possuídas como em §7b.6:
  `translate` inline em A dá `E_MOTION_CONFLICT`, e uma trilha de `x`/`y` de A (por exemplo a `data-exit`
  `partir-esquerda`) que se sobreponha a `[D_A − d, D_A]` dá `E_MOTION_OVERLAP`; terminar a saída antes de
  `D_A − d` não conflita. A parte de A é um
  **alvo sintético** (`MotionTarget.own`): é o próprio clip, mesmo sem nenhum atributo de motion, e não entra na
  lista de elementos com motion.
- **Mola.** A curva `curve=mola` assenta por trecho como em §7b.11; vale também para a trilha de A, e o
  mínimo vale para `d` (hint: `aumente a sobreposição em data-start`).
- **Camada.** Os alvos de uma transição (A e B) recebem `will-change: transform, opacity` pelo `s` de §7b.12
  (`MotionTarget.layer`). A emenda entre os dois clips tem bordas fracionárias, e sem camada própria desde o
  primeiro frame o raster dela dependeria do frame visto antes, quebrando "seek em qualquer ordem dá o mesmo
  frame". Efeito colateral: o elemento cria um *stacking context* (`z-index` de descendentes fica confinado a ele).

### 7b.11 Curvas

- `linear`, `ease`, `ease-in`, `ease-out`, `ease-in-out`: as do CSS.
- Curvas próprias:

  | Nome | Definição |
  |---|---|
  | `suave` | `cubic-bezier(0.34,0.1,0.18,1)` |
  | `freio` | `cubic-bezier(0.18,0.72,0.28,1)` |
  | `arranque` | `cubic-bezier(0.56,0,0.84,0.42)` |
  | `vaivem` | `cubic-bezier(0.58,0.04,0.3,0.97)` |
  | `mola` | `spring(0.45,18)` |
  | `mola-firme` | `spring(0.7,14)` |

- Cada trecho entre dois pontos (do preset ou de `data-keyframes`) leva a curva do preset (ou a de `curve`),
  ou a do ponto de partida em keyframes.
- O easing sai como o nome CSS (`linear`, `ease-in`...) ou `cubic-bezier(x1, y1, x2, y2)`; a avaliação
  (`evaluateCurve`) usa bissecção determinística de 40 iterações.
- `spring(ζ,ω)`, com ζ em [0.05,1] e ω em [1,100] (rad/s), é função fechada do tempo do trecho, τ ∈ [0,dur]
  em segundos, com `x(0)=0` e `x(dur)=1`:
  - ζ < 1: `x(τ) = 1 − e^(−ζωτ)·(cos(ω_d τ) + (ζω/ω_d)·sin(ω_d τ))`, com `ω_d = ω·√(1−ζ²)`;
  - ζ = 1: `x(τ) = 1 − e^(−ωτ)·(1 + ωτ)`.
  Passa de 1 (overshoot) quando ζ < 1. Nada é simulado passo a passo.
- A mola precisa **assentar** dentro do trecho:
  - envelope `e^(−ζω·dur)/√(1−ζ²)` ≤ 0.01 (com ζ = 1: `e^(−ω·dur)(1+ω·dur)` ≤ 0.01);
  - senão `E_CURVE_INVALID`, com hint `mola precisa de dur ≥ <mín> s` (mín arredondado para cima em 0.01).
    Exemplo: `spring(0.45,18)` pede dur ≥ 0.59 s.
- Emissão da mola: como depende de `dur`, o easing do trecho é `linear(v0, v1, ..., v63)`:
  - 64 amostras em p = i/63, com τ = p·dur; i = 0 vale 0 e i = 63 é forçado a 1;
  - 4 casas decimais (`Number(v.toFixed(4))`).
  Valores acima de 1 são válidos em `linear()`; o render prova que o Chrome pinado não os limita.

### 7b.12 Compilação e runtime

- O compilador grava em cada alvo `data-ff-motion` com JSON:
  - formato: `{"v":1,"a":[{"p":<propriedade CSS>,"d":<atraso ms>,"n":<duração ms>,"k":[[offset,valor,easing|null],...]}],"s":[[<propriedade CSS>,<valor do binding>],...]}`;
  - `d` é relativo ao `data-ff-comp-start` mais próximo do alvo (o mesmo que o relógio usa para
    sincronizar animações): início absoluto do clip dono, menos esse escopo, mais o tempo local, em ms com
    3 casas; pode ser negativo (entrada que começa antes de 0);
  - `n` ≥ 1;
  - uma entrada em `a` por propriedade CSS; `easing` é o do trecho que **começa** naquele ponto e `null`
    vale `linear`;
  - `s` traz as declarações de ligação, por exemplo `["translate","var(--ff-x) var(--ff-y)"]`; nos alvos de
  uma transição (§7b.10) vem também `["will-change","transform, opacity"]`;
  - valores dos pontos: `x`/`y` viram `"<n>px"` (ou ficam em `%`), `rotate` vira `"<n>deg"`, `blur` vira
    `"<n>px"`, `scale*` são números, e `clip` vai direto em `clip-path`, normalizado (`inset(0% 10% 0% 0%)`:
    sempre `%`, 4 valores; `circle(50% at 50% 50%)`);
  - trilha constante (ponto único) sai com duas chaves iguais e `n` = 1;
  - com `data-split` (§7b.8) o `data-ff-motion` vai em cada `<span data-ff-unit>`, com o atraso `d` da
    unidade; o elemento só recebe o seu se tiver `data-keyframes`. O runtime não sabe de unidades: cada
    `[data-ff-motion]` é uma animação como qualquer outra.
- O runtime (engine):
  - registra as propriedades `--ff-*` (`inherits:false`);
  - aplica `s` no `style` do alvo;
  - cria `el.animate(k, {delay:d, duration:n, fill:"both", easing:"linear", id:"ff-motion"})`;
  - deixa o relógio sincronizar como qualquer animação (`currentTime = agora − data-ff-comp-start`).
- Conflito de posse detectado no runtime sai como `E_MOTION_CONFLICT: ...` na prontidão do relógio e o render
  falha com `E_MOTION_RUNTIME` (etapa `capture`).
- Seek em qualquer ordem dá o mesmo frame.
- `<video>` com motion: as animações vão para a `<img>` que substitui o vídeo (§6); o vídeo continua
  decodificado pelo FFmpeg e nunca é animado. O shim de mídia copia `data-ff-motion` e `data-ff-comp-start`
  para a `<img>` e chama `window.__ffMotion.attach(img)` no primeiro seek (a troca é preguiçosa); o relógio
  então sincroniza essas animações como as demais. O runtime só aceita `video[data-ff-motion]` quando o shim
  vai trocá-lo; sem mídia fora de banda recusa com `E_MOTION_TARGET` (hint: renderizar pelo FrankFrames ou
  mover o motion para uma `<img>` ou um elemento que envolva o vídeo, §6).
- Composição sem atributos de motion compila exatamente como antes (§10).

## 8. Diagnósticos

Todo diagnóstico tem `code` estável, `severity` e `message`; os erros têm `hint` acionável.
`severity: "error"` bloqueia; `"warning"` só informa. A lista canônica está em
`packages/contract/src/errors.ts`.

**Saída do render.** O render grava o arquivo em `<nome>.partial<ext>` ao lado do destino (o sufixo vem antes da
extensão, para o FFmpeg continuar inferindo o contêiner) e só o `rename` final lhe dá o nome definitivo; falha ou
cancelamento apagam o `.partial`, então um arquivo que já existia no destino nunca é corrompido nem
truncado. Se o `rename` falha porque o destino está aberto em outro programa (Windows: `EBUSY`/`EPERM`/`EACCES`),
o render falha com `E_INTERNAL` (`stage: "assemble"`) e uma mensagem que diz qual arquivo está em uso; nunca
termina "com sucesso" sem o arquivo. **Cancelamento:** `RenderOptions.signal` (um `AbortSignal`) mata o FFmpeg em
andamento, derruba os workers de captura (as sessões do Chrome fecham), apaga temporários e `.partial` e rejeita com
`E_CANCELED` no estágio em que estava; qualquer falha depois do abort vira `E_CANCELED`. `E_CANCELED` é código de
render e não é repetido.

**Limpeza nunca é engolida (EDT-83).** Temporários (`ff-render-*`, o workspace `ff-audio-*` do mix) saem em `finally`, sem
`force`. Se o render ou o mix já terminou e a remoção falha (Windows: `EBUSY`), o resultado vale e o aviso
`não consegui remover <caminho>: <motivo>` entra em `warnings`; se o corpo já tinha falhado, o aviso vai para o
stderr com o prefixo `[frankframes]` e o erro original sobe intacto. `--keep` guarda a pasta de trabalho também
depois que o processo sai.

**Captura e encode andam juntos (EDT-62, H2+H3).** Os frames não vão para o disco: cada worker de captura entrega o
PNG a um reordenador de buffer limitado (`orderedFeeder`, janela de `max(2, workers)` lotes de 8 frames, com
backpressure) e ele empurra os frames **em ordem** para a entrada do FFmpeg (`-f image2pipe -c:v png -i -`) enquanto
a captura continua. Os frames decodificados são os mesmos da sequência em disco (mesmos PNG, mesma ordem, mesmos
argumentos de saída; coberto por teste com `framemd5`). O disco só guarda o vídeo parcial e o áudio; `--keep` (`keepWorkDir`) também grava os PNG em
`<pasta de trabalho>/frames/frame_%06d.png` para inspeção. Consequências do contrato:
- Estágios: `capture` 25→75 cobre a captura **com** o encode em andamento; o áudio (78) roda enquanto o FFmpeg
  termina de fechar o vídeo; `encode` 80→90 é só essa cauda (esperar o FFmpeg depois do último frame); `assemble`
  segue depois. Em `onProgress`, `capture 75` significa "todos os frames entregues", não "vídeo pronto".
- **Falha alta nos dois sentidos.** Erro no pipe (`EPIPE`) ou FFmpeg que morre derruba a captura na hora (os workers
  presos no backpressure são liberados) com a stderr do FFmpeg na mensagem: `E_ENCODE`, `stage: "encode"`, hint para conferir o FFmpeg com
  `frankframes doctor` e o espaço livre em disco. Falha da
  captura mata o FFmpeg. Cancelamento encerra os dois e não deixa `.partial`. Um frame que nunca chega faz o encode
  falhar em vez de fechar um vídeo curto.
- **Repetição (EDT-72).** A repetição única de falha transiente do browser reinicia o pipe do zero: FFmpeg novo,
  nenhum frame duplicado. Falha do encode nunca é repetida nem classificada por texto como falha de browser.

**Render por camadas (EDT-102).** `frankframes render entrada.html --layered` (`layered: true` na API) usa
o compositor do FFmpeg quando há vídeo. Para uma composição sem vídeo, a opção mantém o pipeline integral.
O modo aceita um vídeo de fundo opaco preenchendo o viewport em cada frame, diretamente na raiz da composição,
com `z-index` automático ou zero. Os cortes, a orientação, o offset e a velocidade vêm da mídia resolvida
no manifesto. O Chrome mantém a caixa e o motion do vídeo numa imagem transparente, e o FFmpeg lê a fonte
sem passar pelo cache de JPEGs.

Com `data-portrait-stack` na raiz, o modo aceita dois vídeos com a largura total do viewport
e exatamente metade da altura cada um. O primeiro ocupa o topo com `z-index` automático ou zero.
O segundo começa na metade da altura, com `z-index` automático, zero ou um. A altura do viewport
precisa ser par. A cobertura é exigida em todos os quadros. Zoom, foco e encaixe são calculados
por painel antes de compor as demais camadas. Em `--vram`, os dois recortes são combinados
no Vulkan antes do encode. Painéis que mostram o mesmo arquivo com os mesmos tempos compartilham
a decodificação quando cada painel contém um único clipe.

**Studio — revisão de keyframes (EDT-133).** Ao selecionar um keyframe próprio no inspetor ou na timeline, o player busca o quadro mais próximo do tempo do ponto somado ao início do clip, limitado à duração da composição. A seleção não altera o arquivo nem o histórico; editar o foco continua sendo uma operação reversível e persistida.

O inspetor oferece navegação para o keyframe próprio anterior ou próximo, em ordem de tempo. Sem seleção, os botões selecionam respectivamente o último ou o primeiro; nas extremidades o botão correspondente fica desativado. A navegação usa a mesma busca de quadro da seleção e não grava alterações.

**Studio — reenquadrar podcast (EDT-132).** Selecione o vídeo em uma composição com um único clipe em velocidade normal e abra **Reenquadrar podcast**. As marcas de entrada e saída da timeline sugerem o intervalo, que pode ser alterado em segundos relativos ao clipe. `POST /api/reframe/analyze` usa o analisador acelerado, exige a revisão da composição e cancela ao desconectar. A resposta informa decoder, adaptador, quantidade de detecções e um token temporário. `POST /api/reframe/apply` confirma a revisão e a identidade da mídia, valida os painéis gerados e registra uma única edição reversível. O resultado reutiliza o arquivo de vídeo e conserva o ganho do clipe no painel superior. Os dois painéis começam no zero e usam o trecho original selecionado.

O aceite opt-in `scripts/acceptance/edt132-two-people.test.ts` combina em Vulkan dois vídeos locais de pessoas distintas, oculta um lado por intervalo e verifica detecção, foco estável durante a ausência, duas inversões e exportação CEF/Vulkan com uma trilha de áudio. A composição e a oclusão são simuladas: não comprovam seguimento em um podcast real nem qualidade perceptiva ou cópias internas do driver.

Na análise, `missedRanges` informa por lado os primeiros e últimos instantes das amostras consecutivas sem seleção de rosto, relativos ao trecho analisado. O diálogo resume até quatro grupos convertidos para tempo relativo ao clipe e oferece botões para navegar ao primeiro quadro de cada grupo, mostrando quatro por vez e permitindo carregar os demais. A busca soma o início do clipe na timeline e arredonda ao quadro mais próximo; mudança no intervalo ou revisão invalida os botões. São pontos amostrados, não limites exatos da oclusão; a lista não é salva na composição, pois mudanças posteriores de montagem poderiam torná-la desatualizada. O aviso geral de revisão permanece salvo.

Acima de 240 pontos por painel, Studio e CLI reduzem a trajetória em segmentos lineares com erro máximo de 0,004 por eixo do foco normalizado, incluindo a preservação dos extremos de patamares com pelo menos meio segundo. Isso permite trechos acima de 64 segundos e reserva pelo menos 16 pontos para edição manual dentro do limite de 256 do contrato. Quando uma trajetória ultrapassa o orçamento mesmo com essa tolerância, a análise pede um trecho menor antes de oferecer aplicação.

O teste opt-in com `FRANKFRAMES_FACE_TEST_PORTRAIT` monta a mesma pessoa nos dois lados de fontes H.264 e AV1 geradas em Vulkan. O aceite verifica a detecção pela API do Studio, a aplicação, duas inversões de trajetórias, a restauração do HTML e a preservação de uma faixa de áudio; exporta 15 quadros verticais na rota CEF/Vulkan para ambas as fontes. A validação de duas pessoas com oclusões reais continua separada.

**Studio — dividir painéis (EDT-121).** Os painéis gerados pelo reenquadramento compartilham um vínculo e usam `data-portrait-panel` para definir a posição. Dividir um painel divide os dois no mesmo quadro. As metades finais mantêm a fase dos keyframes e o instante na mídia original. As legendas na timeline conservam os mesmos tempos. Para projetos legados, selecione os dois painéis e clique em Vincular antes de dividir. Na própria divisão, o produtor converte os seletores de ID gerados para reconhecer a posição de cada painel sem duplicar IDs. A conversão exige os seletores originais de posição e recusa referências adicionais a esses IDs ou folhas externas no HTML legado. Desfazer restaura o HTML anterior ao corte em uma operação.

**Studio — inverter rostos.** O botão Inverter rostos troca as trajetórias e posições de origem dos painéis gerados pelo reenquadramento, mantendo o áudio no painel superior. Após uma divisão, troca as trajetórias em cada par, preservando as fases e os intervalos. A operação é uma edição única no histórico, persistida no HTML. Desfazer e refazer restauram os valores anteriores. A API `POST /api/reframe/swap` exige a revisão atual e rejeita pares desalinhados ou não reconhecidos sem gravar.

A inversão também recusa velocidades de reprodução diferentes entre os painéis: cada trajetória acompanha o relógio da sua mídia. A ausência de `data-playback-rate` equivale ao valor textual `1`; outras representações diferentes são recusadas conservadoramente.

Trajetórias de câmera revisadas no inspetor podem conter pontos parciais de zoom ou foco e curvas válidas do contrato; a inversão preserva esses pontos integralmente. Propriedades que não sejam de câmera continuam sendo recusadas.

**Reenquadramento de podcast (EDT-107).** `frankframes reframe <vídeo> -o <pasta>` gera uma
composição 1080×1920 a 30 fps a partir de uma câmera horizontal fixa. Para duas pessoas sentadas
em lados opostos, a análise local amostra a cada 250 ms e usa BlazeFace com o delegate GPU do
MediaPipe. Resultados persistem localmente por caminho real, identidade e metadados do arquivo (tamanho, mtime e ctime), extensão, início, duração solicitada, versão da análise e hash do modelo. A fonte é conferida antes e depois da análise ou do reuso; uma alteração detectada interrompe a operação. A identidade também inclui SHA-256 de até três amostras de 64 KiB (início, meio e fim), conferindo os metadados antes e depois. Alterações fora das amostras que preservem metadados, ou revertidas entre conferências, podem passar despercebidas. A fonte precisa permanecer estável durante a operação; essa verificação não bloqueia escrita concorrente. Entradas são reutilizadas por até 30 dias e somente se o JSON tiver até 16 MiB e passar pela validação estrutural; entradas inválidas ou expiradas são recalculadas. A expiração não apaga arquivos: o espaço em disco não tem limite automático. Para limpar, encerre as análises e remova a pasta `cache/face-analysis` sob `FRANKFRAMES_HOME` (ou em `vendor/cache/face-analysis` no monorepo e `~/.frankframes/cache/face-analysis` na instalação global). Processos simultâneos podem analisar a mesma fonte, mas publicam resultados atomicamente. A disponibilidade de GPU de hardware é verificada também no reuso. As caixas faciais
são associadas pelo lado da câmera, e o foco suaviza o movimento e mantém a posição durante
perdas. Após a primeira detecção, candidatos a mais de 0,2 de distância euclidiana nas coordenadas normalizadas não alteram imediatamente o foco. Um candidato distante único no lado pode recuperar o foco após três amostras consecutivas de 250 ms, com deslocamento de até 0,1 entre elas; ausência ou múltiplos candidatos reiniciam a confirmação. Até então o foco permanece na última posição. A recuperação pode acompanhar outra pessoa após uma mudança de plano ou oclusão; revise e corrija os keyframes no Studio. Quando ocorre recuperação distante, a composição registra `data-tracking-review="reacquisition"` na raiz; se houve amostra sem seleção em qualquer lado e não houve recuperação distante, registra `data-tracking-review="occlusion"`. Nos dois casos a análise sinaliza revisão e o Studio mostra aviso persistente após aplicar e reabrir; a associação por proximidade não confirma identidade. Faltando detecções suficientes em um lado, o comando falha.
O vídeo é copiado uma vez e referenciado pelos dois painéis. Apenas o painel superior contribui
com áudio. `--start` e `--duration` selecionam o trecho em segundos e `--swap` inverte
a ordem dos dois participantes. Os keyframes de zoom e foco ficam disponíveis no Studio.
`analyzeFaces` e o comando `reframe` exigem o Chrome pinado e aceitam AVC e AV1 horizontais em MP4/MOV sem rotação do contêiner. O FFprobe lê metadados e posições dos pacotes com `-nofind_stream_info`. A lista de pacotes é lida em fluxo, retendo os GOPs necessários e encerrando a consulta após o segundo keyframe posterior ao trecho; a memória do índice cresce com o trecho escolhido e a seleção recusa mais de um milhão de pacotes, pedindo para dividir o trecho. A resposta de metadados mantém limite de 64 MiB. O WebCodecs verifica o suporte ao codec com `prefer-hardware` antes de receber os pacotes comprimidos. O analisador entrega os `VideoFrame` ao detector diretamente e só aceita o resultado se o CDP registrar decodificação acelerada em um único player. O comando informa o adaptador e o decoder. A evidência não mede eventuais cópias internas do Chromium, do driver ou do MediaPipe. Pacotes comprimidos e metadados passam pelo host. A rota usa uma chave de cache diferente da anterior. No reuso são verificados o Chrome pinado e o adaptador WebGL2 atual, e o nome do decoder corresponde à análise original.

`analyzeFaces` aceita um `AbortSignal` opcional. Chamadas iguais compartilham o trabalho. Quando a última é cancelada, o navegador e o servidor de análise são fechados antes de a chamada terminar. O cache recebe apenas análises concluídas. Os testes opt-in com `FRANKFRAMES_GPU_ACCEPTANCE=1` e `FRANKFRAMES_FACE_TEST_AV1` ou `FRANKFRAMES_FACE_TEST_AVC` validam o decoder, o adaptador e os tempos amostrados no Windows com NVIDIA.

Pacotes sequenciais são entregues por requisições de intervalo com até 32 pacotes e 2 MiB por grupo, incluindo lacunas individuais de até 64 KiB. Um pacote maior é lido isoladamente. O navegador recorta os bytes de cada pacote antes de enviá-lo ao decoder, conservando a ordem e o timestamp.
No caminho integral, a extração preserva a sequência produzida pelo filtro `fps` sem duplicar
um quadro na saída JPEG quando o início cai entre dois quadros.

- A câmera amostra zoom e foco após o seek do Chrome. O FFmpeg (`libplacebo` com Vulkan) aplica o recorte com
  coordenadas fracionárias, respeitando `object-fit: cover | fill`, `object-position` em porcentagens e
  o encaixe do retângulo de destino à grade de pintura do Chrome.
  Os filtros de vídeo `contrast()`, `saturate()` e `brightness()` são aplicados na ordem declarada.
- O Chrome captura os elementos acima do vídeo. Uma camada estável pode reaproveitar o PNG anterior.
  Uma barra CSS simples com animação de largura, cor sólida e caixa fixa pode ser composta à parte.
  A camada de vidro usa `backdrop-filter: blur(px)` com raio de borda uniforme e máscara da região visível.
  Um gradiente estático de tela inteira atrás das sobreposições é aplicado antes do vidro.
- `--gpu auto` pode usar o Chrome em hardware, pois a captura HTML não depende das texturas do vídeo.
  Para AV1 em `auto` ou `hardware`, o FFmpeg usa NVENC se a máquina aceitar a sonda de codificação.
  Se a sonda falhar, usa `libsvtav1` e emite um aviso.
  A opção `--vram` (`vram: true` na API) ativa camadas e tenta decodificar, compor e codificar AV1
  com superfícies Vulkan na mesma GPU NVIDIA. No Windows x64 com o CEF local configurado, o CEF resolve
  a geometria e entrega os frames e o gradiente como texturas D3D11 importadas no Vulkan. A barra é
  desenhada por shader. O render CEF exige um decoder Vulkan para cada fonte e rejeita callbacks em
  software. A captura transfere para o host apenas metadados e oito bytes de marcadores fora do quadro.
  O áudio e a montagem do contêiner passam pelo FFmpeg do host.
  Os pixels do vídeo principal seguem da decodificação até o encoder em superfícies de hardware.
  A sonda verifica o encoder e cada fonte. Quando a combinação de dispositivo, fonte, codec ou modo
  de GPU não for compatível, o render usa o caminho por camadas e informa o motivo.
  Com NVENC ativo, o FFmpeg também sonda cada fonte de vídeo para decodificação NVDEC em NV12 (EDT-103).
  As fontes aprovadas usam o mesmo dispositivo CUDA. Se uma fonte não passar, a decodificação dela usa
  a CPU e o render emite um aviso. O compositor desta etapa ainda recebe os frames em memória do host.
  Sem o executável CEF instalado, o caminho anterior recebe PNGs do Chrome. `hashes` corresponde aos
  PNGs esparsos desse caminho. No CEF, `hashes` é vazio e o resumo conta frames e texturas.
  No Windows o helper CEF requer o supervisor nativo instalado ao seu lado; uma instalação incompleta é informada pelo setup e doctor e recusada pela sondagem e pelo render, com instrução para reinstalar. O CEF continua opcional no setup e doctor. Cada execução pertence a um Job Object próprio. Ao cancelar, exceder o prazo ou terminar, o supervisor encerra os processos do job e espera sua saída antes da limpeza do diretório de trabalho. Processos externos ao job não são encerrados.
  A sondagem informa se falhou na codificação AV1, na decodificação do teste ou na decodificação de uma fonte. Quando o encoder rejeita as dimensões, informa a resolução e sugere ajustá-la; demais falhas sugerem verificar suporte de GPU e driver. O stderr bruto e caminhos de fontes não são divulgados. Cancelamento continua sendo cancelamento.
  Quando VRAM é solicitada e o CEF não é selecionado, o resultado avisa que a captura das camadas
  HTML usa o Chrome e transfere imagens pela memória do host.
  O resultado do produtor informa `videoRoute` como `cef-vulkan`, `vulkan-camadas`, `camadas`
  ou `integral`, conforme o caminho realmente usado. Na API de exportação do Studio, `vram` é um
  booleano opcional, falso quando omitido. O formulário oferece tentar VRAM e o job concluído mostra
  a rota efetiva. Ao solicitar VRAM, o Studio encaminha `gpu: hardware`; na API do produtor,
  `auto` com VRAM não é convertido para software pela presença de vídeo. A tentativa continua
  sujeita às sondas e avisos descritos acima.
  A API `probeVram` verifica codec, modo de GPU, presença do CEF e, quando presentes, encoder
  Vulkan e decodificação de cada fonte. A verificação do AV1 gerado pela sonda decodifica e reencodifica os quadros em Vulkan; falhas são identificadas na etapa correspondente. `available: true` indica somente pré-requisitos aprovados:
  a transferência de textura CEF e a rota efetiva são comprovadas apenas no render. A sonda aceita
  `signal` e devolve `E_CANCELED` ao cancelar. O Studio consulta a composição salva e os parâmetros
  selecionados antes do export. A opção `strictVram: true` exige `vram: true` e interrompe o render
  quando a rota CEF/Vulkan não está disponível; erros de captura não provocam fallback.
  Com `--keep`, `layers/` guarda os dados do compositor e os PNGs quando a captura usa Chrome.
  Se a camada HTML alternar entre PNGs RGB e RGBA, os PNGs RGB recebem alfa opaco antes do concat.
  A normalização mantém os tempos dos frames e preserva os PNGs de captura usados em `hashes`.
- Sobreposição ou falha de cobertura dos vídeos, estilos de vídeo incompatíveis ou uma forma de vidro que o
  compositor não consegue representar geram `E_LAYERED_UNSUPPORTED`. Use o render integral para essas cenas.

**Workers de captura pela memória livre (EDT-91).** Sem `--workers` (`workers`), o render usa
`max(1, min(8, porCpu, porMemória))`, com `porCpu = max(1, floor(CPUs / 2))` e
`porMemória = floor((memória livre − 1 GiB) / 768 MiB)`: 768 MiB por browser e 1 GiB de fora para o FFmpeg e o encode.
Conta a memória **livre**, não a total, porque os outros programas da máquina já ocupam parte dela; a medida é tirada
uma vez, no começo do render, e não muda com ele andando (nem na repetição da captura).
- A escolha vai na `message` do `onProgress` com que o estágio `capture` começa (no CLI sem `--json`, a linha
  `[capture]` do stderr): `N worker(s) de captura, limite de cpu|memória (C CPUs, M MB livres)`. `limite de memória`
  quer dizer que mais memória livre daria mais workers; no empate o limite dito é o da CPU.
- Se a memória livre não comporta nem 1 worker mais a reserva (menos de 1792 MiB), o render **segue com 1 worker**, sem
  falhar, com o aviso em `warnings` (e no `render --json`):
  `memória livre baixa (N MB): render com 1 worker; feche programas se o seek estourar o prazo`.
- `--workers` explícito vale como está: nada é medido, sem aviso e sem a linha da escolha. Isso inclui o lote com
  concorrência maior que 1, que passa a cada job um número já calculado ([batch.md](batch.md#concorrência)).

**Áudio de entrega: o true peak vale para o arquivo codificado (EDT-90).** O mix de entrega é normalizado em
−14 LUFS com teto de −1 dBTP (`loudnorm`), mas o AAC (MP4) e o Opus (WebM) sobem os picos entre amostras, então o
teto do PCM não garante o do arquivo. Por isso o `mixAudio` mede o **próprio arquivo codificado** (`loudnorm` em modo
análise, a mesma medida do aceite) e a garantia é `true peak ≤ −1 dBTP` nesse arquivo, não no PCM:
- Passou de −1 dBTP: calcula `ganho = −1 − medido − 0,2 dB` (a margem de 0,2 dB é fixa; cobre a variação do
  re-encode), recodifica **uma única vez** a partir do mesmo grafo com `volume=<ganho>dB` depois do `loudnorm` e mede de
  novo. Sem laço e sem segunda correção. O render avisa em `warnings`:
  `true peak do arquivo codificado X dBTP acima do limite −1 dBTP; ganho de G dB aplicado e áudio recodificado (agora Y dBTP, Z LUFS)`.
- Ainda acima de −1 dBTP depois da correção, ou medição ausente/ilegível: falha com **`E_AUDIO_TRUE_PEAK`**
  (`stage: "audio"`), com a medida na mensagem e o hint (baixar `data-volume`, reduzir o pico de origem ou usar
  `--no-loudness`). Nunca entrega arquivo acima do limite em silêncio.
- WebM: o mix já sai em Opus 128 kb/s (`audio.opus`) e o mux copia o stream (`-c:a copy`); não há mais AAC → Opus em
  duas gerações, e a medida vale para o que vai ao arquivo. MP4: AAC 192 kb/s, copiado no mux.
- Não mudam: mix silencioso (`áudio silencioso: loudnorm não aplicado`, sem medida de pico), `--no-loudness`
  (`loudness: false`, mix cru sem garantia) e o WAV do preview (PCM, sem codec com perdas). O loudness integrado
  segue alvo −14 LUFS; a correção tira no máximo o excesso de pico (o `Z LUFS` do aviso mostra o valor final).

**Inspeção de quadros (`frames`, EDT-112).** Com NVIDIA Vulkan, o FFmpeg decodifica o vídeo na placa, aplica rotação e espelhamento compatíveis e seleciona o primeiro quadro apresentado a partir de cada instante. Após a orientação, a matriz lateral é descartada para impedir que a saída a aplique novamente. A redução de luminância amostra 64×36 na placa e retorna média e desvio padrão em 16 bytes por quadro. O PNG solicitado usa a mesma decodificação e transfere o quadro RGBA para a compressão de imagem. Em `--stats-only` não há saída PNG. Até 64 instantes em uma janela de oito segundos usam uma sonda Vulkan, inclusive quando PNGs são solicitados, com reutilização das métricas e da imagem quando dois instantes selecionam o mesmo quadro. Um ponto posterior à janela de leitura do grupo passa pela sonda Vulkan individual.

A duração e os percentuais da inspeção usam a duração da primeira faixa de vídeo quando informada;
se ela não estiver disponível, usam a duração do contêiner, que pode ser mais longa que a faixa.
A orientação é sondada separadamente para a rota Vulkan, e um instante no fim da faixa é recusado.

A API de inspeção aceita `AbortSignal` e o propaga à sondagem da mídia, inventário de GPU e subprocessos de análise; cancelamento não é convertido em erro de inventário ou vídeo. Temporários internos são removidos após a interrupção; PNGs já escritos no diretório solicitado permanecem sob responsabilidade do chamador.

A inspeção valida a rota e os erros de shader mesmo quando o processo retorna sucesso e não entrega pacote de métricas; falha de shader não é tratada como quadro ausente. Mensagens de compilação com zero erros não são falhas. A análise Vulkan de movimento da estabilização também recusa falhas de shader relatadas no log, mesmo quando o FFmpeg encerra com sucesso e devolve um pacote aparentemente válido.

O resultado JSON indica a rota em `processing.route` e os bytes dos pacotes de luminância em `processing.analysisReadbackBytes`. Esses bytes excluem o PNG, metadados e eventuais cópias internas do driver. A rota sem GPU usa a miniatura cinza de 64×36 em software. Uma GPU detectada com codec, orientação ou driver incompatível produz `E_FRAMES_GPU`. Instantes fora da duração ou sem quadro produzem `E_FRAMES_TIME`.

Ao encerrar o servidor do Studio, as requisições iniciadas e os streams de mídia são concluídos ou fechados antes de o encerramento retornar, mesmo se o cliente se desconectar.

## 9. Determinismo esperado do runtime

O contrato promete isto ao autor, e o engine tem que cumprir:

1. **Clock virtual injetado antes de qualquer script da composição.** `Date`, `performance.now`,
   `requestAnimationFrame`, `setTimeout/setInterval`, `Math.random` e `crypto.getRandomValues` são do host,
   não do sistema.
2. **Exatamente uma geração de `requestAnimationFrame` por frame.** Liberar duas gerações consome o
   PRNG duas vezes: o resultado é determinístico e errado.
3. **`Math.random` re-semeado por frame** a partir do tempo do frame.
4. **Vídeo fora de banda**: frames extraídos por FFmpeg e `<video>` substituído por `<img>`; o Chrome não
   decodifica vídeo durante a captura.
5. **Prontidão explícita** antes do frame 0: fontes, imagens (`decode()`), metadados de mídia, N ticks de warmup.
   As animações CSS/WAAPI existentes ficam **pausadas em 0 já na prontidão**, antes de esperar fontes e imagens:
   não correm em tempo real até o primeiro seek. Se corressem, o tempo real decorrido (a carga da máquina)
   decidiria quais terminam e quais ficam como camada do compositor, e o raster do texto mudaria 1 px de
   uma execução para outra (visto nos goldens `vertical-toc` e `vertical-callout` com 4 capturas paralelas).
   O relógio conserva referências a animações válidas mesmo depois de saírem de `getAnimations()` por término sem preenchimento, permitindo seek de volta; animações canceladas e de elementos desconectados são descartadas.
   As animações **CSS** são pausadas ainda antes: o relógio injeta `<style data-ff-freeze>` com
   `*,*::before,*::after{animation-play-state:paused!important}` como primeira coisa do `<head>`, então elas nascem
   pausadas e nenhum frame real as roda antes de `DOMContentLoaded` (script, fonte ou recurso lento, máquina
   carregada). Congelar só na prontidão deixava essa janela: um frame do Chrome antes dela começava a animação no
   compositor e o raster do meio da animação mudava para o resto da sessão, mesmo com `pause()` e `currentTime = 0`
   depois (EDT-72; reproduzido sem carga atrasando `DOMContentLoaded` em 100 ms). O relógio continua sendo quem move
   as animações, por `currentTime`. Animação WAAPI criada por script do autor antes da prontidão ainda não é coberta
   por essa regra.
6. **Uma captura por frame, depois do paint.** A primeira captura de cada sessão é descartada; depois
   de cada seek, `__ff.settle` espera dois frames de compositor e um `setTimeout` (que cai **depois** do
   paint) antes do screenshot. A captura usa essa espera do seek, em software e em hardware: **uma espera de paint
   por frame** (EDT-62/H1); não existe espera a mais dentro da captura. Com `--disable-gpu-compositing` uma leitura
   já é estável: em software, medido em 3 comparações dos 24 blocos e 2 renders de vídeo real; em hardware, ver o
   item de hardware da lista abaixo (EDT-77).
   O screenshot é PNG pedido com `optimizeForSpeed: true` (EDT-62/H4): o Chrome usa compressão mais barata,
   os **pixels decodificados são idênticos** aos do PNG padrão (conferido nos 240 frames dos goldens, diferença
   zero em todos os canais), mas os bytes são outros e o arquivo fica ~2× maior. O hash por frame é o SHA-256 do
   PNG e, por isso, depende deste parâmetro: mudá-lo exige regenerar `catalog/goldens.json`.
   Existe um modo conservador por variável de ambiente: `FRANKFRAMES_CAPTURE_SHOTS=3` exige três
   screenshots consecutivos idênticos (para hardware ou máquina sob carga).
   - em software, `--disable-gpu-compositing`: o compositor SwiftShader re-apresenta raster parcial em
     camadas com `clip-path`/`transform`;
   - em hardware, `--disable-gpu-compositing` também (EDT-77), em Windows, macOS e Linux. Com vários workers, o
     compositor de GPU não reproduzia o hash na mesma máquina: 110 de 240 frames instáveis com 6 workers, 0 com 1
     worker, e esperar mais (1 a 3 esperas extras, ou 100 ms de atraso fixo) não resolvia (103 a 152 instáveis).
     Com a flag, 0 de 240 em 5 rodadas intercaladas, inclusive com a CPU em 61–78%. O ANGLE segue no driver real
     (WebGL e canvas na GPU); só o compositor vira software, como em `software`. Custo medido: ~5% de fps com a
     segunda espera mantida (47,8 → 45,7 fps); sem a segunda espera a captura em hardware fica mais rápida que
     antes (~55 fps contra ~46). A promessa do item é a mesma: hardware é igual **nesta máquina**, não entre máquinas;
   - **composição com vídeo roda sempre em software.** O compositor de GPU atrasa a textura da `<img>`
     fora de banda de forma não determinística (medido: 54 de 90 frames divergentes em D3D11, 0 em
     SwiftShader). `--gpu hardware` explícito é honrado, com o risco assumido.
7. **Prova**: SHA-256 por frame amostrado, versionado no repositório. Divergência de hash cai para
   comparação de PSNR contra o PNG de referência (`catalog/goldens/<bloco>/<frame>.png`): jitter de
   rasterização de 1–2 pixels passa (≥50 dB); mudança visual real falha.
8. **Fonte declarada que não carrega bloqueia o render.** Na prontidão o engine carrega **toda** face
   declarada (`@font-face`, inclusive as embarcadas), e não só as que algum elemento usa. Se uma falha, a
   prontidão é rejeitada e o render para na etapa `capture` com `E_FONT_LOAD`, sem capturar um frame na fonte de
   reserva. A mensagem traz a família, o peso e o estilo da face e manda conferir o `src` do `@font-face` ou a
   fonte em `vendor/fonts`. Face declarada e nunca usada também falha: declarar é prometer que carrega, e
   apagar o `@font-face` morto é a correção. O código é de render, como `E_MOTION_RUNTIME`.
   Classificação (`classifyFailure`): `E_FONT_LOAD` é erro de **autoria** e não se repete, exceto num caso de infraestrutura:
   toda face reprovada falhou só com `A network error occurred` **e** o servidor local não registrou falha nenhuma
   (nenhum `[servidor: …]` na mensagem). O arquivo está certo e a requisição não chegou ou foi derrubada no caminho
   (conexão de loopback cortada sob carga, antivírus, sincronizador de pasta); isso é `transient` e o render repete a
   captura **uma vez**, avisando a causa pelo progresso (`repetindo a captura uma vez (E_FONT_LOAD): …`). A segunda
   falha sobe como `E_FONT_LOAD`. `@font-face` do autor para arquivo que não existe, arquivo que não decodifica e
   qualquer falha com registro do servidor continuam sem repetição.
9. **Captura nunca espera para sempre.** O servidor local e a sessão do browser falham alto, com código e `hint`:
   - **Servidor de assets.** Caminho que não existe (`ENOENT`, `ENOTDIR`, `EISDIR`) responde `404`; quando o arquivo
     é de fonte (`.woff2`, `.woff`, `.ttf`, `.otf`) o `404` também entra no registro de falhas (sem retry), para a
     mensagem de `E_FONT_LOAD` distinguir fonte que não existe de conexão derrubada. Qualquer outro
     erro de leitura responde `500` com o código do sistema no corpo (`erro ao servir o arquivo: EBUSY`); nunca
     vira `404`. Só `EBUSY`, `EPERM` e `EACCES` são repetidos, e só dentro da leitura do servidor: no máximo 3
     repetições, com 50, 100 e 200 ms de espera; esgotadas, `500`. Cada falha e cada repetição vai para o
     log do servidor (uma linha em stderr: `[frankframes] servidor: EBUSY ao ler /x (tentativa 2, vai repetir)`) e para o
     registro dele (`failures()`, as 50 mais recentes: caminho, código, tentativa, resultado), e esse
     registro é anexado à mensagem da falha da sessão (`E_FONT_LOAD: … [servidor: EBUSY ao ler fonts/X.woff2 (4 falha(s),
     sem sucesso)]`). Nenhuma outra camada repete leitura de arquivo.
   - **Queda do browser.** Se o Chrome cai ou é encerrado, toda operação pendente da sessão rejeita com
     `E_BROWSER_CLOSED`, e toda operação seguinte rejeita na hora com o mesmo código. A sessão não repete por
     conta própria; o render faz uma única repetição classificada dessa falha (`retryOnceIfTransient`).
   - **Cancelamento da captura.** O `AbortSignal` interrompe também uma chamada CDP pendente durante a abertura,
     o seek ou a captura; as sessões próprias são encerradas e sua limpeza é aguardada antes da rejeição.
     Processos externos não são encerrados. A escolha da rota de GPU não muda.
   - **Prazos explícitos.** Abrir o Chrome (60 s), a prontidão da página (120 s), cada seek (60 s) e cada captura
     (120 s) têm prazo. Estourar um deles rejeita com `E_BROWSER_TIMEOUT`, cuja mensagem diz qual operação
     passou do prazo e cujo `hint` diz o que conferir. Estouro de prazo não é repetido.
   - **Onde o seek e a captura pararam.** No estouro do seek ou da captura, a mensagem continua depois de
     `… passou de 60 s sem responder` com: o frame e o instante do último seek pedido, a etapa em que parou, há
     quanto tempo está nela e o que estava pendente (`…; frame 41 (t=1,367 s), parou na etapa "img.decode() de
     frame de vídeo" há 59,9 s; <img> pendentes: __ff_media/clip/000041.jpg (carregando)`); a captura leva o
     número do frame também no nome da operação (`a captura do frame 41`). Etapas: `envio do pedido (a página não
     começou a executá-lo)`, `entrada do __ff.seek`, `timers e requestAnimationFrame da composição`,
     `syncAnimations`, `visibilidade e ganchos de seek`, `img.decode() de frame de vídeo`,
     `settle (requestAnimationFrame)` e `screenshot`. A página anuncia cada etapa antes de entrar nela, por um
     binding do CDP, então o nome sai mesmo com a thread presa. Vencido o prazo, uma sonda de no máximo 2 s lista
     as `<img>` sem resposta (carregamento ou `decode()`) e as famílias com carregamento em andamento (`fontes
     carregando: …`; o seek não espera fonte, quem espera é a prontidão). Se a sonda não volta, a mensagem diz
     `a página não respondeu à sonda em 2 s` e, quando a etapa pediu imagens, `<img> pedidas nessa etapa: …`; se
     ela falha, diz por quê. Cada lista mostra até 5 itens e conta o resto. O nome do recurso sai sem esquema,
     usuário, query nem fragmento (do próprio servidor, o caminho sem a barra inicial; de fora, host e caminho),
     e `data:` e `blob:` saem como `data:…` e `blob:…`.
   - **Quem abre fecha.** Se a abertura da sessão rejeita, o Chrome e o servidor local são fechados antes de
     a rejeição chegar ao chamador (`openSessionFor`); fechar o servidor duas vezes é permitido. Num render
     paralelo, a falha de um worker fecha os outros antes de a rejeição sair: a sessão aberta é fechada, e a que
     ainda está abrindo, assim que abrir, sem capturar frame. A rejeição espera essas aberturas e fechamentos,
     que têm prazo, mas não um worker parado na entrega de um frame. Se um fechamento também falha, o erro
     continua sendo o da falha (mesma classe, código e mensagem) e o do fechamento vai como causa dele; Chrome
     cujo fechamento rejeita é morto. Captura completa em que um fechamento falha também rejeita, dizendo por quê.
   Os dois códigos são códigos de render (`stage: "capture"`), como `E_FONT_LOAD`.

**GPU:** no CLI de render, NVIDIA física detectada exige AV1 e CEF/Vulkan estrito, inclusive com `--layered` sem `--vram` e em lote; `--gpu software` é recusado nessa condição. CPU é selecionada apenas quando o inventário confirma ausência de GPU; sondagem inconclusiva ou GPU sem rota suportada falha. O JSON de render e os relatórios de lote informam `videoRoute` quando disponível. O Studio, a API pública do produtor e o lote do produtor também aplicam essa política; o módulo interno de render permanece acessível aos testes de regressão. Em `software` a promessa é
igualdade de hash por frame **para o mesmo SO, a mesma arquitetura e o mesmo browser pinado** (a versão do Chrome
headless shell que `doctor` e `setup` conferem por SHA-256); em `hardware` a promessa é "igual nesta máquina"
(o pixel depende do driver). **Entre sistemas operacionais não se promete igualdade**: o mesmo bloco renderizado no
Windows e no Linux sai com pixels diferentes (medição abaixo).

Se o navegador não disponibilizar WebGL ou a identificação do renderizador, a sonda falha com `E_GPU_PROBE` em vez de presumir hardware ou ausência de GPU.

**Experiência de paint CEF (EDT-111):** `FRANKFRAMES_CEF_DEFER_SETTLE=1` é opt-in e só atua na captura esparsa com duas esperas, sem HTML isolado. Inspeciona a assinatura antes do paint e dispensa a espera quando ela não mudou. Requer `FF_CEF_DEFER_SETTLE_V1` no helper e falha se essa capacidade não estiver disponível. Permanece experimental: os resultados e limites conhecidos estão em `docs/perf.md`.

**Plataformas:** o produto tem pin (Chrome headless shell e FFmpeg LGPL, cada um por SHA-256) para
`win32/x64` (`win64`) e `linux/x64` (`linux64`). Qualquer outra combinação de SO e arquitetura falha alto, antes
de baixar ou lançar qualquer coisa: `E_BROWSER_PLATFORM_UNSUPPORTED` (navegador) e `E_FFMPEG_PLATFORM_UNSUPPORTED`
(FFmpeg), com `hint`; o `doctor` e o `setup` reportam o código no passo que falhou. `setup`, `doctor`,
`browser install` e `render` rodam em Linux x64 (medido em contêiner Docker `node:24-bookworm`, WSL2).
`setup` e `browser install` usam a dependência local `@puppeteer/browsers` do lockfile para baixar o shell.
O executável é conferido por SHA-256 em um diretório temporário antes de entrar no cache ativo.

**Goldens por plataforma:** o catálogo guarda um conjunto por plataforma, `catalog/goldens/<win64|linux64>/`
(`goldens.json` e os PNGs). A conferência usa o conjunto da plataforma em que roda e nunca o de outra. Plataforma
sem conjunto gerado falha alto com `E_GOLDENS_PLATFORM_MISSING` e `hint` — não há skip silencioso. Os dois conjuntos
estão gerados. O `linux64` só foi gerado depois de a auto-prova do Linux fechar 240/240 em 3 execuções sob carga
(`docs/determinismo-plataformas.md`).

**`software` reproduz o hash sob carga (EDT-13):** o mesmo bloco, na mesma máquina, dá o mesmo hash por frame mesmo com
sessões em paralelo e CPUs saturadas. O defeito que quebrava isso (o raster do texto de `subtitles` caía em outra fase de
subpixel em ~1/3 das sessões sob carga e ficava assim a sessão toda) é corrigido em `startSession`: depois do `ready`, o
`body` sai do layout e volta com paint real entre os dois, e o compositor recria as camadas do mesmo estado. Teste:
`packages/producer/test/subtitles-load.test.ts`.

**Medido entre plataformas (EDT-13):** em `software`, os goldens gerados no Windows **não** são reproduzidos no
Linux x64 (mesma CPU): 0 de 240 frames com o mesmo hash, 18 só por PSNR ≥ 50 dB e 222 abaixo de 50 dB (PSNR mín.
34,6 dB, mediana 42,6 dB, máx. 66,8 dB). Números, método e limites em `docs/determinismo-plataformas.md`.

Verificado em `2026-11-20`: 60 frames 720p × 2 execuções + 1 em ordem invertida, nos modos `auto`
(RTX 4060 via D3D11) e `software` (SwiftShader) → todos os hashes idênticos por frame.

## 9b. Fontes

25 famílias SIL OFL-1.1 ficam em `vendor/fonts` e são servidas em `/__ff_fonts/`: Inter (padrão),
Poppins, Montserrat, Roboto, Assistant, DM Sans, Manrope, Nunito, Raleway, Space Grotesk, Oswald,
Bebas Neue, Anton, Alfa Slab One, Bangers, Righteous, Permanent Marker, Playfair Display, Lora,
Merriweather, Great Vibes, Dancing Script, Caveat, Lobster, JetBrains Mono.

O autor usa o nome real da família (`font-family: "Poppins"`). Nenhuma fonte de CDN: o CSS injetado
só aponta para o servidor local. `html` recebe `Inter` como padrão, então `sans-serif` nunca resolve
para fonte do sistema.

## 9c. Preview

`frankframes preview` compila a mesma página que o `render` (sub-composições inlinadas, tempo
anotado, mídia extraída), então o que aparece no navegador é o que sai no MP4 — exceto a garantia de
pixel, que só existe no render.

No preview o relógio roda em **tempo real** (`__ff.startLive`) e **termina no último frame**
(`(frames − 1) / fps`): ao chegar lá, para e fica nele; Play no fim recomeça do 0. Com **Loop** ligado
(botão ⟳ da barra; tecla L no Studio; lembrado na aba), volta ao 0 sem parar. Animações e visibilidade
avançam sozinhas, sem seek. Salvar qualquer arquivo do diretório recompila (~4 ms medidos) e recarrega por
SSE; o instante atual e o estado de transporte (tocando ou parado) são guardados em `sessionStorage` por
composição (`__ffTime:<id>`, nunca acima do último frame, e `__ffPlaying:<id>`) e retomados após a
recarga: parado volta parado no mesmo instante, tocando volta tocando dali. Instante acima do novo fim
(composição encurtada) vira o último frame; um valor salvo inválido ou `sessionStorage` bloqueado aparece
em `__ff.liveErrors`, nunca vira 0 em silêncio. Na recarga o instante salvo vale mais que o `#f=` da URL
(que só reflete o último scrub da barra); numa abertura nova (sem recarga) o `#f=` manda.
`__ff.transportHooks` recebe `start`, `stop`, `seek`, `end` e `loop`. Sem `__ff.setLiveBounds`
o relógio ao vivo é ilimitado; a barra de controle sempre o chama.

**Scrub da barra** (EDT-85). O clique ou arraste na barra mapeia a posição do ponteiro sobre a largura inteira da
barra, e não sobre a trilha encurtada pela metade do polegar do controle nativo: há uma zona de borda de
`max(12 px, 1% da largura)` em cada ponta, e o ponteiro dentro da zona esquerda dá sempre o **frame 0** e dentro da
direita sempre o **último frame** (`frames − 1`); entre as zonas o mapa é linear e arredondado ao frame mais
próximo. Teclado (setas, Home, End) segue o controle nativo. A conta é pura (`frameFromPointer`, em
`packages/engine/src/preview-logic.ts`) e é a mesma que roda na página.

**Estado inicial.** O `preview` abre **tocando** do 0 (ou do instante salvo, acima). O Studio injeta o preview com
`autoplay: false`: a abertura (navegação nova do iframe) fica **pausada no frame 0**, sem avançar sozinha, e o
playhead só anda depois de um Play. Recarga pelo próprio Studio (`location.reload()` depois de uma edição) continua
restaurando instante e estado de play como descrito acima; só a abertura é pausada.

Vídeos sem `data-has-audio="false"` são sondados na preparação: apenas streams de áudio existentes entram no mix do preview e da exportação. O atributo é opcional; `false` desativa o áudio mesmo quando existe. Falhas de sondagem e mídia ausente continuam sendo erros.

**Áudio no preview** é o mesmo mix do render (mesmo grafo: volume, fades, `data-offset`,
`data-playback-rate`, controle **Preservar tom** (`data-preserve-pitch`), `data-keyframes`, ducking de `music` sob `voice` e loudnorm de
entrega), feito pelo FFmpeg em WAV e guardado em `cache/preview-audio/<sha256>.wav`. A publicação é atômica e exclusiva: mixes concorrentes nunca sobrescrevem um WAV existente; o arquivo reutilizado deve ser WAV regular e completo, senão o erro é informado. A chave só muda quando
muda algo que entra no mix (faixas, tempos, arquivos de mídia), então editar texto ou layout não refaz o
áudio. O navegador toca o WAV pelo Web Audio, sincronizado com o relógio ao vivo, e recomeça o som quando a
deriva passa de meio frame; o `<audio>` nativo da página fica mudo, para o som sair só do mix. Se o navegador
bloquear o som, a barra mostra "Som bloqueado — clique para ativar". Falha do mix aparece na barra
(`E_PREVIEW_AUDIO`) e em `__ff.liveErrors`, sem derrubar o vídeo. Acima de 20 min o áudio do preview fica
desligado, com aviso na barra. O servidor entrega o mix em `/__ff_audio/<sha256>.wav` (só nomes de 64 hex).
Se o mix inteiro é silêncio digital, não há o que normalizar: o loudnorm não é aplicado e o aviso
`áudio silencioso: loudnorm não aplicado` sai nos avisos do render (e no log do preview, quando o mix é feito).
Qualquer outra falha de medição continua falhando alto.

## 9d. Studio

`frankframes studio` edita o HTML da entrada; toda escrita passa pelo contrato antes de ir para o disco
(contrato inválido não grava, `E_CONTRACT_INVALID` com os diagnósticos) e preserva formatação e comentários.

- **Bloco do catálogo** (`POST /api/blocks`, corpo `{slug, start}`; EDT-88). Clicar num bloco do painel "Blocos"
  insere o bloco, não um texto. O Studio copia a pasta do bloco para `blocks/<slug>/` ao lado da entrada com a mesma
  rotina do `frankframes blocks add <slug>` (`installBlock` em `@frankframes/catalog`) e insere no fim da raiz um host
  de sub-composição (§5) `data-composition-src="blocks/<slug>/index.html"` com `data-start` no playhead,
  `data-duration` do próprio bloco e faixa acima de todas as visuais; o preview e o export mostram o bloco. Resposta
  `200 {ok, id, slug, src, duration, reused, history}`. Slug fora do catálogo é `404 E_BLOCK_UNKNOWN` (com `hint`
  para `frankframes blocks list`); o `blocks add` local falha com o mesmo código. A árvore inteira é validada antes de
  gravar (`compileComposition`): id de clip do bloco que já existe na composição, por exemplo inserir **o mesmo bloco
  duas vezes** ou um bloco cujo id colide com o de um clip seu, é `400 E_CONTRACT_INVALID` com `E_DUPLICATE_ID`, e a
  composição não muda. Desfazer remove o clip; **os arquivos copiados ficam em `blocks/<slug>/`** (como o arquivo
  importado em `assets/`), e inserir de novo reaproveita a cópia sem sobrescrever edição sua (`reused: true`).
- **Texto** (`POST /api/clips {template:"text", start}`; botão "Inserir texto"). Cria um
  `<div>` com o texto "Texto" no playhead, e o botão diz isso. Os demais templates não reconhecidos (inclusive o antigo
  `title`/`subtitle`) resultam em `400 E_TEMPLATE_INVALID` com `hint`; nada vira texto genérico em silêncio.
- **Retângulo** (`POST /api/clips {template:"rectangle", start, duration}`; botão "Inserir retângulo"): cria um `div` independente, posicionado na faixa visual superior. A API exige início não negativo e duração positiva. No Studio dura até 3 s, limitado ao fim da composição; posição, largura, altura, cor de fundo e opacidade são editáveis em Camadas. A posição usa transformação CSS; inserção e edição integram desfazer/refazer e persistem no HTML.
- **Importar `.html`** (o mesmo "Importar", `POST /api/media?name=x.html&start=`). `.html`/`.htm` local entra como
  sub-composição (§5) em vez de mídia: o arquivo vai para `compositions/` (mesma regra de nome seguro e de não
  sobrescrever de `assets/`), o host recebe `data-start` no playhead e a `data-duration` **derivada da raiz do
  arquivo** (`legendas.html` de `frankframes captions` traz a sua). Arquivo que não é uma composição válida
  (`E_NO_ROOT` etc.), sem duração na raiz (`E_DURATION_UNRESOLVED`) ou cujo id colide com a composição é
  `400 E_CONTRACT_INVALID` com os diagnósticos do contrato, é apagado se foi criado agora e nada muda no projeto.
- **Importar mídia** (`POST /api/media?name=&start=`, arquivo cru no corpo). Vídeo (`.mp4 .m4v .mov .webm
  .mkv`), áudio (`.mp3 .wav .m4a .aac .ogg .opus .flac`) ou imagem (`.png .jpg .jpeg .webp .gif .svg`) é
  copiado para `assets/` ao lado da entrada com nome seguro (sem acento, espaço ou caminho). Conteúdo
  idêntico a um arquivo existente reaproveita o arquivo; nome igual com conteúdo diferente ganha sufixo
  `-<sha256[0:8]>` — nada é sobrescrito. O clip entra no fim da raiz com `data-start` no playhead e
  `data-duration` medida pelo ffprobe (imagem: 3 s), **gravada com a precisão do probe**, sem arredondar (nem para
  cima): um vídeo de 68,164583 s vira `data-duration="68.164583"`; vários arquivos de uma vez entram em sequência com o
  `data-start` também exato. Vídeo responde também com `orientation` (rotação e
  dimensões de exibição, §6) e rotação que o render não honraria igual (`E_MEDIA_ROTATION`) é recusada e o
  arquivo apagado. Arquivo ilegível falha com `E_MEDIA_PROBE` e é
  apagado; extensão fora da lista é `E_MEDIA_UNSUPPORTED`; teto de 4 GiB (`E_MEDIA_TOO_LARGE`).
- **Inspetor de clip grava só o que o usuário mudou** (EDT-85). "Aplicar" compara cada campo com o **texto que o
  inspetor mostrou** (o valor arredondado para exibir) e só envia os atributos cujo texto o usuário editou; os demais
  atributos ficam como estão no HTML, byte a byte (`data-duration="68.164583"` não vira `68.165` ao trocar
  `data-start`). Um valor derivado da fonte nunca é arredondado para cima por causa de outro campo. O inspetor de
  Composição segue a mesma regra (`compositionPatch` só envia o que difere do que mostrou).
- **Texto autoral**. O inspetor do clip lista cada trecho de texto do HTML da entrada, incluindo trechos dentro
  de elementos do clip, em ordem de leitura. `GET /api/composition` expõe `textParts: [{index, tag, text}]`.
  `POST /api/clips/<id>` aceita `textParts: [{index, original, text}]` e compara cada trecho ao original.
  A edição escapa o texto digitado e grava só os nós alterados, preservando tags, destaques, quebras e atributos.
  As subcomposições externas de legenda continuam com o editor de legendas.
- **Edição por camadas**. O botão "Camadas" pausa o preview e exibe a lista de elementos autorais da composição
  e dos arquivos que ela inclui. Selecionar um clip na timeline destaca sua camada. No preview, o clique pega
  o primeiro elemento visível na posição do ponteiro e Alt+clique percorre os elementos sobrepostos. Arrastar
  move a camada e as alças nos cantos mudam largura e altura. A opção "Manter proporção ao redimensionar"
  mantém a razão entre largura e altura inicial durante o arrasto; desligada, permite dimensões livres.
  A opção é temporária da interface; as dimensões resultantes são salvas e participam do histórico. O inspetor edita texto, fonte, dimensões,
  cores, opacidade, bordas e as declarações CSS inline. Desligar o modo devolve o clique na imagem ao play/pausa.
  A geometria usa pixels da composição, considerando a escala do preview. O arrasto grava `transform`,
  em composição com as propriedades individuais do motion. Em um elemento com trilha de opacidade, o estilo
  `--ff-layer-opacity` multiplica os valores da trilha por um fator de 0 a 1.
  O deslocamento também considera escalas 2D positivas aplicadas por `transform` nos ancestrais. O gesto
  é recusado com diagnóstico se houver rotação, perspectiva, escala individual ou zoom nos ancestrais,
  ou transformação calculada da própria camada que não seja inline. Redimensionar também exige que a
  matriz da camada seja apenas translação. A recusa não grava o projeto; a edição numérica continua disponível.
  `GET /api/layers` devolve a árvore em ordem de documento. `POST /api/layers` aplica `{id, revision, style?, text?}`
  ao elemento correspondente no arquivo de origem. Edições com revisão vencida recebem `E_HISTORY_STALE`.
  A escrita passa pelo contrato da árvore e entra no histórico. Identificadores de seleção só existem no preview.
  Se o preview recarregar durante um rascunho, os gestos e a trava de posição aguardam a atualização das camadas;
  ao descartar o rascunho, o Studio retoma essa atualização e confere a revisão antes de liberar a interação.
  Alterações feitas nos campos enquanto uma aplicação está em andamento permanecem como novo rascunho após a resposta; exigem nova aplicação explícita e usam a revisão retornada.
  Quando a origem da seleção muda ou a camada deixa de existir ao atualizar o preview, o Studio limpa a seleção
  e pede que a pessoa selecione novamente. Isso evita reutilizar uma posição legada após alteração externa;
  não fornece identidade persistente nem resolve mudanças em hosts de subcomposições compartilhadas.
  As propriedades são da camada HTML ou SVG. Desenhos internos de um bitmap ou de um canvas formam uma camada única.
- **Player segue a raiz** (EDT-87). O iframe do preview tem o viewport de `data-width` × `data-height` da raiz
  (`GET /api/composition` → `width`/`height`; padrão 1920×1080 se faltar, como no render) e é escalado por **uma**
  razão, `min(largura livre / largura, altura livre / altura)`, centrado no painel: nada é cortado nem esticado, em
  16:9 ou 9:16. Editar largura/altura pelo inspetor de Composição muda o player na hora (`player-fit.js`, lógica pura).
  Clicar na imagem do preview alterna play e pausa pelo mesmo controle da barra do player.
- **Dividir** (`POST /api/clips/<id>/split {at, revision?}`). A interface captura a revisão junto ao alvo e ao playhead. Quando fornecida, a revisão deve corresponder ao arquivo lido; clientes legados podem omiti-la no corte individual. Antes de gravar, o servidor relê o arquivo e recusa mudanças externas. Essa última leitura seguida de rename não constitui CAS atômico: uma gravação externa entre ambas ainda pode ser sobrescrita. Só para clip de topo com `data-clip-id` explícito, sem sub-timeline filha (`E_SPLIT_UNSUPPORTED`), e com `at` a mais de 1 ms das bordas
  (`E_SPLIT_OUT_OF_RANGE`). Em áudio ou vídeo com velocidade constante,
  cortes dentro dos fades preservam a janela original por `data-fade-duration` e `data-fade-elapsed` (segundos).
  A extração de áudio preserva a âncora; a divisão de áudio ou vídeo com automação de volume preserva os relógios independentes da automação e do fade, inclusive em cortes sucessivos. Adicionar, editar, mover ou remover pontos de volume em janela de fade ancorada exige trilha de volume com janela completa; em voz ou música ancorada é possível criar a primeira trilha. Casos sem contexto suficiente são recusados sem gravação; pontos visuais continuam editáveis. Ducking com música ancorada e voz audível sobreposta é suportado. O Studio recusa patches que criariam uma âncora em áudio ou vídeo com automação de volume ou velocidade diferente de 1, inclusive quando esses atributos são alterados juntos; a operação de divisão preserva a automação existente. Patches seguros, como ganho e posição, permanecem disponíveis após essa divisão; alterações protegidas da âncora continuam recusadas. O mixer processa o fade e reamostra a janela inteira antes de recortar cada trecho, tanto no preview quanto no render.
  As âncoras devem ser declaradas juntas, com duração positiva, tempo decorrido não negativo, intervalo contido na janela,
  offset suficiente para o tempo decorrido multiplicado pela velocidade; diferenças de arredondamento proporcionais à velocidade e à precisão de seis casas decimais são toleradas.
  O aparo inicial de janela ancorada preserva os relógios de fade e volume, o offset e a posição do fim com precisão de 12 casas decimais; o resultado é validado antes de ser retornado e a extensão além do início original é recusada, com tolerância apenas ao erro de ponto flutuante; a borda exata é aceita. Fades em lote e a edição dos atributos de duração, offset, velocidade, fades, âncora, automação ou papel de áudio de uma janela ancorada também são recusados. Em cortes sem âncora, a primeira metade fica com `data-duration = at − início` e perde o
  `data-fade-out`; a cópia entra logo depois com `data-start="<id>"` (começa onde a primeira termina),
  o resto da duração, sem `data-fade-in` e, em vídeo/áudio, `data-offset` avançado em
  `(at − início) × data-playback-rate`. Clips que referenciavam o fim do original passam a referenciar a
  cópia, então nada mais na timeline se move. No corte individual, keyframes próprios conservam todos os pontos e suas curvas originais nas duas metades, inclusive pontos fora da janela. A duração e âncora visual originais são preservadas; na alteração de duração, o Studio recusa com `E_TRIM_UNSUPPORTED` a extensão visual além dessa janela, sem escrita ou histórico. A edição de pontos visuais fora da janela original exige ajustar a duração original no arquivo. Patches simultâneos de início e duração de clips com automação também são recusados; altere-os separadamente para evitar deslocar a sincronização; a âncora de volume avança na segunda metade, e volume legado misto é separado. Na primeira divisão, aparo inicial ou alteração de duração pela timeline ou inspetor com automação, `data-volume-window-start` e `data-volume-window-duration` registram a janela original no relógio de `data-volume-elapsed`. Devem ser declarados juntos, com início finito não negativo e duração finita positiva; valores inválidos causam `E_NUMBER_INVALID`. O mixer reamostra os pontos atuais nessa janela e avalia a curva na posição do trecho, inclusive após edição interna de pontos, cópia ou extensão; fora da janela mantém o valor da extremidade. O Studio grava pontos fora dessa janela em `data-volume-extension-keyframes`, com tempo absoluto; as bordas pertencem à trilha original. Adicionar, editar, mover e remover são operações reversíveis, com limite independente de 32 pontos de extensão e recusa de tempos duplicados. Sem esses atributos, a mixagem anterior permanece inalterada. Cortes de membros vinculados preservam as janelas de automação suportadas. Transições de entrada e saída podem ser divididas dentro da sobreposição, com as âncoras originais; a cadeia de saída animada precisa permanecer contígua. Motion e keyframes em descendentes são suportados com as restrições de IDs e scripts descritas abaixo; casos não comprovados são recusados sem alterar o arquivo ou o histórico.
- **Desfazer/refazer** (`POST /api/undo`, `POST /api/redo`, `GET /api/history`). O histórico guarda até
  200 versões completas de arquivo, só em memória, e some quando o Studio fecha. Cada passo guarda **qual arquivo**
  mudou (a entrada ou o arquivo de uma legenda, EDT-97), e desfazer/refazer restauram aquele arquivo. Se ele mudou
  fora do Studio, desfazer/refazer recusa com `409 E_HISTORY_STALE` e descarta o histórico em vez de
  sobrescrever a mudança (a conferência é por arquivo). Desfazer uma importação remove o clip, não o arquivo em `assets/`.
  Ctrl+Z, Ctrl+Shift+Z e Ctrl+Y também acionam o histórico com o foco no seletor de camadas e dentro do preview.

  Os campos de texto preservam o desfazer e o refazer nativos. Clicar ou arrastar no modo Camadas leva o foco
  de volta ao Studio para os atalhos da composição.
- **Busca e SRT no Studio (EDT-130, parcial).** No host de legendas selecionado, a busca filtra texto sem diferenciar maiúsculas e sem alterar o arquivo; o download SRT inclui todos os cues salvos, inclusive os filtrados. Os tempos são locais ao host somados ao início deste na composição e arredondados ao milissegundo; cues são limitados à duração do host e os inteiramente fora são omitidos. Offset e taxa no host não alteram o relógio da subcomposição: esses atributos governam mídia. A exportação exige início e duração resolvidos e se restringe ao host de topo atendido pela API. O SRT contém texto de frases, não tempos por palavra nem estilo. Rascunhos de texto devem ser aplicados antes do download; durante a gravação e até a releitura bem-sucedida das legendas, o download é bloqueado.
- **Legendas** (EDT-97). Em `GET /api/composition`, o host cuja `data-composition-src` aponta para um arquivo com a
  meta `frankframes:captions` (§7b.8) vem com `captions: true`. Vale para clip de topo: `<hostId>` é o id de um clip
  de topo do arquivo da entrada.
  - `GET /api/captions/<hostId>` → `{src, cues}` (as de `readCaptionFile`). Os tempos são os da sub-composição: na
    timeline da entrada, somam o início do host.
  - `POST /api/captions/<hostId>/<cueId>` com `{text, revision, compositionRevision}` grava o arquivo da legenda com `editCaptionText`. Exige revisões atuais e exclusividade da subcomposição, como a edição de tempos; alterações concorrentes e referências compartilhadas são recusadas. Antes de
    gravar, a árvore inteira é validada com o conteúdo novo (`compileComposition`): na falha responde
    `400 E_CONTRACT_INVALID` com os diagnósticos e o arquivo fica intacto. Sucesso devolve
    `{ok, id, changed, revision, compositionRevision, duration, diagnostics, history}` e entra no histórico como `editar legenda <cueId>`; texto
    que não muda o arquivo devolve `changed: false`, sem passo no histórico. Submissões de texto pendentes no Studio usam, em ordem, as revisões devolvidas pelas próprias gravações anteriores; alterações externas continuam causando conflito.
  - Erros, todos com `hint`: `404 E_CLIP_NOT_FOUND` (host inexistente), `400 E_CAPTIONS_HOST` (o clip não é um host
    de legendas utilizável: não tem `data-composition-src`, o caminho é URL, tem `..` ou segmento oculto, sai da
    pasta da entrada ou o arquivo não existe), `400 E_CAPTIONS_LEGACY`, `404 E_CAPTIONS_CUE_NOT_FOUND`,
    `400 E_ATTRIBUTE_INVALID` (texto vazio ou que não cabe) e `400 E_BODY_INVALID` (`text` ausente ou não é texto).
  - O observador de arquivos só olha o arquivo da entrada: gravar uma legenda (ou desfazer essa gravação) recarrega
    o preview por conta própria. Mudança feita **fora** do Studio num arquivo de sub-composição não recarrega o
    preview sozinha.
  - **Na tela:** com um host de legendas selecionado, o inspetor mostra a seção "Legendas", uma linha por legenda
    com início–fim (tempo da timeline da entrada) e o texto. A linha sob o playhead fica marcada e acompanha o
    tempo; tocar no tempo leva o playhead ao primeiro frame daquela legenda e pausa. Enter ou "Aplicar" envia a
    linha; erro aparece na própria linha com código e `hint`. Texto digitado e ainda não aplicado sobrevive à
    recarga da composição e mantém o Exportar desabilitado; selecionar outro clip descarta esse texto.
- **Inspetor de Composição** (`POST /api/composition`, corpo `{duration?, width?, height?, fps?}`; EDT-84). Edita a
  raiz: `duration` (segundos, `> 0`; **`null` remove `data-duration`**, a duração passa a ser derivada dos clips, §7),
  `width` e `height` (inteiros `> 0`) e `fps` (`"30"`, `"30000/1001"` ou número). Campo ausente não é tocado; corpo sem
  nenhum campo é `E_ATTRIBUTE_INVALID`. A escrita muda só os atributos da raiz (`editComposition`, mesma
  edição por posição das demais: formatação e comentários ficam), o resultado passa pelo contrato antes de gravar
  (`E_CONTRACT_INVALID` com os diagnósticos, por exemplo `E_DURATION_INVALID`, `E_SIZE_INVALID`, `E_FPS_INVALID` ou
  `E_DURATION_UNRESOLVED` ao pedir "derivada" sem clips que a derivem; arquivo intacto) e entra no histórico (Ctrl+Z
  desfaz, inclusive a remoção de `data-duration`). `GET /api/composition` traz, além do que já trazia, `width`,
  `height`, `durationKind` (`authored`, `derived` ou `unresolved`) e `contentEnd` (o maior fim entre os clips de
  topo, o que "derivada" daria) e, em `diagnostics`, o `code` e o `clipId` de cada diagnóstico. A tela mostra o
  formulário "Composição" quando nenhum clip está selecionado (e pelo botão "Composição" do topo); marcar
  "derivada dos clips" envia `duration: null`. Depois de gravar, o arquivo muda, o Studio recarrega o preview pelo
  `/api/events` e o preview e o playhead passam a cobrir a duração nova.
- **Fim da composição visível.** Quando há `W_CLIP_PAST_END` (§7), a barra da timeline mostra a faixa "a composição
  termina em X (data-duration fixo) e o clip "id" passa do fim", com o botão que abre o inspetor de Composição, e o
  indicador de duração do topo diz `fixa (data-duration)` ou `derivada dos clips`: o playhead parar no fim autoral
  nunca é silencioso. O Studio não estende o preview além do fim autoral; para isso se edita a composição.
- **Abertura pausada** (EDT-85). O Studio abre com o preview **parado no frame 0**, com o botão no estado "play" e o
  playhead em 0; nada avança até o primeiro Play ou clique na barra do preview (§9c, "Estado inicial").
- **Playhead.** Vai de 0 ao início do último frame, `(frames − 1) / fps`, nunca ao fim da composição. A
  barra do preview no Studio não abre `/__ff_reload`: o Studio recarrega pelo próprio `/api/events`. Depois
  de qualquer edição que recarrega o preview (cortar, colar, duplicar, apagar, aparar, mover keyframe) o
  playhead fica no mesmo instante e no mesmo estado de play; quem guarda e restaura é o preview, o Studio
  só recarrega. Erro do relógio do preview (`__ff.liveErrors`) ou preview inacessível aparece no indicador
  de conexão do Studio.
- **Caminhos relativos** do preview resolvem contra o diretório da entrada via `<base href="/__ff_site/">`.
  Nenhum caminho com segmento começando por `.` (`.env`, `.git`) é servido.

- **Identidade de instâncias** (`GET /api/composition`). A lista adicional `instances` contém `id` legado, `instanceId`, `parentInstanceId`, `origin`, `absoluteStart` e `absoluteEnd`. O identificador concatena os IDs ancestrais e o ID local, cada segmento codificado por `encodeURIComponent`, separados por `/`. A origem é o caminho do arquivo relativo à pasta da entrada, com `/`; subcomposições externas compartilhadas geram uma entrada por host. O tempo absoluto soma os inícios dos hosts ao tempo local; quando algum início ou fim necessário não está resolvido, o campo correspondente é `null`. Identificadores gerados automaticamente dependem da estrutura do documento. Referências externas inválidas, ausentes ou circulares não são expandidas. A timeline apresenta instâncias externas resolvidas em linhas somente leitura; ao selecionar uma, o preview destaca apenas o elemento cuja cadeia de IDs coincide integralmente. A seleção não habilita edição nem detecção de cenas. A expansão compilada isola os IDs de cada instância, inclusive os gerados por arquivo, mantendo a identificação usada pela API e pelo destaque. O runtime de mídia já aceita `data-ff-instance-id` como chave privada quando presente, preservando `data-clip-id` para seletores autorais; sem o atributo privado, usa o ID anterior.
- IDs explícitos de clips de elementos autorais distintos devem ser únicos na árvore expandida; repetir a mesma fonte em hosts diferentes continua permitido. A verificação ocorre após aplicar variáveis e antes de confiar nos IDs internos de instância.
- **Composição** (`GET /api/composition`). Devolve, por clip, `track`, `kind` (`video`, `text` ou `audio`),
  `editable` e os campos de mídia (`hasAudio`, `mediaSrc`, `fadeIn`, `fadeOut`, `hasKeyframes`,
  `hasChildren`, `parentId`). Ferramentas de edição só operam em clip `editable`: de topo e com
  `data-clip-id` explícito no arquivo.

- **Movimento** (§7b). `GET /api/composition` traz, por clip, `motion` com só as chaves presentes no HTML
  (`enter`, `exit`, `emphasis`, `camera`, `transition`), cada uma como `{raw, preset, params}` (`preset` é
  `null` quando o texto não é válido), mais `split` quando há `data-split`. Os keyframes saem em `keyframes`
  no próprio clip (lista unificada, ver "Keyframes" abaixo). Fontes passivas (filhos que só herdam) não aparecem. `transition` ganha
  `dur` (a sobreposição: o deslocamento negativo de `data-start`, `null` se não for uma referência com
  deslocamento negativo) e `partner` (o id de A referenciado em `data-start`, ou `null`); ambos são só leitura
  e a escrita é `POST /api/clips/<id>/transition`.
  No painel **Blocos → Transições**, arraste um preset para o clip de entrada na timeline ou selecione o clip e
  ative o preset pelo teclado. Um clip adjacente recebe a duração padrão limitada à metade do menor parceiro.
  Se a transição já existe, a troca mantém a duração e os parâmetros compatíveis. A requisição da galeria
  inclui `revision` e recebe `409 E_SOURCE_STALE` se a composição mudou.
- O gráfico de keyframes usa `GET /api/motion/curve?curve=<nome-ou-curva>&duration=<segundos>`.
  Retorna `points` de Bézier (ou `null` para mola) e `samples` do mesmo easing emitido para o render.
  Mostra o segmento da propriedade até seu próximo ponto. A edição por alças ou valores X1/Y1/X2/Y2 usa
  a operação de edição do keyframe existente e respeita suas validações.
  **Aplicar aos marcados** envia `{op:"curve-batch", times, curve, revision}` à rota do clip.
  A curva só é gravada se todos os pontos visuais forem compatíveis. Um Desfazer restaura todo o lote.
- **Copiar movimento** chama `POST /api/motion/copy` com `{from,to,revision}` entre clips visuais editáveis da raiz.
  Substitui os presets de movimento, a divisão em unidades, as âncoras de animação e os keyframes visuais do destino.
  Os tempos, a mídia, os vínculos, o volume e a transição do destino permanecem. Se o destino for curto demais para
  os pontos, a edição retorna um diagnóstico antes de gravar. O histórico restaura a composição anterior em um passo.
- **Presets** (`GET /api/motion/presets`). Devolve `{enter, exit, emphasis, camera, transition}`, cada lista
  com `{name, label, dur, curve, keys}`; `keys` descreve os parâmetros aceitos (`type`, `default`, `min`,
  `max`, `values`, `doc`). `transition` não tem `dur` nem `at` (a duração é a sobreposição). A miniatura de
  cada preset sai em `GET /__ff_motion/<name>.gif`; nome fora da lista de presets (inclusive `../`) é 404.
- **Escolher um preset** não tem rota própria: o inspetor chama `POST /api/clips/<id>` com
  `{attributes: {"data-enter": "<texto>" | null}}` (idem `data-exit`, `data-emphasis`, `data-camera`). O texto
  passa pelo contrato antes de gravar (`E_MOTION_PRESET_UNKNOWN`, `E_CONTRACT_INVALID` com `hint`; arquivo
  intacto na falha), e a escolha entra no histórico, então Ctrl+Z desfaz. O cliente só escreve parâmetros que
  diferem do default do preset (`subir dur=0.8`); trocar de preset preserva `dur`, `at` e `curve` que o
  novo preset aceita e descarta o resto.
  O campo **Início (at)** permite editar a âncora temporal dos presets que a aceitam (§7b.5); vazio restaura o padrão. A validação do contrato recusa valores inválidos sem alterar o arquivo ou o histórico.
- **Transição entre clips adjacentes** (`POST /api/clips/<id>/transition`, corpo `{preset, dur, params?}`,
  `<id>` é o clip B que entra). `preset` é o nome de um preset de transição (`dissolver`, `cortina`, `empurrar`,
  `zoom`, `iris`) ou `null` para remover; `dur` (> 0, segundos) é a sobreposição e `params` os parâmetros do
  preset (`dir`...; sem `dur` nem `at`, §7b.10). A escrita é uma só e atômica sobre o clip B: `data-transition`
  recebe `<preset> [chave=valor ...]` e `data-start` recebe `<id de A> - <dur>`. A é o clip da raiz que termina
  exatamente onde B começa (tolerância de 1 µs) ou, se B já tem transição, o que o `data-start` de B
  referencia. Se A não tem `data-clip-id`, ele ganha um id explícito (`clip-N`) no mesmo patch, porque o id
  automático (`div#1`) não é referenciável. `preset: null` volta a `data-start="<id de A>"` (B adjacente a A, na
  duração original de A) e tira `data-transition`; sem transição para remover, nada muda e nada entra no
  histórico. Mudar só o `dur` só desloca B: o resto da timeline que referencia o fim de B anda junto, e clips
  com início absoluto não se movem. Falhas: B sem nenhum clip terminando onde ele começa (inclusive o
  primeiro clip, ou B dentro de sub-composição) é `E_TRANSITION_GAP`; `preset` que não é de transição, `dur` ≤ 0
  e parâmetros ilegíveis são `E_ATTRIBUTE_INVALID` (corpo sem `preset` string ou `null`: `E_BODY_INVALID`); o que o
  contrato recusa depois da escrita (sobreposição maior que A ou B, `dir` inválido) é `E_CONTRACT_INVALID` com os
  diagnósticos. Todas respondem 400 e deixam o arquivo intacto; o sucesso entra no histórico (Ctrl+Z desfaz).
  O inspetor mostra a seção "Transição" só quando B já tem transição ou há um clip da raiz encostado nele, e a
  timeline desenha uma faixa hachurada de largura `dur` no começo da barra de B; clicar nela seleciona B e leva
  à seção. Ao criar, a duração inicial é 0,5 s ou metade da duração do menor dos dois clips, o que for menor;
  o servidor continua validando a composição completa.

- **Keyframes** (`POST /api/clips/<id>/keyframes`, corpo `{op, time, ...}`). Edita o `data-keyframes` (§7b)
  do próprio clip, nunca o de filhos. `time` é local ao clip (0 = início do clip), em segundos, arredondado
  a milissegundos; dois pontos a menos de 0,0005 s são o mesmo ponto. Após aparo, a edição de volume é recusada com `E_KEYFRAME_PROP` enquanto a âncora estiver deslocada; mover ou remover um ponto com volume também é recusado. O tempo visual é relativo ao início visível: o servidor soma `data-animation-elapsed` para editar a âncora original e preserva os pontos fora do trecho. Na listagem, somente pontos dentro do trecho são projetados em tempo visível. Operações:
  - `add` `{time, prop, value?, curve?}`: cria o ponto (ou acrescenta a propriedade a um ponto que já existe
    naquele tempo). Sem `value`, o valor é o que a animação já produz naquele instante
    (`sampleTracks`; volume: interpolação linear dos pontos de volume, senão o `data-volume` do clip, senão 1;
    propriedade sem animação: o valor neutro, como `opacity` 1 e `x` 0). Propriedade já presente no tempo é
    `E_KEYFRAME_EXISTS`.
  - `move` `{time, to}`: leva o ponto inteiro (todas as propriedades) para `to`. `to` ocupado é
    `E_KEYFRAME_EXISTS`; `to` igual a `time` não muda nada.
  - `remove` `{time, prop?}`: sem `prop` apaga o ponto; com `prop` tira só essa propriedade (e a `curve`
    quando não sobra propriedade visual). Ponto vazio some; lista vazia remove o atributo.
  - `edit` `{time, prop?, value?, curve?}`: troca o `value` de `prop` e/ou a `curve` (`null` remove a curva).
    Precisa de `value` ou `curve`, senão `E_ATTRIBUTE_INVALID`.
  Falhas: ponto ou propriedade que não existe é `E_KEYFRAME_NOT_FOUND`; `prop` fora de
  `opacity x y scale scaleX scaleY rotate blur clip volume zoom focusX focusY` é `E_KEYFRAME_PROP`; `time`
  fora de `[0, duração]` é `E_KEYFRAME_OUT_OF_RANGE`; `data-keyframes` ilegível é `E_ATTRIBUTE_INVALID`; corpo
  malformado é `E_BODY_INVALID`; o que o contrato recusa depois da escrita (valor fora da faixa, curva
  desconhecida, sobreposição com `data-enter`/`data-exit`, `E_MOTION_OVERLAP`) é `E_CONTRACT_INVALID` com os
  diagnósticos. Todas respondem 400 e deixam o arquivo intacto; sucesso devolve `{ok, duration, diagnostics,
  history}` e entra no histórico com o rótulo `keyframe <id>` (Ctrl+Z desfaz, um passo por operação). Sem
  mudança de conteúdo, nada entra no histórico.
  O atributo é regravado em JSON canônico com aspas simples (`data-keyframes='[...]'`), um ponto por tempo e
  chaves na ordem `time, volume, opacity, x, y, scale, scaleX, scaleY, rotate, blur, clip, zoom, focusX, focusY,
  curve`; `scale` vale como `scaleX` + `scaleY`. Em `GET /api/composition`, `keyframes` é essa lista unificada
  (`[{time, ...props, curve?}]`, com os pontos de volume e os visuais do próprio clip fundidos por tempo) e
  `descendantKeyframeTimes` traz os tempos locais dos keyframes de elementos internos, só leitura.
  Ao adicionar escala uniforme sem valor, o Studio recusa a operação se as escalas X e Y amostradas diferirem; o usuário pode informar um valor ou adicionar cada eixo separadamente.
  `hasKeyframes` segue sendo "tem `data-keyframes` com volume" (compatibilidade). Valores entre dois pontos
  com unidades diferentes (`clip`, `x` em `%` e `px`) ficam no valor inicial até o fim do segmento.
  O inspetor tem a seção "Keyframes" (seletor de propriedade, "Adicionar no playhead", lista de pontos, campos
  de valor e curva, "Remover keyframe"); o seletor oferece escala uniforme e escala X e Y independentes; editar ou remover um eixo de escala uniforme preserva o outro. A timeline desenha um losango por tempo no `lane` do clip (cinza e só
  leitura para os de elementos internos). Atalhos: `K` adiciona no playhead (arredondado ao frame) a
  propriedade escolhida; arrastar um losango é `op: "move"` ao soltar (arredondado ao frame); Delete/Backspace
  com um losango selecionado é `op: "remove"` e nunca apaga o clip. A seleção é descartada ao trocar de clip e
  após desfazer/refazer se o ponto deixou de existir.

- **Excluir** (`POST /api/clips/<id>/delete`, corpo `{}`; atalho Delete/Backspace e botão "Excluir"). Remove o
  clip e o que estiver dentro dele. Clips que começavam no fim dele (`data-start="<id>"` ou `"<id> + x"`)
  ganham `data-start` absoluto igual ao instante em que já começavam: nada mais se move. Se um desses clips
  era a segunda ponta de uma transição com o excluído (`data-transition`, §7b.10), a transição sai junto com o
  parceiro (`data-transition` é removido) e o clip mantém o mesmo início. Exige `data-clip-id` explícito e clip
  de topo deste arquivo (`E_DELETE_UNSUPPORTED`, com a dica "edite o arquivo da sub-composição" ou "dê
  data-clip-id a <id>"). Também é `E_DELETE_UNSUPPORTED` quando o início de quem o referencia teria de ser
  calculado atravessando escopos: a referência resolve por id no arquivo todo, mas o número que sai é do
  escopo de quem referencia (referenciador dentro de sub-composição, ou referência a um filho do clip
  excluído). Id inexistente ou sem `data-clip-id` é `E_CLIP_NOT_FOUND`. Excluir o único clip de uma raiz sem
  `data-duration` deixa a duração indefinida e responde `400 E_CONTRACT_INVALID` com o arquivo intacto. A linha
  do clip some inteira, sem deixar vazio. Sucesso devolve `{ok, id, duration, history}` e entra no histórico
  como `excluir <id>` (Ctrl+Z restaura o arquivo byte a byte). Delete/Backspace só exclui o clip quando
  nenhum keyframe está selecionado; com um keyframe selecionado apaga só o keyframe. O botão fica desabilitado
  sem seleção ou com clip não editável, e após excluir a seleção é limpa.

O aparo inicial do parceiro de saída pode invadir a sobreposição mantendo a fase da transição por meio da janela original e da distância validada ao parceiro. Referenciadores sem ID explícito são recusados. Transições entre outros clips não impedem o aparo de motion independente.

- **Aparar o início** (`POST /api/clips/<id>/trim`, corpo `{start}` em segundos da timeline da raiz; arrastar a
  borda esquerda da barra, `.resize-handle-start`). Move só a borda esquerda: o fim do clip fica parado.
  Com `delta = start - início atual`, grava `data-duration = fim - start`; `data-start` vira `seconds(start)`
  (início absoluto) ou `"<ref>"` + o deslocamento antigo somado a `delta` (início por referência); em
  `<video>`/`<audio>`, `data-offset` avança `delta × data-playback-rate` (o quadro que estava sob o novo início
  continua sob ele; `data-fade-in` não muda). Como o fim não muda, quem começa no fim do clip
  (`data-start="<id>"`) não se move. Motion preserva duração e fase por meio da âncora de animação; extensão
  anterior ao início original, automação de volume e transições são recusados quando não há equivalência segura.
  Keyframes visuais próprios e de descendentes mantêm os pontos e a âncora original, inclusive em aparos sucessivos. A edição visual e os pontos visíveis usam a conversão da âncora; o volume usa tempo local do áudio.
  Erros (400, arquivo intacto): `E_TRIM_OUT_OF_RANGE` quando `start < 0`,
  `start > fim - 1/60 s` ou o `data-offset` resultante ficaria negativo (a mídia não tem material antes do
  começo da fonte; a mensagem diz o início mais cedo possível); `E_TRIM_UNSUPPORTED` para clip dentro de
  sub-composição, clip que contém outros clips, clip com keyframes de volume, transição sem equivalência segura e clip sem início e fim resolvidos (dica
  "declare data-duration"). Sucesso devolve `{ok, id, duration, history}` e entra no histórico como
  `aparar <id>` (Ctrl+Z restaura o arquivo byte a byte). Na timeline a alça só aparece em clip editável sem
  filhos nem automação de volume; durante o arrasto a barra para em 0, na borda da fonte (mídia) e a 0,1 s do
  fim, e o início é arredondado ao frame. O `data-offset` é calculado pelo servidor e a Studio recarrega a
  composição ao soltar.

- **Excluir seleção múltipla (EDT-120).** Delete envia `POST /api/clips/delete-batch` com `{ids}` distintos e não vazios. O servidor calcula todas as exclusões em memória, valida o contrato e grava uma única versão; erro ou conflito detectado preserva o arquivo. Um Ctrl+Z restaura o conteúdo anterior inteiro. As mesmas restrições e ajustes de referências da exclusão individual se aplicam a cada clip.

- **Copiar/colar/duplicar** (`POST /api/clips/<id>/duplicate`, corpo `{}`, e `POST /api/clips/<id>/paste`, corpo
  `{at}` em segundos; atalhos Ctrl+C, Ctrl+V no playhead e Ctrl+D logo depois do original, só com o foco fora de
  campos de edição e um clip editável selecionado, no caso de copiar e duplicar). Copia o elemento inteiro, com
  os filhos, para logo depois do original no arquivo (mesmo pai, mesma indentação). A cópia ganha
  `data-clip-id` novo (`clip-N` livre, escolhido pelo servidor) e `data-start` absoluto: `duplicate` usa o fim
  do original, `paste` usa `at`. Todo descendente com `data-clip-id` passa a `<novo>-<antigo>`, e os
  `data-start` de dentro da cópia que apontavam para um clip renomeado seguem o novo id (com o mesmo
  deslocamento); referência para um clip fora da cópia fica como está. Como o id exato vale sobre a leitura
  `id - n` (EDT-75), `data-start="clip-9-g1"` resolve para o fim de `clip-9-g1`. `data-enter`, `data-exit`,
  `data-keyframes`, `data-volume` e os demais atributos locais ao clip vêm junto. Nenhum outro clip se move
  nem muda. Avisos (`warnings`, a cópia é feita mesmo assim): `id HTML duplicado: <x>` para cada atributo HTML
  `id` copiado (o arquivo fica com dois elementos com o mesmo `id`; seletores CSS por `[data-clip-id="x"]` ou
  por `id` do autor também não alcançam a cópia, e o autor decide o que fazer) e `transição não copiada` quando
  a raiz tinha `data-transition`: a cópia começa em instante absoluto e deixaria de encostar no parceiro
  (`E_TRANSITION_PARTNER`), então o atributo não é copiado; uma transição entre dois filhos da cópia continua
  válida, porque as referências internas foram renomeadas. Erros (400, arquivo intacto): `E_COPY_UNSUPPORTED` para
  clip aninhado em sub-composição (só clip de topo; um host de sub-composição por `data-composition-src` pode
  ser copiado e a cópia aponta para o mesmo arquivo, que não é duplicado), `E_COPY_OUT_OF_RANGE` para `at < 0`
  ou não finito, `E_AMBIGUOUS_CLIP` quando algum id novo já existe, `E_CLIP_NOT_FOUND` para id inexistente ou sem
  `data-clip-id` explícito (em `paste`, a mensagem é "o clip copiado não existe mais"). Sucesso devolve
  `{ok, id, duration, warnings, history}` e entra no histórico como `duplicar <id>` ou `colar <id>` (Ctrl+Z
  restaura o arquivo byte a byte). Para casos complexos, copiar guarda a referência e informa isso: se o original for excluído ou editado antes de colar, vale o que existir na hora de colar. Depois de colar ou
  duplicar a cópia fica selecionada e os avisos aparecem no painel de ferramentas.

  **Duplicar grupo (EDT-117).** O botão Duplicar grupo e Ctrl+D duplicam todos os membros vinculados da raiz.
  A cópia começa no fim do grupo, preserva intervalos relativos, faixas, mídia e animações e ganha um vínculo
  próprio. As referências entre membros, incluindo transições, passam a apontar para as cópias.
  Referências de início para fora do grupo viram tempos absolutos, desde que não sejam o parceiro de uma
  transição. Transição de entrada com parceiro externo, duração fixa sem espaço e revisão desatualizada
  recusam a operação antes de gravar. A API usa a mesma rota de duplicação com `{revision}` e retorna
  `ids` com as cópias em ordem de documento. Desfazer e refazer aplicam a duplicação inteira. A duplicação
  usa o markup autoral do clip, sujeito às mesmas observações sobre seletores CSS e IDs HTML acima.

- **Zoom da timeline** (EDT-45; só cliente, nada é gravado no arquivo). A timeline é desenhada em px:
  `px = segundos × state.pxPerSecond`. O zoom mínimo é "ajustar" (a composição inteira na largura visível,
  sem rolagem horizontal) e acompanha o redimensionamento da janela; o máximo é `fps × 48` px/s, isto é,
  1 frame = 48 px. Controles: botões `−`, `+` e "Ajustar" (`#zoomOut`, `#zoomIn`, `#zoomFit`), indicador
  `#zoomLevel` ("N px/s" ou, no nível de frame, "1 frame = N px"), teclas `=`/`+` e `-` (só com o foco fora de
  campos de edição) e Ctrl+roda, que dá passos de ×1,15 e mantém parado o instante sob o ponteiro. A régua
  (cabeçalho fixo no topo) mostra só os tiques da janela visível e escolhe o passo pelo zoom: de 1 s ou mais
  até frames; no nível de frame (≥ 8 px por frame) os rótulos são `s:ff`. Mover e redimensionar clips
  alinham ao frame (ver "Faixas"); o diamante de keyframe sempre alinha ao frame.
  O playhead é desenhado em px e, com ele em movimento (tocando ou arrastado no player), a timeline rola
  para mantê-lo visível.
  Clicar na régua, numa faixa ou no corpo de um clip pausa o preview no quadro mais próximo da posição clicada,
  considerando o zoom e a rolagem. O clique no corpo do clip também o seleciona. Arrastar continua editando o clip.
- **Faixas** (EDT-44). A timeline agrupa os clips em linhas por (tipo, `data-track`): vídeo/imagem (`V`), texto
  (`T`) e áudio (`A`); `data-track` ausente vale 0. O bloco visual vem primeiro, da faixa maior (por cima) para
  a menor, e em empate o texto fica acima do vídeo; o bloco de áudio vem abaixo, em ordem crescente. Rótulos
  `V2`, `T3`, `A0`. Clips que se sobrepõem na mesma linha ocupam sub-raias (só visual, nada é gravado). As
  zonas "+ nova faixa" (acima do bloco visual e abaixo do de áudio) criam `maxVisual + 1` / `maxAudio + 1`.
  Arrastar um clip para outra linha grava `data-track`, e o tempo da mesma soltura (`data-start`) vai no mesmo
  patch, então Ctrl+Z desfaz os dois de uma vez. Clip visual só solta em linha visual (ou na zona nova de
  cima) e áudio só em linha de áudio; destino inválido deixa a faixa como estava. Ao mover, redimensionar a
  borda direita e aparar a borda esquerda, as bordas grudam (ímã) no playhead, em 0, no fim da composição e nas
  bordas dos outros clips quando a distância é de até 8 px na tela (`8 / state.pxPerSecond` segundos, então
  vale em qualquer zoom); uma linha vertical (`.snap-guide`) marca o alvo. Alt desliga o ímã. Sem ímã o tempo é
  arredondado ao frame (`roundToFrame`) em qualquer zoom. Colar e duplicar (EDT-43) clonam o clip original, então
  a cópia fica na mesma faixa dele; só um clip novo (bloco de título/legenda) nasce em `maxVisual + 1`, com
  `position:absolute` no `style`.
- **Camada sem efeito**: depois de carregar o preview, o Studio lê `getComputedStyle(el).position` dos clips com
  `data-track` no iframe; se o elemento está `static` (e o pai não é flex/grid) a barra mostra ⚠ com o título
  "camada sem efeito: elemento não posicionado". É aviso de UI, nada bloqueia nem é gravado.
- **Waveform** (`GET /api/waveform/<id>`, EDT-45). Para clip `editable` de vídeo/áudio com som devolve
  `{digest, peaksPerSecond: 100, duration, peaks}`: `digest` é o sha256 do arquivo de mídia, `duration` os
  segundos de áudio decodificados e `peaks` um inteiro 0–255 por centésimo de segundo (máximo do módulo da
  amostra; áudio mono a 8 kHz extraído pelo FFmpeg). O cache fica em `cache/waveform/<digest>.v1.json` sob o
  `FRANKFRAMES_HOME` (ou `vendor/`). O digest é recalculado para cada solicitação, mesmo que tamanho e data sejam iguais. A identidade e os tempos
  do arquivo são verificados durante o cálculo e a análise; uma mudança interrompe a solicitação antes de usar
  ou publicar picos incompatíveis. Em cache frio, o conteúdo é conferido novamente após a extração.
  O cache é gravado de forma atômica (arquivo temporário + rename) e um JSON
  corrompido ou de formato inesperado falha alto com `E_WAVEFORM_FAILED` e a dica de apagar o arquivo, nunca
  vira cache vazio. Erros: `404 E_CLIP_NOT_FOUND`, `400 E_WAVEFORM_UNSUPPORTED` (clip sem mídia de
  vídeo/áudio), `422 E_WAVEFORM_NO_AUDIO` (arquivo sem faixa de áudio) e `500 E_WAVEFORM_FAILED`. No cliente,
  uma busca por fonte de mídia (`state.waveforms`) alimenta um `<canvas>` por clip com som, que cobre só a
  parte visível da barra e é redesenhado em `requestAnimationFrame` ao rolar ou dar zoom; a forma de onda
  acompanha `data-offset` e `data-playback-rate`, então aparar o início a desloca junto com o clip. Falha vira
  uma faixa hachurada na barra com o código no `title`.

- **Exportar** (EDT-46; `GET /api/export` → `{job, jobs, defaults}`, `POST /api/export {preset, codec, output,
  overwrite, enqueue}`; botão Exportar). Renderiza o arquivo **salvo** com o mesmo pipeline e as mesmas guardas de licença do
  `frankframes render` (`render-guard.ts`: build LGPL, H.264 só com `FRANKFRAMES_ALLOW_H264=1`). `preset` é `draft`,
  `standard` ou `high`; `codec` é `av1` (padrão), `vp9` ou `h264`; `output` é relativo à pasta da entrada ou
  absoluto, não contém caractere NUL e termina em `.mp4` (av1/h264) ou `.webm` (vp9), senão `400 E_EXPORT_OUTPUT_INVALID`; o padrão
  (`defaults.output`) é `out/<nome>.mp4` do diretório atual. O destino é digitado no formulário, sem seletor nativo;
  permissões e outras restrições do sistema de arquivos podem causar falha durante o render. Contrato inválido bloqueia com `400 E_CONTRACT_INVALID`
  e os diagnósticos, sem criar job; erro da guarda de licença sai com o código dela (`400`). Destino existente sem
  `overwrite: true` é `409 E_EXPORT_EXISTS`. Um render por vez. Com um job ativo, outro pedido sem `enqueue: true`
  retorna `409 E_EXPORT_BUSY`. A resposta é
  `202 {id, output}`; o estado (`queued|running|done|failed|canceled`, `stage`, `percent`, `message`, `output`, `warnings`,
  `error` com o payload de `render --json`, `result`) chega por `/api/events` como `event: export` e em
  `GET /api/export`. **Cancelar** (`POST /api/export/cancel`) interrompe FFmpeg e captura, apaga temporários e a saída
  parcial e responde só depois da limpeza (`409 E_EXPORT_IDLE` se não há export rodando); o job termina `canceled`.
  **Abrir pasta** (`POST /api/export/reveal`) mostra o arquivo no gerenciador do sistema (`explorer.exe /select,` no
  Windows, cujo código de saída 1 não é erro; `open -R` no macOS; `xdg-open` da pasta no Linux) e só vale com o job
  `done` (`409 E_EXPORT_NOT_DONE`; falha ao abrir é `500 E_REVEAL_FAILED`). As rotas de export não entram na fila
  de escrita (não tocam o arquivo da composição); fechar o Studio cancela o export em andamento. No cliente o botão
  fica desabilitado com edição pendente ou inspetor sujo ("aplique as alterações antes de exportar"); com export
  rodando mostra o percentual e reabre o progresso. Substituir um arquivo pede confirmação no diálogo.

  **Fila da composição (EDT-146).** Durante um render, **Novo export** abre a configuração e **Adicionar à fila** guarda
  o destino, preset, codec, modo de aceleração e intervalo. A fila segue a ordem de admissão depois que cada render
  libera seus recursos. `jobs` lista os itens desta sessão, inclusive os terminados. `job` mantém o ativo ou o último
  que começou. O seletor do diálogo abre cada relatório. As rotas POST de cancelamento, abertura e revelação aceitam
  `{id}` de um job. O cancelamento de um item em espera é imediato. Fechar o Studio cancela a fila e aguarda a limpeza
  do job ativo. Se o CEF anterior não confirmar encerramento, o Studio sinaliza a falha e pede reabertura antes de
  aceitar outros renders. A cópia para iPhone é iniciada diretamente quando a fila termina.

  Na admissão, o Studio recusa destino que corresponda a uma mídia local de áudio ou vídeo da composição ou de suas subcomposições, inclusive por caminho real ou hard link existente, mesmo com substituição autorizada. O produtor também verifica as mídias resolvidas antes de preparar o render e novamente antes da publicação, inclusive no CLI. Não há exclusão atômica contra alterações externas entre a última verificação e o rename.

  A revisão de um pedido com `enqueue: true` inclui o HTML da entrada, as subcomposições e o CSS local incorporado no
  momento da compilação. Se esses arquivos mudarem antes da execução, o item falha com `E_EXPORT_STALE`. A sondagem
  estrita e o render usam os textos verificados. Mídias, fontes e outros recursos carregados externamente continuam
  referenciados pelos seus caminhos. Um destino de outro item ativo ou em espera é recusado com
  `E_EXPORT_DESTINATION_RESERVED`. Sem autorização de sobrescrita, a publicação enfileirada usa hard link no diretório
  de destino e falha com `E_EXPORT_EXISTS` se outro processo ocupar o nome durante o render. Esse modo exige suporte
  a hard links no sistema de arquivos do destino, como NTFS.

  **Legendas em arquivo separado (EDT-146).** No diálogo de exportação, escolha uma faixa editável de topo e baixe
  seu SRT. `POST /api/export/srt` recebe `{hostId, revision, frameRange?}` e devolve `{srt, reimportable}`.
  O SRT tem o nome-base do vídeo digitado no formulário e usa o texto salvo. Com o vídeo completo, os tempos seguem
  a composição. Na seleção, o início do trecho vira zero e cada legenda é limitada à janela visível do host e da
  composição. A saída usa precisão de milissegundos. Uma seleção sem legendas retorna `400 E_CAPTIONS_EMPTY_RANGE`;
  uma revisão antiga retorna `409 E_SOURCE_STALE`. A operação lê HTML e gera texto, sem criar job de render.

  **Gravar legendas no vídeo (EDT-146).** Este controle vem marcado. Desmarcá-lo envia `omitCaptions: true` à
  sondagem, ao render e à fila. Os hosts de subcomposições com a meta `frankframes:captions` ficam transparentes
  no HTML compilado da exportação. Os tempos e a geometria permanecem disponíveis para a composição. O arquivo-fonte
  e a prévia continuam com as legendas visíveis conforme a edição. A opção se aplica às faixas geradas pelo
  FrankFrames, inclusive referências aninhadas, e o seletor para baixar SRT lista as faixas editáveis de topo.

  **Taxa alvo de vídeo (EDT-146).** A exportação AV1 com CEF/Vulkan estrito aceita `targetVideoBitrate` em
  bits/s inteiros, de 1 a 536.870.911. O limite protege o buffer de quatro vezes a taxa do encoder. A sondagem
  aceita o mesmo campo para AV1 e o produtor confirma a taxa na execução. O encoder continua em VBR, com pico
  configurado em duas vezes o alvo, sujeito à GPU e ao driver. O Studio exibe Mbit/s e estima o tamanho a partir
  da duração escolhida, da taxa alvo e de AAC a 192 kbit/s. A presença de áudio, o VBR e o contêiner podem alterar
  o resultado. Deixar o campo vazio preserva a taxa automática do preset.

  **Resolução do arquivo (EDT-146).** Exportação AV1 com CEF/Vulkan estrito e sua sondagem aceitam `outputSize`
  com `width` e `height` pares de 2 a 8.192 pixels por eixo, sujeito à resolução do encoder instalado.
  CEF e o compositor mantêm o canvas e as coordenadas autorais. O último filtro Vulkan encaixa a imagem inteira
  na resolução pedida, com pixels quadrados e barras quando a proporção difere. O preset automático calcula a
  taxa a partir da resolução codificada. O relatório concluído mostra `result.outputSize`. O tamanho escolhido
  fica com o item da fila. Sem `outputSize`, o render usa a resolução da composição.

  **FPS do arquivo (EDT-146).** Exportação AV1 com CEF/Vulkan estrito e sua sondagem aceitam `outputFps`
  como razão `{num, den}` entre 1 e 240 FPS, com inteiros positivos de 32 bits. Por exemplo, 29,97 usa
  `{num: 30000, den: 1001}`. A seleção continua na grade original da timeline. Com outro FPS, a captura
  avalia as camadas a partir do tempo de entrada exato, sem arredondá-lo à grade de saída. O vídeo de
  origem mantém as amostras da grade autoral, selecionadas ou repetidas pelo grafo conforme a nova cadência.
  O áudio conserva a janela de tempo original. A contagem do MP4 cobre toda a janela, arredondando para cima
  quando há quadro final parcial. O relatório exibe `result.outputFps` e mantém `durationSeconds` como duração
  da janela. Sem o campo, preserva-se o FPS da composição.

  **Perfil de cor (EDT-146).** Exportação AV1 CEF/Vulkan estrita e sua sondagem aceitam
  `outputColorProfile: "rec709"`. O filtro final converte matriz, primárias e transferência para Rec.709 SDR
  em faixa limitada antes do encode Vulkan. O mux atualiza a sinalização do cabeçalho AV1 e a do MP4
  em cópia de stream. A fila guarda a opção e o relatório exibe o perfil efetivo. O perfil ausente preserva
  a saída legada. A escolha de saída não muda o tratamento de cor das fontes na timeline.

  **Capa AVIF (EDT-146).** O diálogo inicia no quadro do cursor e permite informar outro quadro pelo índice
  da timeline. `POST /api/export` recebe `coverFrame` no lugar de `frameRange` e requer AV1 com CEF/Vulkan estrito,
  preset e destino `.avif`. A capa aceita resolução, perfil de cor e ocultação das legendas da mesma forma que o
  vídeo. O produtor captura e codifica um quadro, sem mixar áudio, e empacota o pacote AV1 em AVIF. A sonda
  de formato do mux usa AV1 CUVID com saída CUDA quando precisa abrir o decodificador. O job `kind: "cover"`
  usa a mesma fila, revisão, cancelamento e publicação atômica sem sobrescrita por padrão. O relatório mostra
  o quadro escolhido e abre a imagem pelo aplicativo associado ao AVIF no sistema.

  **Composições gráficas em CEF/Vulkan.** O mesmo modo estrito atende composições sem vídeo com
  helper que anuncie `FF_CEF_HTML_ONLY_V1`. Há um único passe de captura e o grafo codifica a textura
  HTML na GPU. Quando o documento é transparente, o viewport recebe o branco da captura integral.
  A trilha de áudio continua a partir do mix da timeline. Se a composição não tem vídeo na timeline,
  vídeo e mídia incorporada na página são recusados explicitamente. O Studio pede atualização quando
  a capacidade de captura gráfica falta no helper.

  A sondagem de encode Vulkan transfere uma textura de teste NV12 de 32 × 32 por quadro e usa
  libplacebo para obter as dimensões solicitadas já na GPU. São 18.432 bytes de pixels NV12 de entrada
  para 12 quadros, em vez de 37.324.800 no caso nominal de uma sonda de 1920 × 1080. A conta compara
  o payload dos pixels de entrada, sem contabilizar alinhamento ou tráfego interno do driver.

  **Lote de sequências (EDT-146).** `GET /api/export/sequences` lista as composições HTML na pasta da
  entrada e em `sequences/`, com a revisão, sugestão de destino e marcas I/O quando salvas. A lista ignora
  arquivos sem raiz de composição e subcomposições de legenda. Os destinos sugeridos preservam a hierarquia
  dos arquivos em `out/`. `POST /api/export/batch` recebe `{options, items}` e usa a mesma fila serial.
  Cada item contém `sequence` (ID da lista), `output`, `revision?` e, quando desejado, `useSelection: true`
  ou `frameRange`. Sem intervalo, exporta a sequência inteira. Destinos relativos têm como base a pasta
  da entrada aberta. As opções compartilhadas seguem o contrato de exportação e o padrão do lote é AV1
  com CEF/Vulkan estrito. O retorno 202 contém `results` na ordem do pedido, com `{sequence, id, output}` ou
  `{sequence, error}`. O lote recusa a reutilização de um destino entre itens admitidos. Cada sequência
  conserva sua própria revisão de entrada. Cancelamento e erros comuns afetam apenas o item correspondente.

As escritas são serializadas: duas edições nunca intercalam leitura e gravação do mesmo arquivo.

## 9e. Linha de comando: ajuda

`--help` e `-h` em **qualquer posição** da linha de comando de **qualquer** subcomando (`lint`, `render`, `frames`,
`generate`, `preview`, `reframe`, `studio`, `transcribe`, `captions`, `models`, `blocks`, `gallery`, `init`, `doctor`, `setup`,
`upgrade`, `skill`, `browser`, inclusive com ação, como `blocks add --help`) mostram a ajuda geral no stdout e saem
com 0 **antes de qualquer efeito**: nenhum arquivo é criado ou alterado, nenhum servidor sobe, nenhuma rede é
usada. A lista de subcomandos fica em `packages/cli/src/help.ts` (`COMMANDS`) e é a mesma que o despacho usa para
reconhecer o comando; um teste varre essa lista e roda cada um com `--help` e `-h` num diretório vazio.

## 10. Compatibilidade

Composições escritas para outro framework entram por um **importador separado** (`compat-*`), que traduz
nomes no parsing. O núcleo não ganha um segundo nome para o mesmo conceito, nem modo "congela em t=0".

Composições sem atributos de motion (§7b) compilam exatamente como antes: o compilador não grava
`data-ff-motion` e o runtime de motion não cria animação. Pontos de `data-keyframes` só com `volume`
continuam idênticos: mesmo `RawClip.keyframes`, mesma mixagem, nenhum alvo de motion.

## 11. Variáveis

Uma composição pode ser um **modelo**: os pontos que mudam de uma versão para outra são marcados no HTML e
recebem valor na hora do render (`render --batch`, `RenderOptions.vars`; ver `docs/batch.md`). Sem `vars`, nada
muda: o valor autoral fica e os atributos abaixo são inertes.

1. **Marcar texto.** `data-var="titulo"` troca o texto do elemento pelo valor de `titulo`, com escape de `&`, `<`
   e `>` (o valor é sempre texto, nunca HTML). O elemento só pode conter texto (ou nada): filho elemento ou
   comentário é `E_VAR_INVALID`, e também elemento void/sem fechamento (`<img>`), `<script>` e `<style>`.
2. **Marcar atributo.** `data-var-attr="src:foto; data-duration:tempo"` troca (ou cria) os atributos listados,
   pares `atributo:variável` separados por `;`. O valor é escapado para aspas duplas (`&`, `"`). Os próprios
   Um `data-clip-id` definido por variável é autoral mesmo quando igual ao ID automático; colisões entre elementos de fontes distintas são erros, enquanto instâncias repetidas da mesma fonte e IDs automáticos continuam válidos. Marcadores internos escritos na fonte são descartados.
   `data-var`, `data-var-attr` e qualquer atributo `data-ff-*` são reservados e não podem ser alvo, inclusive em subcomposições e sem valores de variáveis; o mesmo atributo duas vezes no mesmo elemento é
   `E_VAR_INVALID`.
3. **Nome da variável.** `^[A-Za-z_][A-Za-z0-9_-]*$`. Forma inválida (na marcação ou nas `vars`) é
   `E_VAR_INVALID`.
4. **Conferência nos dois sentidos.** Chave usada no HTML e ausente das `vars` é `E_VAR_MISSING` (a mensagem lista
   todas as que faltam); chave das `vars` que nenhum elemento usa é `E_VAR_UNKNOWN` (erro de digitação não passa
   calado). Os valores das `vars` são texto; qualquer outro tipo é `E_VAR_INVALID`.
5. **Ordem.** As variáveis entram **depois** de as sub-composições (§5) serem unidas e **antes** do contrato (§3, §7):
   um `data-duration`, `data-start` ou `data-fps` trocado por variável é o valor que o contrato resolve, e
   `data-var` dentro de uma sub-composição vale como no arquivo principal. Todo o resto do arquivo (comentários,
   indentação, ordem dos atributos) fica como o autor escreveu.
   IDs substituídos também determinam a identidade e as referências de cada instância; IDs vazios usam o ordinal
   automático do arquivo de origem.
6. **Erros.** `E_VAR_MISSING`, `E_VAR_UNKNOWN` e `E_VAR_INVALID` são códigos de render com `stage: "compile"`, saem em
   `render --json` e bloqueiam o render antes de abrir o Chrome. `E_BATCH_INVALID` (arquivo de lote malformado) é do
   lote, não de uma composição.
7. **Lint.** O lint não valida `data-var`/`data-var-attr`: as variáveis só existem na hora do render, quando há `vars`
   para conferir.


### Studio: navegação por quadro e painéis

O player oferece botões e setas esquerda/direita para buscar o quadro anterior ou seguinte, respeitando os limites da composição. Page Up e Page Down recuam ou avançam a taxa nominal arredondada de quadros (aproximadamente um segundo), fora de campos e controles interativos, sem modificadores e sem alterar o histórico. Home e End buscam o primeiro e o último quadro quando o foco está fora de campos e controles interativos; modificadores preservam sua função habitual. O timecode exibido é não drop-frame, com base na taxa nominal arredondada. O timecode editável aceita horas:minutos:segundos:quadros; Enter busca, Escape cancela, valores além do fim param no último quadro e valores inválidos são sinalizados. Ao perder foco, uma entrada válida é aplicada e uma inválida é descartada. A edição não é sobrescrita durante a reprodução e não aciona atalhos globais. Guias podem ser ativadas no preview. Até 1120 px, Player, Inspetor, Blocos e Timeline são acessíveis por abas; a timeline conserva sua rolagem própria.

Esses atalhos de navegação também funcionam com foco no conteúdo do preview, sem modificadores e fora de campos e controles interativos da composição. A navegação não altera o HTML nem o histórico.

No Studio, os atalhos de histórico, navegação, mixer e bloqueio são ligados ao documento da prévia quando sua interface é criada, sem esperar o carregamento completo de imagens ou outros recursos. A ligação é renovada a cada recarga e não duplica ações.

### Efeitos sonoros do Studio

O Studio apresenta o catálogo local de efeitos, com busca por nome ou categoria, filtro de categoria combinado com a busca, pré-escuta e inserção no playhead. A opção de repetir a pré-escuta começa desligada, acompanha a filtragem e não altera o clip nem o projeto. A busca ignora maiúsculas, acentos e espaços excedentes; todas as palavras devem aparecer no nome ou categoria, em qualquer ordem. A inserção usa a importação de mídia existente, copia o WAV para o projeto e participa do histórico. O controle de volume (0 a 100%) afeta a pré-escuta e o ganho do clip inserido; a cópia WAV permanece intacta e inserção e ganho são um único passo do histórico. `POST /api/media` aceita `volume` entre 0 e 1 somente para áudio. Os sons acompanham a distribuição e não exigem rede.

Ao clicar em **Inserir**, o Studio fixa o quadro e o volume escolhidos naquele instante, mesmo que o carregamento do WAV ou a fila de edição demorem e a pessoa mova a agulha ou altere o volume enquanto espera. A importação geral de arquivos também conserva a posição de início no momento em que os arquivos são entregues à fila; arquivos múltiplos permanecem sequenciais.

O painel informa a origem e os termos de uso dos efeitos originais conforme `PROVENANCE.md`. Esses termos não são incorporados ao WAV copiado nem ao projeto; para distribuição separada da mídia, consulte a proveniência.

Ao iniciar a pré-escuta de um efeito, o Studio pausa as demais pré-escutas do catálogo. Alterar a busca ou a categoria interrompe a pré-escuta antes de atualizar a lista.
Fechar o painel de efeitos também pausa a pré-escuta, sem modificar a composição ou o histórico.

O ducking considera janelas de clips com papel `voice` e ganho efetivo maior que zero. Ganho zero no clip ou mute/ganho zero da faixa elimina sua janela; o conteúdo silencioso de um clip com ganho positivo continua contando como voz. A mesma regra vale no preview e no arquivo exportado.
Janelas de voz sobrepostas ou contíguas são unidas antes do cálculo do envelope, mantendo a música atenuada durante toda a fala contínua.

**Studio — ganho e mix (EDT-136, parcial).** O inspetor mostra ganho linear e em dB (20 log10 do ganho); sem atributo, mostra 0 dB. O ganho zero é silêncio e não tem valor em dB. Editar dB grava `data-volume` linear sem arredondar a conversão; editar ambos os campos ao mesmo tempo é erro. Esvaziar dB não altera o ganho: para silêncio use zero linear. Os papéis existentes controlam o ducking fixo. O mixer oferece normalização de entrega na raiz via `data-audio-normalization="true"` ou `"false"`; ausência equivale a `true`, e outros valores bloqueiam o contrato. A opção integra o histórico e a revisão do projeto, a chave do cache de prévia e o mix da exportação, inclusive intervalos EDT-146. `--no-loudness` continua prevalecendo sobre a opção do projeto. Desligada, não há garantia de LUFS ou true peak.

O inspetor destaca todas as legendas ativas no playhead, inclusive intervalos simultâneos já existentes. A composição gerada posiciona as caixas no mesmo local; por isso a importação de SRT sobreposto continua recusada até haver disposição visual que preserve a leitura de todas.

### Importação SRT no Studio

O botão Importar aceita SRT UTF-8 com índices, tempos `HH:MM:SS,mmm` e texto. Cada cue vira legenda editável em subcomposição gerada por captions, com host no instante zero e tempos do arquivo preservados. Espaços e quebras internos e nas extremidades do texto são preservados na edição, reabertura e exportação; linhas vazias internas são aceitas. Quebras CRLF são normalizadas para LF, e a quebra final do arquivo e a linha vazia separadora não integram o texto. Uma linha vazia seguida de índice numérico e linha de tempo é interpretada como separador de cues: essa mesma sequência dentro do texto é ambígua e não pode ser preservada sem outra convenção. O editor aceita múltiplas linhas; Enter aplica e Shift+Enter insere uma quebra. A importação exige duração resolvida na raiz, fixa ou derivada antes da importação; duração não resolvida é recusada. Cues devem ter início não negativo, fim posterior ao início, estar em ordem sem sobreposição (contato é permitido) e terminar até a duração resolvida, sem arredondamento por FPS. Horários inválidos e intervalos fora desses limites são recusados com diagnóstico e orientação; nenhum tempo é corrigido automaticamente. SRT inválido não altera o projeto. A importação entra no histórico em um passo; desfazer remove o host, mantendo o arquivo gerado no projeto.


No Studio, clique em um clip da timeline seleciona somente ele; Ctrl+clique (ou Command+clique) adiciona ou remove o clip da seleção e busca o quadro clicado. Escape limpa a seleção fora de campos de edição. Os clips selecionados ficam destacados; a exclusão em lote é reversível em um passo. O inspetor e as demais operações atuam no clip principal. Arrastar um membro da seleção move horizontalmente os clips de topo editáveis e resolvidos selecionados, preservando os intervalos e as faixas; o início mais cedo não passa de zero. Arrastar um clip fora da seleção seleciona e move somente ele. O lote envia `POST /api/clips/move-batch` com `{ids, delta, revision}`; o servidor exige IDs distintos, revisão atual e inícios resolvidos não negativos, valida todos os patches antes de gravar e cria um único passo de undo. Referências entre clips que se movem juntos, ou que permanecem juntos, conservam a expressão; referências que atravessam a seleção têm o deslocamento ajustado para preservar os tempos dos demais clips. A conferência e os ajustes abrangem todos os descendentes: apenas os clips de topo selecionados mudam seu início resolvido; os demais conservam seus tempos e referências. O servidor recusa atomicamente com `E_MOVE_RELATIVE` quando não consegue preservá-los com segurança. Falha ou conflito restaura a interface pela origem. A seleção é temporária e não altera o arquivo.

O inspetor identifica os fades como efeitos de áudio, em segundos; valor vazio ou zero os desativa. O inspetor avisa quando um fade informado supera a duração explícita do clip, sem impedir o salvamento nem alterar o valor. Preview e exportação usam os mesmos campos e o mesmo mixer.

No Studio, **Adicionar marcador** marca o frame do playhead; clique seleciona e navega; o botão Remover marcador selecionado, Alt+clique ou Delete remove. A seleção é visual e temporária: permanece enquanto o ponto estiver visível e existir, mas não é gravada no arquivo. Os tempos em segundos ficam no atributo `data-ff-markers` da raiz, como números separados por vírgulas, sem efeito próprio no render. Abrir não grava o arquivo. A edição é atômica, usa revisão do arquivo e participa do histórico undo/redo; conflito é informado e não substitui a alteração externa. Marcadores no mesmo frame não são duplicados. Ao mudar FPS, os tempos originais são preservados; ao reduzir a duração, os pontos fora dela ficam guardados e ocultos até voltarem ao intervalo (EDT-123).

Os botões **Marcador anterior** e **Próximo marcador**, ou `[` e `]` fora de campos de edição, navegam ao quadro marcado estritamente anterior ou posterior. Pontos fora da duração ficam ocultos e são ignorados; sem ponto na direção escolhida, o playhead permanece no lugar. A navegação não altera seleção nem histórico e limita o destino ao último quadro da composição, inclusive em FPS fracionário.

No Studio, **Detectar cenas** analisa o vídeo selecionado no intervalo do clip, considerando offset e velocidade. Na rota NVIDIA Vulkan, o FFmpeg decodifica e reduz os quadros com libplacebo na GPU, aplica `scdet_vulkan` com limiar 10 e retorna metadados ao host. Se uma segunda mudança relevante ocorrer em até 125 ms, uma comparação em Vulkan verifica se a imagem voltou ao plano anterior; no início do intervalo usa o primeiro quadro disponível, desde que seja anterior à mudança. A comparação reduz os quadros em Vulkan e calcula a diferença RGB média em shader; transfere um pacote validado de 16 bytes por par ao host. Candidatos classificados como provável flash começam desmarcados e podem ser selecionados. Um insert muito curto que volta ao plano anterior pode receber a mesma classificação; movimento entre as amostras pode impedir que um flash seja identificado. A heurística também pode perder transições graduais ou indicar movimento como corte. A confirmação da rota depende da identificação do dispositivo e do decodificador Vulkan. Com ausência de GPU comprovada no Linux, a rota CPU reduz os quadros a 160×90 e usa o limiar 0,3; GPU física incompatível ou sondagem inconclusiva produz erro, sem fallback silencioso.

A revisão mostra a rota utilizada e permite buscar cada sugestão na prévia. **Adicionar marcadores** converte os instantes para quadros da composição e salva apenas as escolhas, preserva os marcadores existentes e cria uma edição no histórico. Fechar a revisão cancela a análise pendente. Uma alteração na composição invalida os resultados daquela revisão. Fontes fora da pasta real da composição, inclusive por links, não são aceitas. A análise aceita clips de topo com ID único; clips em subcomposições são recusados com orientação até que sua origem e seus tempos possam ser resolvidos com segurança.

Com **Multicâmera**, selecione um clip de vídeo da composição raiz com áudio e uma segunda câmera da biblioteca. O painel também importa a segunda câmera para a biblioteca sem inseri-la na timeline. **Sincronizar pelo áudio** compara picos de áudio mono em janelas de 10 ms, analisa até os primeiros 30 segundos do trecho principal e procura deslocamentos de até 30 segundos em cada direção. Um deslocamento positivo indica que o mesmo som ocorre mais tarde no arquivo da segunda câmera. Áudio sem correspondência clara pede ajuste manual. A sincronização usa um deslocamento fixo e não corrige deriva progressiva entre relógios das câmeras. O FFmpeg decodifica somente o áudio para essa análise, sem quadros de vídeo nem arquivo de PCM intermediário.

Escolha a câmera inicial e adicione trocas nos quadros do playhead. **Aplicar trocas** divide a imagem em clips de vídeo editáveis e separa a fala inteira da câmera principal em um único clip de áudio. A segunda câmera precisa cobrir todos os intervalos em que aparece. Outras faixas do projeto continuam independentes. A operação usa a revisão da composição e valida as fontes locais antes de gravar uma única edição reversível. Limitações da separação de áudio se aplicam também à multicâmera, como mixers com ganhos diferentes nas faixas de origem e destino. A exportação usa as mesmas rotas de vídeo e áudio da composição.

No inspetor de vídeo, **Interpolação na exportação** grava a qualidade de câmera lenta no clip. Rápida, equilibrada e alta correspondem a `fast`, `medium` e `slow`. O efeito exige AV1 com CEF/Vulkan e suporte do driver ao fluxo óptico NVIDIA. Decodificação, interpolação, composição e codificação de vídeo usam a GPU. O filtro recebe somente o intervalo da fonte daquele clip, com uma cadência de amostragem derivada da velocidade e do FPS de saída. A grade e o intervalo de áudio da exportação continuam sendo os da timeline. O Studio usa proxy interpolado nos clipes compatíveis; nos demais mantém amostragem comum e informa os limites dos efeitos no inspetor. Movimento com oclusões pode criar artefatos, que podem ser conferidos exportando um trecho.

**Redução de ruído** ajusta a intensidade no inspetor do clip de vídeo. A rota AV1 CEF/Vulkan aplica o filtro espacial de redução de ruído na textura do próprio clip, antes da composição com as demais camadas. As opções de recorte, tempo e áudio mantêm a mesma interpretação. A prévia NVIDIA também aplica o efeito em clipes interpolados ou estabilizados compatíveis e em velocidade constante sem estabilização, inclusive com início, offset, FPS fracionários, fase visual e janela de áudio preservadas, sem inversão, congelamento, curva de velocidade, máscara de pessoa, sobreposição especial ou espelhamento. O proxy seleciona e repete os quadros visíveis na mesma grade do render antes do filtro. O inspetor identifica, no manifesto da prévia pronta, se ela usa o proxy do clipe ou se o efeito não aparece; enquanto atualiza ou em caso de erro, informa que não confirmou. Nos demais casos confira o resultado exportado. O proxy usa decodificação e filtro Vulkan e AV1; verificações de imagem podem transferir amostras ao host. A sondagem da rota testa o filtro quando algum clip usa intensidade maior que zero. Redução de ruído geral não é retoque seletivo de pele.

**Estabilização na exportação** ajusta a compensação de tremor translacional e o recorte de segurança. A GPU compara pares de imagens reduzidas e envia ao host uma amostra de 16 bytes por par. A trajetória suave preserva panorâmicas lineares e reinicia em cortes ou quando o movimento é inconclusivo. O compositor aplica a correção na superfície Vulkan antes do recorte autoral e preserva a duração e o áudio. Na intensidade máxima, o recorte de segurança remove 4% em cada borda para cobrir a correção. A correção usa deslocamento global em X e Y e é aplicada na exportação AV1 CEF/Vulkan. Com interpolação aparada, a análise de estabilização mantém a origem e duração da janela original. Um único quadro usa uma estrutura de shader válida com pelo menos dois deslocamentos. O supervisor CEF recusa diagnósticos de falha de compilação ou execução de shader, inclusive quando o processo retorna código zero.

**Remoção de fundo na exportação** usa a máscara local de pessoas do MediaPipe Selfie Segmenter. A intensidade define quanto do fundo descoberto fica transparente. Quando o clip está por cima de um segundo vídeo suportado pelo compositor, a transparência revela esse vídeo. Em um clip sem vídeo inferior, o fundo correspondente escurece até preto. A prévia normal mostra a imagem autoral.

A rota AV1 CEF/Vulkan prepara os mesmos quadros do clip sem baixar pixels ao host. O navegador exige prova de decodificação acelerada e codificação D3D12 para a máscara, que o compositor lê como vídeo AV1 temporário na GPU. O modelo é baixado no primeiro uso e conferido por SHA-256 antes de entrar no cache local. Os pacotes comprimidos transitam pelo host. A máscara mantém a sequência, a janela e a cadência da imagem e não altera a mixagem de áudio. A segmentação foi feita para retratos e pode perder contornos finos, oclusões ou pessoas distantes. Use um trecho exportado para conferir o resultado.

O aceite `node --test packages/cli/test/studio-markers-visual.test.ts` compara preview e quadros renderizados antes, com e após remover marcadores, em uma fixture com transparência e movimento, usando render em software.
Ao redesenhar a régua, o Studio preserva o foco do marcador se ele continuar visível, inclusive para remoção por teclado.

Ao atualizar a composição no Studio, respostas e erros de leituras anteriores a uma leitura mais recente são descartados, inclusive quando chegam após desfazer ou refazer.

Uma edição que deixaria a composição inválida é recusada com `E_CONTRACT_INVALID` e seus diagnósticos antes da verificação dos vínculos; nenhum arquivo é gravado.

### Studio: componentes na timeline (EDT-116, parcial)

Clips com descendentes autorais podem ser expandidos na timeline. Cada linha representa um elemento existente e seleciona o editor de camadas, sujeito à revisão da fonte e ao bloqueio de alterações não salvas. As barras indicam o intervalo do clip para elementos sem tempo independente, inclusive quando têm um `data-clip-id` legado. Clips descendentes com tempo explícito e suas subárvores ficam fora da lista de componentes do pai. Uma pintura decorativa legada sem tempo próprio pode aparecer como Fundo. O arrasto converte o deslocamento pela escala CSS positiva alinhada aos eixos nos ancestrais, inclusive quando vem do motion do cartão. Respostas de camadas não substituem a timeline durante arrastos; seleção exige identidade e revisão atuais. Abrir ou expandir não grava a composição. A função pura `separateStudioBackground(source, ordinal)` do produtor cria explicitamente um filho de fundo independente, sem escrever arquivos. Preserva os atributos e o texto do contêiner, inclusive classe, geometria e animação inline; o filho começa em `left:0;top:0;width:100%;height:100%` e pode ser movido e redimensionado separadamente. Aceita `div` com posição absolute/relative/fixed e `background-color` hexadecimal opaco de 3 ou 6 dígitos ou `rgb()`/`rgba()` com três canais inteiros de 0 a 255 e, para RGBA, alfa de 0 a 1; os demais estilos inline devem pertencer à lista conservadora implementada. Nesse subconjunto inline, folhas de estilo, scripts, manipuladores de evento, propriedades não reconhecidas, prioridades, variáveis CSS e conteúdo aninhado fora do subconjunto indicado adiante são recusados com `E_BACKGROUND_UNSUPPORTED`. O botão Separar fundo chama `POST /api/layers/separate-background` com `id` e `revision`. O Studio valida a revisão e a composição, grava a mudança no histórico e atualiza a prévia. Sem folha de estilo, animações CSS nomeadas não têm keyframes definidos na própria composição.

### Transcrição de fonte no Studio (EDT-130, primeiro passo)

Na transcrição com provedor compatível com OpenAI, tempos ausentes, vazios, negativos ou não numéricos em palavras e segmentos retornam `E_OPENAI_RESPONSE`; eles não são convertidos para zero.

`POST /api/transcribe` recebe `{clipId, provider, language?}`: o ID identifica um clip de áudio ou vídeo com áudio da composição; `provider` é `local`, `groq` ou `openai-compatible`, e é obrigatório; provedores remotos recebem a mídia somente após escolha explícita. O idioma é opcional (código de letras e hífens). OpenAI-compatible usa `OPENAI_BASE_URL` e `OPENAI_API_KEY` do ambiente. A fonte deve ser um arquivo local dentro da pasta da composição, inclusive após resolver links; caminhos absolutos, segmentos ocultos e traversal são recusados. O provedor é resolvido sem download. A resposta inclui `clipId`, `provider`, `text`, `segments` e `words` (lista vazia quando indisponível), com tempos referentes à fonte inteira. Erros incluem código e mensagem; falhas de provedor são sanitizadas. O botão no inspetor solicita a transcrição explicitamente e mostra texto legível, estado de espera sem percentual ou prazo estimado e falhas com orientações disponíveis; respostas de seleção anterior são descartadas. A interface identifica provedores remotos e não altera a composição. A interface também oferece revisão antes da aplicação, ou geração direta após clique explícito em Gerar legendas.

### Studio: nomes de clips (EDT-117)

Clips de topo com ID explícito podem receber `data-ff-label`, texto autoral opcional exibido na timeline e editado no inspetor. Vazio remove o atributo; sem nome, a timeline usa o ID. A edição exige a revisão exibida, preserva IDs e tempos, escapa o valor no HTML e integra undo/redo. Revisão vencida recusa a alteração.

### Studio: formatação por trecho (EDT-118)

**Formatar seleção** aparece nos campos de texto HTML editáveis do clipe e da camada. A seleção aceita fonte do catálogo instalado, tamanho em pixels, peso, cor, cores dos kits de identidade, contorno e sombra. **Limpar estilo do trecho** restaura o estilo herdado no intervalo. Imagens e canvas aparecem como superfícies inteiras, editáveis nos controles da respectiva camada.

`POST /api/clips/:id` e `POST /api/layers` aceitam `textFormat` com uma lista de edições `{index, original, start, end, style}`. A revisão precisa corresponder à exibida. O `index` identifica o campo de texto e `original` é o conteúdo apresentado antes da edição. `start` e `end` são offsets UTF-16 sobre o conteúdo que será salvo nesse campo. Os limites precisam coincidir com grafemas inteiros. `style` aceita `family`, `size`, `weight`, `color`, `stroke: {width,color}` e `shadow: {x,y,blur,color}`. Propriedades ausentes são mantidas. Uma propriedade nula restaura sua herança. `style: null` limpa o estilo do intervalo. Uma edição pode trazer a alteração textual junto da formatação e entra como um único passo no histórico.

O elemento que contém o texto guarda `data-ff-text-format` com índices dos seus nós de texto diretos e listas ordenadas de intervalos. Cada intervalo contém `start`, `end` e `style`. O HTML autoral conserva o conteúdo e suas tags. Ao editar o texto, os grafemas iguais nas pontas conservam o estilo e o conteúdo digitado herda o estilo do ponto editado. O compilador aplica os intervalos dentro das unidades de tipografia já resolvidas. Quebras autorais, âncoras e atraso entre unidades seguem a estrutura do texto. Estilos de fonte e tamanho podem alterar a geometria da linha conforme o layout CSS.

Novas gerações pedem elementos distintos para texto, fundo, borda, ícones e mídia. A saída conserva nomes fornecidos e preenche rótulos de elementos reconhecíveis a partir do texto, título acessível, tipo ou ID. Os blocos `callout-box` e `vertical-callout` oferecem fundo, borda e detalhe editáveis separadamente dentro do cartão animado.

### Criação e reabertura de projetos (EDT-125)

O painel **Projetos** usa caminhos absolutos nesta máquina. **Novo projeto** cria uma pasta exclusiva, `assets/` e `index.html` com 30 fps e proporção 1920×1080, 1080×1920 ou 1080×1080. Uma pasta preexistente é recusada. **Abrir projeto** aceita HTML válido ou uma pasta com `index.html`. O servidor local reutiliza sessões da mesma composição e retorna o endereço para outra aba. Encerrar a instância que iniciou o Studio encerra suas sessões abertas pelo painel.

`GET /api/projects` retorna o projeto atual e os até 20 recentes guardados em `studio-projects` no `FRANKFRAMES_HOME`, incluindo disponibilidade. `POST /api/projects/create` recebe `{path, format}` e `POST /api/projects/open` recebe `{path}`. Ambos retornam `{entry, url}` após abrir a sessão. A API recebe JSON no Studio local. Quando um arquivo foi movido, o caminho anterior é sinalizado como ausente. Abrir o caminho atual registra a nova localização e lê o histórico da pasta.

### Biblioteca de identidade do Studio (EDT-154)

**Identidade** guarda kits nomeados com procedência em `brand-kits` no `FRANKFRAMES_HOME`. Cada kit aceita cores hexadecimais, famílias do catálogo local, formas, adesivos PNG/JPEG/WebP/GIF e modelos de título com fundo, texto, cor e fonte configuráveis. A procedência do kit preenche a de um ativo quando o cadastro não fornece uma específica. O cadastro de adesivo valida o arquivo da biblioteca do projeto e guarda uma cópia local identificada por SHA-256. Uma imagem importada pelo painel fica disponível na biblioteca de mídia sem criar clip.

`GET /api/brand/kits` retorna kits e disponibilidade de fontes locais. `POST` na mesma rota cria um kit. `POST /api/brand/kits/:kit` atualiza seus dados e `POST /api/brand/kits/:kit/assets` cadastra ou edita um ativo. `GET /api/brand/kits/:kit/assets/:ativo/image` serve a miniatura de um adesivo. `POST` com sufixo `/delete` remove um ativo do catálogo. As mutações de kits existentes exigem a revisão atual do kit.

`POST /api/brand/kits/:kit/assets/:ativo/insert` exige também a revisão atual da composição e insere até três segundos no playhead. Um título cria um clip de fundo e outro de texto em faixas distintas, com edição independente. O adesivo recebe cópia própria em `assets/identidade/`. A composição guarda o nome e a procedência em `data-ff-label` e `data-ff-brand-origin`; o inspetor exibe a procedência. Inserir integra o histórico de desfazer/refazer da composição. Um kit alterado em outro Studio afeta as próximas inserções e as edições de catálogo.

### Biblioteca local do Studio (incremento EDT-126)

A busca pelo caminho completo da fonte, incluindo pastas, ignora acentos, maiúsculas e espaços excedentes e exige todas as palavras em qualquer ordem. Ao filtrar ou atualizar, a fonte selecionada e suas marcas temporárias permanecem enquanto ela continuar na lista com o mesmo tipo e disponibilidade; ao sair da lista, a seleção e as marcas mudam para a nova fonte.

A biblioteca lista fontes de mídia referenciadas pelos clips da composição principal e arquivos de mídia em assets, inclusive em subpastas e ainda não referenciados, sem seguir symlinks na descoberta; permite combinar filtros temporários por nome, tipo, disponibilidade e pasta (incluindo subpastas), preservando a pasta escolhida ao atualizar enquanto ela existir; o botão Limpar filtros restaura os quatro filtros e a lista completa sem editar o projeto; exibe a contagem de resultados visíveis e o total, atualizada ao filtrar e atualizar; identifica as indisponíveis e permite selecionar e pré-visualizar fontes locais acessíveis dentro da pasta do projeto. A inserção no playhead referencia o arquivo original, sem copiá-lo, mede áudio e vídeo com o mesmo probe da importação e usa três segundos para imagens. A operação valida o contrato e integra o histórico de desfazer/refazer; fonte ausente ou não suportada não altera a composição. A prévia depende dos formatos suportados pelo navegador. Áudio e vídeo permitem marcar entrada e saída na prévia; marcas ausentes correspondem ao início ou fim da fonte. A API aceita o par `in` e `out` em segundos, exige valores finitos com `0 ≤ in < out ≤ duração medida`, grava `data-offset` e duração `out − in` e recusa intervalos para imagens. As marcas são temporárias, independentes por caminho de fonte e mantidas durante a sessão ao trocar de fonte ou filtrar a biblioteca; limpar marcas afeta apenas a fonte selecionada. A inserção valida novamente o intervalo contra a fonte atual.

`POST /api/library/relink` recebe `{clipId, src, revision}` e religa exclusivamente um clip de mídia com ID explícito da composição raiz a uma fonte existente listada na biblioteca, do mesmo tipo. Caminhos remotos, externos, inseguros, ausentes e casos não suportados são recusados. A revisão deve corresponder ao arquivo atual; o servidor valida a árvore da composição, altera somente `src`, verifica conflito antes de gravar e registra undo/redo. A alteração persiste na reabertura. Na biblioteca, o Studio religa o clip de mídia selecionado na timeline a um arquivo disponível do mesmo tipo, informa o efeito e os erros e usa a revisão exibida. Para áudio, o probe deve encontrar uma faixa de áudio; extensão ou duração do contêiner não bastam. Para vídeo e áudio, a fonte é medida e deve cobrir `data-offset + duração do clip × data-playback-rate`, inclusive no limite exato. A comparação admite meio microssegundo de arredondamento do ffprobe e o erro de ponto flutuante da soma. Falha de medição ou duração insuficiente impede a alteração. Imagens exigem um quadro decodificável verificado pelo Chromium isolado, sem carregar recursos externos; a validação transmite somente o arquivo autorizado e limita a um navegador por vez, encerrando-o ao cancelar ou esgotar o prazo; mantêm duração padrão de três segundos na inserção. Importação e inserção também recusam imagens inválidas sem alterar a composição. O servidor verifica novamente a revisão e a integridade da fonte após a medição.

Em vídeo aparado com janela original de interpolação ou estabilização normal sem curva, o relink também exige cobertura até o fim dessa janela; para interpolação invertida considera o sentido da fonte. Isso impede aceitar uma mídia suficiente apenas para o trecho visível e insuficiente para a análise do efeito.

Para mídia com áudio e janela de fade, a cobertura considera também a janela processada pelo mixer, inclusive reversão e preenchimento anterior à fonte. Quando há curva de velocidade, considera o intervalo original preparado para a curva, que pode ser maior que o trecho visível. Testes com WAV medido pelo FFprobe verificam rejeição de fonte curta, aceitação no limite e PCM idêntico após relink; os demais formatos e combinações exigem validação própria.

A medição de áudio e vídeo usa a duração informada para a primeira faixa correspondente quando disponível. Se a faixa não informa duração válida, usa a duração do contêiner; nesse caso, ainda não há garantia de que ela represente o fim da faixa individual. Para vídeo com áudio embutido habilitado, o relink também confere a duração informada da primeira faixa de áudio contra a janela necessária ao mixer; vídeos silenciosos e clipes com áudio desativado são aceitos. Se a faixa de áudio embutida não informar duração válida, sua cobertura não é comprovada.

A prévia da biblioteca aceita um único intervalo `bytes`, incluindo sufixo; intervalos inválidos ou impossíveis recebem 416 com o tamanho do arquivo. A inserção recusa com `E_EDIT_CONFLICT` se a composição mudar durante a medição. Caminhos externos, ocultos e symlinks que apontam para fora do projeto não ficam disponíveis.

A fonte selecionada apresenta em uma região de status os metadados obtidos pelo navegador na prévia: dimensões de imagem ou vídeo e duração de áudio ou vídeo quando disponíveis. Ao trocar a fonte, os dados anteriores são descartados; se a prévia falhar, o Studio informa que os metadados estão indisponíveis. Esses valores dependem do suporte do navegador e não substituem a medição usada na inserção ou no relink.

### Proxies de vídeo no Studio (EDT-127)

Na Biblioteca, **Gerar proxy** seleciona o derivado para a prévia da fonte e para clipes compatíveis da timeline. **Usar original** desativa essa seleção. `POST /api/library/proxy` recebe `{src, enabled}` com um vídeo disponível e a resposta inclui o estado ativo. A seleção dura durante a sessão. O cache em `cache/proxies` permite reutilizar um derivado validado em outra sessão. A Biblioteca retorna a chave e a rota do proxy ativo. A URL da prévia com essa chave serve o derivado; se a chave vencer, retorna `E_PROXY_STALE` sem misturar bytes de versões diferentes.

Uma troca no arquivo original invalida a seleção de proxy quando a Biblioteca ou a prévia é atualizada. Os clipes continuam referenciando a fonte autoral, inclusive na inserção, na medição de áudio e na exportação. O player usa JPEGs extraídos do proxy para os clipes compatíveis. Na rota NVIDIA, a extração aplica amostragem e orientação em superfícies CUDA e lê os quadros reduzidos para codificar JPEG. Clipes com tratamento de cor, efeitos de vídeo, curvas de velocidade, reversão, congelamento ou fonte espelhada seguem a prévia normal da origem.

O Studio prepara proxy AV1 com interpolação para clipes compatíveis por decodificação, fluxo óptico, redução de ruído, correção de cor, redução de tamanho e codificação Vulkan NVIDIA. O decoder reserva oito superfícies adicionais para o fluxo óptico; o uso efetivo e o pico de VRAM dependem da fonte e do driver. A chave inclui a identidade da fonte, início, duração, FPS, qualidade, intensidade de ruído e conteúdo da correção de cor; o cache mantém os limites e a publicação transacional dos proxies. O player busca os quadros no derivado silencioso por HTTP com intervalos, enquanto usa o áudio da composição; a troca da fonte invalida a prévia. A janela preserva a fase após aparo e permite reprodução invertida. A prévia aplica posição, opacidade, máscara e desfoque de sobreposição no player. Clipes sem remoção de fundo ou fonte espelhada podem usar estabilização translacional na prévia NVIDIA Vulkan; a reprodução invertida exige denoise desligado e não aceita fase ou fade ancorados sem interpolação. No sentido normal, aparos e divisões preservam a janela de estabilização e a fase visual também sem interpolação. Sem interpolação, a rota preserva velocidades constantes, offset e FPS racional da composição e não aplica fluxo óptico; redução de ruído combinada com velocidade diferente de 1× ainda não usa essa rota. A intensidade e o FPS da composição entram na chave; a análise usa a mesma trajetória e o mesmo shader da exportação. Reversão com denoise ou fase visual ancorada, janela de fade ancorada invertida sem interpolação, remoção de fundo, espelhamento e outros casos ainda não usam essa rota; falta validar fidelidade ampla, desempenho e outras plataformas. Em máquina comprovadamente sem GPU, a rota prevista usa interpolação e redução de ruído em CPU e AV1; seu teste em máquina sem GPU permanece pendente. A sondagem inicial de fontes MPEG-4 é mantida antes de iniciar o NVDEC para identificar dimensões; não há fallback silencioso de decodificação para CPU. Erros de compilação de shader são fatais, e o gerador interrompe o FFmpeg após 60 segundos sem avanço de quadro. Fontes cujo proxy ficaria abaixo de 192×128, mínimo do `av1_vulkan` no FFmpeg pinado, não usam o proxy temporal na prévia: caem na extração de quadros. Efeitos que exigem proxy falham com `E_PROXY_GPU_UNSUPPORTED` nesse tamanho, sem trocar de rota.

A janela do proxy interpolado é limitada pela duração informada na primeira faixa de vídeo,
mesmo que o áudio torne o contêiner mais longo. Quando essa faixa não informa duração válida,
a duração do contêiner é usada e pode não representar seu fim real.

Os projetos abertos no mesmo processo compartilham uma vaga para gerar proxies ou extrair quadros novos deles. A exportação e as análises locais de rosto, cenas e transcrição têm prioridade e compartilham uma vaga principal, em ordem de chegada. Os Studios e comandos `render`, `frames`, `reframe` e `iphone-review` atualizados do mesmo usuário também compartilham uma vaga cooperativa entre processos, usando bloqueio SQLite em `~/.frankframes/studio-resources`; a geração automática reserva a mesma vaga para render e inspeção. O sistema libera o bloqueio se o processo encerrar. O CLI reserva a vaga pelo lote inteiro; em NVIDIA limita a concorrência interna a um render e avisa, enquanto sem GPU física mantém a concorrência solicitada. Cancelamento antes de obter a vaga gera relatório com jobs cancelados. `FRANKFRAMES_STUDIO_COORDINATION_DIR` altera essa pasta: instâncias que usam pastas diferentes não compartilham a vaga. Entre processos não há garantia de ordem ou interrupção de proxy por trabalho prioritário: a espera termina quando o detentor libera a vaga. O cancelamento durante a espera remove o trabalho sem iniciá-lo e não libera a vaga de quem ainda está executando; falhas também liberam a fila. O diálogo de exportação informa quando aguarda recursos de vídeo e IA. Esse limite é conservador, pode aumentar a espera, não mede VRAM e não coordena versões antigas, outros comandos CLI ou outros aplicativos. Se o processo morrer sem encerrar filhos externos, o bloqueio liberado não comprova que eles pararam. No mesmo processo, se um trabalho prioritário interromper a extração da timeline, o Studio limpa a tentativa e retoma após a liberação. A geração solicitada na Biblioteca informa a interrupção e permite tentar de novo. Os quadros já prontos continuam disponíveis durante o trabalho prioritário; transcrição remota não usa essa vaga local.

A API pública `renderComposition` também adquire essa vaga antes do render, inclusive quando
chamada fora do CLI ou Studio. Chamadas aninhadas aguardadas compartilham a reserva ativa; após
ela terminar, um contexto atrasado precisa adquirir nova reserva. Isso não coordena chamadas ao
módulo interno nem processos que não cooperem. Renders públicos em hardware que compartilham
a mesma reserva são serializados no processo, inclusive em chamadas paralelas aninhadas;
cancelar um item em espera não libera prematuramente o render anterior. Com NVIDIA detectada, o lote do CLI limita
a concorrência interna a um render e emite aviso; sem GPU física mantém o valor solicitado.

A API pública `analyzeFaces` também aguarda a vaga cooperativa antes da análise ou da consulta
ao cache, pois ambas verificam a GPU no navegador. O cancelamento durante a espera não inicia
a análise nem libera a reserva de outro processo. Chamadas já dentro da vaga a reutilizam.
A API pública `inspectFrames` também aguarda a vaga; cancelamento na fila não inicia a
inspeção, cria imagens ou libera a reserva em uso.
A API pública `createIphoneReview` valida o opt-in H.264 antes de aguardar a mesma vaga;
cancelamento durante a espera não cria saída nem libera a reserva em uso.
A API pública `detectVulkanScenes` valida as opções e aguarda a mesma vaga antes de iniciar
o FFmpeg Vulkan; cancelamento durante a espera não executa o analisador nem libera o detentor.
A API pública `createVideoThumbnailer` também reserva a vaga para extrações novas na NVIDIA,
mesmo com agendador fornecido pelo chamador. Miniaturas já em cache não aguardam a vaga;
o agendador do Studio mantém sua prioridade e o cancelamento interrompe a espera.
Trabalhos públicos de render, inspeção, rastreio, cenas, proxy, revisão e extração nova de
miniatura também se serializam dentro da mesma reserva reentrante no processo. O cancelamento
de um item não libera o trabalho anterior; um proxy que aguarda reconfere a identidade da fonte.
Essa coordenação não abrange aplicativos externos nem operações que contornem essas APIs.
A API pública `generateProxy` identifica a fonte antes da espera e participa da vaga para
validação e geração. Quando precisa adquirir uma nova reserva, confirma novamente identidade e hash;
alteração ou remoção da fonte durante a espera é recusada antes de iniciar o processamento.
Se a mesma reserva já estava ativa durante a primeira leitura, não repete o hash nesse ponto.
As leituras de hash usam o host e a
verificação não impede uma alteração externa posterior; as conferências durante a geração
continuam em vigor. Cancelamento na espera mantém `E_PROXY_CANCELED` e não cria cache.

A Biblioteca usa a miniatura do início como capa do vídeo. A timeline solicita uma miniatura por vez para os clipes de vídeo visíveis da composição raiz, no ponto de entrada da fonte. `GET /api/library/thumbnail?src=CAMINHO&t=SEGUNDOS` aceita vídeo local declarado na composição ou em `assets/` e resolução temporal de milissegundos. A rota usa o proxy ativo quando disponível e entrega um JPEG com lado maior de até 256 px. Na NVIDIA, o FFmpeg busca, decodifica, gira e reduz o quadro em CUDA; fontes espelhadas usam Vulkan para orientação e espelhamento e libplacebo em Vulkan para redução. A superfície reduzida é lida no host para codificar JPEG. A rota CPU exige inventário sem GPU física. O cache de miniaturas tem teto de 32 MiB e a chave inclui as identidades da fonte e do derivado, a rota, os filtros e o instante. O servidor valida novamente a fonte antes de responder e revalida o ETag para reutilizar imagens no navegador. Os pedidos em falta no cache compartilham a vaga de GPU com o proxy.

A função pura exportada `wordsToTimeline(words, clip)` de `@frankframes/transcribe` converte palavras da fonte em trechos editáveis com `word`, `start` e `end` absolutos na timeline, em segundos. O clip fornece `start`, `offset`, `playbackRate` e `duration`; a janela da fonte vai de `offset` até `offset + duration × playbackRate`. As palavras são recortadas nessa janela, intervalos que apenas tocam suas bordas são ignorados, e os demais tempos são transformados por `start + (tempo − offset) / playbackRate`, sem arredondamento a frames. A entrada não é modificada. Os parâmetros devem ser finitos, início e offset não negativos, velocidade e duração positivas; palavras devem ter texto não vazio e tempos finitos não negativos, duração positiva e estar ordenadas por início (sobreposição é permitida). Entradas inválidas, overflow ou intervalos que não possam ser representados com duração positiva falham com `E_WORD_TIMELINE`, inclusive para palavras fora da janela.

**Mixer de faixas de áudio (EDT-137).** A raiz aceita `data-audio-mixer` com JSON como `[{"group":"audio","track":0,"gain":0.5,"mute":false}]`. Cada objeto contém `group` (`audio` ou `visual`), `track` (inteiro seguro), `gain` (finito não negativo), `mute` (booleano) e opcionalmente `solo` (booleano). Pares duplicados ou inválidos geram `E_AUDIO_MIXER_INVALID`. Vídeo pertence ao grupo visual e áudio ao grupo audio. `data-track` ausente vale 0. A configuração multiplica volume e automação. Ausência de mixer ou de par mantém o áudio original, salvo quando há solo. Preview e exportação compartilham o mix e a chave de cache inclui a configuração usada. Subcomposições visuais como legendas são compatíveis. Áudio em subcomposição com mixer na raiz, ou mixer em raiz aninhada, gera `E_AUDIO_MIXER_INVALID`. No Studio, a API lê e grava `audioMixer` com revisão obrigatória, valida a árvore antes de salvar, integra undo/redo e atualiza o preview. O ganho individual dos clips é preservado.

`GET /api/transcribe/models` retorna `models` com `id`, `name` e `available` para os modelos Faster Whisper `base`, `small`, `medium` e `large-v3`. A disponibilidade exige o snapshot apontado por `refs/main` no cache padrão `~/.cache/huggingface/hub/models--Systran--faster-whisper-<id>`, com `model.bin`, `config.json`, `tokenizer.json` e `vocabulary.json` ou `vocabulary.txt`. Caminhos reais dos arquivos devem permanecer no repositório do modelo e o snapshot dentro de `snapshots`; links de blobs internos são permitidos. Nenhum caminho é retornado. `POST /api/transcribe` aceita `modelId` opcional somente com provider `faster-whisper`; IDs inválidos ou snapshots indisponíveis são recusados. Sem `modelId`, conserva o modelo configurado. A descoberta e seleção nunca instalam nem baixam modelos.

### Studio: aplicar transcrição a legendas

Ao abrir ou atualizar a revisão de cortes por transcrição, inclusive sem palavras selecionadas, o Studio confere a identidade e o hash da mídia. Se a origem tiver mudado, responde `E_SOURCE_STALE` e exige nova transcrição, sem alterar composição ou histórico. A leitura do hash pode levar tempo em mídias grandes e respeita cancelamento.

O clique explícito em **Gerar legendas** transcreve e aplica no mesmo fluxo; alternativamente, **Transcrever fonte selecionada** permite revisar o texto antes de **Aplicar legendas**. A galeria oferece classic, box, karaoke, outline e glow, com amostras locais de fundo, sombra, contorno e destaque correspondentes aos presets e seleção nativa por teclado; o servidor rejeita estilos fora dessa lista e nunca recebe CSS arbitrário. Cancelar ou trocar de seleção encerra a requisição do Studio e sinaliza o provedor; resultados tardios são descartados antes de criar token. No provedor local o processo FFmpeg ou Whisper em execução é encerrado e seus temporários são removidos após sua saída. Nos provedores HTTP a conexão é abortada, mas o servidor remoto pode continuar processando ou cobrando uma solicitação já recebida. Provedores personalizados que ignoram o sinal podem continuar trabalhando, mas seu resultado não é aplicado. As palavras temporizadas do provedor são recortadas e convertidas para a timeline conforme início, offset, velocidade e duração do clip; o resultado cria uma subcomposição de legendas editáveis e uma operação de histórico reversível. Na ausência de palavras temporizadas, segmentos temporizados são validados e recortados pela mesma transformação, preservando o texto integral de cada segmento sem criar tempos por palavra; a interface informa que o karaokê não terá destaque por palavra. Sem intervalos temporizados ou sem intervalos no trecho, a aplicação falha com mensagem clara. A aplicação rejeita seleção diferente, revisão da composição alterada ou mídia modificada desde a transcrição; nesse caso é necessário transcrever novamente.

A amostra visual de karaokê mostra uma palavra destacada; a opção tem nome acessível que descreve esse efeito.

`POST /api/transcribe/review` usa `{token, clipId, revision, selected?}`. As palavras retornam com índices de sessão,
tempos absolutos e sugestão opcional; `selected` é a lista de índices escolhidos. Os intervalos retornam em quadros com
fim exclusivo e respeitam os limites da fala preservada. O Studio ouve os saltos apenas no player e restaura seu
transporte ao cancelar. `POST /api/transcribe/cuts`, com o mesmo corpo e seleção não vazia, fecha os intervalos em
todas as faixas na ordem inversa. Grava uma entrada de histórico para o HTML e os arquivos de legenda afetados.
Cada mídia aponta para o mesmo arquivo-fonte, com offsets correspondentes às janelas sobreviventes. Conflitos de
revisão, transição ativa ou estrutura incompatível retornam erro antes de gravar.

Quando a resposta da transcrição contém `canTranslate: true`, o corpo de `POST /api/transcribe/apply` aceita
`translateTo` com código BCP 47. A solicitação opcional envia só o texto ao provedor e corre fora da fila de
mutações. A inserção exige resposta para todos os cues e nova verificação da origem e do token na fila de gravação.
Cada cue conserva seus tempos e contém duas linhas editáveis. A legenda bilíngue usa tempos por frase.

Resultados pendentes permanecem por até 30 minutos, limitados a 32 resultados e 8 MiB de JSON UTF-16 por Studio; os mais antigos são descartados quando necessário. Um resultado maior que o limite é recusado com orientação para dividir a mídia. Resultado indisponível ou expirado exige nova transcrição; aplicação já iniciada continua serializada e sujeita às verificações de origem e revisão.

A transcrição confere o hash SHA-256 da mídia em fluxo antes e depois do provedor e novamente ao aplicar, inclusive depois de aguardar a fila de gravação e próximo ao commit, tanto para legenda comum quanto traduzida. Mudança detectada na mídia invalida a operação e descarta a subcomposição recém-criada que não tenha sido vinculada. A checagem não impede uma alteração externa no intervalo posterior à leitura do hash. As palavras são agrupadas em legendas de até 7 palavras, 42 caracteres e 4 segundos, com quebra em pontuação final quando possível; uma palavra isolada pode exceder os limites. Caminhos de legendas e histórico devem permanecer dentro da pasta real da composição e não podem apontar para arquivos por link simbólico.

**Congelar no playhead** envia `{frame,count,revision}` a `POST /api/clips/<id>/freeze`. `frame` é absoluto e `count` é a duração em quadros. Insere um vídeo mudo de quadro único, desloca os clips seguintes e retoma a mídia e seus vínculos a partir dos mesmos offsets. Legendas geradas que atravessam o ponto têm a janela e os cues ajustados na mesma transação. Desfazer restaura a composição e as legendas. Pausas dentro da sobreposição de uma transição ou de uma legenda animada incompatível são recusadas antes de gravar. Com GPU NVIDIA, o preview decodifica em Vulkan e guarda só um quadro por pausa no cache de imagens. A exportação CEF/Vulkan repete a textura na GPU.

**Inverter reprodução** envia `{reverse,revision}` a `POST /api/clips/<id>/direction`. Mantém início, duração, velocidade e offset. Membros vinculados com a mesma janela na timeline mudam de direção em um único passo de histórico. Divisão conserva o trecho superior da fonte no primeiro clip e o inferior no segundo. O áudio inverte a região da fonte antes da velocidade e aplica fades e automação na direção da timeline. Se voltar à direção normal exigir contexto anterior ao início da fonte, `data-fade-source-padding="true"` completa esse contexto com silêncio. A forma de onda e as sugestões de cena acompanham a direção. Transcrição e reenquadramento de fala usam reprodução normal. O preview Vulkan consulta o cache em ordem inversa e a exportação CEF/Vulkan seleciona e inverte referências de textura em janelas limitadas.

No subconjunto adicional de separação por classe, o card é `div` com exatamente uma classe, sem estilo inline, e pode ter filhos. As folhas internas aceitam apenas regras de classe simples, sem seletores compostos, scripts ou folhas externas. A classe do card deve aparecer em uma única regra, com `position` absolute/relative/fixed, `z-index:0` e `background-color` hexadecimal de 3, 6 ou 8 dígitos. Aceitam-se as propriedades geométricas, de texto e animação listadas na implementação, padding, opacity, transform, box-shadow e borda sólida hexadecimal opaca; borda com fundo translúcido é recusada. Não são aceitos keyframes, raio de borda, gradientes, prioridades, variáveis ou z-index negativo em folhas. O estilo da classe e os irmãos permanecem intactos; o fundo recebe uma camada interna e a operação participa do histórico. Casos fora desse subconjunto retornam `E_BACKGROUND_UNSUPPORTED` sem gravação.

Para cartões com duas ou mais classes há um subconjunto adicional analisado pela cascata CSS: aceita cor sólida hexadecimal ou RGB/RGBA, borda sólida uniforme de largura inteira, raio uniforme em pixels inteiros e sombras estáticas válidas. O contêiner deve ser posicionado e não ter estilo inline. A pintura é transferida para um filho denominado Fundo; borda transparente mantém a geometria do texto. Regras estruturais, cascata ambígua, efeitos potencialmente conflitantes nos filhos e animações ou variáveis na pintura são recusados. As demais limitações estão na validação da implementação; não há suporte universal a CSS. Os controles de transformação, cor e opacidade permanecem editáveis e participam do histórico.


Na separação por classe, fundo, borda e sombra são pintados pela mesma camada independente. A borda transparente no card conserva a geometria dos filhos. A borda aceita largura inteira em pixels, sólida e hexadecimal; a sombra aceita deslocamentos e desfoque inteiros em pixels e cor hexadecimal opaca. Outros formatos são recusados com `E_BACKGROUND_UNSUPPORTED`.

O cenário sintético `packages/producer/test/fixtures/panel-video-3.html` registra um card com imagem ao fundo, `rgba`, borda fracionária, raio, `backdrop-filter` e sombras externa e interna. Esse cenário ainda é recusado: a equivalência de pixels e o desfoque ao mover ou redimensionar a pintura não foram comprovados.

No subconjunto de classe, também se aceita `background:linear-gradient(ângulo em graus, cor hexadecimal opaca, cor hexadecimal opaca)` com duas cores de três ou seis dígitos. Folhas podem conter `@keyframes` com `from` e `to` que apenas aplicam `transform:translateX()` em pixels inteiros. A animação e a opacidade permanecem no elemento pai, enquanto a pintura e a borda passam ao fundo; gradientes e keyframes fora dessas formas continuam recusados.

Na separação de card CSS, aceita-se também `border-radius` uniforme em pixels inteiros não negativos. Valores percentuais, elípticos, múltiplos, transformações e animações no card com raio são recusados com `E_BACKGROUND_UNSUPPORTED`; a preservação de animação com raio ainda não foi demonstrada.

Na análise conservadora de cartões com múltiplas classes e `backdrop-filter:blur(px)`, admite-se também translação estática em pixels inteiros ou decimais via `transform:translateX(Npx)`, `translateY(Npx)` ou `translate(Npx[, Mpx])`, além da propriedade `translate`, e opacidade total explícita `1`, `100%` ou equivalentes com zeros decimais. A translação permanece no contêiner e o fundo separado pode ser movido independentemente. Outras transformações, opacidade parcial ou variável e casos de cascata não suportados com vidro continuam recusados. Elementos com `data-ff-background` gerados pela separação recebem o rótulo “Fundo” na lista de camadas.

O Studio oferece o botão Separar fundo para a camada selecionada. `POST /api/layers/separate-background` exige identidade e revisão da camada, valida a árvore e registra uma operação reversível. Também aceita subcomposição quando é possível demonstrar uma única referência à sua fonte; fontes compartilhadas ou cuja exclusividade não possa ser comprovada são recusadas sem gravação. A duplicação de camada usa a mesma proteção. Estilos fora do subconjunto suportado continuam recusados. Após sucesso, o Studio seleciona o fundo criado, inclusive em subcomposição.

Na separação inline sem folhas de estilo, o texto pode conter `span`, `b`, `strong`, `i` e `em` aninhados sem atributos. Outros elementos ou atributos nos filhos são recusados com `E_BACKGROUND_UNSUPPORTED`, pois sua pintura ou empilhamento não foi comprovado.

### API de preset de legenda do Studio

`GET /api/captions/<hostId>` também devolve `revision` (arquivo) e `compositionRevision` (entrada). `POST /api/captions/<hostId>/preset` recebe `{preset, revision, compositionRevision}`; aceita os cinco presets gerados e exige ambas as revisões atuais. A fonte deve estar no projeto, sem redirecionamento externo, e ser exclusiva na árvore de subcomposições; referências não resolvidas, ciclos ou links físicos adicionais impedem provar exclusividade (`E_CAPTIONS_SHARED`). Arquivos legados ou alterados manualmente são recusados com diagnóstico. A composição inteira é validada antes da gravação; texto e tempos são preservados, e a alteração integra undo/redo. No Studio, o painel de legendas permite selecionar um modelo e aplicá-lo usando as revisões lidas; recusas são exibidas no painel e a prévia é atualizada após a troca e o histórico.

O Studio grava edições e undo/redo em temporário exclusivo na mesma pasta e só substitui o arquivo por rename após a escrita completa. Colisão ou falha preserva o original e o estado do histórico; temporários abandonados não são reutilizados nem removidos por outra operação. Interrupção antes do rename preserva a última versão completa; o histórico de undo/redo permanece apenas na sessão. A operação não garante durabilidade diante de falha de energia.
- **Edição de tempos de legendas (EDT-130).** O Studio aceita início e fim locais ao host em segundos, com precisão de milissegundos, mediante revisões da composição e do arquivo. Em karaokê os tempos absolutos das palavras e o texto são preservados; intervalos que excluem qualquer palavra são recusados. A edição exige arquivo exclusivo e valida a árvore antes de gravar. O HTML e o CSS autorais são preservados sem reconstrução. Em motion declarativo, âncoras numéricas `data-unit` são deslocadas pela diferença entre os inícios, preservando seus instantes absolutos; entrada, saída e keyframes mantêm suas declarações e são validados no novo intervalo. Unidades incompatíveis e movimentos que não caibam são recusados com diagnóstico. Animações CSS mantêm sua declaração e seu relógio original.
- **Rascunho por legenda (EDT-130).** O Studio permite descartar texto e tempos ainda não aplicados de uma linha, restaurando os últimos valores lidos; a ação não grava nem cria passo no histórico. Durante gravação ou sem revisão válida, o descarte é recusado.

### Seleção de intervalo no Studio (EDT-123)

**Geração no Studio (EDT-134, parcial).** O botão Gerar aceita pedido, formato, duração e até oito versões independentes. As tarefas seguem uma fila e cada uma usa pasta temporária própria, apresenta andamento e pode ser cancelada. Na revisão, as variáveis declaradas em `data-var` ou `data-var-attr` recebem valores e a composição pode ser vista em um quadro isolado. É possível criar até oito variantes por lote com conjuntos independentes de valores; todo o lote é validado antes da criação. Cada variante conserva uma cópia da composição de origem e seus valores para revisão e aplicação. A prévia usa a preparação de vídeo e áudio do Studio, com fontes locais do projeto e cache de quadros. Aplicar substitui a composição aberta e registra uma entrada de histórico. A revisão atual, os bloqueios de faixas e as mídias locais são verificados antes de gravar. As tarefas, variantes e seus arquivos temporários existem durante a sessão do Studio.

A revisão oferece inspeção assíncrona dos valores atuais, sem alterar a composição aberta. As inspeções entram em fila, exibem etapa e progresso e podem ser canceladas mesmo enquanto aguardam. Um rascunho temporário é renderizado com CEF/Vulkan estrito quando a NVIDIA é detectada; CPU só é escolhida com inventário conclusivo sem GPU. A análise de 10%, 50% e 90% mede luminância na rota `frames` e indica quadros uniformes; não substitui revisão visual nem garante ausência de outros defeitos. O resultado informa a rota de vídeo e a rota de análise; rascunho e temporários são removidos. Falhas de hardware ou de limpeza são exibidas, sem mudança silenciosa de rota.

**Bloqueio de faixa.** O cadeado da linha alterna o bloqueio por mouse ou teclado. A composição salva as chaves de tipo e número em `data-ff-track-locks`, com suporte a desfazer e refazer. `POST /api/tracks/lock` recebe `{kind, track, locked, revision}`. O Studio impede gravações que mudem a ordem, o markup ou os tempos resolvidos dos clipes da faixa, incluam um novo clipe nela ou editem uma de suas instâncias e definições. Edições em outras faixas, navegação, reprodução e exportação seguem disponíveis. Configuração geral da composição e mudanças feitas fora do Studio seguem o fluxo normal do projeto.

Entrada (I) e saída (O) marcam quadros inclusivos na sessão, limitados ao primeiro e ao último quadro. Ao cruzar os pontos, o outro acompanha; Limpar remove ambos. A régua e o texto indicam a seleção. Atalhos não interferem na digitação. Os pontos ficam em `data-ff-frame-range` na raiz como JSON com quadros inteiros `in` e `out` inclusivos (cada ponto pode ser null); limpar remove o atributo. Gestos consecutivos guardam o quadro do instante de cada gesto e são aplicados em ordem sobre o estado atualizado. A edição exige revisão atual, valida os limites e integra undo/redo. Alterações de FPS ou duração que deixem pontos fora da composição são recusadas. No diálogo de exportação, a opção explícita de seleção exige ambos os pontos e converte a saída inclusiva para fim exclusivo; a exportação integral continua padrão. Na seleção com VRAM, CEF/Vulkan é obrigatório e falhas não ativam fallback.

A função pura do produtor `extractClipAudio(source, { clipId, newId })` separa o áudio de um vídeo da raiz com ID explícito, criando um `<audio>` com a mesma referência de mídia e os atributos temporais e de áudio, e desabilitando o áudio do vídeo. Preserva keyframes visuais no vídeo e copia para o áudio a automação de volume, incluindo janela, tempo decorrido e pontos de extensão; quando volume e imagem compartilham `data-keyframes`, o áudio recebe apenas os pontos de volume. O ID novo deve ser válido e livre. Composição inválida, vídeo sem `src` ou áudio habilitado, filhos e diferenças de ganho efetivo entre os grupos visual e áudio do mixer são recusados sem produzir alteração. A operação não verifica se a mídia contém uma faixa de áudio. No Studio, `POST /api/clips/<id>/extract-audio` exige a revisão da composição, aceita apenas mídia local dentro do projeto, verifica com ffprobe se há faixa de áudio e recusa mídia inacessível ou alterada durante a análise. Também verifica conflitos, valida o resultado e registra uma operação no histórico; o botão atua sobre o vídeo selecionado. Os clips resultantes são independentes e não têm vínculo de movimento automático.

**Base de vínculos persistentes (EDT-120, parcial).** No produtor, `linkClips(source, ids, groupId)` grava `data-ff-link-group` nos clips selecionados da raiz; exige ao menos dois IDs explícitos distintos e aceita acrescentar clips a um grupo existente, recusando transferência de outro grupo. `unlinkClips(source, ids)` remove o atributo apenas da seleção; `linkedClipMembers(source, groupId)` consulta os IDs na ordem do documento. IDs de clips e grupos aceitam apenas letras ASCII, dígitos, `_`, `.`, `:` e `-`. As funções recusam composição inválida, atributos duplicados, IDs ambíguos, vínculos fora dos clips da raiz e subcomposições. Preservam o restante do HTML e os tempos; remover o atributo pode deixar o espaço que o separava. A função `splitLinkedClips` divide todos os membros no mesmo instante, com IDs novos distintos e um novo grupo para as metades finais. O offset avança pelo tempo decorrido multiplicado pela velocidade. Ela recusa referências ao grupo, membros que não sejam mídia simples, automações e outras situações sem equivalência comprovada.


**Vínculos no Studio (EDT-120).** Clips de raiz com ID explícito podem ser selecionados e vinculados pela barra de ferramentas. `POST /api/clips/link` recebe `{ids, groupId, revision}` e `POST /api/clips/unlink` recebe `{ids, revision}`; revisão desatualizada retorna `E_SOURCE_STALE`. A gravação é atômica e integra o histórico de desfazer/refazer. A composição expõe `linkGroup` e a timeline identifica o grupo junto ao nome. Grupos diferentes não são fundidos automaticamente. Ao cortar um membro, o Studio exige revisão atual e divide atomicamente todos os membros no mesmo instante; cada membro precisa permitir o corte. No arrasto, o grupo do clip acompanha a seleção; a API de movimento exige todos os membros de qualquer grupo incluído, preserva seus offsets e velocidades e verifica o deslocamento dos demais clips. Revisão desatualizada, seleção parcial ou caso inseguro é recusado sem gravação. O aparo da borda esquerda de mídias vinculadas com início alinhado exige revisão atual, aplica o mesmo novo início a todos e ajusta cada offset pela respectiva velocidade; tempos de outros clips e fins permanecem intactos, ou a operação é recusada atomicamente. No aparo vinculado, a comparação admite até 1 ps nos tempos e 0,5 ps no offset calculado a partir do início efetivamente gravado, além do erro de ponto flutuante; perdas maiores e alterações em descendentes além desse limite são recusadas. Automações e demais casos não suportados pelo aparo individual continuam recusados. Outras edições que alterariam indiretamente seus tempos continuam recusadas com `E_LINKED_TIMING_UNSUPPORTED`. A gravação de outras edições preserva os membros, seus grupos, início, fim, offset e velocidade, inclusive quando a alteração é indireta. Excluir um grupo completo pela seleção múltipla exige revisão atual e grava uma única versão; seleção parcial é recusada. A exclusão individual, colagem ou extração de áudio de membro vinculado exige desvinculá-lo antes. Duplicar um membro cria uma cópia de todo o grupo. Desvincular é necessário antes das operações ainda não suportadas.
### Exportação por intervalo no produtor

`renderComposition` aceita `frameRange: { startFrame, endFrame }`, índices inteiros absolutos com início inclusivo e fim exclusivo, dentro da duração da composição. A captura usa os tempos da composição original; a saída começa no quadro zero e contém exatamente a quantidade solicitada. Os hashes retornados usam índices absolutos. O áudio é mixado, analisado e normalizado na duração integral, incluindo o ajuste de true peak do arquivo completo, antes de cortar o intervalo por amostras na taxa de saída. O PCM do trecho corresponde às amostras do master; AAC e Opus são decodificados e recodificados para o trecho, com nova verificação e eventual ajuste do true peak, portanto não são idênticos ao master decodificado. Esse processamento integral conserva o estado temporal dos filtros e exige tempo e armazenamento proporcionais à composição completa. Com `vram`, o CEF inspeciona e captura nos tempos absolutos, enquanto o grafo e a saída começam em zero; a rota exige CEF disponível e não faz fallback. A opção `layered` sem `vram` continua recusada para intervalos. Sem intervalo o comportamento permanece igual.


Legendas geradas podem ser divididas entre palavras e unidas quando consecutivas e contíguas. Karaokê conserva os tempos absolutos das palavras; legendas por frase exigem instante explícito em milissegundos. A operação recusa motion, elementos alterados, palavras fora dos intervalos e uniões incompatíveis, para não descartar efeitos ou dados. SRT conserva texto e limites de frases, mas não tempos por palavra.

**Fechar lacuna no Studio.** O botão atua sobre um clip selecionado da raiz e fecha o intervalo vazio imediatamente anterior em todas as faixas, deslocando todos os clips da raiz a partir do seu início pela mesma distância. A API `POST /api/clips/close-gap` recebe `clipId` e `revision`, valida os tempos, referências e vínculos pelo mesmo caminho do movimento em lote e registra uma única edição com desfazer/refazer. Tempos não resolvidos, clips atravessando o limite, ausência de lacuna, vínculos parcialmente deslocados e revisão desatualizada impedem a gravação. A operação não modifica os arquivos de mídia.

**Excluir com ripple (EDT-122).** O botão e Shift+Delete removem a seleção e fecham cada um dos seus intervalos nas faixas dos clipes excluídos. A seleção inclui os membros vinculados. Clipes posteriores a um intervalo ocupam a lacuna na própria faixa. Seus vínculos acompanham o mesmo deslocamento, inclusive em outras faixas. Outros clipes e marcadores mantêm os tempos. O Studio recusa mover um vínculo por distâncias diferentes ou alterar uma sobreposição, e respeita as faixas bloqueadas. A API `POST /api/clips/delete-ripple` recebe `{ids, revision}`. Delete simples conserva o tempo dos clipes que ficam.

**Ajustar corte (EDT-122).** O diálogo e `POST /api/clips/adjust-timeline` aceitam `{clipId, mode, frames, revision}`. Roll move a divisa anterior ao clipe selecionado, preservando as bordas externas. Slip desloca a janela na fonte do áudio ou vídeo mantendo a posição e a duração na timeline. Slide desloca o clipe selecionado mantendo sua janela de mídia e redistribui a duração dos vizinhos. O deslocamento usa a cadência da composição, com valor inteiro positivo ou negativo. Roll e slide exigem vizinhos contíguos nas faixas envolvidas. As três operações verificam vínculos, bloqueios e referências e gravam uma única entrada de histórico. Quando a edição expande a janela de fonte, o Studio verifica a duração e a identidade da mídia local antes de gravar. Os aparos que atravessariam transições, janelas de automação ou subcomposições incompatíveis retornam diagnóstico.

No slip com curva de velocidade, o avanço da fonte usa a velocidade no início visível da curva; o sinal determina o sentido. Assim, aplicar o mesmo deslocamento nos dois sentidos restaura a janela, e dividir o gesto em passos não muda o resultado. A curva permanece na mesma posição da timeline.

Se interpolação ou estabilização usar uma janela anterior ao trecho visível, o slip verifica também os limites dessa janela na fonte. A operação não grava quando a origem exigida é negativa ou quando a mídia medida não cobre o fim necessário ao efeito.

Na prévia e no master, janelas consecutivas da mesma fonte de áudio, contíguas no clipe e na mídia, em velocidade normal, com o mesmo ganho e sem papel, fade ou automação, compartilham uma cadeia de reamostragem. Isso evita reiniciar a reamostragem após um ajuste que muda a divisão de uma fala contínua.

Na exportação AAC de um intervalo, a codificação recebe até 100 ms de áudio anterior como contexto, com timestamps negativos e lista de edição; o início reproduzido e a duração continuam correspondendo aos samples do intervalo solicitado. O mesmo contexto é aplicado caso a verificação de true peak exija uma segunda codificação. A mixagem de áudio continua usando CPU. O comportamento em iPhone físico ainda exige aceite próprio.

O Studio divide legendas pela posição entre palavras (e tempo local explícito para frases) e une legendas consecutivas contíguas. `POST /api/captions/<host>/structure` recebe `op`, `id`, as revisões da legenda e composição e, para divisão, `wordCount` e opcionalmente `time`; para união, `secondId`. A operação exige arquivo exclusivo, valida a árvore e verifica conflitos antes da gravação; integra desfazer/refazer e preserva os tempos absolutos das palavras. O painel bloqueia a operação com rascunhos pendentes e exibe erros.

No painel de legendas, Enter nos campos numéricos não aplica o texto; a edição de texto e os tempos possuem botões de aplicação distintos. A releitura preserva o foco e os rascunhos das linhas existentes.

**Nome de camada no Studio.** O inspetor permite nomear elementos da composição principal com `data-ff-label`; nome vazio remove o atributo e retoma o rótulo automático. O nome tem até 120 caracteres e não aceita caracteres de controle. A API de camadas exige revisão atual, valida a composição e registra desfazer/refazer; subcomposições são recusadas para evitar alterações em definições compartilhadas. O restante do HTML autoral é preservado.

Na ausência de nome e identificador de clip, uma `div` sem texto com a classe `fundo` recebe o rótulo automático “Fundo”; a identificação não altera o HTML autoral.

O mixer de faixas também permite informar ganho em dB, convertido para ganho linear por 10^(dB/20), sem arredondar o valor salvo. Ganho zero aparece como silêncio; valores vazios ou não representáveis em dB são recusados. A exibição em dB é arredondada a três casas e não altera o ganho até ser editada.

O mixer permite aplicar os mesmos fades de entrada e saída a todos os clips de áudio de uma faixa da raiz. Ambos são números finitos não negativos, limitados à duração explícita de cada clip; zero desativa o fade. A operação exige revisão atual e início numérico ou ausente, duração numérica, IDs explícitos e clips sem vínculos, filhos ou automação. Subcomposições e casos inseguros recusam a operação inteira. A alteração forma uma única entrada no histórico e persiste na reabertura; prévia e exportação usam os fades dos clips.

**Tamanho do export no Studio (etapa 7).** Ao concluir, a API informa `result.sizeBytes` medido no arquivo final, incluindo áudio e contêiner. Se a leitura falhar, informa `null` e um aviso; o resultado continua concluído. O diálogo anuncia o tamanho em bytes quando disponível. Não é uma estimativa antes do render.

**Cópia do caminho (etapa 7).** No relatório de exportação concluída, o Studio permite copiar o caminho informado pelo job. O resultado é anunciado em região acessível; indisponibilidade ou recusa da área de transferência é informada sem anunciar sucesso. A ação e seu feedback desaparecem ao iniciar outro export.

**Último relatório de exportação (etapa 7).** O formulário permite reabrir o último job concluído, cancelado ou falho enquanto o servidor do Studio estiver aberto. O relatório conserva diagnósticos e, se concluído, as ações de localizar e copiar o caminho. Um novo job substitui o anterior; o histórico não persiste após fechar o Studio.

O relatório concluído também mostra quadros, duração em segundos e presença de áudio informados pelo produtor, quando disponíveis. A duração exibida é arredondada a três casas decimais; campos ausentes não são presumidos.

**Guias do player.** O botão acessível ativa ou oculta, apenas na sessão do Studio, as margens proporcionais de 5% para ação e 10% para texto em cada borda do quadro. São referências genéricas, não garantias para plataformas específicas. As guias ficam fora do iframe da composição, não modificam o projeto ou a mídia e não integram a exportação.

**Zoom do preview.** O Studio oferece Ajustar e escalas de 50%, 100% e 200% dos pixels da composição, com rolagem quando necessário. O quadro mantém a proporção e as guias e seleção acompanham a escala. A escolha vale somente na sessão e não altera projeto, mídia ou exportação.


### Acessibilidade da seleção na timeline do Studio

Cada clip é um botão que informa seu estado de seleção por `aria-pressed`. Com foco no clip, Enter ou Espaço seleciona o clip; Espaço nessa situação não inicia a reprodução. Escape limpa a seleção. Essas ações de navegação não alteram o arquivo do projeto nem o histórico.

No painel de legendas, a busca ignora acentos e maiúsculas, filtra também rascunhos; Enter e Shift+Enter ou os botões percorrem resultados circularmente e posicionam o player no início aplicado da legenda na timeline. A busca não grava nem cria histórico.

Os campos e botões de cada legenda têm altura mínima de 44 pixels CSS para interação em telas móveis.

O Studio permite ajustar a distância da legenda à borda inferior em pixels inteiros, de zero até a altura do quadro menos um. `GET /api/captions/<host>` inclui `options`; `POST /api/captions/<host>/position` recebe `bottom` e as duas revisões. A operação conserva cues e modelo, atualiza CSS e metadados assinados, valida a árvore, exige exclusividade e participa do histórico. CSS alterado ou adicional e arquivos sem assinatura são recusados. A posição não garante que legendas longas caibam no quadro; a prévia permite conferir o resultado. O caminho de renderização e GPU não é alterado.

**Snapshot de cópia no Studio.** Ctrl+C captura no servidor o HTML e os metadados do clip no instante da cópia; Ctrl+V insere uma cópia no playhead com ID novo e uma etapa de undo. Alterar ou excluir o original não altera o snapshot. Aceita div de topo com texto simples e imagem, áudio ou vídeo local simples com duração numérica, faixa, keyframes válidos e estilo inline compatível; mídia isolada exige início numérico. Para áudio e vídeo, também aceita offset, velocidade, volume, fades e `data-volume-keyframes`. Se o clip pertencer a um grupo vinculado com pelo menos dois membros compatíveis e tempos resolvidos, captura o grupo inteiro; ao colar, alinha o membro selecionado ao playhead, mantém os intervalos relativos e cria vínculo e IDs novos em uma operação reversível. Referências internas e transições entre membros são preservadas; uma transição com parceiro externo recusa o snapshot. Uma faixa bloqueada ou um início negativo impede a operação inteira. A cópia de mídia mantém referência ao mesmo arquivo: mudanças externas nesse arquivo afetam os dois clips. Grupos incompatíveis, descendentes, atributos adicionais, dependências de estilo ou script e composição principal com style, script ou link usam cópia por referência, informando o usuário. O snapshot dura apenas enquanto o servidor estiver aberto. Duplicar continua seguindo o comportamento anterior. O caminho de GPU não é alterado.

Uma subcomposição sem scripts ou subcomposições aninhadas também pode ser capturada, desde que o CSS do bloco esteja isolado com `data-ff-isolate-css="true"` quando houver estilos, e a composição principal não tenha style, script ou link. Folhas CSS locais compatíveis são incorporadas no momento da cópia; ao colar, é criado um arquivo independente ao lado do original em transação com a timeline. Undo e redo tratam ambos os arquivos e protegem edições externas. Mídias referenciadas continuam compartilhadas; blocos, estilos ou dependências não suportados usam referência ou são recusados.

Quando o snapshot é de imagem, áudio ou vídeo, o Studio avisa que o arquivo de mídia continua compartilhado entre os clips.

Clips compatíveis também conservam presets `data-enter`, `data-exit`, `data-emphasis` e a janela `data-animation-elapsed`/`data-animation-duration`. Para mídia, a curva `data-speed-curve`, a opção `data-preserve-pitch`, a reversão `data-playback-reverse`, o EQ `data-audio-eq`, janelas de volume (`data-volume-elapsed`, `data-volume-window-start`, `data-volume-window-duration`), pontos `data-volume-extension-keyframes` e janelas de fade (`data-fade-elapsed`, `data-fade-duration`) acompanham a cópia. Em vídeo, congelamento, máscara de sobreposição, remoção de fundo, interpolação de quadros, redução de ruído, estabilização e a janela visual `data-video-phase-elapsed`/`data-video-phase-duration` também são preservadas. Outros atributos não reconhecidos continuam impedindo o snapshot.

O snapshot também preserva a correção de cor do vídeo. Uma LUT local válida é capturada no momento da cópia e gravada em arquivo independente ao colar; a criação da LUT e a alteração da timeline integram a mesma transação e o mesmo undo/redo. Um grupo que compartilha uma LUT recebe uma cópia para seus membros. A captura recusa LUT ausente, inválida, insegura ou com limite combinado de conteúdo maior que 24 MiB e usa referência nesses casos. Alteração externa da LUT copiada impede undo que apagaria essa alteração. A mídia de vídeo continua compartilhada.

- **Cor base de legendas no Studio.** O controle e `POST /api/captions/<hostId>/color` aceitam `color` em `#RRGGBB` e ambas as revisões atuais. A edição exige CSS gerado íntegro e fonte exclusiva; preserva texto, tempos, tamanho, posição e destaque do karaokê, participa de undo/redo e atualiza a prévia. Aplicar um modelo restaura suas cores.

- **Cor do destaque de karaokê no Studio.** `POST /api/captions/<hostId>/highlight` aceita `color` em `#RRGGBB` e ambas as revisões, exige CSS gerado íntegro e fonte exclusiva, preserva texto, tempos, fonte, posição e cor base e participa de undo/redo. Aplicar um modelo restaura as cores base e de destaque; o Studio informa essa restauração.

O mixer aceita `solo` booleano opcional por faixa (ausente equivale a falso). Com qualquer solo ativo, somente faixas em solo são audíveis, respeitando mute e ganho originais. Vários solos podem coexistir. Áudio de vídeo usa o grupo visual. Voz silenciada pelo solo não aciona ducking. A separação de áudio é recusada enquanto houver solo ativo.

Fora de campos de edição, `M` alterna o mute e `Shift+M` alterna o solo da faixa de um único clipe selecionado com áudio conhecido, inclusive com foco na prévia. O áudio de vídeo usa o grupo visual; áudio separado usa o grupo de áudio, mesmo com o mesmo número de faixa. Os atalhos preservam os demais ajustes, usam a fila de edições, revisão e histórico existentes e não repetem automaticamente ao manter a tecla pressionada. Sem seleção adequada não alteram o projeto.

`Shift+L` alterna o bloqueio da faixa de um único clipe selecionado, inclusive com foco na prévia. A operação usa a revisão, a fila e o histórico do botão de bloqueio. Campos editáveis e controles interativos não disparam o atalho, e repetição automática da tecla é ignorada. A tecla `L` sem modificadores continua alternando a repetição da reprodução.

A seleção de fonte da faixa de legendas geradas no Studio aceita somente famílias do catálogo FrankFrames cujos arquivos de pesos estejam instalados localmente. A edição exige CSS gerado assinado e fonte atual reconhecida; rejeita arquivo personalizado e fonte indisponível. Preserva conteúdo, tempos e demais opções, e participa do histórico e das verificações de revisão da composição e da legenda.

O Studio ajusta o fundo de legendas geradas por `POST /api/captions/<hostId>/background`, com `color` em `#RRGGBB`, `opacity` inteira de 0 a 100 e as duas revisões. Zero é transparente. Exige CSS assinado íntegro e fonte exclusiva, preserva texto, tempos e demais opções, atualiza a prévia e participa de undo/redo. Aplicar modelo restaura as cores do modelo.

O supervisor CEF limita a espera pelo encerramento do processo e do job. Ele confirma o término com
`FF_CEF_JOB_TERMINATED_V1`. Para migração, supervisor antigo sem marcador é aceito somente após fechamento normal com código 0, sem cancelamento, prazo esgotado ou outra interrupção. Sem confirmação nos demais casos, o produtor reporta `E_CEF_TERMINATION` e preserva o diretório temporário. O watchdog
encerra somente o supervisor iniciado pelo render; processos externos ao job não são atingidos.
Atualize o supervisor e o helper juntos para obter confirmação de cancelamento; supervisores antigos não podem confirmá-lo.

No Studio, cancelamento confirmado resulta em `canceled`. Se o encerramento CEF não for confirmado, mesmo após cancelar, o export resulta em `failed` com `E_CEF_TERMINATION`; a API inclui `error.workDir` com o diretório preservado e a interface exibe esse caminho. As demais mensagens de erro continuam sanitizadas.

**Presets de quadro no Studio.** O inspetor oferece 9:16 (1080 × 1920), 16:9 (1920 × 1080), 1:1 (1080 × 1080) e Personalizado. Selecionar um preset apenas preenche largura e altura; Aplicar usa a edição e validação existentes, com desfazer/refazer. Redimensionar não reenquadra clipes nem altera CSS ou mídia; elementos podem ficar fora do quadro. O formulário envia a revisão da leitura; a API recusa revisão diferente com `E_SOURCE_STALE`, preservando o rascunho, e verifica novamente antes do commit. Clientes legados sem revisão continuam aceitos. A verificação não é CAS atômico com editores externos: permanece uma janela entre a última leitura e o rename.

O Studio permite alinhar horizontalmente a caixa de legendas geradas à esquerda, ao centro ou à direita por `POST /api/captions/<host>/align`, com `align` igual a `left`, `center` ou `right` e as duas revisões. O padrão de arquivos existentes é centro. A operação altera as margens da caixa, sem alterar o alinhamento do texto, preserva cues e demais opções, exige CSS assinado íntegro e fonte exclusiva, atualiza a prévia e participa de undo/redo. Presets mantêm a posição escolhida.

O Studio também oferece `POST /api/captions/<host>/text-align` com `align` (`left`, `center` ou `right`) e as duas revisões. Altera somente `text-align` da regra `.caption`, independentemente da posição da caixa, preservando seus limites, cues e demais opções; exige CSS assinado íntegro e fonte exclusiva, e participa do histórico. O padrão é `center`.

**Fixar posição no canvas.** O controle impede arrastar ou redimensionar a camada selecionada no preview, sem impedir outras edições. Salva `data-ff-position-locked="true"` no elemento autoral; desmarcar remove o atributo. A alteração exige revisão atual, integra o histórico e persiste ao reabrir. O atributo não altera o render. Subcomposições são definições compartilhadas e a alteração afeta suas instâncias.

**Metadados experimentais de sobreposição (EDT-140).** O componente puro `inspectVideoLayers` recebe amostras já inspecionadas, ordenadas do fundo para a frente, com opacidade e tempos do manifesto. Para dois vídeos registra `videoLayers` com opacidade e índice de quadro da fonte, calculado pela grade independente de cada clip; os intervalos são fechados no início e abertos no fim. Para um único vídeo opaco retorna exatamente `{ video }`. Rejeita mais de dois, identificadores duplicados ou ambíguos, opacidade inválida e amostras fora do intervalo. A API experimental opt-in `inspectBrowserVideoLayers` lê elementos `<video>` diretamente no navegador, após o chamador posicionar a sessão no quadro informado, em ordem do DOM e com opacidade computada; aceita somente vídeos absolutos de quadro inteiro, filhos diretos da raiz e sem z-index próprio, rejeitando geometrias ou empilhamentos incompatíveis. Essa API experimental não captura pixels; a composição Vulkan integrada segue as restrições descritas adiante. O shader experimental isolado `videoOpacityShader` multiplica o alfa de uma superfície RGBA não premultiplicada por uma opacidade constante válida entre 0 e 1, sem alterar RGB no shader (RGB com alfa zero não é garantido pelo libplacebo); valores inválidos falham explicitamente. Ele ainda não integra fontes, sincronização, composição nem tratamento de cor ao render.

O grafo isolado `experimentalOpaqueVideoBlend` exige declaração de fundo opaco e recebe superfícies Vulkan já sincronizadas, com topo RGBA não premultiplicado. Em quadros sintéticos foi verificado source-over sobre fundo opaco com opacidades 0, 0,5 e 1 e ordem invertida. Fundo translúcido não é aceito: na medição com fundo azul e topo vermelho, ambos com alfa 0,5, o resultado foi aproximadamente RGBA (128, 0, 63, 191), enquanto source-over não premultiplicado exige (170, 0, 85, 191). Um passe adicional de divisão por alfa não corrigiu a saída observada. A declaração de opacidade é responsabilidade do chamador, não inspeção de pixels; o grafo não é usado pelo render e não estabelece correção geral de cor, alfa ou sincronismo.

O planejador opt-in `planExperimentalVideoBlend` combina a inspeção do navegador com os tempos por fonte e o grafo experimental de blend, retornando caminhos, índices de quadros, shader e grafo para um quadro. Exige duas fontes identificadas sem ambiguidade, dimensões comprovadas iguais ao quadro, `fill` centralizado sem câmera ou filtro, fundo comprovadamente opaco com opacidade 1 e topo comprovadamente opaco ou RGBA não premultiplicado. As dimensões, o alfa e a compatibilidade de toda a geometria e CSS da cena são declarações explícitas do chamador, que deve comprová-los; o planejador não inspeciona os arquivos. Não é uma opção de render nem executa FFmpeg: faltam validação real das fontes e geometria/CSS completo, decodificação e sincronização efetiva das superfícies GPU, tratamento de cor, execução do grafo e testes de fidelidade ponta a ponta. Não se deve usar esse plano como prova de equivalência visual ou de ausência de transferências ao host.

A sonda isolada `probeCudaFrame` seleciona por índice de quadro decodificado, exige a negociação CUDA registrada pelo FFmpeg e baixa somente o quadro selecionado em NV12 para medir seu checksum e tempo total, incluindo inicialização do processo. Rejeita índice inválido, quadro ausente e evidência CUDA ausente. Não codifica vídeo, não mistura fontes, não verifica cor nem prova que o índice da grade do plano corresponda ao quadro decodificado em fontes com taxa variável; não integra o render. O teste real é opt-in por `FF_CUDA_TEST_FFMPEG` e `FF_CUDA_TEST_VIDEO`.

O mixer converte cada clip para a taxa de saída antes de aplicar o atraso, arredondado à amostra mais próxima nessa taxa (48 kHz por padrão). O offset continua sendo recortado no tempo da fonte; preview e exportação compartilham o grafo. Reamostragem, filtros, normalização e codecs com perdas podem alterar as amostras; isso não garante equivalência de cortes com automação ou keyframes.

**Visibilidade de camadas.** O editor oferece visível, oculta e uso do estilo da composição, alterando a propriedade CSS inline `visibility` pelo fluxo de revisão e histórico de camadas. A opção de estilo remove a declaração inline; regras CSS, ancestrais, animações e descendentes podem afetar o resultado. O relógio guarda a declaração inline com a prioridade ao ocultar um clip fora do intervalo e a restaura ao entrar no intervalo em ambas as direções de seek. A edição permanece após reabrir e não modifica a composição ao apenas selecioná-la.

**Ordem de sobreposição.** O campo do inspetor edita `z-index` da camada selecionada. Para clips posicionados com `data-track`, um valor inline prevalece sobre a ordem automática da faixa. Limpar o valor volta a usar a ordem definida pela composição.

**Alinhamento de texto em camadas.** O inspetor permite escolher esquerda, centro, direita, justificado, início ou fim, ou remover a declaração inline para usar o estilo da composição. A prévia é temporária até a aplicação revisionada; desfazer, refazer e reabrir preservam a edição. As demais declarações CSS inline, inclusive desconhecidas, são conservadas.

O mixer também aplica fades em lote aos vídeos com áudio habilitado de uma faixa visual: o Studio verifica as fontes locais com ffprobe, preserva vídeos sem fluxo de áudio e recusa a operação inteira se a verificação falhar. Fades existentes diferentes bloqueiam a edição por padrão; no Studio, a opção explícita de substituição permite alterá-los. Vínculos e automações incompatíveis continuam bloqueando a edição, inclusive com a opção marcada.

**Formatação de texto em camadas.** O inspetor oferece estilo normal, itálico ou oblíquo e decoração sublinhada, tachada ou ambas. A opção de usar o estilo da composição remove a propriedade inline correspondente. As alterações usam revisão e histórico de camadas, preservando as demais declarações e permitindo desfazer, refazer e reabrir. A formatação afeta o elemento selecionado e pode ser herdada por seus descendentes.

No Studio, **Mover marcador selecionado ao playhead** reposiciona o ponto no quadro atual, com histórico e revisão de arquivo. Se já houver marcador nesse quadro, nada é alterado. A operação não modifica os clips nem os tempos dos demais marcadores.

O grafo experimental de quadro único `experimentalVideoFrameGraph` consome os índices de origem calculados pelo plano de duas camadas, seleciona um quadro de cada entrada e alinha seus timestamps antes da mistura. Exige dois índices inteiros seguros não negativos. Não resolve sincronização de sequência, seleção por timestamps de fontes com taxa variável, geometria, cor ou composição de HTML; não participa do render de produção.

**Espaçamento tipográfico por camada.** O inspetor permite editar `letter-spacing` e `line-height` no elemento selecionado. Um número sem unidade em espaçamento entre letras é interpretado em pixels; em altura da linha é um multiplicador CSS. Campo vazio remove a declaração inline. A edição usa validação CSS, revisão e histórico existentes e permanece após reabrir; estilos herdados e descendentes seguem as regras CSS.

**Deslocar um quadro no Studio.** Os controles de timeline movem a seleção de clips da raiz e todos os membros dos seus vínculos em conjunto por 1/FPS, sem alterar offset ou duração. O movimento usa revisão, validação de referências e histórico do movimento em lote; se qualquer membro não puder ser movido, a edição inteira é recusada.

**Maiúsculas e minúsculas por camada.** O inspetor permite usar o estilo da composição ou aplicar `none`, `uppercase`, `lowercase` ou `capitalize` por `text-transform` inline. O texto original não é reescrito; a propriedade pode ser herdada pelos descendentes. A edição usa revisão e histórico de camadas e preserva as demais declarações e o HTML autoral.

**Studio — fades rápidos.** Para mídia editável com áudio, o inspetor pode preencher os dois fades com 0,5 s ou metade da duração informada, o que for menor. Duração ausente ou não positiva impede o preenchimento. A ação só prepara os campos; Aplicar grava os atributos pela edição versionada, sem alterar início, duração ou offset, e participa do histórico.

**Alinhar clip ao playhead no Studio.** Com um clip editável da raiz selecionado, o controle move seu início ao quadro do playhead e desloca todos os membros do vínculo pela mesma diferença. O movimento mantém duração e offset, preserva referências de outros clips e usa revisão, validação e histórico do movimento em lote. Se algum membro não puder ser movido, a operação inteira é recusada.

No texto de uma legenda, Alt + seta para cima ou para baixo move o foco para a legenda visível anterior ou seguinte, sem voltar ao início da lista. O atalho preserva rascunhos e não grava nem altera histórico ou playhead.

**Deslocamento de legendas em lote.** O Studio aceita deslocamento em segundos com precisão de milissegundos para cues simples ou karaokê em host de duração resolvida, sem offset ou mudança de velocidade. Os atrasos de início e fim das palavras reconhecidas acompanham o deslocamento, preservando seus tempos relativos. Recusa motion, CSS não reconhecido, tempos de palavras ambíguos ou fora do cue e qualquer cue fora do host; texto e estilo são preservados literalmente. A operação valida as revisões da composição e da legenda e constitui um passo de undo/redo.

**Studio — silêncio de clip (EDT-136, parcial).** Em clips editáveis com áudio, o botão Preparar silêncio do clip define o ganho linear como zero no rascunho e descarta edição pendente do campo em dB; as demais edições permanecem. Aplicar salva pelo fluxo normal de revisão e histórico. O ganho zero multiplica também a automação de volume.

O mixer oferece desativar todos os solos em uma operação, inclusive os de faixas sem clips visíveis. Ganhos e mute permanecem; a alteração usa revisão, atualiza a prévia e pode ser desfeita ou refeita como uma única entrada no histórico. Sem solo ativo, o botão fica desabilitado.

O botão Reativar todas as faixas remove o mute de todas as entradas do mixer, inclusive faixas sem clips visíveis, preservando ganhos e solos. A operação exige revisão atual, atualiza a prévia e constitui uma entrada de histórico; sem mute, fica desabilitada. Solo ativo ou ganho zero ainda podem manter uma faixa inaudível.

### Duplicação de camada no Studio

O painel duplica ao lado do original somente `div`, `span` ou `p` com `position: absolute` inline e conteúdo estático simples. O HTML original é copiado literalmente; a cópia começa na mesma posição. A operação recusa identificadores, atributos de referência ou de clip no trecho, scripts, folhas externas, seletores CSS complexos, regras de posição ou contadores e estruturas não reconhecidas. Subcomposições não são suportadas. A revisão evita gravar seleção obsoleta; a alteração participa de desfazer e refazer e persiste no arquivo.


Duplicação de camada do Studio é conservadora: exige posição absoluta inline com `left` e `top` explícitos em pixels ou porcentagem, documento composto apenas por elementos e atributos inertes suportados e CSS de regras simples com propriedades estáticas reconhecidas. Seletores relacionais, IDs na cópia, animações, funções, escapes CSS, mídia fora do subconjunto descrito abaixo e conteúdo ativo são recusados com `E_LAYER_COPY_UNSUPPORTED`; a recusa não grava o arquivo. Isso não garante equivalência visual para toda composição HTML.

Vídeos irmãos diretos da camada são aceitos quando vazios, com `src` relativo simples e atributos limitados a identificação, dados, estilo verificável, muted, playsinline e preload. Fontes aninhadas, manipuladores, URLs externas e outros atributos são recusados com `E_LAYER_COPY_UNSUPPORTED`; o arquivo de mídia não é alterado. Scripts e CSS ambíguo continuam recusados.

Diagnóstico local: `node --test packages/cli/test/studio-duplicate-layer.test.ts` compara capturas com Puppeteer e verifica revisão e undo/redo; defina `FRANKFRAMES_TEST_VIDEO` para um vídeo local caso a amostra padrão não exista. Sem essa amostra a parte de histórico com vídeo é omitida e o teste informa o motivo.

A busca permite substituir todas as ocorrências literais, respeitando maiúsculas e acentos, nos textos em rascunho. A substituição não grava nem cria histórico; cada legenda deve ser revisada e aplicada pelo controle existente. A exportação SRT continua bloqueada enquanto houver rascunhos.

Durante a gravação pendente de texto de legendas, os botões de desfazer e refazer ficam desativados e indicam a espera. Os atalhos globais entram na fila e operam sobre o histórico após a resposta, inclusive quando a gravação falha ou não há histórico. O desfazer nativo em campos de texto continua disponível e rascunhos não enviados são preservados.

Ao aplicar tempos de uma legenda, o histórico também aguarda a gravação e a releitura correspondente. Se o intervalo for recusado, a operação libera o histórico sem modificar o arquivo.

Ao dividir ou unir legendas, Desfazer/Refazer e a exportação SRT aguardam a gravação e a releitura; outra operação estrutural é recusada enquanto houver gravação de legenda pendente. Uma recusa do servidor libera o histórico.

No painel de legendas, o aviso da última tentativa de exportar SRT permanece após a releitura do painel: se houver rascunho, pede sua aplicação; caso contrário, se a gravação ainda estiver em curso, orienta tentar novamente; se o SRT tiver intervalos sobrepostos ou fora de ordem, informa que eles precisam ser ajustados para reimportação. Uma nova tentativa substitui esse aviso.

**Revisão da exportação (EDT-148).** O relatório de um job concluído permite solicitar a abertura do arquivo no aplicativo associado pelo sistema. A ação usa o trabalho selecionado, verifica que o destino ainda é arquivo e informa falhas. A abertura confirma a chamada ao aplicativo associado. Reprodução, codec e compatibilidade no dispositivo exigem verificação própria.
**Edição de camadas de subcomposição.** A gravação exige exclusividade demonstrável do arquivo na árvore da composição; referências compartilhadas, inseguras, ciclos ou links físicos adicionais são recusados com `E_LAYER_SHARED`, sem gravar. A seleção e a abertura não alteram arquivos.

O Studio permite aplicar todos os textos em rascunho em uma operação atômica de histórico. `POST /api/captions/<host>/batch-text` recebe `edits` com IDs distintos e textos, além das duas revisões; valida todos antes de gravar e exige exclusividade. Os tempos dos cues são preservados; a edição de palavras segue as regras de redistribuição de `editCaptionText`. Rascunhos de tempos não são aplicados pelo botão.

A busca e o botão de limpeza cabem no painel estreito e têm altura mínima de 44 px para toque.

O botão **Limpar busca** remove o filtro de legendas, mostra todas as linhas e devolve o foco à busca, preservando rascunhos, playhead e histórico.

**Concorrência de arquivos do Studio.** Leituras de arquivos pelo servidor e pelo compilador do preview e renomeações de edições no mesmo Studio são coordenadas por caminho, apenas durante a leitura ou renomeação. Preparação de mídia e mixagem não ocupam essa trava. Processos externos e outros caminhos de renderização não participam dessa coordenação; uma falha de sistema de arquivos continua sendo informada, sem repetição automática.

**Reserva de proxy (EDT-127).** Uma solicitação de geração reserva o estado do vídeo antes de aguardar a vaga compartilhada de GPU. Até concluir, falhar ou cancelar, pedidos duplicados e de desativação para a mesma mídia recebem `E_STUDIO_PROXY_BUSY`; uma rejeição duplicada não libera a reserva original. A origem é conferida ao obter a vaga, antes de iniciar o gerador, e novamente após a geração; mudança ou remoção é recusada. A reserva de estado pertence ao Studio que recebeu o pedido; outros aplicativos não são coordenados.

**Falhas de shader em proxy interpolado NVIDIA (EDT-127/153).** A geração monitora erros explícitos de compilação de shader mesmo quando não há efeito adicional. Se detectá-los, encerra o processo e recusa o proxy, sem substituir a rota por CPU. Isso não garante detecção de toda falha de driver nem resolve os travamentos Vulkan intermitentes em investigação.

**Inspeção de geração (EDT-134).** Cancelar uma inspeção também interrompe a espera pela vaga de GPU, sem iniciar render ou liberar o trabalho que a ocupa. A geração automática reserva essa vaga somente ao renderizar e inspecionar o rascunho; a execução do agente não a ocupa. Cancelar durante a espera impede o início do render.

**Transcrição no CLI (EDT-130).** `transcribe` e `captions` compartilham a vaga de GPU com o Studio quando o provedor resolvido é local; provedores remotos não aguardam essa vaga. Ctrl+C durante a espera cancela sem iniciar o provedor e retorna código 130. A coordenação não verifica se um executável Whisper local instalado usa GPU e não controla outros aplicativos ou versões antigas.

Ambos os comandos aceitam `--provider faster-whisper` com os caminhos locais de Python, modelo e bibliotecas CUDA configurados como no Studio; não baixam modelo nem trocam para outro provedor. `captions` respeita a escolha explícita de provedor. Nome inválido ou argumento ausente é erro. O worker exige CUDA/float16; isso não elimina CPU e RAM para áudio, carregamento ou controle.

Para provedores explícitos, o CLI consulta a mesma configuração de ambiente e `.env` do Studio, incluindo chave e URL de serviço compatível. A API `resolveProvider` também rejeita nomes de provedor inválidos em tempo de execução, sem selecionar outro serviço automaticamente.

Em `captions`, `--size LARGURAxALTURA` aceita inteiros positivos e pode aparecer antes ou depois da mídia. `-o` e `--out` selecionam o arquivo gerado; argumentos ausentes ou inválidos são rejeitados antes de executar o provedor, sem criar uma saída padrão por engano.

O CLI recusa a saída de `captions` se ela for a mesma mídia de entrada, inclusive quando caminhos reais ou identidade de arquivo revelam links, e recusa destinos que sejam links simbólicos. A verificação acontece antes da transcrição e antes da publicação. A legenda é gravada e sincronizada em temporário exclusivo na pasta de destino, depois publicada por renomeação, sem truncar um link físico criado após a conferência; cancelamento anterior à publicação preserva a saída existente. Mudanças externas concorrentes nos diretórios ou no próprio caminho de entrada não são uma transação de sistema de arquivos e não estão completamente cobertas.

**Inserção de fonte (EDT-126).** Ao inserir mídia da biblioteca, o Studio confere o caminho e o hash do arquivo antes e depois de medir a fonte; se mudar ou desaparecer, recusa a edição. O hash usa leitura em fluxo no host e pode demorar em arquivos grandes. Uma alteração externa após a última conferência continua possível.

**Salvamento e histórico persistente (EDT-125).** Edições do Studio, inclusive desfazer e refazer, validam os conteúdos esperados e publicam as alterações por journal. O diretório de journal deve ficar fora da raiz dos arquivos da transação, inclusive quando seu nome começa com `..`. Cada publicação de arquivo usa um temporário exclusivo e o journal permite recuperar uma interrupção do processo antes de o Studio abrir a composição. Um identificador temporário oculto na pasta associa novos journals à identidade da pasta e permite recuperar uma renomeação no mesmo volume quando essa identidade é verificável. Um identificador parcialmente escrito pode ser completado somente se for prefixo exato do esperado, a identidade conferir e nenhum arquivo da transação tiver sido publicado; após renomeação, o Studio exige um único journal correspondente. Cópias, identificador divergente, journal ausente ou identidade não comprovada são recusados; preserve os arquivos para análise. Journals antigos sem identificador ainda usam o caminho original. Uma colisão mantém o temporário que já existia. A recuperação recusa arquivos que mudaram fora da transação. A publicação envolve verificações cooperativas, sem garantia de durabilidade em falta de energia nem exclusão de editores externos ao Studio.

**Histórico de projeto.** Em `.ff-studio-history/`, cada composição raiz tem um índice versionado por nome e um registro por etapa. Os arquivos do histórico usam caminhos relativos e ficam fora das rotas de prévia. O Studio grava o passo, publica o índice de até 200 etapas no mesmo journal da edição e recupera ambos na reabertura. Se o projeto for movido após uma gravação completa, a pasta de histórico acompanha a composição. O Studio valida o encadeamento e os conteúdos atuais antes de restaurar a pilha. Se o índice estiver inválido ou os conteúdos divergirem, o projeto abre com o HTML atual e um aviso de histórico indisponível. Uma nova edição inicia outra pilha e preserva uma cópia do índice anterior como `recovery-<uuid>.json` na mesma pasta, sem restauração automática. Desfazer e refazer preservam as operações que atingem vários arquivos como um único passo.

**Limitação conhecida:** as operações de separar/duplicar fundo e editar camada ainda podem iniciar `loadPreview` dentro da fila de edições, aguardando preparação e mixagem quando o cache não está pronto. A trava por arquivo não elimina essa espera. O teste de concorrência do Windows não prova ausência de EPERM causado por leitores externos, exportação ou aliases de caminho.

**Aparo e fades de mídia (EDT-120).** Ao aparar a borda esquerda, um fade de entrada concluído é removido quando não é necessária uma janela de áudio; o fade de saída permanece ancorado ao fim. No primeiro aparo de mídia normal com áudio e velocidade constante alterada, o editor conserva a janela original de processamento mesmo sem fades, inclusive com voz e automação de volume; um fade concluído permanece nessa janela. O primeiro corte dentro de um fade cria uma janela que conserva a duração e a fase originais com velocidade constante ou curva de velocidade, inclusive com automação de volume e música sob ducking. Aceita áudio invertido e vídeo invertido com curva ou fase visual preservada; papel de voz é aceito em vídeo invertido com curva e no aparo inicial de vídeo estabilizado normal sem curva ou interpolação, quando a janela pode ser preservada. Congelamento, extensões de automação e demais casos de voz continuam recusados nesse caso. O trecho restante preserva o áudio e a janela pode ser estendida até seu início original. Demais cortes dentro do fade sem âncora compatível e extensões sem referência são recusados com `E_TRIM_UNSUPPORTED`. Em grupo vinculado, a recusa preserva todos os membros e o histórico.

Em mídia com janela de áudio ancorada, o inspetor permite alterar ou remover o papel de áudio, inclusive junto ao volume, sem modificar a janela; o ducking acompanha o novo papel e o intervalo visível.

O mixer completa a janela solicitada de áudio invertido antes de aplicar a inversão, também quando não há janela de fade explícita. Se a faixa for mais curta que essa janela, o trecho ausente torna-se silêncio no começo da reprodução invertida; aparar mantém a mesma referência. Na sondagem da exportação, as janelas de vídeo, áudio isolado e áudio embutido habilitado são comparadas às durações das primeiras faixas correspondentes; a comparação considera também janelas de áudio ancorado ou com curva e as janelas originais de interpolação ou estabilização. Se faltar mídia, o job informa o clipe e os tempos como aviso durante a execução e no resultado. A exportação não é bloqueada. Se não puder medir um áudio com duração autoral, avisa que a cobertura é desconhecida. A comparação usa o clipe completo mesmo em exportação parcial; nem todas as combinações de efeito foram validadas. Quando a faixa não informa duração, a sonda usa a do contêiner, que pode ser maior. A chave do cache de áudio do preview muda quando o comportamento do mixer muda.

Ao abrir a exportação individual ou de capa, o Studio consulta a cobertura da composição salva e apresenta os avisos antes de habilitar o início. No lote, verifica sequencialmente as sequências selecionadas e apresenta os avisos em cada linha antes de habilitar a fila; alterar a seleção ou fechar o diálogo cancela a consulta em andamento. A rota `POST /api/export/coverage` recebe a revisão e, opcionalmente, o ID de uma sequência listada no projeto; rejeita revisão antiga ou alterada durante a consulta e não cria job. A verificação sonda metadados e não renderiza vídeo. A composição completa é conferida mesmo em seleção, e a revisão não impede alteração posterior de mídia ou subcomposição. A revisão para iPhone não usa esta consulta; o render verifica novamente.

No ajuste isolado da borda final de vídeo invertido com curva de velocidade, o Studio conserva o relógio da curva, corrige o offset pela diferença da mídia consumida e ancora a janela original de fade e áudio. A borda pode retornar até o limite original. Keyframes de volume são preservados, inclusive em música sob ducking; ao aparar voz, a janela de ducking passa a acompanhar sua nova duração. O primeiro ajuste recusa extensões de automação ainda não comprovadas; alterações simultâneas também são recusadas.

Ao aparar o início ou dividir vídeo com velocidade constante e sem curva ou interpolação, o editor preserva a janela original em `data-video-phase-elapsed` e `data-video-phase-duration`, em segundos, inclusive sem efeitos e em cortes alinhados ao FPS da composição: o FPS da fonte pode ser diferente. Esses atributos só são válidos juntos, em vídeo sem congelamento, curva ou interpolação, e a duração visível somada ao tempo decorrido não pode ultrapassar a janela. A fase visual é usada na prévia e no render; a janela de áudio é preservada separadamente. Aparos posteriores podem retornar até o início da janela. A divisão preserva a fase visual e a janela de áudio nas duas metades. A borda final pode ser alterada dentro da janela original, com ajuste automático do offset para vídeo invertido; alterações simultâneas de início ou offset são recusadas. Alterações diretas de offset, velocidade, direção ou interpolação continuam recusadas enquanto houver fase preservada. Para vídeo invertido com interpolação, aparos e divisão preservam a janela original do fluxo óptico e do áudio. Em vídeo estabilizado no sentido normal, aparos e divisões também criam a fase quando necessário; ela continua válida ao desligar o efeito. O congelamento usa o quadro correspondente e remove a fase do quadro congelado. Projetos aparados antes dessa proteção não são corrigidos automaticamente.

Ao estender o início de vídeo normal, a fase visual pode ter tempo decorrido negativo: a referência continua no início anterior e os quadros existentes conservam sua posição. O offset ainda precisa permanecer dentro da fonte. Com áudio em velocidade alterada, extensão anterior à janela conhecida é recusada enquanto não houver garantia da fase do processamento de áudio; a volta dentro da janela existente permanece possível. A extensão anterior à janela de estabilização também é recusada enquanto a trajetória não estiver preservada. Vídeo invertido não aceita fase negativa.

### Equalização CUDA experimental

**Experimento de EQ CUDA (EDT-138).** `experimentalCudaAudioEq` é uma API interna opt-in para PCM
estéreo float32 little-endian a 48 kHz; recebe helper já instalado, três ganhos de −12 a +12 dB e
arquivos de entrada e saída distintos. Copia a origem para temporário, confere o SHA-256 da origem
durante a operação e recusa resultado se a origem mudar. O helper CUDA processa a cópia, e a API
confere tamanho e amostras finitas, mede pico absoluto e informa `exceedsFullScale`. Não aplica
limitação nem altera o áudio de entrada. A saída é publicada com link sem sobrescrever arquivo existente;
cancelamento antes da publicação encerra a tarefa e limpa temporários. Se o cancelamento coincidir com
a publicação, um link concluído prevalece. Falha de limpeza após publicação informa `published: true`.
Não há fallback para CPU; a confiança no helper é responsabilidade do chamador e as transferências de
PCM atravessam o host. O mixer usa esta API indiretamente, conforme os limites abaixo.

`experimentalCudaEqMedia` prepara uma cópia da primeira faixa de áudio de uma mídia como WAV float
estéreo a 48 kHz com o EQ CUDA experimental. A cópia da origem é verificada por SHA-256, e o WAV é
sondado para confirmar codec, canais, frequência e quantidade de amostras. Publicação, cancelamento e
aviso de pico seguem a mesma política de saída separada. O WAV começa no instante zero das amostras
decodificadas. A janela opcional `sourceWindow` aplica o corte na fonte antes de reiniciar timestamps e
reconstruir lacunas com o mesmo `aresample` do mixer; o chamador usa offset zero no WAV derivado. Testes
com uma lacuna e início deslocado cobrem cortes específicos, não todas as descontinuidades, velocidades,
fades ou limites de divisão. O filtro usa preenchimento com zero nas bordas da janela, portanto tratar
clipes adjacentes isoladamente pode alterar amostras na emenda. Metadados da fonte não são preservados.
O mixer usa esta função indiretamente no preview e no render quando o EQ está ativo.

`experimentalCudaEqContiguousClips` aceita de 1 a 1024 janelas contíguas em quadros de áudio de uma
mesma fonte e filtra o intervalo conjunto uma única vez. Só aceita WAV PCM estéreo 48 kHz, início
zero e duração conhecida; a validação ocorre na cópia, antes do processamento. As janelas são inteiras,
positivas e dentro da fonte. A saída informa offsets em amostras relativos ao WAV derivado. Janelas
descontínuas ou fonte incompatível falham antes de publicar; o EQ e seu contexto são compartilhados
na emenda. O mixer aplica esse agrupamento automaticamente aos clipes contíguos elegíveis.

O `mixAudio` aceita `audioEq: [graves, médios, agudos]` em dB e `cudaEqHelper`, com
configuração alternativa por `FRANKFRAMES_AUDIO_EQ_CUDA`; na ausência de ambos, Windows x64 procura
`audio/cuda/win64/cuda-audio-eq.exe` em `FRANKFRAMES_HOME` (ou no diretório padrão de assets).
Uma opção explícita inválida não cai silenciosamente no helper instalado; não há fallback para CPU.
Valores neutros mantêm o caminho existente. Com EQ ativo, prepara a janela autoral na GPU antes de
velocidade constante, volume e fades; clips contíguos elegíveis com a mesma fonte e ganhos compartilham
o filtro. A emenda compartilhada exige WAV PCM estéreo de 48 kHz e alinhamento de amostras; fontes fora
desse subconjunto retornam erro. Curva de velocidade, reversão, preenchimento de fonte e mix em outra
taxa ainda são recusados com EQ ativo. Um pico de EQ acima de 1 gera aviso, mas ainda pode saturar no
mix PCM; não é um limitador. O atributo `data-audio-eq` ativa o mesmo caminho no preview e no render,
e o inspetor do Studio permite editar cada ganho. Os avisos da mixagem aparecem na barra de áudio da
prévia e são preservados no próprio WAV em cache; erros e bloqueio de áudio têm prioridade na barra.
A chave do cache de preview inclui o hash do helper,
e a ausência ou troca do executável não reaproveita silenciosamente um mix antigo. Pedidos concorrentes
da mesma chave são serializados no mesmo processo; cancelamento enquanto espera não libera outro mix
antes do ativo terminar. Para instalar manualmente um executável compilado de origem confiável, use
`node scripts/install-cuda-audio-eq.ts <executável> <sha256>`. O instalador confere a cópia e não
sobrescreve um helper existente. O SHA-256 precisa vir de uma fonte confiável; calculá-lo do próprio
arquivo apenas verifica integridade da cópia. O `setup` ainda não distribui esse binário; suporte aos
casos recusados e redução de ruído de voz também não estão concluídos.

### Faster Whisper local CUDA (API backend)

`resolveProvider({ provider: "faster-whisper", fasterWhisper: { python, modelPath, cudaPaths } })` seleciona explicitamente o adaptador. `python` aponta ao Python com faster-whisper e CTranslate2 instalados; `modelPath` é o diretório absoluto de um modelo CTranslate2 já instalado e `cudaPaths` contém diretórios absolutos das bibliotecas CUDA/cuBLAS e cuDNN compatíveis. A entrada pode ser áudio ou vídeo suportado pelo faster-whisper. O processo filho usa CUDA e float16, dois threads de CPU, beam size 1 e timestamps de palavras em segundos relativos à fonte; idioma e cancelamento seguem o contrato `Transcriber`. Não há instalação, download ou fallback para CPU. Erros de inicialização, CUDA ou inferência retornam `E_WHISPER_FAILED`; configuração inválida retorna `E_TRANSCRIBE_UNAVAILABLE` e saída inválida `E_WHISPER_OUTPUT`. A saída JSON do processo é limitada a 16 MiB; exceder o limite encerra o processo e retorna `E_WHISPER_OUTPUT`. Mensagens do processo filho não são repassadas ao usuário, pois podem conter dados sensíveis. No Linux, os diretórios CUDA também são adicionados a `LD_LIBRARY_PATH`.

Quando o modelo retorna palavras com início igual ao fim, o adaptador tenta alocar até 20 ms por palavra no espaço anterior ou no início da palavra seguinte, dentro do segmento. A fronteira da palavra vizinha pode ser ajustada, e o intervalo total é preservado. Os tempos corrigidos são estimativas, não medições adicionais. Se não houver ao menos 1 ms por palavra ou se os tempos estiverem invertidos ou fora de ordem, a resposta é recusada com `E_WHISPER_OUTPUT`.

Teste real opcional: defina `FF_TEST_PYTHON`, `FF_TEST_MODEL`, `FF_TEST_CUDA_PATHS` (separados pelo delimitador PATH do sistema) e `FF_TEST_AUDIO`, e execute `node --test packages/transcribe/test/faster-whisper.test.ts`. Os recursos devem estar instalados previamente.


O Studio oferece seleção explícita `faster-whisper`, local e offline, com CUDA obrigatório e sem fallback. O servidor lê `FRANKFRAMES_FASTER_WHISPER_PYTHON`, `FRANKFRAMES_FASTER_WHISPER_MODEL` (diretório absoluto do snapshot CTranslate2) e `FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS` (diretórios absolutos separados pelo separador de PATH do sistema) do ambiente ou `.env` local, com precedência do ambiente. Caminhos não são aceitos da requisição. Falhas são sanitizadas; nenhum modelo é baixado e a mídia não é enviada. A aplicação, estilos, cancelamento e conversão de tempos seguem o contrato dos demais provedores.

O Studio mostra o seletor de modelos apenas para Faster Whisper, com os modelos locais disponíveis e a opção inicial de usar o modelo configurado. A ausência de modelos e falhas de consulta são informadas; a opção configurada continua disponível. Apenas uma escolha explícita envia `modelId`, nunca caminhos. Respostas antigas de consulta são descartadas ao trocar de provedor, e uma seleção de provedor ainda não sincronizada impede a transcrição.

Na ausência dos respectivos overrides, o Studio procura Python e bibliotecas pip NVIDIA em `~/.frankframes/faster-whisper` (ambiente virtual) e, no Windows, nas instalações `PythonNN` de `%LOCALAPPDATA%/Programs/Python`. Exige o módulo faster_whisper e arquivos de cuBLAS e cuDNN no mesmo ambiente. Não pesquisa PATH ou a pasta do projeto e não executa candidatos durante a descoberta; a execução ocorre apenas na transcrição solicitada. Os overrides continuam independentes e prevalecem. A detecção por arquivos não garante compatibilidade com o driver ou a GPU: falhas de execução apresentam orientação sem revelar caminhos. Instalações em outros locais exigem configuração explícita.

O painel de legendas exibe campos individuais para palavras temporizadas. Salvar uma palavra aceita um único termo sem espaços e usa a edição de texto existente, preservando os tempos das palavras, revisões, histórico e arquivo de origem exclusivo. Rascunhos de palavras sobrevivem à releitura e à troca de seleção, inclusive enquanto outra palavra é salva; bloqueiam a exportação até serem aplicados ou descartados explicitamente. Se a palavra de origem mudar ou desaparecer, o Studio preserva o rascunho e informa o conflito. Cues sem tempos por palavra continuam editáveis por frase. Não realiza cortes de fala nem tradução.

**Edição de geometria de camada animada.** Para camada absoluta com animação de transformação e geometria compatível, o Studio permite arrastar e redimensionar sem substituir a animação. O cálculo do resize considera a geometria visual no playhead, incluindo escala e origem; o gesto é recusado quando a geometria não puder ser preservada. A edição usa o histórico e persiste na reabertura.

No caminho Vulkan por camadas, duas imagens de vídeo diretamente na raiz e ocupando todo o quadro podem ser compostas na ordem dos elementos, com a primeira opaca e a segunda usando sua opacidade inspecionada. Elas podem estar presentes apenas em parte da composição, desde que haja um vídeo opaco em cada quadro; combinações com retrato empilhado ou sem Vulkan são recusadas. A opacidade CSS animada do vídeo acompanha cada seek na imagem substituta.

No CEF/Vulkan, um vídeo de fundo com opacidade CSS variável por quadro sobre fundo estático aceita também translação 2D e vídeos sobrepostos compatíveis. Os fundos de `html`, `body` e raiz são inspecionados antes de removê-los da camada superior e o vídeo é deslocado e misturado em shader Vulkan antes das demais fontes; a camada HTML permanece acima. Gradientes estáticos e uma imagem JPEG, PNG ou WebP local estática por ancestral compatível podem ser compostos junto com cores translúcidas, respeitando sua ordem, quando cada fundo coincide com o quadro e não tem borda ou padding. Para imagens, a URL deve ter a mesma origem e extensão `.jpg`, `.jpeg`, `.png` ou `.webp`; o navegador verifica a assinatura e estrutura, recusa APNG e WebP animados, limita cada arquivo comprimido a 24 MiB e aguarda sua decodificação antes de capturar. Exige helper CEF com `FF_CEF_BACKGROUND_READY_V1`; versões antigas retornam erro para atualização. O carregamento e a decodificação da imagem usam memória do navegador, sem garantia de execução integral na GPU. O CEF entrega uma única textura desses fundos ao grafo Vulkan, sem reutilizá-la para outro fundo superior. Na sobreposição simples de duas fontes com translação, o segundo vídeo é deslocado e composto sobre a base já misturada, inclusive em exportação de um quadro. Um único `div` vazio, opaco, estático, sem efeitos e de cor sólida cobrindo exatamente o quadro pode ficar atrás do vídeo: é ocultado da captura frontal e sua cor é composta na base; alterações incompatíveis detectadas durante a captura são recusadas. Elementos posicionados com `z-index` positivo permanecem acima mesmo quando aparecem antes do vídeo no HTML. Outros elementos anteriores que efetivamente fiquem atrás do vídeo são recusados, inclusive quando ele está opaco, para evitar que vazem à frente. Outros formatos de imagem, imagens externas, animação de fundo ou opacidade dos ancestrais, recorte, máscaras nos ancestrais, bordas, sombras, fundo colorido que não cobre o quadro e retrato empilhado continuam recusados nessa combinação. Em páginas com barras de rolagem, a inspeção pode recusar quando o fundo dos ancestrais não cobre a área útil. Alterações arbitrárias por scripts não são comprovadas. Não há fallback silencioso para CPU.

Essa composição da base também é aplicada quando a opacidade permanece em 1 e a translação revela o fundo. Metadados sem cor de fundo e elementos anteriores incompatíveis são recusados para evitar omissão. Foram comparadas amostras de uma fonte e de duas fontes sobre gradiente com o A001; outros layouts exigem validação própria.

Para ocultar o `div` anterior sem modificar a aparência de outros elementos, a inspeção recusa essa combinação quando a página contém scripts ou eventos, quando alguma folha CSS contém seletores por atributo ou quando uma folha não pode ser inspecionada. A verificação inclui regras aninhadas, folhas importadas e folhas adotadas pelo documento. Essa limitação conservadora evita alteração silenciosa por seletores e observadores; não muda a política de GPU nem oferece fallback em CPU.

O CEF/Vulkan também aceita translação 2D das duas fontes de quadro inteiro, com opacidade por quadro e fundo preto nas regiões sem vídeo. Esse caminho exige uma sobreposição de duas fontes em pelo menos um quadro do intervalo renderizado, permitindo quadros de fonte única antes e depois; um recorte com translação e sem nenhum quadro com duas fontes é recusado, pois ainda não há comprovação de equivalência; retratos empilhados com translação e transformações com escala, rotação ou perspectiva são recusados. A matriz computada não distingue operações que se anulam ou são identidade. A imagem substituta acompanha as transformações CSS do vídeo a cada seek quando não tem motion próprio. O aceite local com duas fontes sintéticas confirmou os quadros e um intervalo parcial na RTX 4060, além de 0 callbacks em software; não mede cópias internas do driver. A validação do A001 manteve o SHA-256 do resultado anterior.

### Análise experimental de cortes Vulkan

`detectVulkanScenes` exige dispositivo NVIDIA Vulkan e decodificação Vulkan comprovada; falhas de dispositivo, codec, shader ou metadados interrompem a análise, inclusive falha de shader relatada com processo encerrado com sucesso. A escala é 320×180 e somente cortes acima do limiar produzem metadados. Offset e duração são em segundos; os tempos retornados são relativos ao offset solicitado. O primeiro quadro do intervalo não possui quadro anterior para comparação. Nenhum fallback para CPU é permitido.

A detecção de cenas no Studio prefere NVIDIA Vulkan quando disponível. Falhas de codec ou processamento são exibidas sem troca automática de rota. A inspeção de quadros usa o mesmo inventário. No Linux, a rota CPU exige inventário PCI vazio e ausência de dispositivos DXG, DRM e NVIDIA detectáveis. No WSL, DXG recebe diagnóstico próprio, e a falta de exposição da GPU é inconclusiva. Um inventário vazio no Windows também é inconclusivo. A rota Vulkan solicita decodificação e filtros na GPU e devolve metadados de cortes. A sondagem no Windows tem prazo de dez segundos e o cancelamento alcança a sondagem e o FFmpeg. Os marcadores são salvos com a revisão capturada antes da análise, em uma operação desfazível.

Na compilação, descendentes de subcomposições expandidas recebem `data-ff-instance-id` estável por host; referências locais são resolvidas por `data-ff-start-ref`. Os atributos autorais `data-clip-id` e `data-start` permanecem no DOM para seletores CSS e inspeção. O parser ignora esses atributos privados em HTML autoral; apenas a opção explícita `trustedCompiled` permite lê-los em saída gerada pelo compilador. O compilador descarta valores privados presentes nas fontes antes de gerar os seus. IDs automáticos seguem a ordem local de cada arquivo, e referências alcançam descendentes da mesma composição.

Na identidade de clips, `data-clip-id` vazio ou formado apenas por espaços usa o ID automático; nos demais, espaços nas extremidades são removidos para a identidade interna. O atributo autoral permanece intacto na expansão e no preview, inclusive para seletores CSS.

No preview do Studio, a seleção de uma instância de vídeo destaca a imagem substituta do shim, respeitando sua janela de visibilidade. A raiz de composição dentro de um template mantém sua aparência e seus atributos, mas não cria uma instância adicional nem consome um ID automático na compilação.

O atributo `data-volume-extension-keyframes` contém pontos JSON `{time, volume}` (no máximo 32 pontos de extensão, independentemente da quantidade de pontos originais) numéricos, finitos e não negativos, com tempos únicos estritamente fora da janela de volume persistida. Exige a janela e pontos originais de volume; conflitos ou formato inválido causam `E_KEYFRAME_INVALID`. Os pontos interpolam linearmente até o valor da borda original e mantêm constante o valor além do ponto extremo. Sem o atributo, o comportamento anterior permanece. A prévia usa os mesmos pontos e sua chave de cache considera a extensão. Dentro da janela a extensão preserva a avaliação histórica, incluindo o arredondamento de sua duração a seis casas. Se uma inclinação ou intervalo não for representável no mixer, preview e render falham com `E_AUDIO_KEYFRAME_RANGE` antes de produzir áudio. A migração de ponto legado apenas de volume com `curve` é recusada com `E_ATTRIBUTE_INVALID`, sem alterar HTML ou histórico. Se dois pontos da extensão, ou um ponto da extensão e outro original, estiverem a até 0,5 ms entre si, o Studio recusa a edição da trilha com `E_ATTRIBUTE_INVALID`, sem alterar o arquivo ou o histórico. Ao mover um ponto legado exclusivamente de volume sem indicar a trilha, o Studio separa a automação e preserva as propriedades visuais dos demais pontos.

A edição de volume legado com janela persistida separa atomicamente as trilhas visual e de volume antes de aplicar a operação; desfazer restaura o arquivo anterior. Um tempo de extensão igual ao de qualquer ponto original, mesmo fora da janela, é erro `E_KEYFRAME_INVALID`; a edição recusa o conflito até a correção explícita do arquivo.

O ducking de música com janela de fade dividida usa a janela original do fade antes do recorte de cada parte, preservando a atenuação sob voz. Alterações posteriores de papel, faixa ou mute recalculam as janelas de voz audível.

O HTML compilado de preview e render atribui a cada clip `data-ff-public-instance-id`, igual ao `instanceId` da API (segmentos locais codificados por `encodeURIComponent` e separados por `/`). A comparação deve usar o valor integral do atributo; ele é metadado interno, não altera `data-clip-id` autoral nem seletores CSS. Valores presentes nas fontes são descartados, inclusive em elementos que não são clips, e variáveis não podem definir atributos `data-ff-*`. Os segmentos públicos usam os IDs autorais antes da aplicação de variáveis, inclusive nos hosts; as variáveis continuam alterando os IDs usados pelo render e seus seletores. A identidade automática depende da estrutura de cada arquivo. O Studio permite editar a cor de texto de clips em subcomposições por instância. A regra é armazenada na composição principal e aplicada ao HTML compilado por esse vínculo; a fonte compartilhada permanece intacta. A edição aceita cores #RRGGBB e participa do histórico de edição da sessão. A regra respeita a cascata CSS: estilo inline, regras mais específicas ou animação de cor podem prevalecer. Identidades automáticas podem mudar quando a estrutura da fonte muda; IDs autorais estáveis são recomendados. Tamanho de fonte em pixels (maior que zero até 1000), cor de fundo #RRGGBB e opacidade de 0 a 1 também são editáveis por instância, em regras independentes. Cada salvamento altera somente a propriedade escolhida e participa das mesmas verificações de revisão e histórico. A interface avisa que a cascata e animações podem prevalecer; o CSS autoral não é sobrescrito. Elementos sem clip ainda não são editáveis por instância.

O inspetor permite remover individualmente os ajustes de cor de texto, tamanho, fundo e opacidade da instância, retomando a cascata da composição compartilhada. Restaurar uma propriedade que já não tem ajuste não grava o arquivo nem cria histórico. Campos de tamanho e opacidade sem ajuste ficam vazios, sem apresentar um valor presumido como se fosse o estilo original.

No editor de camadas, **Trazer à frente** e **Enviar para trás** calculam um `z-index` acima ou abaixo dos elementos com o mesmo pai. Para irmão com uma animação CSS infinita ou finita, também consideram os limites dos keyframes se as curvas forem `linear`, `ease`, `ease-in`, `ease-out` ou `ease-in-out`, com atraso finito, duração positiva finita, keyframes numéricos completos de zero a um e composição substitutiva. Quando o estilo original pode aparecer antes ou depois da animação, incluem também esse valor, medido temporariamente fora da janela e restaurando o tempo da animação. O relógio fornece animações válidas mesmo após terminarem. A alteração preserva o restante do estilo inline e participa de revisão e histórico. O comando recusa elementos estáticos fora de flex/grid, `z-index` animado na própria camada, animações de irmãos fora desse subconjunto, limites numéricos e estilos prioritários que impeçam a alteração. Contextos de empilhamento de ancestrais, fundos do pai e alterações por scripts podem afetar a ordem visível; não é uma reordenação global do documento. Aceites opt-in conferem sobreposições exportadas por CEF/Vulkan; não cobrem todos os contextos CSS.

O aceite opt-in `studio-instance-gpu.test.ts` exporta um quadro sintético por CEF/Vulkan antes e depois de restaurar opacidade e fundo, compara pequenas regiões das duas instâncias e confere que a fonte compartilhada não mudou. Não valida todos os estilos nem sequências animadas.

A edição de cor de uma instância exige as revisões da composição e da árvore de fontes lida na seleção. Se qualquer fonte percorrida mudar, a gravação retorna conflito e exige nova seleção; a verificação é repetida após a validação, imediatamente antes de gravar. O Studio informa falhas de rede e conflitos sem anunciar sucesso.

A gravação da cor volta a comparar o arquivo principal imediatamente antes do rename, dentro da serialização do Studio. Essa verificação reduz a janela de conflito, mas não é uma troca condicional atômica contra editores externos.

Ao desfazer ou refazer, o formulário da instância selecionada atualiza cor e revisões quando as revisões da seleção coincidem com as anteriores à operação e as revisões recarregadas coincidem com as posteriores. Mudanças externas preservam o conflito até nova seleção.

`generateProxy` gera MP4 em cache a partir de um vídeo regular, sem escrever na fonte. A geração limita largura e altura a 960 px, mantém a proporção, produz dimensões pares e evita ampliar vídeos menores. A chave v5 inclui caminho real, identidade e metadados do arquivo, SHA-256 integral e rota. A identidade é verificada durante a leitura, sob o lock imediatamente antes da publicação e novamente após validar um vencedor concorrente, antes da reutilização. Cache inválido orienta remover o diretório inteiro da entrada. O vídeo temporário é validado quanto a codec AV1, duração e decodificação completa e publicado junto ao seu SHA-256 em um diretório renomeado atomicamente; a reutilização verifica o digest e cache inválido falha. A publicação é o ponto de conclusão: cancelamento observado antes do início do rename impede a publicação; se ocorrer durante o rename, a publicação pode vencer e o resultado permanece disponível para outros leitores. O resultado informa chave, caminho, rota (`nvidia` ou `cpu`) e reutilização. O inventário compartilhado seleciona NVIDIA PCI ou NVIDIA exposta via DXG no WSL, confirmada por `nvidia-smi`. A rota CPU exige inventário conclusivo sem GPU. Uma GPU visível sem rota compatível retorna diagnóstico. Na NVIDIA, o FFmpeg testa a mídia e os recursos efetivos usando decodificação CUDA, `scale_cuda` e AV1 NVENC com quadros CUDA, sem `hwdownload`. A sondagem de saída lê os metadados do contêiner, e a validação NVIDIA exige superfícies CUDA. Falhas de codec, driver ou recursos são diagnosticadas sem fallback. `AbortSignal` encerra o FFmpeg, aguarda seu fechamento e remove temporários. Falta de espaço identificada por `ENOSPC` ou pela mensagem do FFmpeg `No space left on device` retorna `E_PROXY_DISK`, com orientação para liberar espaço; cancelamento tem prioridade e falhas de codec continuam diagnosticadas pela rota. Erros `E_PROXY_*` incluem orientação.

A validação por decodificação completa, inclusive de cache reutilizado, encerra o FFmpeg após 60 segundos sem avanço de quadro e informa falha; cancelamento continua tendo prioridade. A interpolação Vulkan pode travar mesmo com superfícies adicionais; o limite evita espera indefinida, mas não corrige a causa nem troca para CPU.

O cache limita publicações a 100 entradas e 20 GiB por padrão, configuráveis por `maxCacheEntries` e `maxCacheBytes`; ao atingir o limite retorna `E_PROXY_LIMIT`, sem remoção automática. Publicações serializam a contagem com SQLite entre processos; após 30 segundos de ocupação retornam `E_PROXY_BUSY`. Cada geração passa `maxTemporaryBytes` (padrão 2 GiB) ao limite de saída do FFmpeg e recusa publicação ao atingir esse valor. O limite do FFmpeg é aproximado e pode ser ultrapassado por dados em buffer; não reserva espaço em disco nem limita a soma de gerações concorrentes. Temporários de outras gerações e órfãos não são removidos automaticamente.

O fundo por instância pode ter sua regra removida para voltar à cascata, inclusive à transparência. Durante o salvamento, a troca de instância aguarda a conclusão; a revisão selecionada só avança quando a releitura corresponde à resposta e à árvore original.

O shim serializa a decodificação de mídias e aguarda todas as imagens de uma rodada mesmo após falha. No limite exato entre quadros, a seleção tolera o erro de ponto flutuante da conversão de tempo. O relógio de seek atualiza imediatamente; um seek substituído por outro seek ou tick antes de concluir rejeita com `E_SEEK_SUPERSEDED`, sem alegar sucesso. A captura sequencial aguarda cada seek. Ao pausar ou terminar, o último instante do transporte permanece solicitado mesmo com decode pendente. Falhas de decode são informadas em `liveErrors` no preview.

A sondagem `POST /api/export/preflight` aceita `frameRange` no mesmo formato de exportação. Intervalos malformados retornam HTTP 400 `E_BODY_INVALID`; fim além da composição retorna HTTP 400 `E_FRAME_RANGE`. O Studio refaz a sondagem ao alternar entre composição inteira e seleção, convertendo o marcador de saída inclusivo em fim exclusivo. O helper CEF antigo aceita até 16.384 quadros no intervalo efetivo. O helper que anuncia `FF_CEF_MARKER_RGB24_V1` tem capacidade teórica de 16.777.215 marcadores distintos; limites de saída, memória e tempo podem restringir a execução antes disso. A ausência da capacidade mantém o limite antigo; erros e cancelamento da consulta são propagados. Um teste anterior processou 16.400 quadros com CEF/Vulkan; após integrar o progresso, um teste adicional de dez quadros ao redor da fronteira confirmou essa rota, sem repetir a exportação longa completa.

### Cópia de revisão para iPhone por NVIDIA

A CLI `frankframes iphone-review <master> -o <revisão.mp4> --allow-h264` e a API `createIphoneReview` criam um MP4 separado a partir do primeiro vídeo AV1, com opt-in explícito e aviso sobre patentes AVC. Exigem FFmpeg permitido com NVDEC/CUDA e `h264_nvenc`; falhas não acionam vídeo por software. Codificam H.264 High yuv420p, nível até 4.1, e o primeiro áudio, quando presente, em AAC-LC estéreo 48 kHz. A revisão mantém a resolução e cadência do master quando compatíveis. Ajusta dimensões ímpares e reduz proporcionalmente masters acima do limite espacial para caber em 1920×1080 ou 1080×1920. Se necessário reduz a cadência para caber no limite de macroblocos por segundo. A escala e a seleção dos quadros operam sobre superfícies CUDA. A saída recebe faststart e é publicada sem sobrescrever destino existente. Outras faixas e metadados não são garantidos. No Studio, a cópia de revisão recebe caminhos separados e exige confirmação explícita a cada execução. Compartilha a reserva de jobs de exportação, informa progresso indeterminado, falhas e cancelamento e não oferece sobrescrita. Uma publicação concluída prevalece sobre cancelamento simultâneo; falha na limpeza após publicação mantém o job falho e informa o caminho publicado. Cancelar e fechar aguardam a limpeza.

Antes de publicar, o programa verifica duração, dimensões pares, macroblocos, taxas informadas, bitrate médio e sincronismo de áudio, com tolerância de 150 ms. Picos instantâneos, VBV/HRD, quadros de referência e timestamps individuais não são certificados. O aceite com um trecho real na RTX 4060 comprovou a rota solicitada CUDA/NVENC e disputa de publicação, não a reprodução em iPhone físico nem ausência de cópias internas do driver.

Ao concluir a cópia de revisão, o Studio apresenta CUDA/NVENC como rota solicitada; a mensagem não comprova a ausência de cópias internas nem substitui o aceite em um iPhone físico.

O programa faz uma cópia temporária da origem e compara hashes antes, durante e depois da conversão: são três leituras integrais da origem, com SHA-256 na CPU e I/O em disco. Mudança e restauração entre verificações podem não ser detectadas. Cancelamento simultâneo à publicação pode ocorrer depois do link atômico, deixando a cópia publicada; se a limpeza falhar após publicação, o erro informa o destino. O aceite de sinal no Windows continua pendente.

A medição de mídia do Studio encaminha o sinal de cancelamento às sondagens de áudio, duração e vídeo do ffprobe; requisições já canceladas não devem aguardar a leitura da mídia.

O plano CEF/Vulkan e sua sonda aplicam `vflip_vulkan` após a rotação para fontes com matriz espelhada. Falha no filtro é informada sem fallback silencioso. A prévia convencional e a exportação foram testadas com quatro rotações em fontes sintéticas; isso não comprova todas as combinações de efeitos, codecs ou cópias internas do driver. Outras rotas, incluindo estabilização e interpolação de fontes espelhadas, ainda podem recusar o caso.

A transcrição do Studio extrai temporariamente o áudio correspondente ao offset e à duração do clip, considerando a velocidade ao calcular a duração na fonte; a extração não altera a velocidade. Provedores remotos recebem partes de até 600 segundos, com dois segundos de sobreposição. Os tempos são convertidos para segundos da fonte. Se apenas a última palavra da última parte começar dentro do áudio e terminar até um segundo depois do fim, seu fim é limitado ao trecho, a interface avisa que é incerto e impede usá-la para um corte; a legenda pode terminá-la no limite do áudio. Outros tempos inválidos retornam `E_TRANSCRIBE_TIMING`. A união remove palavras idênticas com intervalos sobrepostos; fronteiras que não podem ser reconciliadas com segurança retornam `E_TRANSCRIBE_OVERLAP`, inclusive palavras próximas ambíguas e palavras incompletas em relação aos segmentos. Se houver partes com fala sem tempos por palavra, a resposta usa segmentos e não oferece palavras parciais. A quantidade de áudio extraído é conferida, mas não comprova ausência de lacunas internas. Cancelamento encerra a extração e temporários são removidos; o processamento de áudio usa CPU.

Palavras devolvidas pelo provedor devem ter duração positiva; o Studio recusa a resposta antes de oferecer aplicação se o início e o fim forem iguais.

Na transcrição, o cancelamento da requisição interrompe também os streams de leitura usados no hash de integridade da mídia, antes e depois do reconhecimento.

Ao escolher revisão para iPhone com origem vazia, o Studio sugere o último export AV1 concluído como master. Se o destino ainda aponta ao master ou está vazio, sugere uma cópia com sufixo `-iphone.mp4`; caminhos já escolhidos permanecem editáveis e não são substituídos.

O progresso CEF acompanha os metadados de inspeção em ordem e, com helper atualizado, os quadros sequenciais aceitos pelo encoder Vulkan. Aceitar quadros não confirma a finalização do MP4, que depende das verificações finais. Helpers anteriores continuam funcionando sem progresso incremental de codificação. Se o callback falhar, o supervisor é interrompido e seu encerramento confirmado antes da propagação do erro; cancelamento explícito tem prioridade. Em aceite de 10 quadros, o helper atualizado relatou progresso nas duas etapas e zero callbacks em software na rota CEF/Vulkan.

O helper informa o primeiro quadro codificado, múltiplos de 30 e o último; o leitor aceita contagens crescentes dentro do total e ignora repetições ou regressões. Isso reduz o log da codificação, mas a inspeção ainda mantém metadados por quadro e pode atingir os limites de memória e saída em projetos muito longos.

A inspeção CEF valida os metadados na chegada e não mantém sua saída bruta integral em memória. A linha pendente tem limite de 64 MiB em caracteres e o stderr continua limitado. Com trace habilitado, a saída é gravada incrementalmente em disco, podendo crescer com a duração. O plano ainda retém um objeto por quadro; não foi medido o pico de memória em vídeo longo. O aceite curto confirmou inspeção, exportação Vulkan, áudio e cancelamento, sem provar ausência de cópias internas do driver.

A infraestrutura experimental de transações multifile usa manifesto, verificação de conteúdo, bloqueio cooperativo e journal recuperável; o histórico pode planejar e confirmar passos com vários arquivos. Ainda não está conectada às leituras, à API ou à interface do Studio e não oferece exclusão contra programas externos que ignorem o bloqueio. Ela não torna a duplicação independente disponível ao usuário.

O Studio consulta o inventário físico na admissão de cada export: com NVIDIA, exige AV1 e força CEF/Vulkan estrito mesmo em pedidos antigos com `vram: false`; sem GPU comprovada, seleciona software. Sondagem inconclusiva ou GPU física sem rota suportada falha. O diálogo apresenta a escolha automática; valores antigos permanecem ocultos por compatibilidade e não alteram a decisão do servidor. O teste com `vram: false` confirmou CEF/Vulkan em vídeo real. A API pública do produtor também aplica a política. No Windows, inventário vazio é inconclusivo, portanto a ausência de GPU ainda não é comprovada nessa plataforma.

A sondagem do diálogo também consulta o inventário: informa rota `cpu` somente quando a ausência de GPU é comprovada, sem prometer que o render já foi validado; seleção fora da composição continua recusada e opções que exigem CEF/Vulkan, inclusive capa AVIF, aparecem indisponíveis. Sonda inconclusiva retorna `E_GPU_POLICY`, sem supor CPU. A ausência de GPU foi simulada nos testes, não validada em máquina física.

Quando a seleção da rota falha, a API de export do Studio retorna HTTP 503 com `E_GPU_POLICY` e não admite trabalho. No CLI em JSON, uma escolha incompatível também retorna `E_GPU_POLICY`; codec não compatível com a rota GPU no Studio retorna `E_EXPORT_GPU_CODEC`. Isso não comprova que toda operação do sistema ou o áudio esteja na GPU.

A divisão simultânea de mídia simples vinculada preserva keyframes visuais, volume e fades usando a mesma janela temporal da divisão individual; trechos com referências externas ao grupo podem ser divididos novamente. Elementos externos e outros membros do grupo que referenciam o fim dos clipes cortados passam a referenciar a segunda metade para conservar seus instantes. A operação é registrada como um passo de histórico. Restrições para transições e motion não comprovados continuam em vigor; uma falha não grava uma divisão parcial. Uma regressão de áudio comparou o PCM antes e depois de dois cortes em fades vinculados.

Transições de mídia vinculada são preservadas também em divisões dentro da sobreposição, na entrada e na saída, desde que as âncoras e a continuidade sejam preservadas. Curvas, tempos e offsets foram verificados, assim como histórico do Studio; amostras de imagem foram comparadas em CEF/Vulkan para dissolver e empurrar.

O aceite opt-in do Vídeo 3 copia os arquivos, altera o fundo pela API do Studio e exporta um quadro antes e depois com CEF/Vulkan. A comparação decodifica e recorta na GPU duas regiões de 2×2 pixels, verificando mudança no fundo e estabilidade fora do cartão; hashes conferem os originais. Essa amostragem não prova fidelidade em todo o quadro, o movimento completo ou a reprodução no iPhone.

A divisão de clip preserva a duração e a fase originais dos presets `data-enter`, `data-exit`, `data-emphasis` e `data-camera` na raiz, inclusive em mídias vinculadas. Foram comparadas amostras de entrada, saída e ênfase no preview e no histórico, além de regiões de 2×2 pixels de quadros exportados em CEF/Vulkan para entrada e câmera. Motion em descendentes e texto dividido por palavras usam a mesma âncora; testes comparam curvas e amostras de imagem CEF/Vulkan. Elementos com animação interna que contenham IDs HTML, IDs internos de clipe ou scripts continuam recusados para evitar duplicação insegura. A divisão da saída em empurrar preserva a curva entre partes contíguas, com teste de amostras CEF/Vulkan; outras cenas e configurações ainda exigem validação.

Em divisões fracionárias, duração, offset da mídia, fases de animação e volume e referências de transição são registrados com até 12 casas decimais. O compilador preserva frações de milissegundo nas âncoras de visibilidade e de composição; o relógio tolera um nanossegundo nas bordas para compensar aritmética de FPS racional. Em um aceite com A001 a 30000/1001 fps, 12 quadros CEF/Vulkan no entorno do corte foram idênticos antes e depois. Outras fontes e cenários seguem pendentes de validação.

A divisão de voz ou música em velocidade constante mantém a janela original de processamento para preservar resampling, atempo e ducking, também em cortes vinculados. Regressões comparam PCM antes e depois e exercitam o histórico do Studio. Em metades ancoradas com ou sem fade, uma trilha de volume existente com janela completa pode ser editada sem alterar a outra metade; em voz ou música uma trilha ausente pode ser criada com pontos neutros na janela original. Regressões de áudio compararam as metades com fade e ducking, e o Studio verificou desfazer e refazer. Testes de áudio sintético compararam PCM em 0,5×, 1,25×, 1,5× e 2×, com fade, automação e faixas vinculadas; o mixer corta amostras excedentes após o fim autoral do clip; a imagem de vídeo em 1,5× teve amostras 2×2 comparadas em três quadros ao redor do corte na rota CEF/Vulkan; outras velocidades, posições e emendas com fontes distintas ainda exigem validação.

Para mídia sem papel de áudio, fade, EQ ou alteração de velocidade, o mixer pode reunir metades consecutivas da mesma fonte com a mesma curva de volume, janela original e fase contínua. Curvas, janelas, fases ou fontes diferentes permanecem separadas. No A001 a 30000/1001 fps, corte fracionário com automação produziu 19.219 amostras AAC decodificadas idênticas à versão sem corte; o processamento de áudio permanece no host.

Duplicar ou colar um host de subcomposição no Studio cria uma cópia HTML ao lado do original, com identidade interna isolada e histórico que desfaz/refaz ambos os arquivos. Folhas `<style>` ou folhas vinculadas locais são aceitas quando o host original já declara `data-ff-isolate-css="true"` e a compilação aceita suas regras; folhas locais e `@import` locais compatíveis são incorporados à cópia e seus recursos relativos são ajustados; condições simples `supports`, mídia e camadas CSS, inclusive aninhadas, são preservadas por instância. Importações com ciclos, opções ainda não suportadas ou fontes remotas são recusadas, assim como scripts e subcomposições aninhadas. O teste de API cobre edição de texto da cópia, original preservado e histórico; testes no navegador verificam Ctrl+D, desfazer/refazer, edição no inspetor e estilos e animações independentes em dois arquivos, inclusive após alterar uma folha vinculada original. Esses testes não comprovam independência de CSS global ou scripts externos da composição principal. Uma transação interrompida fica registrada em journal local fora do projeto. O bloqueio SQLite é liberado quando o processo encerra, e a reabertura recupera o journal sem intervenção. Uma pasta de bloqueio deixada por versão anterior exige confirmar o encerramento dos processos antes da remoção manual.

Aceite local de revisão pelo Studio: em 2026-11-29, `FRANKFRAMES_IPHONE_MASTER=out/a001/a001-cef-vram.mp4 node --test packages/cli/test/studio-iphone-acceptance.test.ts`, com FFmpeg LGPL do projeto e RTX 4060, passou. O teste usa a interface, exige opt-in, confere H.264/AAC e hash do master. Não comprova reprodução em iPhone físico.

A mixagem reconcilia lacunas e sobreposições nos timestamps de áudio antes da velocidade e dos efeitos: lacunas produzem silêncio e sobreposições descartam amostras. Diferenças inferiores a 1 ms ficam sujeitas à precisão do resampler. A chave do cache de prévia muda quando o grafo é atualizado.

No plano CEF/Vulkan, metades consecutivas da mesma fonte podem compartilhar uma leitura quando a velocidade, orientação, continuidade e seleção de quadros coincidem. Curva de taxa constante, inclusive a fase visual deixada por um aparo, não impede a união: a seleção de quadros das duas metades é conferida antes de juntar. A comparação de amostras 2×2 no A001 cobre somente o corte testado em 1,5×; não comprova toda a imagem nem emendas entre fontes diferentes.

### Prévia temporal de vídeo simples na NVIDIA

Em clipes compatíveis sem remoção de fundo, redução de ruído, estabilização, interpolação, curva ou inversão, o Studio pode gerar um proxy AV1 temporal com decodificação e codificação Vulkan. Congelamento compatível usa um proxy de um único quadro; perto do fim, a seleção preserva o último quadro quando o offset está dentro da duração sondada. Quando a duração da faixa de vídeo não está disponível, a sondagem usa a do contêiner, que pode ser maior. Correção de cor e LUT são aplicadas no proxy; posição, opacidade, máscara, desfoque e mesclagem da sobreposição são aplicados no player. Rotação ortogonal por metadados é preservada no proxy e interpretada pelo player; para fonte espelhada, a orientação é aplicada na GPU e a matriz é removida do derivado. A orientação informada é conferida com a fonte antes da geração. O player usa o proxy por HTTP e o áudio da composição; a exportação continua usando a fonte original. A grade inclui início, offset, velocidade constante, fase visual preservada em aparos e divisões e FPS racional entre 1 e 240. O cache é invalidado pela identidade da fonte, pelos parâmetros de tempo e pelo conteúdo da LUT; o Studio confere a identidade e os metadados das LUTs antes de reutilizar ou servir a prévia. Outros casos permanecem nas rotas existentes, inclusive extração de JPEG para o host. A aceleração disponível no navegador não comprova qual decoder foi usado nem ausência de cópias internas; arquivos codificados, áudio e coordenação também utilizam memória do sistema.
