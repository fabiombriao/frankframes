# Extensão do plano do Studio — integrações

Este documento complementa o [plano do Studio](plano-studio.md) nos cartões EDT-155 e EDT-156. A edição e a exportação locais permanecem disponíveis com os arquivos do projeto. A hospedagem de revisão e a geração externa são opcionais e exigem aprovação do destino de mídia e da política de custo antes da implementação.

## EDT-155 · Revisão compartilhada

- Cada espaço pertence a uma organização. O proprietário publica e revoga, o revisor autorizado comenta e o leitor autorizado visualiza. Validar a permissão no serviço em cada operação de mídia ou comentário, inclusive em requisições de intervalo de bytes. Revisões de clientes diferentes ficam isoladas. Toda alteração de acesso gera registro com autor, data e versão.
- Publicar apenas um arquivo de revisão escolhido, com identificação imutável da exportação, FPS e relação entre seus quadros e a timeline. Guardar os comentários nessa versão, no quadro apresentado, com autor e texto. Quando taxa ou recorte mudarem na próxima exportação, manter os comentários na versão anterior. Exibir seu quadro autoral apenas quando houver uma relação explícita entre as duas bases de tempo.
- Revogar acesso a novas requisições ao serviço e interromper sessões ativas conforme a tecnologia escolhida. A decisão de hospedagem precisa cobrir cache de mídia e duração máxima de credenciais. Downloads que o cliente efetivamente recebeu ficam sob controle do destinatário.
- O projeto local continua abrindo pelo HTML e pelos ativos. O Studio pode importar uma cópia de comentários associados à versão exportada. Uma rede ou conta indisponível produz diagnóstico na ação de sincronizar.
- Antes de escolher hospedagem, levantar localização e retenção exigidas pelo cliente, exclusão, restauração e requisitos de auditoria. Calcular custo por projeto a partir de GB de revisão armazenados por mês, GB transferidos, versões por projeto e tempo de retenção. Definir teto e quem autoriza a publicação.

**Evidência local.** Uma revisão de 75 quadros a 30 fps começando no quadro autoral 270 recebeu um comentário no quadro 24, persistido na versão de teste como quadro autoral 294. O leitor foi impedido de escrever, o token foi recusado em outra revisão e a revogação impediu leituras e escritas posteriores. O teste reabriu o HTML original offline. O protótipo usa permissões em memória e artefato local, de modo que requisitos de distribuição, armazenamento e revogação de sessões de rede continuam para o aceite da implementação.

**Regressão da integração.** Repetir o cenário com sessão aberta e requisição de intervalo, dois espaços, mídia real autorizada e uma segunda versão com FPS diferente. Depois da revogação, confirmar a recusa de novas requisições e a abertura local. Verificar limpeza e retenção com um projeto descartável.

## EDT-156 · Avatares e mídia gerada externamente

- Mostrar quais arquivos e dados vão para qual provedor, para que uso e com qual custo estimado. Exigir autorização específica para rosto ou voz envolvidos e guardar uma referência ao registro de autorização. Para acervos de cliente, conferir direitos sobre o material e termos de uso, retenção e treinamento antes do envio.
- Escolher provedores por formatos aceitos, duração, região de processamento, limites, previsibilidade de preço, suporte a cancelamento e capacidade de excluir entradas e saídas. Registrar o teto por entrega e custo por tentativa, segundo gerado ou resolução, conforme o contrato do provedor. Reconciliar cobranças finais e evitar reenvio silencioso quando a operação ficou incerta.
- Acompanhar pedido por identificador, estado e tentativa. Um resultado válido entra numa área de revisão. O usuário escolhe se e onde ele vai à timeline. Aplicar como mídia nova com um passo de histórico, persistindo provedor, modelo ou versão quando disponíveis, ID da tarefa, autor, data, checksum e referência à autorização. O material original continua editável.
- Em cancelamento, marcar o pedido local e tentar cancelar o remoto quando houver suporte. Descartar respostas tardias e limpar parciais locais. Sinalizar estados pendentes de confirmação e eventual cobrança remota.

**Evidência local.** O protótipo rejeitou entrada sem autorização, indisponibilidade simulada, resposta parcial e resultado completo entregue após cancelamento. Em todos esses casos, o HTML e a pasta de ativos originais ficaram intactos. Uma imagem de teste sem material de cliente foi aprovada, entrou pela importação do Studio como novo clipe e saiu da composição por Desfazer. A procedência foi verificada no retorno do simulador. Sua persistência na integração real, a qualidade de um avatar, o tempo de resposta e os custos seguem para validação com um provedor aprovado.

**Regressão da integração.** Usar amostra explicitamente autorizada. Interromper uma geração em andamento pelo Studio, simular resposta tardia e erro do provedor e verificar a composição e os ativos em disco. Em sucesso, inspecionar procedência, aplicar no quadro escolhido, desfazer e comparar o HTML com o anterior.

## Executar os protótipos

```powershell
$env:FRANKFRAMES_HOME = (Resolve-Path vendor).Path
node --test scripts/experiments/studio-integrations.test.mjs
```

Resultado observado no Windows com as dependências locais instaladas. Três testes aprovados. O último usa o navegador local para validar a importação da amostra.
