# Changelog

FrankFrames — proprietário (ver `LICENSE`). Versões seguem `MAJOR.MINOR.PATCH`.

## Próxima versão

- Fase visual de taxa constante não separa trechos contíguos da mesma fonte no CEF/Vulkan; roll e divisão preservam os quadros sem reencode do intervalo (EDT-121/122).

- Prévia NVIDIA não envia fontes menores que 192×128 ao `av1_vulkan`; o proxy recusa esse tamanho com diagnóstico explícito e a prévia simples usa extração de quadros (EDT-127).

- Fundo separado de vidro aceita translação estática em X, Y e diagonal por `transform` ou `translate` (EDT-116).

- Studio avisa sobre a última palavra que ultrapassa o áudio, limita a legenda ao trecho e impede corte de precisão incerta; cortes por transcrição preservam a precisão dos tempos vinculados (EDT-130/131).

- Prévia NVIDIA de vídeo simples compatível, inclusive rotacionado ou espelhado, usa proxy temporal AV1 em Vulkan, sem extração de JPEG por quadro nessa rota (EDT-127).

- Correção de cor e LUT em vídeo simples compatível usam proxy Vulkan; o Studio invalida a prévia ao detectar alteração ou remoção da LUT (EDT-127/143).

- Congelamento próximo do fim da fonte preserva o último quadro em vez de gerar uma janela vazia no render CEF/Vulkan (EDT-142).

- Recuperação de transações pendentes acompanha renomeação da pasta no mesmo volume quando sua identidade é comprovada; cópias e journals inconsistentes são recusados. Índices de histórico inválidos ou divergentes são preservados antes de uma nova edição (EDT-125).

- Prévia NVIDIA aplica redução de ruído em clipes compatíveis com velocidade constante, sem exigir interpolação ou estabilização (EDT-152).

- APIs públicas serializam trabalhos de vídeo concorrentes dentro da mesma reserva GPU; miniaturas em cache permanecem disponíveis (EDT-103/127).

- API pública de detecção de cenas Vulkan aguarda a vaga GPU e permite cancelamento na fila (EDT-151).

- Proxy interpolado recusa janela além da faixa visual mesmo com áudio mais longo (EDT-127).

- API pública de proxies aguarda a vaga GPU e recusa fonte alterada enquanto espera (EDT-127).

- API pública de revisão iPhone compartilha a vaga GPU e aceita cancelamento durante espera (EDT-147).

- API pública de inspeção de quadros aguarda a vaga GPU e aceita cancelamento na fila (EDT-112).

- API pública de rastreio aguarda a mesma vaga GPU do Studio e aceita cancelamento na fila (EDT-133).

- Inspeção de quadros calcula percentuais pela faixa de vídeo, mesmo quando o áudio é mais longo (EDT-112).

- Doctor e setup avisam quando o helper CEF não anuncia isolamento de cache (EDT-103).

- API pública serializa renders GPU concorrentes mesmo quando compartilham a reserva reentrante (EDT-103).

- Helper CEF usa raiz de cache isolada por execução no diretório temporário (EDT-103).

- Lotes do CLI limitam renders CEF/Vulkan simultâneos a um e avisam ao solicitar concorrência maior (EDT-103).

- Relink verifica a primeira faixa de áudio embutida em vídeo quando a duração está disponível (EDT-126).

- API pública de render compartilha a vaga cooperativa de GPU com CLI e Studio, evitando disputa entre processos atualizados (EDT-103).

- Medição de áudio e vídeo prioriza a duração da primeira faixa, evitando aceitar uma mídia curta apenas porque o contêiner é mais longo (EDT-126).

- Relink de áudio valida a janela original de fade e de curva de velocidade antes de aceitar uma fonte curta (EDT-126).

- Relink verifica a janela original necessária à interpolação ou estabilização de vídeo aparado, inclusive interpolação invertida (EDT-126).

- Snapshot de vídeo preserva a intensidade de remoção de fundo (EDT-120).

- Snapshot de vídeo preserva congelamento de quadro e máscara de sobreposição (EDT-120).

- Snapshot de vídeo preserva correção de cor e captura LUT local em arquivo independente com undo/redo transacional (EDT-120).

- Snapshot de vídeo preserva interpolação de quadros e a janela original em clipes aparados (EDT-120).

- Snapshot de vídeo preserva redução de ruído e estabilização, incluindo janela de estabilização aparada (EDT-120).

- Snapshot preserva a reversão de áudio/vídeo e a janela visual de vídeo aparado (EDT-120).

- Snapshot de áudio ou vídeo simples preserva a curva de velocidade capturada, mesmo após alterar o original (EDT-120).

- Snapshot de áudio ou vídeo conserva a opção de preservar o tom ao mudar a velocidade (EDT-120).

- O mixer reúne metades contínuas com a mesma janela e curva de automação, evitando reiniciar o áudio na emenda (EDT-121).

- Clipes adjacentes com borda fracionária não ganham sobreposição artificial por arredondamento de milissegundos; o relógio usa tolerância de um nanossegundo na troca (EDT-121).

- Divisão fracionária preserva maior precisão no offset da mídia, nas âncoras de animação e volume e nas referências de transição (EDT-121).

- Proxies interpolados NVIDIA interrompem a geração ao detectar falha explícita de shader, mesmo sem correção de cor ou estabilização; não publicam o resultado defeituoso (EDT-127/153).

- O Studio não inicia geração de proxy se a mídia foi trocada ou removida enquanto aguardava a GPU (EDT-127).
- Proxy aguardando a GPU continua marcado como ocupado; pedidos duplicados ou de desativação não liberam sua reserva (EDT-127).
- Pontos de perda do rastreio agora permitem navegar ao quadro correspondente durante a revisão, com listagem gradual e invalidação quando o projeto muda (EDT-132/133).
- A análise de reenquadramento mostra por lado os momentos amostrados sem rosto para orientar a revisão do foco (EDT-132/133).
- O reenquadramento avisa quando uma pessoa fica sem detecção, preservando o aviso após aplicar e reabrir o projeto (EDT-132/133).
- Aceite de GPU cobre dois rostos reais em cena composta, oclusão simulada e duas inversões dos painéis (EDT-132, parcial).
- A inserção de efeito sonoro mantém a posição e o volume do clique mesmo se o carregamento ou a fila demorarem (EDT-157).
- Legendas do CLI são publicadas por temporário exclusivo e renomeação; cancelamento preserva saída anterior e destinos simbólicos são recusados (EDT-130).
- A saída de legendas do CLI é recusada quando aponta à mídia original, inclusive por links, evitando sobrescrevê-la por engano (EDT-130).
- O CLI de legendas respeita `--out` e a resolução antes da mídia e rejeita saída ou resolução inválidas antes de transcrever (EDT-130).
- A API recusa provedor de transcrição inválido, e o CLI usa a URL e a chave configuradas para provedor explícito compatível com OpenAI (EDT-130).
- O CLI oferece Faster Whisper CUDA para transcrever e gerar legendas, respeitando o provedor escolhido e recusando nomes inválidos (EDT-130, parcial).
- Transcrição e geração de legendas locais no CLI aguardam a vaga de GPU compartilhada e aceitam cancelamento sem iniciar o provedor (EDT-130, parcial).
- A captura recusa fundo anterior quando scripts ou seletores CSS podem observar sua ocultação, evitando alterar a composição exportada (EDT-144, parcial).
- A captura CEF possui experiência opt-in de espera condicional de paint; permanece desativada por padrão e exige helper compatível (EDT-111, experimental).
- O relógio restaura animações CSS finitas sem preenchimento ao voltar a agulha; a reordenação considera seus keyframes e o valor original, inclusive com atraso e depois do término (EDT-117).
- CEF/Vulkan compõe um retângulo sólido estático atrás do vídeo e evita que ele apareça na frente; elementos anteriores com `z-index` positivo continuam acima (EDT-144, parcial).
- O rastreio facial lê o índice de pacotes em fluxo e encerra a sondagem após os GOPs necessários, sem carregar a listagem inteira na RAM (EDT-133, parcial).
- A geração automática espera a vaga compartilhada apenas para renderizar e inspecionar o rascunho, com cancelamento durante a espera (EDT-134, parcial).
- O cancelamento de inspeção de geração interrompe também a espera pela vaga de GPU (EDT-134).
- Studios e comandos `render`, `frames`, `reframe` e `iphone-review` do CLI em processos distintos do mesmo usuário compartilham uma vaga cooperativa para vídeo; cancelamento e encerramento liberam a espera (EDT-127/147, parcial).
- Inserção de mídia da biblioteca recusa fonte trocada ou removida durante a medição, sem gravar a edição (EDT-126).
- A validação de transações recusa journal dentro do projeto mesmo quando o diretório começa com `..` (EDT-125).
- Aplicar legendas comuns ou traduzidas reconfere a mídia após a espera pela fila, evitando gravar resultado de uma fonte já substituída (EDT-130).
- A comparação de flash usa redução e cálculo de diferença em Vulkan, com 16 bytes por par; o espaçamento dos pares evita reutilizar o quadro anterior (EDT-151, parcial).
- A análise de movimento da estabilização recusa falhas de shader mesmo com processo bem-sucedido e pacote aparentemente válido (EDT-152).
- A inspeção Vulkan recusa erros de shader mesmo com código de saída zero ou pacote vazio, em vez de informar quadro ausente ou métricas inválidas (EDT-112).
- A detecção Vulkan de cenas informa erro se o shader falhar mesmo quando o FFmpeg termina com sucesso, em vez de retornar uma análise vazia (EDT-151).
- A inspeção Vulkan aplica rotação e espelhamento e remove a matriz de orientação já aplicada, evitando PNGs girados duas vezes; métricas e imagem continuam compartilhando a decodificação (EDT-112, parcial).
- A detecção principal de cenas reduz os quadros com libplacebo em Vulkan para preservar o enquadramento; a comparação de flashes mantém a escala anterior enquanto sua fidelidade é investigada (EDT-151, parcial).
- Miniaturas de fontes espelhadas usam Vulkan para orientar e reduzir o quadro na NVIDIA; a imagem reduzida é lida para gerar JPEG no host (EDT-127, parcial).
- A prévia convencional seleciona extração Vulkan na NVIDIA mesmo sem efeitos; proxies criados anteriormente em CPU também são decodificados na GPU, com falha explícita em vez de fallback. Os JPEGs ainda passam pelo host (EDT-103, EDT-127, parcial).
- A prévia convencional e a exportação CEF/Vulkan aplicam espelhamento após a rotação; outras combinações de efeitos ainda têm restrições (EDT-103, parcial).
- Ctrl+C/Ctrl+V preserva o instantâneo de parâmetros de áudio e vídeo locais simples mesmo após editar o clip original; ambos continuam referenciando a mesma mídia (EDT-120, parcial).
- A sondagem do diálogo de exportação informa CPU apenas com ausência de GPU comprovada e mantém o erro para inventário inconclusivo (EDT-103, EDT-110, parcial).
- A referência de diagnósticos inclui códigos existentes de GPU, fila, proxies, áudio e revisão; a varredura distingue prefixos de códigos completos (EDT-80, EDT-103).
- Sondagem GPU inconclusiva no Studio retorna `E_GPU_POLICY` sem iniciar export; o CLI também informa esse código em JSON quando a rota é incompatível (EDT-103, EDT-110).
- A API pública e o lote do produtor exigem CEF/Vulkan estrito quando detectam NVIDIA e recusam software ou codec incompatível nessa condição (EDT-103, EDT-110, parcial).
- O servidor de exportação do Studio seleciona CEF/Vulkan estrito quando detecta NVIDIA, mesmo para pedidos antigos com VRAM desativada; CPU só é selecionada após ausência de GPU confirmada (EDT-103, EDT-110, parcial).
- O CLI de render e lote exige CEF/Vulkan em NVIDIA detectada, inclusive com `--layered` sem `--vram`; recusa software e codecs incompatíveis nessa condição e informa a rota efetiva (EDT-103, EDT-110, parcial).
- Cartão de múltiplas classes com vidro `blur(px)` estático compatível pode ter o fundo separado, inclusive com opacidade total explícita; opacidade parcial e transformações fora do subconjunto suportado são recusadas (EDT-116, parcial).
- O produtor também recusa destino igual a mídia da composição antes da preparação e volta a verificar antes da publicação, incluindo render iniciado pelo CLI (EDT-146, parcial).
- O Studio recusa na admissão uma exportação cujo destino seja mídia de áudio ou vídeo da composição, inclusive subcomposição e hard link existente (EDT-146, parcial).
- A captura recusa vídeo de base transladado quando há elemento visível atrás dele, evitando exportação que omita esse elemento (EDT-103, EDT-144, parcial).
- Vídeo de base opaco transladado agora preserva fundo sólido ou textura compatível em CEF/Vulkan, inclusive com segunda fonte sobreposta (EDT-103, EDT-144, parcial).
- Fundos JPEG, PNG e WebP locais estáticos compatíveis podem ser compostos sob vídeo com opacidade animada na rota CEF/Vulkan; imagens animadas são recusadas, exigem helper atualizado e carregamento da imagem usa memória do navegador (EDT-103, EDT-144, parcial).
- CEF/Vulkan compõe opacidade animada e translação do vídeo de fundo sobre cor sólida, inclusive com sobreposições compatíveis, sem retirar a composição de vídeo da GPU; cenários mais complexos continuam recusados (EDT-103, EDT-144, parcial).
- Gradientes estáticos e cores translúcidas compatíveis em `html`, `body` e raiz podem ser combinados como fundo para vídeo com opacidade animada usando uma textura CEF/Vulkan (EDT-103, EDT-144, parcial).
- Sobreposição simples com dois vídeos transladados preserva a base transparente; o shader de translação também aceita exportação de um único quadro (EDT-103, EDT-144).
- Separar áudio de vídeo agora preserva automação de volume e keyframes visuais, incluindo a janela de automação de clipes aparados (EDT-137).

