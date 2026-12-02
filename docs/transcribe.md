# Transcrição (política de custo)

Os comandos `transcribe` e `captions` aguardam a vaga compartilhada de GPU quando o provedor resolvido é local. Ctrl+C cancela a espera; provedores remotos não ficam na fila local. Essa coordenação não comprova que um executável Whisper externo foi compilado com suporte à GPU.

Transcrição **nunca** é pré-requisito do render. Quem não usa legenda não paga o disco nem o download.

## Regra dura: opt-in explícito

| Ação | Permitido sem confirmação? |
|---|---|
| Baixar o modelo local (~550 MB q5, ~1,5 GB f16) | **Não.** Só por comando explícito do usuário (`frankframes models install whisper-large-v3-turbo`) ou botão "Baixar modelo" na UI |
| Instalar `whisper.cpp` | **Não.** O comando de modelos não instala o executável; configure um binário próprio em `FRANKFRAMES_WHISPER_BIN`. |
| Requerer transcrição para renderizar | **Nunca.** `render` não importa `transcribe` |
| Verificar se o modelo existe | Sim (custa um `stat`, não uma rede) |
| Usar provedor remoto | Só com chave configurada pelo usuário |

Sem modelo e sem provedor, o comando de transcrição falha com instrução — nunca baixa em silêncio.

## Ordem de detecção

1. Configuração explícita (`transcribe.provider`).
2. `GROQ_API_KEY` → Groq (`whisper-large-v3-turbo`).
3. `OPENAI_API_KEY` / base URL compatível.
4. Modelo local presente → `whisper.cpp` como processo.
5. Nada disso → erro `E_TRANSCRIBE_UNAVAILABLE` com as três opções e o tamanho de cada uma.

No CLI, uma escolha explícita consulta a configuração de ambiente e `.env` usada pelo Studio; para `openai-compatible`, são usadas `OPENAI_BASE_URL` e `OPENAI_API_KEY`. Nome explícito inválido é recusado, inclusive na API, sem escolher outro serviço.

## Interface

```ts
interface Transcriber {
  transcribe(file: string, options: { language?: string }): Promise<{
    text: string;
    segments: Array<{ start: number; end: number; text: string }>;
    words?: Array<{ start: number; end: number; word: string }>;
  }>;
}
```

`segments` é obrigatório; `words` degrada (legenda por frase quando o provedor não retorna palavra).
O provedor remoto pede `timestamp_granularities[]=word,segment` (um campo do formulário para cada valor), e a
linha de saída do `captions` informa se a legenda saiu em karaokê, com o total de palavras, ou por frase.

## Legendas curtas e destaque (karaokê)

Segmento **com** palavras com tempo é dividido em legendas curtas, um clip por legenda (`cap-0`, `cap-1`… em
sequência na composição inteira). Uma legenda nova abre antes de uma palavra quando:

- a legenda atual já tem `maxWords` palavras (padrão 4; `frankframes captions --max-words N`, inteiro ≥ 1,
  outro valor falha com `E_CAPTIONS`);
- a palavra anterior termina em `.` `,` `?` `!` `;` ou `:`;
- a pausa entre o fim da palavra anterior e o início desta passa de 0,35 s.

Os tempos são encadeados, em milissegundos: a primeira legenda do segmento começa em `segment.start`, cada uma
das outras no início da sua primeira palavra, cada uma dura até o início da seguinte (a pausa entre elas fica na
legenda anterior) e a última vai até `segment.end`. Palavra que começa no mesmo milissegundo da legenda atual
fica nela, mesmo que ela passe de `maxWords`; palavra que começa fora do intervalo do segmento não ganha legenda
própria (a duração mínima, abaixo, a junta). As regras são aplicadas na ordem das palavras, sem equilibrar: pode
sobrar uma legenda de uma palavra só.

**Duração mínima.** Depois das quebras, cada legenda mais curta que a mínima é juntada à seguinte do mesmo
segmento (a última, à anterior), até nenhuma ficar abaixo. A mínima é 0,4 s; com `--motion`, é o maior valor entre
0,4 s e o que a mola do preset precisa para assentar (`saltar`, ou qualquer preset com `curve=mola`: 0,59 s; na
biblioteca, mola na entrada e na saída soma as duas). **A duração vence o `maxWords`**: uma legenda juntada pode
passar de N palavras, e pode atravessar uma quebra por pontuação ou pausa. Um segmento inteiro mais curto que a
mínima fica como uma legenda só, sem erro da divisão (com mola, o contrato recusa como antes). Legendas de
segmentos diferentes nunca são juntadas.

O ajuste de fonte e de linhas vale para o texto de cada legenda.

