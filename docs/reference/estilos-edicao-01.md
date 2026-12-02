# Referência de edição 01 — 20 efeitos em vídeo vertical

Referência enviada em 26/11/2026. Quadro de 720 × 1280 a 30 fps, 780 quadros de vídeo (26 segundos).
A revisão percorreu todos os quadros para detectar a seleção do painel lateral e conferiu os estados
visuais e as emendas em folhas de contato. Os tempos abaixo aproximam a entrada e a saída visual de
cada demonstração. As receitas descrevem uma implementação própria a partir do resultado visível.

## O que dá unidade ao vídeo

- Uma pessoa em plano médio mantém o olhar, a fala e o gesto como referência. O cenário escuro retorna
  entre demonstrações. A mesma pessoa também vira recorte, impressão e ilustração nos momentos de impacto.
- O painel fixo à direita funciona como índice e barra de progresso. A seleção branca muda junto da ação.
  As interfaces aparecem em frente ou atrás do sujeito conforme o que fazem na cena.
- Cada efeito costuma entrar, ficar legível e ceder espaço ao próximo em aproximadamente um segundo.
  A chamada de comentário mantém a seleção por cerca de quatro segundos. A direção do movimento costuma
  vir do gesto, da palavra falada ou do próprio objeto, como a fenda que abre o jornal.
- A fala em inglês nomeia cada demonstração. O áudio sugere uma trilha ritmada e a análise estimou ~122 BPM.
  Os transientes detectados no mix ainda não identificam os efeitos sonoros nem a origem da trilha.
  Para reproduzir a edição, ancore a animação na palavra e reserve sons curtos para ações que pedem som,
  como digitação, rasgo e impacto.

## Efeito por efeito

O tempo de animação em cada receita é um ponto de partida a 30 fps. Ajuste a entrada ao ataque da fala
e mantenha uma pausa curta no estado legível.