- Exportações AAC por intervalo preservam até 100 ms de contexto anterior ao início para evitar perda de áudio na primeira janela do encoder, sem alterar a duração do trecho (EDT-136, EDT-146).
- O slip verifica a janela completa necessária à estabilização ou interpolação ao medir a mídia, evitando aceitar um trecho cujo efeito avançaria além do fim do arquivo (EDT-122).
- Slip com curva de velocidade variável usa deslocamentos simétricos: avançar e voltar a mesma quantidade de quadros restaura a janela da fonte (EDT-122).
- Os atalhos do Studio voltam a funcionar assim que a prévia recarregada fica interativa, mesmo enquanto imagens ou outros recursos ainda carregam (EDT-123).
- Aparo e divisão de vídeo estabilizado em reprodução normal preservam a janela original da estabilização e a fase dos quadros, inclusive em velocidades e FPS fracionários; voz aparada reposiciona o ducking (EDT-121, EDT-152, parcial).
- O Studio usa um proxy AV1 interpolado em Vulkan para prévia de clipes compatíveis, com streaming por intervalo, busca nos dois sentidos e cache por fonte, janela, FPS e qualidade (EDT-127, EDT-153, parcial).
- A prévia pode mostrar estabilização translacional em clipes compatíveis, com análise e composição Vulkan, preservando velocidade constante, offset e FPS fracionário; sem interpolação e fora de 1×, o denoise temporal ainda não é incluído (EDT-152, parcial).
- Clipes invertidos sem denoise e sem fase ancorada também podem usar a prévia estabilizada (EDT-152, parcial).
- Aparo de clipe interpolado preserva a janela original da estabilização na prévia e na exportação, inclusive em reprodução invertida sem denoise (EDT-121, EDT-152).
- Exportações estabilizadas de um único quadro preservam o efeito; o supervisor CEF também rejeita falhas de compilação de shader mesmo quando o processo termina com sucesso (EDT-152).
- A prévia Vulkan distingue falhas reais de shader de relatórios de compilação com zero erros, evitando rejeições incorretas (EDT-143, EDT-152).
- O Studio considera os limites de animações CSS com curvas padrão de `z-index` em irmãos ao reordenar, inclusive animações finitas que mantêm o estado final; outros casos animados continuam recusados com aviso (EDT-117).
- A prévia interpolada também aplica correção de cor; erro de shader ou ausência prolongada de avanço interrompe a geração sem publicar cache inválido (EDT-127, EDT-143, EDT-153, parcial).
- Sobreposição, opacidade, máscara e desfoque podem ser visualizados junto da câmera lenta interpolada na prévia do Studio (EDT-144, EDT-153, parcial).
- A prévia interpolada aceita redução de ruído usando o mesmo filtro Vulkan do render e invalida o cache ao mudar a intensidade (EDT-152, EDT-153, parcial).
- O gerador de proxy interpolado reserva superfícies Vulkan extras; travamentos intermitentes ainda ocorrem e seguem em investigação (EDT-127, EDT-153, parcial).
- A validação de proxies novos e em cache encerra o FFmpeg após 60 segundos sem avanço de quadro (EDT-127).
- Em máquina comprovadamente sem GPU, o gerador prevê interpolação em CPU; o aceite nessa configuração ainda está pendente (EDT-127, EDT-153, parcial).
- A geração de proxy CUDA volta a sondar dimensões em fontes MPEG-4 antes de iniciar o NVDEC (EDT-127).
- O primeiro aparo final de vídeo invertido com curva de velocidade preserva a posição da fonte e a janela de áudio, permitindo restaurar a borda até a duração original (EDT-121, EDT-142, parcial).
- Esse aparo também preserva keyframes de volume, fades e ducking de música, com ou sem preservação de tom (EDT-121, parcial).
- Ao aparar a borda final de voz invertida com curva, o trecho conservado mantém o áudio e o ducking usa a nova duração da voz (EDT-121, parcial).
- O primeiro aparo inicial dentro de fade também aceita voz em vídeo invertido com curva, preservando a fala, a automação e a janela de ducking (EDT-121, parcial).
- A divisão e o aparo inicial de vídeo em velocidade constante preservam a fase visual também sem efeitos e quando o FPS da fonte difere do da composição, evitando deslocar quadros; a fase permanece ao desligar denoise ou estabilização (EDT-121/152, parcial).
- Estender o início de vídeo normal preserva a fase visual; extensão anterior à janela de áudio acelerado ou de estabilização é recusada até conservar esses processamentos (EDT-121, parcial).
- O aparo inicial de mídia normal com áudio acelerado mantém a janela original do processamento, inclusive com voz e automação, evitando alterar o som do trecho restante (EDT-121, parcial).
- O inspetor permite mudar o papel de áudio em clipes com janela ancorada, inclusive após aparo acelerado, preservando histórico e ducking (EDT-137, parcial).
- O mixer mantém consistente a janela de áudio invertido quando a fonte é curta, e o aparo de áudio isolado invertido preserva essa janela; o cache de prévia foi atualizado (EDT-121, parcial).
- A sondagem da exportação avisa no Studio quando a janela solicitada de vídeo, áudio isolado ou embutido excede a duração informada da fonte, incluindo janelas de processamento suportadas (EDT-126, parcial).
- O diálogo individual e o lote verificam cobertura de mídia antes de iniciar e avisam sobre fontes curtas; a exportação repete a verificação (EDT-126, parcial).
- O aparo fracionário de vídeo invertido preserva a fase visual e a janela de áudio na prévia e na exportação; permite divisão e aparo da borda final com fase preservada (EDT-121, parcial).
- O primeiro aparo final de vídeo invertido constante cria as janelas visual e de áudio e reposiciona a fonte para conservar o trecho (EDT-121, parcial).
- A exportação Vulkan preserva o contexto de interpolação entre partes contínuas da mesma mídia e qualidade, evitando repetição de quadro na divisão (EDT-153, parcial).
- O aparo inicial de vídeo interpolado, inclusive invertido, preserva a janela original para fluxo óptico e áudio, mantendo o trecho visível e o histórico (EDT-153, parcial).
- A borda final de vídeo interpolado pode ser ajustada e restaurada dentro da janela original, inclusive com fades e reprodução invertida; o primeiro corte invertido cria a janela necessária (EDT-153, parcial).
- A divisão de vídeo interpolado invertido preserva a janela de fluxo óptico e áudio nas duas metades (EDT-153, parcial).
- A divisão de mídia com velocidade alterada preserva a janela de processamento de áudio, inclusive sem fade (EDT-121, parcial).
- O cache de quadros da prévia diferencia a sequência de filtros Vulkan, evitando reutilizar imagens processadas com outro filtro (EDT-153, parcial).