Destaque: só a palavra que está sendo falada fica na cor de destaque (`highlight`, padrão `#ffd400`); antes e
depois dela é branca. Cada palavra acende no seu início e apaga no início da palavra seguinte da mesma legenda; a
última apaga com a legenda.

Segmento **sem** palavras continua como veio do provedor: uma legenda por frase, sem destaque, e `maxWords` não
se aplica.

No Studio, ao escolher Groq ou OpenAI-compatible e iniciar a transcrição, as variáveis do processo têm precedência; se faltarem, o Studio lê as variáveis do provedor no `.env` do diretório em que foi iniciado. A leitura não altera o ambiente global e a mídia só é enviada após a ação de transcrever ou gerar legendas.

Se o provedor marcar o fim da última palavra até um segundo depois do áudio enviado, o Studio limita essa palavra ao fim do trecho e exibe um aviso. A legenda pode ser gerada com esse limite, mas a palavra fica bloqueada para corte por transcrição: amplie a janela e transcreva novamente para revisar seu tempo. Outros tempos inválidos são recusados com `E_TRANSCRIBE_TIMING`.

O aceite opt-in `packages/cli/test/studio-captions-groq-gpu.test.ts` usa áudio autorizado, Groq e GPU NVIDIA. Ele aciona o botão de geração com o modelo karaokê, confere palavras e tempos recebidos, caixas dentro do quadro, destaque único, undo/redo e exportação CEF/Vulkan. Com A001 H697 em 320×180 e 360×640, oito palavras foram verificadas e três amostras da prévia diferiram em média 5,40–6,23 e 4,59–5,31 níveis RGB da exportação; Chrome reportou D3D11VideoDecoder. Cada execução leu 124.416 bytes de amostras para comparação. O áudio é enviado ao provedor remoto; não há avaliação humana da precisão, da legibilidade ou do sincronismo percebido, nem prova de ausência de cópias internas do driver.

## Estado do modo local

Na saída JSON local, entradas com mais de uma palavra são segmentos, não palavras com tempo individual. Se houver alguma entrada assim, `words` é omitido. O Studio e `captions` podem gerar legendas por frase; sem tempos individuais, o modelo karaokê não destaca cada palavra.

O binário do `whisper.cpp` **não é embarcado**: o projeto não publica binário pré-compilado no release
(`whisper-bin-x64.zip` responde 404) e compilar exige MSVC/CMake na máquina do usuário. Duas saídas,
quando isso virar prioridade:

1. compilar `whisper.cpp` no nosso pipeline de release e publicar com SHA-256 (mesmo modelo do FFmpeg);
2. trocar o runtime local por `sherpa-onnx`, que publica binários prontos (Apache-2.0) e aceita os mesmos
   modelos em ONNX.

Até lá, o modo local funciona com `FRANKFRAMES_WHISPER_BIN` apontando para um binário do usuário, e o
modo remoto (Groq / OpenAI-compatible) está completo.

## Licenças

| Peça | Licença | Observação |
|---|---|---|
| `whisper.cpp` | MIT | roda como processo, como o FFmpeg |
| Modelo Whisper `large-v3-turbo` | MIT (OpenAI) | verificar hash na instalação |
| Groq / OpenAI-compatible | serviço de terceiro | nada nosso é distribuído; a chave é do usuário |
| NVIDIA Parakeet | CC-BY-4.0 | fora por ora: exige atribuição e é en-US |

## Espaço em disco

O instalador **não** contém modelo nem binário de transcrição. `uninstall` do modelo é um comando
(`frankframes models remove whisper-large-v3-turbo`) e devolve o espaço.

## Faster Whisper no Studio

Selecione **Faster Whisper (local, CUDA)**. Configure no ambiente ou no `.env` do diretório de inicialização `FRANKFRAMES_FASTER_WHISPER_PYTHON` (executável Python com faster-whisper instalado), `FRANKFRAMES_FASTER_WHISPER_MODEL` (caminho absoluto para snapshot CTranslate2 já instalado) e `FRANKFRAMES_FASTER_WHISPER_CUDA_PATHS` (diretórios absolutos das bibliotecas CUDA, separados por `;` no Windows ou `:` no Linux). Não há download, upload ou fallback para CPU. Para usar o vendor principal, defina `FRANKFRAMES_HOME` como a raiz que contém `ffmpeg`.

Os comandos `frankframes transcribe audio.mp4 --provider faster-whisper --language pt --json` e `frankframes captions audio.mp4 --provider faster-whisper --language pt -o legenda.html` usam a mesma configuração local. É necessário informar o modelo instalado; o CLI não baixa nem escolhe outro provedor. O worker solicita CUDA/float16, enquanto áudio, carregamento e coordenação ainda podem usar CPU e RAM. O CLI recusa nome de provedor inválido ou ausente.

