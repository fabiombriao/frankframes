# Duplicação independente de subcomposição — EDT-114 a EDT-118

## Auditoria de protótipo — rejeitado

Um protótipo isolado de journal foi rejeitado: a troca de um diretório validado por uma junction antes da publicação permitiu escrever fora do projeto. Recuperações simultâneas também disputaram a publicação sem exclusão mútua. A revalidação por caminho não elimina essa corrida. Os testes em Windows reproduziram esses defeitos e verificaram recuperação após encerramento de subprocesso; não comprovam durabilidade em falta de energia. O protótipo não foi integrado. A implementação futura precisa impedir esses casos e validar adulterações concorrentes antes do uso no Studio.

## Estado e limite

A duplicação atual copia o host e mantém `data-composition-src` compartilhado (contrato EDT-43). Ela não cria uma instância independente. `StudioHistory` guarda somente versões textuais de um arquivo em memória; `writeAtomic` troca um arquivo por vez. Portanto, encadear cópia de diretório, alteração do host e `history.record` não é uma transação: interrupção ou conflito pode deixar arquivos órfãos, referência incompleta ou undo incapaz de restaurar o conjunto. Não conectar esse fluxo à interface até existir recuperação testada.

## Protocolo proposto para implementação

1. Sob exclusão mútua entre processos do Studio para o projeto, ler revisão do master e montar um plano sem escritas. Identificar host e definição, resolver caminhos reais e recusar links simbólicos, caminhos externos, URLs, ciclos e dependências dinâmicas ou não reconhecidas. A análise precisa incluir HTML, CSS, scripts e referências aninhadas; uma lista incompleta não constitui prova de segurança. Preservar bytes de mídia e a resolução dos caminhos relativos. Recusar qualquer caso cuja dependência não possa ser demonstrada.
2. Reservar diretório de destino exclusivo por criação atômica, nunca por teste de existência seguido de criação. Copiar com criação exclusiva, sem sobrescrever; validar hashes e relação entre referências antes de publicar. Criar novo ID livre e reescrever somente o host copiado; validar o master e as definições resultantes. Revisar novamente os arquivos de entrada e o master antes da publicação; alterações externas causam conflito, sem sobrescrita.
3. Registrar em diário persistente no mesmo volume os caminhos normalizados, hashes e imagens anterior e posterior, bem como fases preparadas e publicadas. Persistir conteúdo e metadados necessários antes de avançar cada fase. A publicação deve ter ordem e recuperação determinísticas: ao reabrir, terminar ou reverter a operação conforme o estado registrado, sem apagar nem substituir arquivo cujo hash divergiu. Se houver divergência, preservar todos os dados e bloquear novas edições com diagnóstico acionável. Exclusão mútua entre processos, garantias de rename/fsync em Windows e Linux e falhas de energia precisam ser verificadas, não presumidas.
4. Histórico persistente deve tratar master e arquivos criados como um único passo, registrar ausência anterior e verificar todas as revisões antes de undo ou redo. Undo não deve apagar arquivos alterados externamente; redo não deve sobrescrever destinos ocupados. Ambos usam o mesmo diário e recuperação. Um erro intermediário não pode avançar o cursor. Definir explicitamente retenção, limpeza e migração de diários antes de liberar a interface.

## Matriz de regressão obrigatória

- Duplicar host com CSS, mídia e subcomposição aninhada suportada: nomes exclusivos, hashes de mídia iguais e referências resolvidas; editar cópia, reabrir e comparar original, preview e master.
- Destino existente, duas operações concorrentes e conflito de revisão entre abas ou processo externo: nenhum arquivo preexistente é sobrescrito e não há host parcial.
- Falhar após cada escrita, sincronização, rename e atualização do diário; reiniciar e recuperar estado integral anterior ou posterior. Repetir com erro durante a própria recuperação e divergência externa; preservar dados e bloquear edição quando necessário.
- Undo e redo depois de reiniciar, incluindo mídia e arquivo alterado ou removido externamente, colisão de destino e falha em cada etapa: operação integral ou conflito explícito, cursor consistente.
- Recusar travessia de diretório, links simbólicos, URLs, ciclos, referências dinâmicas e formatos não analisados; comparar árvore e bytes antes e depois de cada recusa.
- Verificar tempo, camadas, efeitos CSS e motion no preview e no resultado final para o conjunto suportado, sem assumir equivalência apenas por hashes dos arquivos. O aceite de exportação precisa executar a rota escolhida em ambiente autorizado.

Esses cenários devem usar a entrada real do produto e injeção de falhas reproduzível; registrar comando e evidência nos cartões antes de concluí-los. Até lá a duplicação independente permanece não implementada.