- O aparo dentro de fade aceita áudio invertido e vídeo invertido com curva de velocidade, preservando a janela original (EDT-121, parcial).

- Ao remover uma LUT, a próxima começa com intensidade de 100%, mesmo que a anterior estivesse desativada (EDT-143).

- A detecção Vulkan identifica prováveis flashes logo no início do trecho quando há quadro anterior disponível (EDT-151).

- O aparo dentro de fades preserva a janela e o som original no trecho restante também com velocidade constante ou curva, automação e música sob ducking, com histórico no Studio (EDT-121, parcial).

- A inspeção Vulkan agrupa PNG e luminância para instantes próximos, reutilizando imagens do mesmo quadro (EDT-112).

- Exportações e análises locais compartilham uma fila cancelável no Studio, limitando a concorrência por recursos de vídeo e IA (EDT-127).

- Shift+L bloqueia ou desbloqueia a faixa do clipe selecionado, inclusive com foco na prévia (EDT-123).

- Separar fundo aceita cores RGB e RGBA inline com canais e alfa validados, preservando a transparência (EDT-116).
- Studio separa a pintura de cartões com múltiplas classes no subconjunto CSS validado, incluindo borda translúcida e sombra interna, preservando texto e permitindo editar o fundo (EDT-116, parcial).

- O aviso da última exportação SRT no inspetor permanece visível após a releitura das legendas (EDT-130).

- O aparo da saída durante uma transição mantém a fase das curvas, a posição da entrada e o histórico (EDT-121).
- Ao excluir o último clip sem duração definida na composição, o Studio volta a informar o erro de contrato sem gravar a alteração (EDT-121).

- O editor de camadas oferece comandos para trazer à frente ou enviar para trás entre irmãos, com histórico e validação de CSS (EDT-117).

- Instâncias permitem restaurar cor, tamanho e opacidade da composição compartilhada sem afetar as demais (EDT-115).

- Os atalhos de mute e solo também funcionam com foco na prévia, preservando campos editáveis (EDT-123).

- Atalhos M e Shift+M alternam mute e solo da faixa do clipe selecionado, com histórico (EDT-123).

- Divisão e união de legendas protegem histórico e exportação SRT durante gravação e releitura (EDT-130).

- Desfazer e refazer aguardam a gravação e a releitura ao editar os tempos de uma legenda (EDT-130).

- O Studio informa a rota CUDA/NVENC solicitada ao concluir uma cópia de revisão para iPhone (EDT-147).

- O EQ CUDA experimental descobre helper instalado no diretório de assets do Windows x64; instalador manual verifica SHA-256 e não sobrescreve arquivos (EDT-138).

- A prévia exibe avisos de áudio e os preserva no cache, inclusive para picos do EQ CUDA (EDT-138).

- O inspetor oferece EQ CUDA experimental por clip; preview e render usam o mesmo ajuste, com cache por hash do helper (EDT-138).

- O mixer aceita EQ CUDA por opção interna experimental, com agrupamento de cortes compatíveis e aviso de pico (EDT-138).

- O agrupamento experimental de EQ CUDA compartilha contexto entre cortes contíguos de WAV PCM compatível (EDT-138).

- A preparação experimental do EQ CUDA aceita janela da fonte antes de reconstruir timestamps e preserva a lacuna testada (EDT-138).

- A preparação experimental de áudio para EQ CUDA converte mídia em WAV float validado sem alterar a fonte (EDT-138).

- A API experimental de EQ CUDA para PCM valida origem e saída e publica cópia sem sobrescrita, com cancelamento e indicação de pico (EDT-138).

- Faster Whisper CUDA preserva palavras com duração zero ao redistribuir um pequeno intervalo seguro; casos sem espaço continuam retornando erro (EDT-138).

- O cache da waveform detecta substituição da mídia mesmo quando tamanho e data são preservados e recusa alterações durante a análise (EDT-138).

- O Studio inspeciona rascunhos gerados em fila com progresso, cancelamento e análise de luminância pela GPU quando disponível (EDT-134).

- A inspeção de quadros aceita cancelamento também durante a sondagem e os subprocessos Vulkan (EDT-134).

- A revisão de gerações cria lotes de variantes com valores independentes, sem alterar o projeto até a aplicação (EDT-134).

- A revisão das gerações prepara o vídeo e o áudio locais pela mesma rota do preview do Studio (EDT-134).

- O diálogo de geração aceita solicitar até oito versões em fila, com cancelamento individual (EDT-134).

- O Studio inicia e cancela gerações independentes e permite revisar variáveis e aplicar o resultado com Desfazer (EDT-134).

- O Studio oferece Excluir com ripple e ajustes roll, slip e slide em quadros. As operações preservam vínculos e bloqueios de faixa e são reversíveis. O mixer reaproveita o reamostrador em janelas contínuas da mesma fonte (EDT-122).

- A timeline salva o bloqueio de cada faixa. Clipes, camadas e definições protegidas continuam intactos durante edições, enquanto as demais faixas permanecem disponíveis (EDT-123).

- O Studio divide os dois painéis de um podcast rastreado em conjunto, conservando a fase do foco, a legenda e o áudio. Inverter rostos continua disponível após a divisão (EDT-121).

- O Studio duplica grupos vinculados com intervalos, faixas e transições internas, em um passo de Desfazer. O inspetor controla a ordem de sobreposição e a visibilidade de cada camada no preview e no master (EDT-117).

- A timeline volta a listar componentes sem tempo próprio com IDs legados. O fundo do cartão “Folha de pagamento” pode ser movido e redimensionado sob a escala animada do cartão (EDT-116).
- O relink de mídia aceita cortes que terminam no último quadro da fonte, considerando a precisão da duração reportada pelo FFmpeg (EDT-126).
- A Biblioteca e os clipes visíveis na timeline carregam miniaturas de vídeo sob demanda, com redução em CUDA e cache por versão da fonte (EDT-127).
- A Biblioteca gera proxies e usa a versão leve na prévia de clipes compatíveis. O Studio reutiliza quadros prontos durante exportações e análises e retoma extrações interrompidas depois que a GPU é liberada. O master usa a mídia original (EDT-127).
- A prévia mantém o quadro correto quando a conversão de milissegundos retorna um valor ligeiramente menor que o limite exato do quadro (EDT-127).

- Proxies de vídeo limitam o lado maior a 960 px com proporção preservada, inclusive na orientação vertical (EDT-127).

- A geração de proxies AV1 usa CUDA/NVENC quando a NVIDIA é exposta pelo WSL. A inspeção de quadros e cenas informa quando o ambiente expõe DXG e a rota exige Vulkan (EDT-113, EDT-127).

- O helper CEF ganha perfil opt-in de seek, inspeção, paint, transferência e encode. O perfil informa também os bytes de marcadores lidos pela aplicação (EDT-111).

- Ganho, mute e solo do mixer funcionam em projetos com legendas e outras subcomposições visuais (EDT-148).
- A revisão iPhone aceita masters maiores ou mais rápidos do que permite o H.264 High 4.1 e ajusta a escala e a cadência em superfícies CUDA (EDT-147).
- O Studio compõe faixas de B-roll com posição, escala, opacidade, máscaras suaves, desfoque regional e modos de mesclagem. Os modelos podem ser salvos no projeto e a rota CEF/Vulkan compõe as texturas em VRAM (EDT-144).
- O Studio ajusta cor por clipe com presets, exposição, contraste, saturação, balanço, HSL, rodas tonais, curvas RGB e LUT `.cube` com intensidade. A prévia e a exportação CEF/Vulkan usam o mesmo shader, incluindo vídeo com rotação nos metadados (EDT-143).
- O Studio edita rampas de velocidade em mídias vinculadas com presets e pontos próprios. A curva preserva a fase em cortes e aparos, retima as legendas geradas a partir da fonte e mantém a exportação de imagem em CEF/Vulkan (EDT-142).
- O Studio permite manter ou alterar o tom com a velocidade do clipe. Preview e exportação usam a mesma escolha (EDT-142).
- O Studio inverte áudio e vídeo vinculados na mesma edição. A exportação lê a janela invertida em blocos limitados na GPU e conserva o sincronismo na emenda (EDT-142).
- O Studio insere um quadro congelado a partir do playhead, com retomada da mídia vinculada, ajuste de legendas e Desfazer. A exportação mantém a textura congelada em Vulkan (EDT-142).

- A galeria de transições do Studio mostra previews e aceita arrastar um preset para o clipe que entra, com validação da composição e Desfazer (EDT-141).
- O inspetor mostra a curva de interpolação entre keyframes, edita Bézier pelo gráfico e copia movimento visual entre clipes com um único Desfazer (EDT-141).

- Studio oferece revisão de cortes por palavra na transcrição. É possível ouvir a fala original e os saltos sugeridos, e cancelar voltando ao ponto inicial do player. A revisão também recusa mídia substituída antes da seleção de palavras (EDT-131).
- Studio aplica cortes confirmados na transcrição em uma operação reversível, incluindo mídia vinculada, legendas geradas e seus destaques por palavra (EDT-131).
- Studio gera legendas bilíngues por frase quando o provedor tem tradução configurada. O texto original, a tradução e os tempos dos cues permanecem editáveis (EDT-131).
- A regressão de paridade entre preview e exportação de legendas usa CEF/Vulkan com aceite de GPU habilitado.

