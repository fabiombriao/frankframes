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