## Plano de evidência para liberar EDT-115

A evidência de `d2a4078` é um resultado negativo, não um teste presente no produto. Os commits
`3ac7cfb` e `ff4121f` preservam o protótipo e sua auditoria no histórico; não devem ser aplicados
como implementação. Os testes de `studio-duplicate-layer.test.ts` exercitam outro recurso e não
provam transação entre arquivos nem histórico persistente.

### Modelo de ameaça e pré-condições

A prova deve cobrir dois processos Studio e um processo externo que não respeita seus locks, com
permissão de renomear diretórios e criar links dentro da árvore do projeto. Um lock cooperativo
serializa operações do Studio, mas não impede a troca de um ancestral por junction ou symlink.
A solução precisa manter a contenção durante cada operação de filesystem, inclusive recuperação,
undo, redo, limpeza e escrita do diário; `realpath`, `lstat`, hash ou revalidação por nome antes
da escrita não fecham a janela de corrida. Documentar o mecanismo concreto por plataforma e o
comportamento se não estiver disponível; nesse caso, recusar a operação antes de qualquer mutação.
Também demonstrar como uma alteração externa entre a última verificação e a publicação deixa de
poder ser sobrescrita: comparação de hash seguida de rename, por si só, não é compare-and-swap.
Não alegar proteção contra administrador ou alteração do dispositivo sem evidência específica.

### Roteiro mínimo reproduzível

A futura suíte deve usar diretórios temporários exclusivos, um diretório externo com arquivos
sentinela e subprocessos controlados por barreiras explícitas, sem depender de sleeps. Registrar
sistema, filesystem, versão do Node e mecanismo nativo usado. Cada execução captura árvore, tipo,
identidade e hash dos arquivos antes e depois, inclusive sentinelas externas; a limpeza da fixture
não deve seguir links. Nenhum teste deve usar arquivos pessoais ou o projeto real.

1. Pausar imediatamente antes de cada operação que abre, cria, renomeia ou remove por caminho;
   trocar cada ancestral elegível por junction no Windows e symlink no Linux. Retomar e exigir
   recusa ou operação confinada, sentinelas externas intactas e nenhum arquivo externo criado.
   Repetir para diário, destino, master, recuperação, undo e redo; testar também troca da raiz.
2. Pausar após a verificação da revisão do master e de cada dependência; modificar ou substituir
   o arquivo por outro processo e retomar. Exigir conflito sem perda dos bytes externos. Repetir
   com destino criado ou substituído após a verificação e com arquivo alterado durante a cópia.
3. Iniciar duas duplicações, duas recuperações e recuperação concorrente com duplicação, undo e
   redo em processos distintos. Controlar a disputa pelo lock e encerrar seu detentor em cada
   fase. Exigir exclusão mútua, recuperação de lock abandonado sem roubar lock ativo e resultado
   integral ou conflito explícito preservando dados; repetir com nomes alternativos para a raiz.
4. Para cada fronteira de escrita, flush, rename e atualização do diário, encerrar o processo e
   reabrir pelo Studio. Injetar também falha e encerramento durante cada etapa de recuperação,
   inclusive depois de uma recuperação já iniciada. Repetir a reabertura para verificar idempotência.
   Aceitar apenas estado anterior completo, posterior completo ou bloqueio explícito que preserve
   todos os bytes divergentes; nenhum estado misto pode ser apresentado como sucesso.
5. Depois de duplicar, reiniciar e executar undo e redo; para cada arquivo, alterar, remover ou
   substituir externamente antes e durante cada ação. Exigir preservação da alteração, conflito,
   cursor coerente após nova reabertura e ausência de sobrescrita de destino ocupado. Testar
   recuperação de cada ação interrompida com a mesma matriz do item anterior.
6. Exercitar a entrada real do Studio com CSS, mídia e composição aninhada, e recusas para
   dependências não analisáveis, caminhos externos e ciclos. Verificar bytes, referências,
   revisão, preview e exportação na rota autorizada. Registrar os comandos e resultados, sem
   confundir teste de duplicação de camada com duplicação independente.

Encerramento de subprocesso testa recuperação de processo, não queda de energia. Para prometer
persistência após falta de energia, registrar ensaio específico em ambiente descartável para
cada combinação de sistema e filesystem suportada, incluindo persistência dos metadados de
diretório e do diário. Até demonstrar essas garantias, limitar a promessa e manter a interface
bloqueada. O relatório deve listar casos executados, falhas, skips e limitações; não transformar
um skip de plataforma ou mídia em aprovação.
