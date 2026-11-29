# Aceite sintético de âncora de motion na GPU

Em 29/11/2026, duas composições sintéticas equivalentes usaram `surgir dur=0.6 at=0.5`: uma editada pelo inspetor do Studio e outra escrita diretamente. Ambas exportaram 20 quadros pela rota estrita `cef-vulkan`, sem avisos.

No pixel central da região animada, os quadros 0 e 5 foram RGB (0,0,0) no preview e no MP4; no quadro 8, (208,0,0) no preview e (206,0,0) no MP4; nos quadros 11 e 19, (255,0,0) no preview e (253,0,0) no MP4. Os resultados foram iguais entre as duas composições. A opacidade observada no preview foi 0, aproximadamente 0,817 e 1 nos trechos correspondentes.

A comparação cobre somente cinco instantes e um ponto da região. A rota foi reportada pelo render, mas não houve medição independente das transferências GPU/host. Os arquivos e roteiros temporários ficaram no worktree `9d21`, em `out/anchor-cef-acceptance`.