Para legendas verticais, `--size 1080x1920` pode ser usado antes ou depois da mídia. Escolha a saída com `-o arquivo.html` ou `--out arquivo.html`; resolução inválida e opção de saída sem caminho falham antes da transcrição.

A saída não pode apontar para a mídia de entrada, inclusive por link físico; destinos que sejam links simbólicos são recusados. O CLI confere antes e depois da transcrição e publica a legenda por renomeação de um temporário exclusivo, sem truncar um link físico que apareça após a conferência. Alterações externas concorrentes nos diretórios ou no caminho da própria entrada ainda não são totalmente controladas.

Aceite real opt-in: defina `FF_TEST_PYTHON`, `FF_TEST_MODEL`, `FF_TEST_CUDA_PATHS` e `FF_TEST_AUDIO` (por exemplo, `video-teste.mp4`) com os recursos locais, além de `FRANKFRAMES_HOME` para o vendor principal; execute `node --test --test-name-pattern="aceite real opt-in" packages/cli/test/studio-transcribe.test.ts`. O teste copia a mídia para um projeto temporário e verifica transcrição e aplicação de legendas.

Em 29/11/2026, a detecção automática de Python e CUDA e a seleção do modelo `base` instalado também foram verificadas pela API do Studio sem overrides ou `.env`: um vídeo local de teste copiado gerou e aplicou 24 palavras. A execução usou a RTX 4060, o vendor do projeto e permaneceu offline. O roteiro local ignorado pelo Git é `output/aceite-studio-faster-auto.mjs`; não mede precisão perceptiva ou pico de memória.

### Aceite real EDT-130: CUDA e CEF

O teste `scripts/acceptance/edt130-real.test.ts` é opt-in e mantém cópia da mídia, legendas, capturas e MP4 em diretório temporário privado informado na saída. Esses artefatos podem conter falas e imagens particulares; não os publique. O teste não imprime a transcrição. Instale previamente as dependências Node, Python/faster-whisper, bibliotecas CUDA, modelo CTranslate2, vendor e helper CEF oficial; não há download durante o aceite. No PowerShell, com caminhos locais ajustados:

```powershell
$env:FF_TEST_PYTHON = (Get-Command python).Source
$env:FF_TEST_MODEL = '<diretório absoluto do snapshot local>'
$env:FF_TEST_CUDA_PATHS = '<diretórios CUDA separados por ponto e vírgula>'
$env:FF_TEST_AUDIO = 'C:\Users\rober\Downloads\video-teste.mp4'
$env:FRANKFRAMES_HOME = 'C:\Users\rober\Sync\FrankFrames\frankframes\vendor'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
node --test scripts/acceptance/edt130-real.test.ts
```

O teste usa a API do Studio com Faster Whisper CUDA, aplica karaokê e compara tempos das palavras com a transformação do trecho (offset 1 s, velocidade 1,5, duração 3 s). Exporta com `strictVram` e exige `cef-vulkan` e faixa de áudio; mede PSNR entre três quadros da prévia e do MP4. A prévia esconde os controles e espera o seek de mídia e o paint antes da captura; cada quadro exige PSNR ≥ 35 dB. Esse piso tem margem sobre o mínimo observado de 36,76 dB neste material e não comprova sincronismo perceptivo ou fidelidade de outros conteúdos. O teste verifica duração da faixa de áudio, não alinhamento audível. Os artefatos persistem para inspeção e devem ser removidos pelo operador quando não forem mais necessários.

Repetição local em 2026-12-01 com modelo `base` offline e política GPU atual: 15 palavras verificadas, exportação `cef-vulkan` com áudio e PSNR de 37,15/36,80/36,76 dB nos quadros 6/15/19. A prévia e a comparação desse teste usam software e leem pixels; ele não mede ocupação da GPU, precisão perceptiva ou cópias internas.

Aceite repetido após habilitar GPU no Chrome: 15 palavras, exportação CEF/Vulkan com áudio e PSNR de 37,13/36,80/36,78 dB nos mesmos quadros. O CDP informou NVIDIA e recursos de composição e decodificação habilitados. Isso não identifica o decoder efetivamente usado pelo preview nem comprova ocupação de GPU ou ausência de cópias internas; a captura PNG e a comparação PSNR leem pixels e processam no host. A transcrição continua local, offline, com CUDA configurado; precisão e sincronismo audível não foram avaliados.