- Studio formata trechos de texto com fontes locais, cores de marca, contorno e sombra. A compilação preserva as unidades e os tempos da tipografia cinética.
- Geração atribui nomes a camadas reconhecíveis. As duas caixas de destaque do catálogo separam fundo, borda e detalhe gráfico para edição independente.

- A inspeção `frames` decodifica e calcula luminância em NVIDIA Vulkan. `--stats-only` agrupa instantes próximos e lê 16 bytes de métricas por quadro analisado.

- O painel Projetos do Studio cria composições em 16:9, 9:16 ou 1:1, abre um HTML pelo caminho e mostra projetos recentes.

- Studio conserva até 200 passos de desfazer e refazer ao reabrir ou mover um projeto, inclusive operações que alteram subcomposições.

- Studio recupera transações interrompidas depois que o processo encerra, com bloqueio liberado automaticamente pelo sistema operacional.

- Studio guarda kits de identidade locais com cores, fontes, formas, adesivos e modelos de título. A inserção registra a procedência e cria camadas de fundo e texto editáveis separadamente.

- Studio remove fundo de retratos com intensidade por clip na exportação CEF/Vulkan, preservando o áudio e usando a transparência sobre um vídeo inferior compatível.

- Studio estabiliza tremor translacional com intensidade editável por clip na exportação AV1 em CEF/Vulkan.

- Studio ajusta a redução de ruído de imagem por clip para exportação AV1 em CEF/Vulkan.

- Studio exporta câmera lenta interpolada por fluxo óptico Vulkan com três qualidades por clip, preservando tempo, emendas e áudio.

- Studio monta duas câmeras com sincronização pelo áudio, troca de ângulo no quadro escolhido e uma trilha contínua de fala da câmera principal.

- Studio permite revisar as sugestões de corte na prévia e escolher quais viram marcadores. A análise Vulkan sinaliza mudanças breves que retornam ao plano anterior como prováveis flashes.

- CEF/Vulkan exporta composições gráficas e capas sem fonte de vídeo em um passe. A sondagem Vulkan escala a textura de teste na GPU.

- Studio seleciona composições salvas do projeto e enfileira um lote com destino e intervalo por sequência.

- Studio exporta uma capa AVIF do quadro escolhido pela fila CEF/Vulkan estrita.

- Studio oferece Rec.709 SDR na exportação AV1 CEF/Vulkan, com conversão de pixels na placa e sinalização no AV1 e no MP4.

- Studio exporta AV1 CEF/Vulkan com FPS de saída configurável e preserva o tempo inicial e a janela de áudio da seleção.

- Studio exporta AV1 CEF/Vulkan em resolução personalizada, com ajuste proporcional no último filtro Vulkan.

- A exportação AV1 CEF/Vulkan estrita permite ajustar a taxa alvo e estima o tamanho para a composição inteira ou para a seleção.

- Studio permite exportar um vídeo sem gravar as faixas de legenda geradas na imagem. A opção funciona na fila e na rota estrita de GPU.

- O diálogo Exportar baixa a faixa de legendas escolhida em SRT, sincronizada à composição inteira ou às marcas de entrada e saída.

- Studio ganhou fila de exportação com cancelamento por item e reabertura de resultados. A fila preserva as opções de GPU, os limites de quadro e a revisão dos arquivos de composição compilados.

- O reenquadramento aceita trechos acima de 64 segundos quando a trajetória cabe no editor com a tolerância de foco definida. A leitura do vídeo comprimido agrupa pacotes próximos e mantém a decodificação na GPU.

- O helper CEF escolhe um decoder Vulkan para fontes AV1 e demais codecs compatíveis. A abertura usa os metadados do contêiner e evita a sondagem que poderia iniciar um decoder por software.

- Studio reenquadra um trecho de podcast em dois painéis verticais. O diálogo usa marcas da timeline, permite cancelar a análise na GPU e aplica o resultado em um passo de histórico.

- Studio duplica em arquivo próprio subcomposições simples e blocos previamente marcados para isolamento, incorporando folhas CSS locais e importações locais compatíveis à cópia, com desfazer/refazer; scripts e subcomposições aninhadas ainda são recusados.

- É possível criar o primeiro keyframe de volume em metade de voz ou música dividida, inclusive com fade.

- Trilhas de volume existentes com janela completa podem ser editadas independentemente em metades com fade ancorado.

- Dividir voz e música preserva o contexto de mixagem e ducking, inclusive em faixas vinculadas, para velocidade normal.

- A divisão de clipes preserva também presets de ênfase e câmera na raiz.

- A divisão preserva presets de entrada e saída na raiz do clipe, inclusive em mídias vinculadas.

- Cortes de mídias vinculadas fora da sobreposição preservam transições já existentes.

- O diálogo de exportação abre com CEF/Vulkan obrigatório para evitar fallback automático na escolha inicial.

- Infraestrutura experimental de transações e histórico para operações em vários arquivos; a duplicação independente no Studio ainda não está conectada.

- A inspeção CEF lê metadados incrementalmente, sem manter toda a saída bruta em memória.

- O corte vinculado mantém referências temporais entre membros sobrepostos, preservando os demais elementos.

- A divisão de mídia vinculada preserva o instante de elementos externos que referenciam o fim dos clipes cortados.

- O progresso do encoder CEF reduz mensagens repetitivas em projetos longos, mantendo a contagem final verificada.

- Cortes sucessivos em mídias vinculadas preservam fades comprovados e a janela original de áudio.

- A divisão conjunta de clipes de mídia vinculados preserva keyframes visuais e automação de volume, com histórico do Studio.

- O helper CEF atualizado reconhece marcadores de quadros além do limite anterior de 16.384, com negociação de capacidade e compatibilidade com helpers anteriores.

- Studio e CLI acompanham os quadros inspecionados e enviados ao encoder CEF quando o helper suporta progresso.

- Mixagem preserva a linha de tempo de fontes com descontinuidades nos timestamps de áudio, evitando deriva acumulada.

- Sondagem de GPU usada na detecção de cenas respeita cancelamento e tem prazo no Windows.

- Revisão para iPhone sugere o último master AV1 e um destino separado, preservando caminhos escolhidos.

- Studio oferece cópia de revisão para iPhone com opt-in H.264, acompanhamento e cancelamento.

- Cancelar a transcrição interrompe também a leitura de integridade da mídia.

- Studio recusa palavras reconhecidas sem duração antes de disponibilizar legendas inválidas.

- Studio transcreve a janela de áudio do clip e divide envios remotos longos, validando tempos e fronteiras para evitar perda silenciosa de palavras.

- O gerador de plano CEF recusa fonte espelhada até que o espelhamento em GPU seja suportado, evitando saída com orientação incorreta.

- Medição de áudio e vídeo encaminha o cancelamento às sondagens do ffprobe.

- Detecção de cenas cancela o processo ao desconectar e não usa CPU diante de inventário de GPU vazio e inconclusivo no Windows.

- CLI e API geram cópia de revisão H.264 em GPU NVIDIA a partir de master AV1, com opt-in e sem sobrescrever destino; reprodução em iPhone físico ainda não foi validada.

- Studio permite separar fundos e duplicar camadas em subcomposições de referência exclusiva, com histórico e seleção do fundo criado.

- Studio separa fundos estáticos com raio uniforme em pixels inteiros, mantendo borda, sombra e texto independentes.

- Corrigido preflight strict VRAM para aceitar trechos de até 16.384 quadros em composições longas, preservando o limite do render integral.

- Studio separa fundos de cards com gradiente linear opaco de duas cores e animação CSS de translação suportada, preservando borda, opacidade e texto.

- A sonda de GPU informa erro quando não consegue identificar o renderizador WebGL, em vez de classificá-lo como hardware.

- Studio encaminha GPU de hardware ao solicitar VRAM; o produtor preserva `auto` nesse pedido.

- A transcrição remota recusa tempos ausentes ou inválidos em vez de convertê-los silenciosamente para zero.

- A verificação do AV1 na sonda CEF/Vulkan usa decodificação e reencodificação na GPU.

- Studio identifica como “Fundo” uma camada `div.fundo` sem texto ou nome explícito.

- Aparo inicial de fade ancorado preserva automação e precisão; mídias vinculadas verificam sincronismo com o início gravado.

- Corrigidos o último quadro ao pausar ou terminar e seeks concorrentes de mídia no preview.

- Studio edita tamanho de fonte, fundo e opacidade por instância, com histórico e verificação de revisão.

- Gerador interno de proxies usa CUDA e AV1 NVENC na rota NVIDIA, com cache, cancelamento e diagnóstico de incompatibilidades; integração ao Studio ainda pendente.

- Divisão de áudio e vídeo preserva janelas de fade e automação com velocidade constante; o áudio foi comparado em 0,5×, 1,25×, 1,5× e 2×, inclusive com ducking. Corrigido vazamento de áudio acelerado após o fim do clip. A imagem em 1,5× foi verificada por amostras em três quadros na rota CEF/Vulkan; outras velocidades e emendas seguem pendentes.

- Studio identifica instâncias de subcomposições no preview e no render e permite editar sua cor de texto, com histórico e detecção de conflitos de fontes.

- Studio recusa a criação de âncora de fade incompatível com automação de volume ou velocidade antes de gravar.

- Cortes em fades de áudio preservam a janela original quando suportados; combinações sem equivalência comprovada são recusadas.

- CEF/Vulkan permite quadros com uma fonte antes e depois da sobreposição de vídeos com translação, preservando a recusa de recortes sem sobreposição.

- Corrigida a detecção de IDs autorais duplicados quando uma variável atribui o mesmo valor do ID automático.

- Studio: impede exportar SRT desatualizado durante a gravação e releitura das legendas.

- Compilação volta a recusar IDs autorais duplicados em subcomposições, inclusive após aplicar variáveis, preservando instâncias repetidas.

- Áudio: pontos de extensão de volume preservam a curva original e interpolam fora da janela no render e na prévia.

