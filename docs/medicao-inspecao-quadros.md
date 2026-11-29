# Inspeção de quadros: concorrência e recursos (EDT-112)

Em 29/11/2026, foi comparada a inspeção sequencial com um protótipo de até dois FFmpegs simultâneos, usando a mesma mídia sintética e seis rodadas válidas alternadas após aquecimento. Os resultados de imagem e estatísticas produziram o mesmo hash.

| Mediana | Sequencial | Concorrente |
|---|---:|---:|
| Tempo | 1,237 s | 0,757 s |
| CPU acumulada da árvore | 2,812 s | 3,078 s |
| Pico de memória residente da árvore | 153,4 MiB | 211,9 MiB |
| Pico da soma dos FFmpegs | 56,4 MiB | 108,3 MiB |

A concorrência foi mais rápida nessa amostra, mas aumentou o consumo de CPU e memória; por isso, não foi incorporada. A amostragem da GPU não comprovou uso atribuível à inspeção. A memória foi amostrada aproximadamente a cada 10 ms, podendo subestimar picos curtos, e a soma pode contar páginas compartilhadas mais de uma vez. O tempo exclui a inicialização do Node, enquanto a CPU total a inclui. Resultados brutos temporários: `%TEMP%/frankframes-edt112-measure/results.json`.
