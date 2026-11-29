# Divisão de clipes com keyframes

Em 29/11/2026, a análise de EDT-120/EDT-121 confirmou que o corte individual e o vinculado ainda recusam `data-keyframes`. A cópia reinicia o tempo local e não pode receber os mesmos pontos sem alteração visual.

Um corte pode coincidir com um ponto de opacidade e, ao mesmo tempo, atravessar uma interpolação de posição: cada propriedade possui sua própria trilha. A curva pertence ao ponto inicial do trecho e uma mola depende da duração original. Pontos após o fim visível também podem influenciar a interpolação anterior.

Um possível subconjunto exige que o corte respeite as fronteiras de todas as propriedades e trate valores constantes e pontos fora da duração. Essa hipótese ainda precisa de prova visual e dos limites de tempo e offset; áudio automatizado continua fora do subconjunto. Nenhuma rota de GPU foi alterada.

Antes de remover a recusa, comparar todos os quadros das duas metades com o original, inclusive os adjacentes ao corte e os posteriores ao último ponto, com trilhas esparsas e curvas distintas. Repetir após desfazer, refazer e reabrir, e comprovar a recusa dos casos sem equivalência. Os sete testes dirigidos executados nesta análise cobrem a recusa e o histórico existentes, não uma implementação nova.

## Aparo visual: regressão a resolver

O aparo esquerdo já aceita `data-enter` e keyframes visuais, mas conserva os atributos enquanto altera o início do clip. Como as trilhas são relativas ao início, isso desloca a animação no tempo absoluto. A verificação atual de `clip.keyframes` cobre volume, não os keyframes visuais. Um teste dirigido com um clip iniciado em 6 s, `data-enter="surgir"` e aparo para 7 s confirmou que a operação é aceita sem remapeamento; o teste existente também confirma que aceitar motion é comportamento deliberado. Uma recusa geral substituiria essa funcionalidade e não resolve EDT-121.

A correção precisa preservar o valor visual em cada quadro remanescente, inclusive durante curvas e animações em descendentes, sem deslocar áudio vinculado. Automatizar comparação dos quadros originais e aparados, corte no meio de uma curva, undo/redo e reabertura no Studio; incluir grupo de áudio e vídeo e verificar atomicidade em casos ainda não representáveis. Até essa prova, não foi demonstrada equivalência de aparos animados. A rota de renderização GPU não foi alterada.