- Divisão individual preserva transições de entrada e saída quando o corte fica fora da sobreposição.

- Studio preserva a janela de automação ao alterar a duração pela borda final ou inspetor e diagnostica extensões não suportadas.

- Studio: mantém acessíveis a alça final e o keyframe posicionado na borda do clip.

- Divisão e aparo preservam a janela de mixagem de curvas de volume, inclusive curvas densas; edições de volume fora da janela original são recusadas.

- CEF/Vulkan compõe translação 2D de duas fontes, com opacidade por quadro e exportação parcial; cenários não suportados são recusados.

- Studio: amplia a alça de aparo inicial para permitir seu uso ao lado de um keyframe no início do clip.

- Rastreio facial mantém o foco durante oclusões e sinaliza no Studio a recuperação de um candidato distante para revisão humana (EDT-133).
- Preserva clips e mídia em hosts externos sem `data-composition-id`, inclusive em instâncias repetidas.

- Corrige destaque de vídeos e identidade de instâncias em templates no Studio.

- Corrigidas referências a IDs substituídos por variáveis em subcomposições.

- Corrigida a identidade e o destaque de instâncias com IDs vazios ou cercados por espaços, preservando os atributos autorais.

- Corrigidos escopo de referências a descendentes, IDs automáticos locais por arquivo e confiança nos atributos internos de compilação.

- Runtime de mídia aceita identidade privada por instância quando fornecida; a geração dessas identidades pelo compilador ainda está pendente.

- Studio expõe identidades por instância, origem e tempos absolutos e apresenta instâncias externas em linhas somente leitura; o preview ainda rejeita IDs repetidos após expansão.

- Preview e render ignoram vídeos sem faixa de áudio detectada, sem exigir atributo adicional.

- Studio: protege a detecção de cenas contra caminhos externos por links e recusa fontes de subcomposições não resolvidas com segurança.
- Studio: não usa CPU para detectar cenas quando há GPU incompatível ou a sondagem física falha.
- Studio: sugere marcadores de cortes por detecção de cenas em vídeo selecionado (EDT-151).
- Análise experimental reutilizável de cortes com decodificação e filtros Vulkan NVIDIA.

- Studio: informa a origem e os termos de uso dos efeitos sonoros no catálogo.
- Studio: aparo de clips com automação de volume preserva os pontos e as âncoras visual e sonora.

- O mixer aceita `data-volume-elapsed` para avaliar automação de volume no tempo original.

- Corrige a edição independente das trilhas visual e de volume, inclusive com âncora de animação deslocada.

- Contrato e Studio: automação de volume em `data-volume-keyframes`, com migração reversível e compatibilidade com pontos mistos legados.

- Vulkan: composição de duas fontes com duração parcial e opacidade animada sincronizada em cada seek (parcial).


- Mixer: interpola o volume nos limites do clip usando pontos de automação externos ao intervalo.

- Referência de diagnósticos: inclui códigos existentes do Studio, intervalos de frames e módulos de vídeo.
- Studio: permite aparar a entrada de transições preservando a janela das curvas e o áudio; cortes incompatíveis são recusados (EDT-121).

- Studio: aparo de motion independente não é bloqueado por transições distantes; parceiro de saída recebe diagnóstico específico (EDT-121, parcial).

- Studio: preserva rascunhos de palavras entre releituras e seleções, bloqueia exportação e informa conflitos de origem.

- Studio: correção individual de palavras temporizadas no painel de legendas (EDT-131).
- Studio: preserva o tempo local do volume após aparo e recusa edições de volume com âncora visual deslocada.
- Studio: permite editar keyframes após aparos, preservando a âncora e os pontos fora do trecho.
- Studio: edição de posição e tamanho de camadas absolutas com transformação animada (EDT-115).

- Studio: rejeita arquivos alternativos de vocabulário inválidos na descoberta de modelos locais Faster Whisper (EDT-130).
- Studio: preserva fase e duração do motion e dos keyframes visuais próprios e descendentes em aparos sucessivos; volume e transições inseguras seguem bloqueados (EDT-121, parcial).

- Studio: base versionada para restaurar histórico com validação de conteúdo e rejeição de conflitos; ainda não integrada à persistência em disco (EDT-125, parcial).

- Studio: detecta instalações locais conhecidas de Python e bibliotecas NVIDIA para Faster Whisper, mantendo overrides e operação offline.
- Studio: seleção acessível de modelos Faster Whisper locais, preservando o modelo configurado (EDT-130).

- Studio: API descobre snapshots Faster Whisper locais e aceita seleção segura por ID, sem expor caminhos ou baixar modelos.

- Faster Whisper: limita a saída do processo, protege mensagens sensíveis e configura bibliotecas CUDA no Linux.
- Studio: seleção explícita de Faster Whisper local com configuração de Python, modelo e CUDA sem download.

- Backend de transcrição: provider Faster Whisper local CUDA, com modelo e bibliotecas configurados explicitamente, execução offline isolada, timestamps de palavras e cancelamento.

- Corrige a atenuação da música durante vozes sobrepostas e atualiza o cache da prévia (EDT-136).

- Studio: temporários remanescentes de gravações interrompidas deixam de bloquear edições por reutilização de PID e contador, preservando seus dados (EDT-125).
- Studio: aparo de mídia vinculada preserva fades de áudio e recusa alterações sem equivalência (EDT-120).

- Studio: mostra a quantidade de mídias encontradas e o total na biblioteca (EDT-126).
- Studio: coordena leituras de arquivos e renomeações de edições por caminho, sem reter a fila durante a preparação do preview.

- Studio: busca e limpeza de legendas com alvos de toque maiores em telas estreitas (EDT-130).

- Studio: limpa o filtro de legendas com um botão, preservando rascunhos (EDT-130).

- Studio: reativa as faixas silenciadas do mixer em uma operação reversível (EDT-137).

- Studio: aplica textos de legendas revisados em lote, em um passo reversível (EDT-130).

- Studio: desativa todos os solos do mixer de uma vez, com desfazer e refazer (EDT-137).

- Studio: abre o arquivo exportado no aplicativo associado para revisão (EDT-148).
- Studio: recusa editar camadas em subcomposições cuja exclusividade não possa ser comprovada (EDT-115).

- Studio: navega entre keyframes de foco no inspetor para revisar os pontos da trajetória.

- Studio: busca mídia pelo caminho completo, incluindo pastas, para facilitar o relink (EDT-126).

- Studio: oferece escala X e Y independentes no seletor de keyframes (EDT-140).

- Studio: pausa a pré-escuta de efeitos ao fechar o painel do catálogo (EDT-137).

- Studio: corrige a altura dos botões de edição de legendas para uso em telas móveis.
- Studio: preserva atalhos de desfazer e refazer na fila durante gravações pendentes de legendas.

- Studio: recusa aparo vinculado que perderia precisão temporal ou deslocaria descendentes (EDT-120).
- Studio: substituição textual literal em rascunhos de legendas, para revisão antes de salvar (EDT-130).

- Studio: relatório de exportação mostra duração, quadros e presença de áudio disponíveis no job (EDT-146).
- Studio: apara em conjunto o início de áudio e vídeo vinculados e alinhados, com revisão e histórico (EDT-120).

- Studio: exclusão atômica de grupos completos de clips vinculados, com revisão e undo (EDT-120).
- Studio: permite duplicar camada estática ao lado de vídeo simples verificável, mantendo recusas e histórico.

- Studio: recusa inversão de rostos quando os painéis têm velocidades de reprodução diferentes, preservando as trajetórias e o arquivo.

- Studio: prepara silêncio de um clip de áudio no inspetor, com aplicação e histórico existentes (EDT-136).

- Studio: ajuda de atalhos acessível no editor, sem executar comandos enquanto aberta.
- Duplica camadas somente quando HTML e CSS pertencem ao subconjunto estático verificável.

- Studio: duplicação conservadora de camadas estáticas com histórico.

- Studio: arraste de camadas compensa escala dos ancestrais e recusa geometria transformada não suportada.

- Studio: separar fundo inline também em texto com marcação simples sem atributos, preservando a estrutura textual.

- Studio: deslocamento em lote de legendas simples e karaokê com tempos por palavra, limites do host e histórico; motion permanece recusado.

- Studio: navega entre textos de legendas visíveis com Alt e as setas, preservando rascunhos.

- Studio: preserva as marcas de entrada e saída de cada fonte da biblioteca durante a sessão, mesmo ao alternar fontes e filtros.

- Studio: alinha o início de um clip ao playhead, movendo seus vínculos em conjunto.

- Studio: descarta rascunhos de texto e tempo por legenda sem alterar o histórico (EDT-130).

- Studio: prepara fades rápidos de entrada e saída no clip de áudio selecionado.

- Studio: lê as credenciais do provedor de transcrição no `.env` do diretório de execução quando não estão no ambiente.

- Studio: permite reabrir o último relatório de exportação da sessão, inclusive diagnósticos de falha (EDT-148).

- Studio: controle de maiúsculas e minúsculas por camada, com histórico e reabertura.

- Studio: ao selecionar um keyframe, mostra o quadro correspondente para revisar o foco rastreado (EDT-133).

- Studio: permite repetir a pré-escuta dos efeitos sonoros sem alterar o projeto.

- Studio: desloca seleção e clips vinculados um quadro com histórico e validação de revisão.

- Studio: persiste a fixação de posição das camadas, com desfazer, refazer e reabertura.

- Studio: ajusta espaçamento entre letras e altura da linha por camada, com histórico e reabertura.

- Studio: atualiza os tempos de legenda confirmados antes de permitir navegação ou exportação com dados antigos.

- Studio: orienta como configurar o executável local do Whisper quando ele está ausente.

- Experimento Vulkan seleciona quadros independentes do plano de duas fontes antes da composição, sem alterar o render.

- Studio: destaca todas as legendas simultâneas no inspetor; a importação SRT sobreposta continua bloqueada por risco de caixas encobrirem texto.

