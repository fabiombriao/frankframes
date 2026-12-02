# Relatório de andamento — Studio FrankFrames

Levantamento em 28/11/2026, a partir do [plano de execução](plano-studio.md), dos cards EDT-108 a EDT-157, do histórico Git e dos resultados de testes informados no desenvolvimento. O plano contém **9 épicos e 41 tarefas**. No Jira, **13 tarefas estão em andamento, 28 estão a fazer e nenhuma está marcada como concluída**. Os cards em andamento contêm entregas parciais; essa contagem não equivale a um percentual de código pronto.

O `main` do GitHub estava em `82fae1b` na consulta. A correção para impedir que uma leitura antiga da composição sobrescreva o desfazer está em commit local `597acd0`, com testes direcionados aprovados; ainda não foi publicada. A mudança de processo que agrupa o gate completo ao fim do conjunto está em arquivos locais, também não publicada. A execução de CI em andamento foi interrompida a pedido do usuário; não foi apresentada como aprovada.

## Atualização local

A biblioteca de mídias referenciadas com prévia e inserção, a nomeação de clips e a prévia de transcrição com escolha de provedor foram integradas localmente e passaram em testes direcionados. A sincronização de palavras foi implementada como base, mas a aplicação automática de legendas ainda está em desenvolvimento. Os elementos existentes podem ser expandidos na timeline; separar fundo e texto que compartilham uma caixa continua pendente. O gate final e o envio ao GitHub continuam pendentes.

## O que já foi implementado

- **GPU e exportação:** o Studio expõe opções de VRAM, sondagem prévia CEF/Vulkan, opção de exigir rota estrita e informação da rota efetiva. O A001 teve três renders em CEF/Vulkan na RTX 4060, com 1.357 texturas e zero callbacks de captura em software em cada rodada; mediana de 104,26 s na condição de cache existente. Isso é uma referência para investigação, não comprova que todo o processamento usa somente GPU. Detalhes e limites estão em [perf.md](perf.md).
- **Camadas e editor:** inserção de retângulo independente; edição de texto e propriedades visuais; proteção para limpar seleção de camada legada quando a origem muda. Na composição atual do Vídeo 3, fundo, título, símbolo e texto do cartão de folha estão em quatro clips. Ainda não há conversão geral de cartões antigos em partes independentes.
- **Timeline:** seleção múltipla, exclusão em lote com um desfazer, e marcadores persistentes com navegação, remoção, desfazer e refazer. O foco do marcador é preservado ao redesenhar a régua.
- **Player:** avanço por quadro, timecode, guias e abertura de painéis em telas estreitas.
- **Legendas:** busca, exportação SRT e importação SRT em subcomposição editável. A importação entra no histórico; ao desfazer, o arquivo SRT convertido gerado permanece no projeto.
- **Áudio:** campos de fade, ganho em dB, papéis no mix e aviso quando um fade ultrapassa a duração do clip. Há uma biblioteca inicial com oito efeitos originais, busca, pré-escuta e inserção no playhead. Os sons ainda não receberam aceite auditivo do usuário.
- **Rastreio facial:** cache da análise por fonte, intervalo e modelo, com validação e exigência de GPU no reuso. A identidade inclui até três amostras de 64 KiB; alterações fora das amostras que preservem metadados podem passar despercebidas.
- **Verificações:** inspeção de quadros reaproveita a decodificação; há regressão visual dos marcadores, testes de histórico e teste de conflito de leitura no Studio. O último gate completo anteriormente aprovado teve 1.029 testes aprovados, zero falhas e um pulado; ele antecede o último ajuste local no teste de concorrência e as mudanças de instruções.

## O que falta, por área

### GPU e desempenho — [EDT-108](https://ia2bhub.atlassian.net/browse/EDT-108)

