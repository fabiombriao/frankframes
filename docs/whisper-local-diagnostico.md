# Diagnóstico local do faster-whisper — 2026-11-29

Inspeção sem rede na máquina Windows: Python 3.12, faster-whisper 1.2.1,
CTranslate2 4.8.2 e RTX 4060. Os snapshots locais Systran base, small, medium
e large-v3 contêm configuração, tokenizer e `model.bin`, respectivamente com
145.217.532, 483.546.902, 1.527.906.378 e 3.087.284.237 bytes. A presença
dos arquivos não garante integridade criptográfica nem testa todos os modelos.

O modelo base carregou com `device="cuda"`, `compute_type="float16"` e
`local_files_only=True`. A primeira inferência falhou com ausência de
`cublas64_12.dll`; a DLL estava instalada no pacote Python `nvidia/cublas/bin`,
fora do PATH. Com esse diretório e `nvidia/cudnn/bin` no PATH do processo,
`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `OMP_NUM_THREADS=2` e
`cpu_threads=2`, uma inferência de cerca de oito segundos sobre o vídeo de
teste local terminou com segmentos e tempos por palavra, sem alterar a fonte.
Foi usado `beam_size=1`, idioma português e `word_timestamps=True`. Não foi
avaliada a precisão dos tempos nem o consumo máximo de memória.

O FrankFrames ainda invoca whisper.cpp: os arquivos CTranslate2 não são
compatíveis com esse adaptador. O teste acima não passou pelo produto e não
valida geração de legendas, offsets de clipe, edição do modelo ou render.
Um adaptador precisa fornecer seleção explícita, modelo configurável,
execução offline, erro claro para CUDA indisponível sem fallback silencioso,
cancelamento e limites de recursos, além de testes de regressão por entrada
real do produto. O FFmpeg oficial está em `~/.frankframes/ffmpeg`; configure
`FRANKFRAMES_HOME` para a raiz correspondente quando usar esse vendor.