- Studio: reposiciona o marcador selecionado no playhead com desfazer e refazer.

- Studio: avisa quando um SRT exportado tem intervalos que o próprio Studio ainda não consegue reimportar.

- Studio: cancelamento interrompe o processo local ou a requisição HTTP e descarta resultados tardios (EDT-130).

- Studio: itálico, sublinhado e tachado por camada com histórico.

- Studio: prepara o áudio das mídias com o FFmpeg do projeto antes da transcrição local com Whisper.

- Studio: busca de legendas encontra palavras com ou sem acentos, inclusive nos rascunhos.

- Studio: opção explícita para substituir fades existentes em faixas visuais.

- Studio: fades em lote para o áudio comprovado dos vídeos de uma faixa visual.

- Studio: setas, Page Up/Down e Home/End navegam também com foco no conteúdo do preview, sem interferir nos seus controles.

- Studio: busca de mídia ignora acentos e ordem das palavras e conserva marcas da fonte selecionada durante a filtragem.

- Studio: Page Up e Page Down navegam aproximadamente um segundo na timeline, respeitando a taxa de quadros.

- Studio: filtro de disponibilidade na biblioteca facilita encontrar mídias ausentes.

- Studio: alinhamento de texto de camadas com prévia e histórico, preservando CSS desconhecido.

- Studio: controle de visibilidade de camadas com desfazer e refazer.

- Studio: preserva como rascunho as alterações de campos feitas durante a aplicação de uma camada.

- Studio: limita a memória e o tempo de retenção de transcrições pendentes, orientando nova transcrição quando expirarem.

- EDT-140: sonda isolada mede seleção de quadro NVDEC e checksum após transferência explícita ao host, sem integrar o render.

- Mixer: posiciona atrasos na amostra mais próxima da taxa de saída e invalida o cache antigo do preview.

- Studio: a divisão de clips com keyframes informa que a interpolação ainda não é preservada, sem sugerir apagar a automação.

- EDT-140: planejador experimental liga inspeção de duas camadas a tempos de fonte e grafo de blend, sem integrar o render.

- Studio: pré-escutas de efeitos são exclusivas e param ao filtrar o catálogo.

- Inspeção experimental opt-in de ordem, opacidade e quadros de até dois vídeos no navegador (EDT-140); não habilita composição GPU.

- Studio: exibe orientações seguras em falhas de transcrição e informa que o progresso detalhado não está disponível (EDT-130).

- Studio: sombra personalizada simples para legendas, com revisão e histórico.

- Studio: o corte individual recusa revisão desatualizada e preserva alterações externas detectadas.

- Studio: a duração inicial de uma transição respeita clips curtos.

- Studio: retoma a atualização das camadas ao descartar rascunho após recarga do preview.

- Studio: cor e espessura do contorno de legendas geradas, com histórico e preview.
- Studio: fixação de posição por camada no canvas durante a sessão, sem impedir edição no inspetor.

- Studio: alinhamento interno do texto de legendas independente da posição da caixa.
- Studio: detecta revisão antiga no formulário de composição e preserva o rascunho em conflito.

- Studio: presets de tamanho do quadro no inspetor, com aviso sobre reenquadramento.
- Studio: alinhamento horizontal da caixa de legendas geradas, com histórico e proteção de CSS (EDT-130).

- Studio preserva o erro de encerramento CEF e informa o diretório temporário após cancelamento.

- Studio: cor e opacidade do fundo de legendas geradas (EDT-130).
- CEF: preserva temporários quando o encerramento do job não é confirmado e limita esperas de cancelamento.

- Studio: importação SRT recusa intervalos inválidos, sobrepostos ou fora da duração da composição com diagnóstico.
- Corrige a fonte de legendas assinadas em subcomposições no preview e no render.

- Studio: solo de faixas no mixer, compartilhado por prévia e exportação.
- Studio: seleção local de fonte do catálogo para legendas geradas (EDT-130).

- Studio: edição revisionada da cor do destaque de karaokê.
- Studio: edição de legendas preserva quebras de linha importadas de SRT (EDT-130).

- Studio: navegação entre marcadores por botões e atalhos de teclado.

- Studio: ajuste revisionado da cor base das legendas, com undo/redo.
- Studio: preserva espaços e quebras do texto importado de SRT durante edição e exportação (EDT-130).

- Studio: Ctrl+C captura snapshot independente para clips simples, com colagem reversível e fallback explícito por referência para dependências não suportadas.
- Studio: snapshot de áudio e vídeo local preserva keyframes visuais e automação de volume, mantendo a referência ao arquivo de mídia (EDT-120).
- Studio: snapshot de imagem local simples preserva estilo e keyframes após alteração ou exclusão do clip original; o arquivo de imagem continua compartilhado (EDT-120).
- Studio: copiar um clip vinculado compatível captura o grupo inteiro e cola com novo vínculo, sincronismo e undo em grupo; faixas bloqueadas recusam a operação integralmente (EDT-120).
- Studio: snapshots de clips simples preservam presets de movimento e janelas de animação, volume e fade após aparo (EDT-120).
- Studio: snapshot de grupo vinculado preserva referências e transições entre membros, inclusive janela ancorada após aparo; parceiro externo é recusado (EDT-120).
- Studio: snapshot de bloco compatível captura HTML e CSS isolado no momento da cópia e cria arquivo independente com histórico transacional (EDT-120).
- Studio: snapshot de áudio ou vídeo preserva os ganhos do equalizador ao copiar e colar (EDT-120).
- Studio: separa fundo com vidro e translação horizontal estática inteira em cartões multiclasse compatíveis; identifica fundos gerados como “Fundo” (EDT-116).
- Studio: ajuste do tamanho base da fonte da faixa de legendas com histórico e validação (EDT-130).

- Studio: ajuste da distância da faixa de legendas à borda inferior, com histórico e validação de CSS.

- Studio: prévias dos modelos de legenda reproduzem os efeitos dos presets aplicados (EDT-130).
- Studio: o inspetor permite editar a âncora temporal de presets de movimento.

- Studio: busca de legendas navega entre resultados pelo teclado ou botões, preservando rascunhos e histórico.

- Studio: seleção de clips por Espaço e estado de seleção acessível na timeline.
- Studio: aplicação atômica de fades aos clips de áudio de uma faixa pelo mixer.

- Studio: zoom independente do preview com rolagem e guias e seleção proporcionais.
- Studio: volume ajustável na pré-escuta e inserção de efeitos, preservando o WAV e o histórico.

- Studio: guias opcionais de ação e texto proporcionais ao quadro, com ativação por teclado.

- Studio: relatório de exportação informa o tamanho medido do arquivo concluído.
- Studio: botão copia o caminho do arquivo concluído e informa sucesso ou falha de forma acessível.
- Studio: intervalo In/Out persiste na composição com revisão e desfazer/refazer; gestos rápidos preservam ambos os pontos.

- Studio: metadados da prévia da fonte selecionada e feedback acessível quando indisponíveis (EDT-126).
- Studio: botão acessível para limpar os filtros de nome, pasta e tipo da biblioteca.

- Studio: Home e End navegam ao primeiro e ao último quadro do player.

- Studio: ajuste de ganho em dB por faixa no mixer, com histórico e persistência.

- Studio: filtro de pastas e subpastas na biblioteca, combinado com nome e tipo.

- Studio: nomear camadas da composição principal com histórico e persistência.

- Studio: ação para fechar lacuna vazia antes do clip selecionado, com deslocamento sincronizado e recusas de casos inseguros.
- Instalação CEF incompleta informa ausência do supervisor no setup e doctor e não é anunciada como disponível; o build inclui o supervisor.

- Corrigida a limpeza após cancelamento CEF no Windows: o supervisor aguarda o encerramento dos subprocessos próprios.

- Studio: preserva edições rápidas de legendas em ordem sem aceitar alterações externas não vistas.

- Studio: edição de texto de legendas recusa revisões desatualizadas e subcomposições compartilhadas (EDT-130/131).
- Studio: opção de manter a proporção ao redimensionar camadas pelos cantos.
- Studio: valida imagens em fluxo, com concorrência limitada e cancelamento, sem desativar a GPU.

- Corrigida a validação de imagens na importação e biblioteca (EDT-127).

- Studio: composição inválida durante edição de vínculos retorna diagnóstico de contrato em vez de erro interno.
- Correção parcial EDT-120: recusa cortes dentro de fades de áudio para evitar alterar a curva original.
- Sondagem de GPU informa a etapa e dimensões rejeitadas sem expor saída bruta do FFmpeg.

- Studio: permite inverter painéis após corrigir pontos parciais de foco ou suas curvas (EDT-133).
- Studio: controle persistente de normalização do áudio para prévia e exportação.

- Ducking deixa de abaixar a música quando a voz está silenciada pelo ganho ou pelo mixer.

- Studio: exportação explícita da seleção I/O, com CEF/Vulkan obrigatório ao escolher GPU (EDT-146).

- Corrigida a disputa de publicação do cache de áudio do preview no Windows.

- Studio: gera legendas por segmentos temporizados quando não há tempos por palavra, com aviso para karaokê.

- Transcrição local: não trata frases inteiras como palavras com tempo individual (EDT-130).
- Studio: corte e arrasto sincronizados de grupos de mídia vinculada, com revisão, histórico e validação dos vizinhos (EDT-120).

- Studio: a amostra de karaokê mostra o destaque por palavra na escolha de legendas (EDT-130).
- Studio: protege membros vinculados contra alteração indireta de tempo, velocidade, exclusão e cópias acidentais (EDT-120).
- Studio: vínculos persistentes entre clips de raiz, com histórico e proteção contra cortes e movimentos não sincronizados (EDT-120).

- Produtor: base parcial de vínculos persistentes entre clips da raiz, sem interface ou edição conjunta (EDT-120).

- Studio: impede que uma leitura atrasada do histórico desative desfazer ou refazer após uma edição.

- Studio: separação de áudio de vídeo com revisão e histórico.
- Render: cancelamento interrompe captura CDP pendente e encerra os navegadores da sessão.

