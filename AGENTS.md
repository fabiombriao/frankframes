# FrankFrames — instruções para agentes

## Documentos destinados ao usuário

Entregue documentos para leitura ou apresentação ao usuário em HTML com a identidade visual
da Brião, usando referências reais disponíveis no projeto. Considere TDAH na organização:
resumo primeiro, seções curtas e bem identificadas, espaçamento e contraste acessíveis,
navegação simples, detalhes progressivos e nenhuma animação desnecessária. Faça o documento
responsivo para celular e computador. Documentos técnicos necessários às ferramentas e aos
agentes permanecem nos formatos próprios; crie uma versão HTML quando forem apresentados ao usuário.
Para acesso pelo iPhone, forneça também uma cópia em PDF conferida visualmente, pois o
visualizador de arquivos do aplicativo pode mostrar o código HTML em vez da página.

Antes de trabalhar no FrankFrames, leia também os documentos de contexto do projeto:

1. `.omp/RULES.md` — regras duras;
2. `.omp/AGENTS.md` — contexto, comandos, invariantes e decisões;
3. `docs/handoff-codex.md` — estado do projeto e fila de trabalho a partir de 2026-11-26.

## Instalar em outro computador pelo GitHub

Siga o [passo a passo pelo `main` do GitHub](docs/getting-started.md#pelo-github-código-mais-recente).
O guia cobre download, `setup`, `doctor`, abertura do Studio e instalação do helper CEF no Windows.
Confira o `main` remoto antes de informar se o repositório está atualizado. O pacote da aba Releases
corresponde à versão da tag publicada.

Quando a pessoa pedir para instalar ou deixar o FrankFrames funcionando, esse pedido já autoriza os
passos da instalação local descritos no guia: obter o código, rodar `npm ci`, baixar as dependências
do `setup` e verificar o funcionamento. Execute nessa ordem e confirme a entrega com o `doctor` e
um render de teste ou a abertura do Studio, conforme o pedido. Prossiga sem exigir inventário ou
um segundo "autorizado". Se houver uma exigência de permissão do ambiente, identifique a etapa
afetada e siga a solicitação de permissão correspondente.

## GPU na edição e exportação

Com GPU física, use a rota estrita CEF/Vulkan e confirme `cef-vulkan` na saída efetiva. `--layered` e NVENC isoladamente não comprovam composição na GPU. Se a rota falhar, corrija ou relate a incompatibilidade; não use fallback em CPU. CPU para vídeo apenas com ausência comprovada de GPU. CPU e RAM ainda são usadas pelo sistema, áudio e coordenação. Processos já iniciados não recebem mudanças de código retroativamente.

Essa regra cobre também análise de imagem, rastreio, retoque, filtros, redimensionamento e
conversão para iPhone: não contorne o FrankFrames com OpenCV/NumPy, filtros FFmpeg ou encoder
de vídeo em CPU. Use as rotas aceleradas disponíveis e verifique a rota efetiva; para revisão
iPhone use `frankframes iphone-review <master> -o <revisão.mp4> --allow-h264`. Se uma etapa
necessária não tiver implementação GPU compatível ou falhar, preserve os arquivos e informe a
limitação; não produza uma versão em CPU por conta própria. Metadados, áudio e controle ainda
podem usar CPU e RAM. Fila cooperativa não controla comandos externos nem processos antigos.

## Jira do projeto

**Regra obrigatória do titular:** concluiu a implementação do cartão, cumpriu seus critérios
funcionais e passou nos testes locais pertinentes? Registre no cartão os testes e a evidência e
mova-o imediatamente para **Feito**. Não espere encerrar todos os demais cartões, executar o gate
completo do conjunto ou publicar no GitHub para atualizar a situação do trabalho já concluído.
Registre no cartão que gate, publicação ou validação posterior ainda estão pendentes, sem afirmar
que foram aprovados. Não mova para Feito quando faltarem critérios funcionais ou evidência de
aceite; detalhe objetivamente as pendências. Antes de iniciar qualquer cartão, confira seu estado,
comentários e código para não repetir uma implementação existente. Se a transição falhar, relate
o erro e mantenha a pendência explícita.

Para consultar ou atualizar o Jira, use primeiro a integração local `node scripts/jira.ts`
e as credenciais do ambiente ou do `.env` da raiz. Se o comando não oferecer a operação
necessária, use a API do Jira com essas credenciais sem imprimi-las ou incluí-las em arquivos
versionados. Recorra a outro conector somente se a integração local estiver indisponível ou
o usuário pedir. Informe a falha real antes de pedir nova autenticação.

Antes de iniciar ou retomar um cartão, consulte `node scripts/jira.ts show EDT-N`: leia seus
critérios e todos os comentários, confira os commits locais relacionados e as alterações ainda
não commitadas. Identifique o que já existe e o que falta validar antes de implementar. O status
“Fazendo” não significa que o cartão esteja sem trabalho, e um commit parcial não comprova o aceite.

## Teste de regressão obrigatório

Ao planejar um cartão, identifique o comportamento que ele precisa proteger, a entrada do teste e o resultado esperado.
Em cada implementação, adicione ou estenda um teste automatizado e repetível que detecte a regressão pela entrada usada no produto.
Para correções, confirme que o teste falha com o defeito e passa com a correção.
Inclua o teste no gate local ou, quando exigir hardware ou mídia específica, na suíte de aceite correspondente.
Antes de marcar o cartão como Feito, registre nele o teste, o comando ou roteiro reproduzível, o resultado e a evidência da execução.
Para mudanças no caminho de vídeo acelerado, confira a rota efetiva de GPU e as transferências de quadros ao host.
Em tarefas de descoberta, documente o cenário de regressão que a implementação deverá automatizar.

## Validar e publicar o conjunto de alterações

1. Agrupe as alterações do trabalho em andamento. Durante a implementação, rode os testes direcionados e de regressão necessários para cada mudança; não execute o gate completo a cada modificação ou commit intermediário.
2. Ao terminar o conjunto de alterações solicitado, revise `git status` e os diffs, rode uma vez o gate local completo `node scripts/ci.ts` e corrija eventuais falhas. Repita-o quando uma falha ou alteração posterior exigir nova validação.
3. Com o gate aprovado, reúna apenas os arquivos da tarefa em um ou mais commits, integre ao `main` e execute `git push origin main`.
4. Confira com `git ls-remote origin refs/heads/main` que o commit chegou ao `main` do GitHub.

Quando houver delegação, a sessão responsável por fechar a tarefa integra, valida e publica o trabalho
dos subagentes. Se o gate ou o push continuar bloqueado, informe a etapa e o motivo. Tags e pacotes seguem
o [processo de publicação de versões](docs/release.md).