| Referência | Efeito | Como reproduzir |
| --- | --- | --- |
| 0,00–1,30 s | **01. Live cursor** | Sobre o vídeo, desenhe um retângulo de seleção com alças, etiqueta e cursor separado. Mova o cursor até a alça em 6–8 quadros, arraste mudando a largura e o contorno em 10–12, e solte com leve acomodação. Um brilho curto na alça dá resposta ao clique. HTML/CSS com keyframes para cursor, caixa e etiqueta. |
| 1,30–2,43 s | **02. Clone row** | Recorte a pessoa com alfa. Duplique o mesmo ponto da fala para os dois lados, diminua as cópias e revele-as de trás do sujeito em 8–10 quadros. Mantenha o centro maior e à frente. Um pequeno atraso entre laterais dá profundidade. Para manter o áudio limpo use só uma faixa de voz. |
| 2,43–3,40 s | **03. Day dial** | Faça uma passagem vertical do cenário escuro para papel claro. Coloque um mostrador circular com marcas, números e ponteiro atrás da cabeça. Revele e gire o mostrador atrás do recorte do sujeito em 8–10 quadros, segure e recolha. Formas HTML/CSS ou Canvas com a máscara do personagem sobre elas. |
| 3,40–4,60 s | **04. Predict keys** | Monte teclado e sugestões como HTML em grade. Suba o bloco pelo rodapé em 6 quadros. Atualize campo e a linha de sugestões a cada estado de digitação, ilumine a tecla tocada por 2–4 quadros e altere o cursor na mesma batida. Textos e palpites podem ser dados do roteiro. |
| 4,60–5,70 s | **05. Orbit ring** | Distribua letras ao redor de uma elipse. Calcule escala, posição e opacidade pela profundidade. Divida a volta em dois grupos para passar a metade traseira atrás da cabeça e a dianteira à frente. Faça a rotação pelo tempo da composição. Use recorte de pessoa e CSS 3D ou Canvas. |
| 5,70–6,70 s | **06. Code body** | Converta a imagem em uma grade de caracteres. Amostre luminância e cor do vídeo por célula e escolha o caractere pela densidade do glifo. Revele a conversão de cima para baixo em 10–15 quadros até o corpo ficar todo tipográfico. Use Canvas ou shader e preserve a cadência da imagem original. |
| 6,70–7,70 s | **07. Post wall** | Monte uma malha de miniaturas ou quadrados acima do sujeito. Preencha colunas ou grupos em cascata, animando um contador com o número de blocos revelados. Realce algumas peças de amarelo e mantenha o personagem à frente onde a malha cruza a cabeça. HTML/CSS, Canvas ou quadriculado pré-renderizado. |
| 7,70–8,67 s | **08. Letter dive** | Cubra o quadro com papel claro e abra o vídeo só dentro dos glifos de uma palavra serifada. Revele a palavra em cerca de 10 quadros e escale a máscara em torno de um traço largo até os pixels do vídeo preencherem todo o quadro. Emende com o plano normal no último quadro da máscara. Use alfa do texto em Canvas, máscara de luminância ou compositor. |
| 8,67–12,63 s | **Bônus. Comment drop** | Mostre um campo de comentário com avatar. Faça a palavra subir ou formar-se letra a letra e simule a publicação, convertendo o campo em cartão. Empilhe uma resposta com leve atraso e mostre a chamada em 2–3 blocos curtos. Hierarquia de HTML/CSS com o painel lateral selecionado. |
| 12,63–14,10 s | **09. Layer explode** | Organize fundo, pessoa, texto, painel e onda sonora em planos separados. Reduza e incline a composição em perspectiva. Separe os planos no eixo Z em 10–14 quadros, segure o estado explodido e reencaixe. Contornos finos deixam cada plano ler. CSS com perspectiva e preserve-3d para a aproximação ou compositor 3D para o controle de câmera. |
| 14,10–15,10 s | **10. Sketch words** | Troque o cenário por papel claro e preserve a pessoa recortada. Escreva o rótulo fino primeiro. Revele o contorno da palavra maior por parciais de traço e depois preenchimento hachurado. Reserve a maior parte do último terço para leitura. Use caminhos desenhados ou bitmap de tinta com máscara progressiva. |
| 15,10–16,17 s | **11. Blade slice** | Duplique o quadro no mesmo instante em dois recortes complementares de uma diagonal. Desloque um dos pedaços por 4–6 quadros, deixe a fenda visível e reencaixe ou faça o corte para o plano normal. Use a mesma diagonal nas duas máscaras e antisserrilhe a borda. Compositor ou duas camadas com clip-path. |
| 16,17–17,20 s | **12. Head stack** | Fixe a âncora no alto da cabeça. Derrube pequenas etiquetas com rotação e atraso de 2–4 quadros, empilhe-as na posição do boné e solte a pilha para o lado com borrão de movimento. Anime posição e rotação de cada etiqueta, sem duplicar a cabeça. O rastreamento do ponto segura a pilha ao movimento real. |
| 17,20–18,40 s | **13. Rack focus** | Separe pessoa e cenário. Faça o foco migrar entre planos reduzindo o borrão de um enquanto o outro ganha borrão em 10–14 quadros. Preserve a borda do sujeito com uma máscara suave e deixe o painel de interface fora da simulação óptica. Use duas camadas ou dois takes já focados com mistura curta. |
| 18,40–19,43 s | **14. Banknote** | Faça uma composição que imita uma cédula editorial. Enquadre a pessoa em uma vinheta oval, use tons de tinta verde, retícula leve, moldura e ornamentos. Anime a entrada dos números em 10–15 quadros e mantenha a arte pronta tempo suficiente para ler. HTML/Canvas com retrato mascarado e textura de impressão própria. |
| 19,43–20,33 s | **15. Voice note** | Monte um cartão de áudio no topo com play, onda, contador e etiqueta. Alimente as barras com a amplitude do áudio por janela ou um desenho fixo. Desloque e revele o cartão em 5–8 quadros, mantenha a leitura e deslize para fora. HTML/CSS e valores de envelope pré-calculados. |
| 20,33–21,53 s | **16. Impact frame** | Corte para retrato com preto chapado, fundo claro, linhas radiais e palavra em caixa alta. Crie o retrato por limiar e realce de bordas ou ilustração. Faça a troca em 1–2 quadros. Use 3–4 estados breves de linhas ou enquadramento para o choque e retorne à fala. Canvas, shader ou sequência de texturas. |
| 21,53–22,60 s | **17. Dolly zoom** | Separe cenário e sujeito. Faça o cenário alterar escala e convergência enquanto a cabeça mantém aproximadamente o mesmo tamanho na tela. Use curvas opostas na câmera simulada e na escala de compensação, com o olhar como ponto de referência. Duas camadas servem para o efeito 2D, profundidade adicional dá paralaxe. |
| 22,60–23,80 s | **18. Press front** | Corte para capa de jornal com papel quente, masthead serifado, colunas, filetes e retrato em retícula. Deixe o retrato mudar dentro da moldura, como uma fotografia editorial animada. Monte a página em grid. Use contraste e padrão de pontos só no retrato, mantendo texto e colunas nítidos. |
| 23,80–24,53 s | **19. Paper tear** | Reuse a mesma página em duas máscaras com bordas irregulares complementares. Abra uma fenda perto do centro revelando o vídeo. Separe os lados com rotação e atraso de poucos quadros, acrescente borda de fibra e sombra e retire ambos. Em 8–12 quadros a tela volta à fala. Compositor ou Canvas com formas de corte. |
| 24,53–26,00 s | **20. Blow away** | Prepare um plano limpo do cenário. Isole a pessoa, amostre a silhueta em partículas ou pequenos fragmentos e desloque-os lateralmente com aceleração e ruído. Apague o recorte simultaneamente, revele a cadeira vazia e sustente o quadro. Use emissão com semente fixa, no tempo absoluto, e finalize a transparência antes do último quadro. |