- Produtor: função pura para separar o áudio de vídeo da raiz, preservando a mídia e o mix no subconjunto suportado (EDT-137).

- Studio: marcação de entrada e saída na prévia da biblioteca e inserção do trecho (EDT-126).
- Corrigido o áudio dos intervalos: normalização e ajuste de pico usam a composição inteira antes do corte por amostras. AAC/Opus exigem recodificação e nova medição de pico.

- Produtor: exportação de intervalo de quadros com áudio na captura integral e na rota CEF/Vulkan.

- Studio: marcação temporária de entrada e saída em quadros, com atalhos I/O e indicação na régua (EDT-123).

- Studio: destino de exportação com caractere NUL retorna erro de validação claro, sem iniciar job.
- Studio: borda e sombra acompanham a camada de fundo separada de cards (EDT-116).
- Studio: separa fundos de cards com filhos e CSS de classe no subconjunto seguro, preservando irmãos e histórico (EDT-116).

- Studio: filtro de categoria combinado com busca na biblioteca de efeitos sonoros; a busca aceita palavras em qualquer ordem e ignora espaços excedentes.
- Studio: inverter painéis de rostos rastreados com histórico e áudio único (EDT-132).
- Studio: a inversão de rostos recusa keyframes com propriedades além da câmera.

- Studio: preserva arquivo e histórico quando há colisão no temporário de salvamento (EDT-125).
- Studio: identifica os fades de entrada e saída como efeitos de áudio e explica como desativá-los (EDT-136).

- Studio: ao encerrar, aguarda requisições e leituras de mídia iniciadas, mesmo após a desconexão do navegador.
- Studio: edição de tempos de legendas com motion declarativo preserva âncoras absolutas e valida o intervalo.
- Studio: edição de início e fim das legendas com revisão e preservação dos tempos de karaokê (EDT-130).

- Studio: relink de clips de mídia pela biblioteca, com revisão e histórico; vídeo e áudio exigem duração suficiente para offset e velocidade.


- Studio: API de relink de mídia da composição raiz com revisão, validação e histórico.

- Studio: evita navegar duas vezes ao confirmar ou cancelar o timecode.

- Studio: seleção visual de marcador e botão para removê-lo, com histórico existente.
- Studio: timecode editável com validação, navegação por quadro e proteção dos atalhos durante a edição.

- Studio: troca de modelo de legendas existentes com revisões e histórico.

- Studio: biblioteca descobre mídias locais em assets e oferece busca por nome e tipo (EDT-126).
- Studio: API para aplicar preset ao host de legendas exclusivo, com revisão, validação e histórico.

- Studio: separa fundo inline simples da camada selecionada com revisão e desfazer (EDT-116, parcial).

- EDT-116: função de produtor para separar fundo sólido inline de texto simples, com validação conservadora e teste visual de transformação e undo.
- O produtor troca presets de legendas geradas preservando texto, tempos e animações; CSS manual incompatível é recusado com diagnóstico.

- Studio: galeria acessível de cinco modelos e geração direta de legendas, preservando transcrição para revisão (EDT-130).

- Legendas: cinco modelos visuais originais em CSS editável, com margens adaptadas e seleção pela CLI.
- Studio: valida mídia durante transcrição, divide legendas e protege caminhos de saída.

- Studio: aplica palavras transcritas como legendas editáveis, com confirmação explícita, tempos do clip e desfazer (EDT-130).
- Studio: mixer funcional de ganho e mute por faixa, com revisão, histórico e preview (EDT-137).

- Transcrição: converte palavras da fonte em trechos editáveis da timeline, com recorte e validação (EDT-130, parcial).
- Mixer de áudio por faixa na composição: ganho e mute compartilhados por preview e exportação (EDT-137).

- Studio: nomes autorais de clips de topo na timeline e no inspetor, com histórico e revisão (EDT-117).
- Studio: prévia da biblioteca aceita intervalos por sufixo e inserção detecta edição externa durante a medição (EDT-126).

- Studio: movimento em lote preserva tempos e referências também nos descendentes, ou recusa a edição atomicamente (EDT-120).
- Studio: movimentos em lote preservam referências relativas e os tempos de clips fora da seleção, inclusive em cadeias (EDT-120).
- Studio: expande componentes existentes de clips na timeline e os seleciona no editor de camadas (EDT-116, parcial).

- Studio: transcrição explícita de uma fonte de mídia selecionada, com escolha obrigatória de provedor, indicação de envio remoto, progresso e texto legível, sem aplicar legendas automaticamente (EDT-130, parcial).


- Studio: biblioteca de fontes locais referenciadas, com prévia, diagnóstico de ausência e inserção reversível no playhead (EDT-126).


- Studio: descarta respostas antigas da composição que poderiam sobrescrever o resultado de desfazer ou refazer.

- Regressão visual de marcadores: compara preview e quadros renderizados com transparência e movimento (EDT-123).
- Análise facial: detecta mudanças de mesmo tamanho nas regiões amostradas da fonte, mesmo com timestamps iguais (EDT-133).
- Studio: preserva o foco no marcador ao redesenhar a régua, para que Delete continue funcionando (EDT-123).

- Studio: marcadores persistentes na composição, com navegação, remoção, undo/redo e proteção contra conflito (EDT-123).

- Studio: invalida seleção de camada legada quando a origem muda externamente, evitando reutilizar uma posição antiga (EDT-115, parcial).
- Studio: avisa quando o fade ultrapassa a duração do clip (EDT-136, parcial).

- Studio: arrasto horizontal de clips selecionados em lote, com undo atômico (EDT-120).
- Studio: seleção múltipla de clips com Ctrl+clique, limpeza com Escape e exclusão em lote reversível em um passo (EDT-120, parcial).

- Studio: importação de legendas SRT editáveis com tempos explícitos (EDT-130).
- EDT-133: análise facial persiste resultados por identidade da fonte, intervalo e modelo, sem copiar nem reler a mídia integralmente; valida o cache, expira entradas após 30 dias e mantém a exigência de GPU.

- EDT-110: sondagem prévia CEF/Vulkan no produtor e Studio, com opção de exigir a rota e diagnóstico preliminar sem prometer VRAM.
- Studio: ganho em dB e orientação sobre papéis, ducking e normalização padrão (EDT-136, parcial).
- Studio: insere retângulo independente no playhead, com posição, tamanho, cor e opacidade editáveis e persistentes (EDT-117).

- O render com VRAM avisa quando a captura HTML passa pelo Chrome e pela memória do host (EDT-110).
- Studio: busca em legendas e download SRT dos cues salvos, com tempos na composição (EDT-130, parcial).
- `frames` reutiliza a decodificação de cada instante para o PNG e as estatísticas de luminância (EDT-112).
- Studio: navegação por quadro, timecode, guias e acesso aos painéis em telas estreitas (EDT-128).
- Studio: biblioteca inicial de efeitos sonoros originais, com busca, pré-escuta e inserção no playhead.

- Studio: opção de tentar exportação em VRAM e indicação da rota de vídeo efetivamente usada (EDT-110).
- O inspetor do Studio permite editar os fades de entrada e saída dos clips (EDT-136, parcial).

- `setup` e `browser install` baixam o Chrome com a dependência fixada no lockfile e só ativam
  o shell após conferir seu SHA-256.

### Render e mídia

- Studio: relink e importação de áudio recusam arquivos sem faixa de áudio, mesmo quando o contêiner tem duração válida.

- `reframe` rastreia dois rostos de uma câmera fixa na GPU e gera uma composição vertical com
  dois painéis, foco editável por keyframes e áudio único. O compositor Vulkan exporta o layout (EDT-107).
- A extração JPEG mantém a sequência do filtro de FPS em cortes com início fracionário (EDT-107).

- `render --layered` usa o FFmpeg para cortes, câmera subpixel e vidro sobre o vídeo de fundo, com as
  sobreposições do Chrome capturadas em uma camada transparente (EDT-102).
- Com AV1 NVENC ativo, `render --layered` usa NVDEC nas fontes de vídeo que passam pela sonda de CUDA
  (primeira etapa do EDT-103).
- `render --vram` mantém os frames do vídeo em superfícies Vulkan da decodificação até o AV1.
  Câmera, cor, vidro, camadas HTML e barra são compostos na GPU. Requer um driver NVIDIA com Vulkan Video
  e o FFmpeg LGPL atualizado (segunda etapa do EDT-103).
- `--layered` e `--vram` mantêm o tempo das camadas quando o Chrome alterna PNGs transparentes e opacos.
  A falha do FFmpeg durante a composição informa a etapa, o status do processo e a contagem de quadros confirmada (EDT-103).
- `--vram` com CEF configurado no Windows x64 entrega as texturas HTML e o gradiente via D3D11 para o
  grafo Vulkan, desenha a barra por shader e codifica AV1 a partir da superfície composta (EDT-103).
- A `<img>` que substitui `<video>` no render agora herda os valores computados das propriedades visuais do vídeo
  (`filter`, `opacity`, `mix-blend-mode`, `clip-path`, `mask-*`, `border-radius`, `border`, `padding`,
  `box-shadow`, `outline`, `background-*`, `overflow`, `image-rendering`, `z-index` e `transform`),
  preservando regras por classe, inline e por tipo (`video { … }`) — inclusive com `data-camera` ativo.

### Studio

- Corrige Ctrl+Z e Refazer depois de editar camadas ou focar o seletor e o preview.

- Clicar na régua ou em um clip posiciona o playhead no quadro mais próximo. Clicar na imagem do preview
  alterna play e pausa.
- O inspetor edita trechos de texto com marcação, incluindo os destaques e as linhas do gancho, preservando
  o HTML e as animações ao salvar.
- O modo Camadas seleciona objetos no preview, deixa arrastar e redimensionar, e edita texto, tipografia,
  cores, opacidade, bordas e CSS por elemento. Cada edição salva no arquivo de origem e entra no histórico.