- [EDT-109](https://ia2bhub.atlassian.net/browse/EDT-109), em andamento: completar referência A001 com cache frio, picos de memória, transferências e revisão perceptiva do áudio.
- [EDT-110](https://ia2bhub.atlassian.net/browse/EDT-110), em andamento: comprovar o fluxo completo do botão de exportação, incluindo cancelamento e liberação de recursos.
- [EDT-111](https://ia2bhub.atlassian.net/browse/EDT-111), a fazer: medir e otimizar a captura CEF.
- [EDT-112](https://ia2bhub.atlassian.net/browse/EDT-112), em andamento: concluir o aceite da inspeção de quadros com uma decodificação.
- [EDT-113](https://ia2bhub.atlassian.net/browse/EDT-113), a fazer: matriz real de aceleração por adaptador, plataforma e codec.

### Camadas — [EDT-114](https://ia2bhub.atlassian.net/browse/EDT-114)

- [EDT-115](https://ia2bhub.atlassian.net/browse/EDT-115), em andamento: identidade estável de instâncias, edição transacional e recuperação de operações multifile. Há proteção parcial contra seleção antiga.
- [EDT-116](https://ia2bhub.atlassian.net/browse/EDT-116), em andamento: separar cartões legados em fundo, título, símbolo e texto com faixas independentes, preservando CSS, movimento, pixels, histórico e reabertura. O protótipo atual é restrito a HTML simples e não foi integrado ao produto.
- [EDT-117](https://ia2bhub.atlassian.net/browse/EDT-117), em andamento: além do retângulo já inserível, faltam ferramentas completas para criar, nomear, reordenar, bloquear, ocultar, agrupar e duplicar camadas.
- [EDT-118](https://ia2bhub.atlassian.net/browse/EDT-118), a fazer: texto rico e geração/catálogo com elementos independentes de origem.

### Montagem — [EDT-119](https://ia2bhub.atlassian.net/browse/EDT-119)

- [EDT-120](https://ia2bhub.atlassian.net/browse/EDT-120), em andamento: movimentação em grupo, vínculos de áudio e vídeo e cópia independente; seleção e exclusão em lote já existem. A movimentação horizontal em grupo foi integrada localmente e passou nos testes direcionados, inclusive com referências relativas e descendentes; aguarda o gate final.
- [EDT-121](https://ia2bhub.atlassian.net/browse/EDT-121), a fazer: dividir e aparar clips com motion e rastreio.
- [EDT-122](https://ia2bhub.atlassian.net/browse/EDT-122), a fazer: ripple e aparos entre clips vizinhos.
- [EDT-123](https://ia2bhub.atlassian.net/browse/EDT-123), em andamento: completar controles de faixas e intervalos, inclusive mute/solo e bloqueio. Marcadores persistentes já existem.

### Projetos e mídia — [EDT-124](https://ia2bhub.atlassian.net/browse/EDT-124)

- [EDT-125](https://ia2bhub.atlassian.net/browse/EDT-125), a fazer: projetos recentes e recuperação de sessão. Um protótipo foi retido por problemas de isolamento e ciclo de vida dos servidores.
- [EDT-126](https://ia2bhub.atlassian.net/browse/EDT-126), a fazer: biblioteca de mídia, prévia da fonte e relink.
- [EDT-127](https://ia2bhub.atlassian.net/browse/EDT-127), a fazer: proxies e miniaturas com orçamento de VRAM.
- [EDT-128](https://ia2bhub.atlassian.net/browse/EDT-128), em andamento: concluir aceite do player por quadro e painéis responsivos nas resoluções previstas.

### IA e legendas — [EDT-129](https://ia2bhub.atlassian.net/browse/EDT-129)

- [EDT-130](https://ia2bhub.atlassian.net/browse/EDT-130), em andamento: completar transcrição e karaokê pelo Studio; importação, busca e exportação SRT já têm incrementos implementados.
- [EDT-131](https://ia2bhub.atlassian.net/browse/EDT-131), a fazer: montagem por transcrição e legenda bilíngue.
- [EDT-132](https://ia2bhub.atlassian.net/browse/EDT-132), a fazer: controles de reenquadramento e revisão de dois rostos no Studio.
- [EDT-133](https://ia2bhub.atlassian.net/browse/EDT-133), em andamento: concluir otimização e medições do rastreio; o cache descrito acima já existe.
- [EDT-134](https://ia2bhub.atlassian.net/browse/EDT-134), a fazer: geração, inspeção e variantes como trabalhos acompanháveis no Studio.

### Áudio — [EDT-135](https://ia2bhub.atlassian.net/browse/EDT-135)

- [EDT-136](https://ia2bhub.atlassian.net/browse/EDT-136), em andamento: completar controles de mix, fades, loudness e conferência no arquivo final. Ganho, fades e papéis já têm controles parciais.
- [EDT-137](https://ia2bhub.atlassian.net/browse/EDT-137), a fazer: mixer por faixa, locução e sincronismo.
- [EDT-138](https://ia2bhub.atlassian.net/browse/EDT-138), a fazer: tratamento de voz, EQ e avaliação de aceleração.
- [EDT-157](https://ia2bhub.atlassian.net/browse/EDT-157), em andamento: ampliar e validar auditivamente a biblioteca inicial de efeitos.

### Acabamento — [EDT-139](https://ia2bhub.atlassian.net/browse/EDT-139)

- [EDT-140](https://ia2bhub.atlassian.net/browse/EDT-140): transformação e recorte no canvas.
- [EDT-141](https://ia2bhub.atlassian.net/browse/EDT-141): editor de curvas e galeria de transições.
- [EDT-142](https://ia2bhub.atlassian.net/browse/EDT-142): remapeamento de tempo e tom.
- [EDT-143](https://ia2bhub.atlassian.net/browse/EDT-143): correção de cor e LUT na GPU.
- [EDT-144](https://ia2bhub.atlassian.net/browse/EDT-144): B-roll sobreposto, máscaras e mesclagem em VRAM.

Todos esses cards estão a fazer no plano; o produto já possui recursos básicos de motion, mas não o conjunto solicitado de controles e acabamentos.

### Exportação e revisão — [EDT-145](https://ia2bhub.atlassian.net/browse/EDT-145)

- [EDT-146](https://ia2bhub.atlassian.net/browse/EDT-146): exportação por intervalo, perfil e fila.
- [EDT-147](https://ia2bhub.atlassian.net/browse/EDT-147): prévia para iPhone com teste físico de reprodução, áudio e busca.
- [EDT-148](https://ia2bhub.atlassian.net/browse/EDT-148): aceite integrado do editor e instalação em segundo computador. A instalação básica no outro computador foi relatada anteriormente; isso não substitui o aceite completo deste card.

### Pós-produção avançada — [EDT-149](https://ia2bhub.atlassian.net/browse/EDT-149)

- [EDT-150](https://ia2bhub.atlassian.net/browse/EDT-150): multicâmera sincronizada por áudio.
- [EDT-151](https://ia2bhub.atlassian.net/browse/EDT-151): detecção de cenas e sugestões de cortes longos.
- [EDT-152](https://ia2bhub.atlassian.net/browse/EDT-152): estabilização, segmentação e retoque.
- [EDT-153](https://ia2bhub.atlassian.net/browse/EDT-153): câmera lenta interpolada na GPU.
- [EDT-154](https://ia2bhub.atlassian.net/browse/EDT-154): biblioteca de identidade, modelos e stickers.
- [EDT-155](https://ia2bhub.atlassian.net/browse/EDT-155): descoberta de revisão compartilhada e nuvem.
- [EDT-156](https://ia2bhub.atlassian.net/browse/EDT-156): descoberta de avatares e geração externa.

Os três cards de exportação e os sete de pós-produção acima estão a fazer no Jira.

## Processo atual

Conforme orientação do usuário, as alterações serão agrupadas: testes direcionados e de regressão durante a implementação; gate completo ao fim do conjunto solicitado e antes da publicação no GitHub. Falhas ou alterações posteriores podem exigir repetir a validação. O trabalho em paralelo não dispensa revisar e integrar as entregas dos subagentes.

O plano permanece aberto. Não há uma previsão de conclusão suficientemente confiável para todos os cards apenas com os dados atuais; os incrementos têm tamanhos e dependências diferentes.