## Aplicação no FrankFrames

- **Interface, tipografia e cartões**. Use HTML/CSS local, com clips e âncoras de fala no manifesto.
  Aproveite os presets de [motion](../motion.md) para entradas, saídas e pulsos. Use keyframes
  próprios onde o movimento depende de estados discretos, como teclado, contadores e seleção do índice.
- **Oclusão, recorte e profundidade**. Prepare vídeo com máscara do sujeito e cenário limpo para clones,
  órbita, troca de fundo, foco e dispersão. Use uma camada de fundo, uma atrás do sujeito, o recorte
  e o primeiro plano. Agrupe os planos antes de animar a perspectiva.
- **Máscaras e transformações do vídeo**. Para mergulho na letra, diagonal, rasgo e retícula, controle
  as máscaras com Canvas, shader ou composição integral. O caminho por camadas atual exige um único
  vídeo de fundo com enquadramento e efeitos compatíveis. Para cenas fora desse contrato, produza o
  trecho já composto ou use a composição integral.
- **Determinismo**. Resolva posição, opacidade, partículas e texto a partir do tempo do vídeo, com
  semente fixa quando houver ruído. Confira pelo menos o primeiro quadro, o estado que deve ler,
  a saída, a posição do rosto e a continuidade do áudio entre efeitos.
- **Adaptação ao roteiro**. Em vídeos como o A001 e o Vídeo 2, escolha o recurso pelo que a fala
  pede. Para explicar uma tarefa, uma interface que reage pode mostrar a ação. Para a palavra
  do CTA, uma postagem simulada ou uma entrada tipográfica pode mostrar o que digitar.
  Reaproveite a lógica visual com a identidade e o material de cada vídeo.

## Evidência

As classes técnicas acima descrevem como obter a aparência. A exportação não fornece as camadas de
origem, a lente, as fontes exatas, a origem da fala ou a ferramenta original. O recorte da pessoa,
as sobreposições e a continuidade são visíveis. A detecção automática de origem visual variou com
os fundos escuros e as transformações gráficas, por isso não é evidência de que a pessoa seja gerada.

[Quadros ampliados](../../out/referencia-edicao-01/) ·
[Efeito por quadro](../../out/referencia-edicao-01/efeitos-por-quadro.csv) ·
[Leituras do painel](../../out/referencia-edicao-01/indice-por-quadro.json) ·
[Palavras e tempos](../../out/referencia-edicao-01/fala.txt)