- O texto das legendas do `captions` se corrige no Studio, letra por letra: selecionar o clip das legendas mostra no
  inspetor uma linha por legenda (início–fim e texto), com a legenda sob o playhead marcada e o tempo levando o
  playhead até ela; funciona no toque e em tela pequena. A edição troca só aquela legenda no arquivo, entra no
  desfazer/refazer e é validada antes de gravar. Mesmo número de palavras mantém os tempos; com outro número, as
  palavras iguais no começo e no fim continuam no tempo delas e só o trecho trocado é repartido pelo tamanho das
  palavras (na inserção ou remoção pura, junto com a palavra vizinha).
- Legenda gerada por versão anterior não tem as opções de layout gravadas e precisa ser gerada de novo com
  `captions` para ser editada (`E_CAPTIONS_LEGACY`).
- Desfazer e refazer valem por arquivo: o `E_HISTORY_STALE` confere o arquivo que aquele passo mudou.

### Legendas

- Legenda por Groq ou OpenAI-compatível sai em karaokê: o pedido agora solicita tempo por palavra, que antes nunca
  vinha, e `captions` diz se a legenda saiu em karaokê (com quantas palavras) ou por frase.
- Karaokê sai em legendas curtas, de até 4 palavras (`--max-words N` ou `maxWords`), com quebra também em
  pontuação e em pausa acima de 0,35 s; antes cada frase do provedor virava uma caixa só, com a fonte encolhida.
  Nenhuma legenda fica menos de 0,4 s na tela, nem menos que o tempo de a mola do `--motion` assentar (`saltar`:
  0,59 s): a curta é juntada à vizinha do mesmo segmento, mesmo passando de N palavras.
- Destaque só na palavra que está sendo falada: as outras ficam brancas, em vez de cinza antes da fala e na cor de
  destaque depois dela.
- No instante exato da troca de palavra acende só a que começa; antes, em parte das trocas, a que terminava seguia
  acesa junto, e um frame que caísse nesse instante saía com duas palavras destacadas. Cada palavra passa a gravar
  início e fim (`animation-delay:<início>s,<fim>s`). Legenda no formato antigo guarda o CSS antigo: gere de novo com
  `captions` para receber a correção; o Studio não a edita (`E_CAPTIONS_LEGACY`).
- A dica do `W_NESTED_START_IGNORED` manda usar `at=`; mandava usar `delay=`, que nenhum preset aceita.

### Sub-composições

- Sub-composição embutida sai como entrou: `<br>` não dobra mais (o espaço entre linhas da legenda por frase saía
  em dobro), `<img>` não ganha tag de fechamento, comentários mantêm o texto, SVG fica no namespace SVG e o CSS e o
  JavaScript de `<style>`/`<script>` não são escapados.

## 1.0.0 — 2026-11-24

Primeira versão de produção: HTML vira MP4 de forma determinística, com editor, catálogo, legendas, mix de
áudio e geração por agente.

**Plataformas e determinismo.** `win64` e `linux64`, cada uma com browser e FFmpeg LGPL pinados por SHA-256;
outra plataforma falha alto. O gate Linux roda em Docker (`scripts/linux/gate.ts`). A promessa de determinismo é
estreita de propósito: hash de frame igual só em `software`, no mesmo SO e na mesma arquitetura, com o browser
pinado; no modo padrão (`auto`, GPU quando existe) o resultado é visualmente equivalente, não idêntico bit a bit.

### Empacotamento

- Um tarball só, `@frankframes/cli`, compilado e instalável com `npm i -g`, em vez de sete pacotes que o Node não
  executaria de dentro de `node_modules`; `frankframes --version` informa a versão.
- Browser, FFmpeg e fontes ficam fora do pacote e vêm por `setup`, conferidos por SHA-256 e guardados em
  `FRANKFRAMES_HOME`; rodar `setup` de novo não baixa nada que já está lá.
- Avisos de terceiros gerados da árvore de produção, com o gate reprovando licença fora da lista permitida.

### Preview

- Preview em tempo real com live reload, barra de controle e áudio fiel ao que o render entrega.
- O relógio para no último frame, com loop opcional, e recarregar a página mantém o instante e o estado de play.
- Vídeo no preview com cache de frames extraídos e retomada exata.

### Determinismo

- Captura com três frames estáveis, uma leitura por frame e relógio virtual; seek independente da ordem.
- GPU `auto` (hardware quando existe, SwiftShader quando não) e `--gpu software` para hash reproduzível.
- Goldens por plataforma e comparação por PSNR no gate; vídeo é sempre extraído pelo FFmpeg, nunca decodificado
  pelo Chrome.
- Render mais rápido: codifica enquanto captura, sem PNG em disco; método e números em `docs/perf.md`.

### Catálogo

- 48 blocos prontos (28 paisagem, 20 vertical), todos com miniatura, hash e golden.
- Transições entre cenas e galeria navegável com prévia ao vivo.
- 25 famílias de fonte OFL embarcadas; fonte declarada que não carrega bloqueia o render em vez de trocar de
  fonte em silêncio.

### Legendas

- Legendas por transcrição (Groq, OpenAI-compatível ou local por comando explícito), com quebra equilibrada de
  linhas e karaokê palavra a palavra.
- Em vídeo vertical a caixa usa até 84% da largura e a fonte acompanha a largura, em vez de espremer o texto
  numa coluna estreita.

### Mix

- Áudio de entrega a -14 LUFS, com ducking sob voz e automação de volume por keyframes.
- O limite de true peak (-1 dBTP) vale para o arquivo codificado: o mix mede o AAC/Opus final, corrige uma vez e
  avisa o ganho aplicado; se ainda passar, falha com `E_AUDIO_TRUE_PEAK`.
- Silêncio digital não quebra a normalização e `--no-loudness` entrega o mix cru.

### Falhas

- Contrato inválido bloqueia o render; todo erro tem código `E_*` estável e dica acionável, e `docs/reference/`
  lista todos eles, gerados do código.
- Captura nunca espera para sempre, fonte ausente e imagem ausente falham em vez de sumir, e remover temporários
  que falha deixa de ser silencioso.
- Cancelar (`E_CANCELED`) para o FFmpeg e o browser e não deixa temporários nem arquivo parcial.
- O número padrão de workers vem da memória livre, não da total: com a máquina cheia de programas abertos o render
  não abre mais Chromes do que cabem, e avisa quando nem um cabe. Era a causa do timeout de seek visto no aceite.
- Estouro de prazo do seek ou da captura diz o frame, a etapa em que parou e as imagens e fontes pendentes.
- Falha de um worker no render paralelo fecha o Chrome dos outros, inclusive o que ainda estava abrindo; antes o
  processo podia não terminar.

### Onboarding

- `init` cria um projeto válido, `doctor` diz exatamente o que falta e qual comando rodar, e `skill install`
  entrega o guia para agentes.
- `setup` prepara a máquina inteira e é idempotente; `upgrade` consulta a versão publicada.

### Studio

- Player com timeline, inspetor e catálogo; cada edição é validada pelo contrato e gravada no HTML preservando
  formatação e comentários.
- Importar mídia, dividir, aparar, excluir, copiar/colar/duplicar, desfazer/refazer, faixas com ímã, zoom até o
  frame e forma de onda.
- Inserir bloco do catálogo e importar composição `.html` como sub-composição pelo próprio Studio.
- Tamanho e duração da raiz editáveis (projetos verticais, duração derivada dos clips) e rotação de vídeo de
  celular respeitada.
- Exportar MP4 pelo Studio com progresso e cancelar.

### Motion

- Atributos declarativos de motion (`data-enter`, `data-exit` e ênfase), 26 presets com miniatura, tipografia
  cinética por palavra ou letra, keyframes visuais por propriedade, mola e câmera em imagem e vídeo.
- Transições entre clips que se encostam, no contrato e no Studio, com aviso quando um `data-start` aninhado é
  ignorado.
- Todos os blocos do catálogo foram migrados para os atributos de motion.

### Geração

- `frankframes generate "…"` cria o vídeo a partir de um texto pelo Codex CLI com conta ChatGPT, validando o
  contrato antes de renderizar; `frames` extrai quadros para conferir o resultado.
- Exportação em lote com variáveis: um modelo, N vídeos, falha de um job não derruba o lote.

### Fechamento

- Aceite com vídeo real (vertical 1080×1920, 30 s, cortado, com bloco, legendas e loudness de entrega) feito
  inteiro pelo Studio e verificado por script (`scripts/accept-video.ts`): `ACEITE OK`.
- Gate local único (`node scripts/ci.ts`, e `--release` para o tarball) e instalação real do tarball verificada
  em prefixo limpo.

### Pendências conhecidas

<!-- Um item por pendência, na forma "- **EDT-N — título.** impacto." Ao resolver, apague o item inteiro (e a seção, se esvaziar) e mova o ganho para o épico certo acima. -->

- **EDT-5 — `doctor` numa VM Windows limpa não foi validado.** O diagnóstico foi exercitado na máquina de
  desenvolvimento e em Linux/Docker; numa instalação do Windows sem nada pode apontar um requisito que não previmos.
- **EDT-19 — whisper.cpp não vem embarcado.** A legenda local só funciona por comando explícito do usuário, que
  baixa o modelo; o padrão é um provedor remoto, que exige chave e envia o áudio para fora da máquina.
- **EDT-34 — não há CI em servidor próprio.** O gate (`node scripts/ci.ts`) roda local, na máquina de quem
  entrega; nada impede um push sem o gate além do hook de pré-push.
- **EDT-63 — não há catálogo remoto.** Os 48 blocos vêm dentro do pacote e só mudam com uma nova versão; blocos
  novos ou correções não chegam por atualização do catálogo.

- Edição de legendas: funções de produtor para dividir e unir cues gerados, preservando tempos por palavra e recusando efeitos incompatíveis (EDT-131, incremento).

- Studio: divisão e união de legendas com revisões, histórico e controles no painel (EDT-131).
- Studio: Enter nos campos numéricos não aplica indevidamente o texto da legenda.