O mesmo aceite foi ampliado para 360×640 e 640×360. Em ambos foram verificadas 15 palavras e as caixas de legenda visíveis em três quadros estavam dentro da composição. A comparação horizontal teve PSNR de 39,29/39,81/39,70 dB, com exportação CEF/Vulkan e áudio. O teste verifica apenas esses quadros e a caixa geométrica, não legibilidade em todas as telas, posicionamento seguro para interfaces de redes sociais ou sincronismo audível.

Execução local em 2026-11-29 no HEAD `35f5206`, modelo small em cache, Python 3.12 e vendor principal: 16 palavras no trecho e tempos aprovados; exportação estrita `cef-vulkan` com áudio concluída; duração do áudio aprovada. PSNR dos quadros 2, 12 e 16: 20,93, 20,37 e 20,14 dB. A divergência visual exige investigação; equivalência visual e sincronismo audível não foram comprovados. A execução não envia mídia à rede e não altera a fonte nem `.env`.

Investigação dos artefatos de 2026-11-29: com seek e paint aguardados, a barra de controles sobreposta reduziu o PSNR dos quadros 2, 12 e 16 a 20,94, 20,40 e 20,17 dB. Ocultando-a, os valores foram 37,04, 37,08 e 36,76 dB. O teste original também não aguardava o seek. Essas medições não demonstram equivalência dos demais quadros.

Reteste local no commit-base `f65fb57`, em 2026-11-29: aceite completo aprovado com CUDA, rota `cef-vulkan` estrita e áudio de 3 s; os mesmos três valores passaram no piso de 35 dB. Com a barra mantida visível, o teste falhou no quadro 2 (20,94 dB). Os diretórios temporários privados desta investigação (`ff-edt130-private-j2IzP3`, `ff-edt130-private-pd1qM7` e `ff-psnr-private-*`) permanecem no diretório temporário para inspeção e devem ser removidos pelo operador quando não forem mais necessários. A fonte original foi preservada.
## Revisão de cortes no Studio

Selecione um clipe com áudio, escolha o provedor e clique em **Transcrever**. Se houver tempos por palavra, abra **Revisar cortes**. As sugestões começam desmarcadas. Marque as palavras manualmente ou use **Marcar sugestões** para selecionar interjeições curtas.

Use **Ouvir original** e **Ouvir com os cortes** para comparar o mesmo trecho. O Studio propõe cortes na grade de quadros, preserva palavras vizinhas e pede nova transcrição quando a mídia ou a composição muda. **Cancelar revisão** devolve o player ao tempo e ao estado de reprodução anteriores. A prévia dispensa gravação de mídia ou da timeline.

**Aplicar cortes** pede confirmação e fecha os intervalos selecionados em todas as faixas. Os offsets dos trechos restantes preservam o vínculo entre áudio e vídeo. Cues e destaques por palavra das legendas geradas acompanham a edição. **Desfazer** recupera a composição e as legendas em um único passo. Trechos que atravessam transições ativas ou subcomposições sem retiming comprovado retornam um diagnóstico antes de qualquer gravação.

## Legendas bilíngues no Studio

Configure um modelo de texto com suporte a JSON Object Mode para o provedor selecionado. Use `FRANKFRAMES_GROQ_TRANSLATION_MODEL` com Groq ou `FRANKFRAMES_OPENAI_TRANSLATION_MODEL` com OpenAI-compatible. A configuração pode vir do ambiente ou do `.env` do Studio e usa a mesma chave e URL do provedor de transcrição. [Modos de resposta da Groq](https://console.groq.com/docs/structured-outputs)

Após transcrever, preencha o idioma de destino (por exemplo, `en`, `es` ou `en-US`) e clique em **Aplicar legendas bilíngues**. O Studio envia os textos dos cues ao modelo de tradução, recebe uma resposta por cue e coloca cada frase original junto da versão traduzida, nos mesmos tempos. Essa modalidade exibe as duas linhas por frase. **Aplicar legendas** continua disponível para usar apenas o idioma original e o destaque por palavra. Em caso de resposta incompleta ou de alteração da composição durante a tradução, a legenda não é inserida.

A regressão de posição e visibilidade roda no navegador. Com `FRANKFRAMES_GPU_ACCEPTANCE=1`, ela também compara a amostra do preview ao quadro exportado por CEF/Vulkan, em 16:9 e 9:16.

Na RTX 4060, a repetição offline com o modelo Faster Whisper `base` e uma cópia do vídeo local de teste produziu 25 palavras e oito cues em 3,33 s para um trecho de oito segundos. A aplicação, a leitura de palavras e o Desfazer passaram. A tradução foi testada com respostas simuladas no Studio e no adaptador HTTP.
