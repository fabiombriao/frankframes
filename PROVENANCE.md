# Proveniência

Este repositório contém código **independente**. Não é fork, tradução, porte nem obra derivada de
nenhum framework de vídeo em HTML.

## Licença

Proprietária, todos os direitos reservados. Ver `LICENSE`. O acesso ao código não concede direito de
uso, cópia ou redistribuição. Componentes de terceiros mantêm suas licenças e estão listados em
`THIRD-PARTY-NOTICES.md`.

## Método

1. O comportamento observável foi documentado antes de qualquer linha de código, em `docs/contract.md`
   e `docs/encode.md`.
2. A implementação foi escrita a partir dessa especificação. O código-fonte de terceiros não é
   consultado durante o desenvolvimento e não existe neste repositório.
3. O vocabulário é próprio: `data-clip-id`, `data-track`, `data-offset` único, erro alto por padrão.
4. Nenhum identificador interno, comentário, string de erro, nome de arquivo ou estrutura de diretório
   de terceiros foi reaproveitado.

## Proibido neste repositório

- Código, comentários ou strings copiados de outro framework.
- GSAP em qualquer forma (licença GreenSock não é OSI). Runtime primário: WAAPI/CSS.
- Catálogo, templates, presets, assets, textos de skill ou documentação de terceiros.
- Binário de FFmpeg com `--enable-gpl`, `libx264` ou `libx265`.
- Logos e marcas de terceiros, inclusive em texto comparativo.

## Dependências e licenças

| Dependência | Licença | Uso |
|---|---|---|
| `parse5` | MIT | parser HTML do contrato |
| `puppeteer-core` | Apache-2.0 | controla o Chrome headless shell pinado (`packages/engine`); só protocolo CDP, sem código do Chrome embutido |
| `css-tree` | MIT | parser e gerador de CSS do produtor (transitivas `mdn-data` CC0-1.0 e `source-map-js` BSD-3-Clause) |
| `typescript` | Apache-2.0 | apenas build/checagem |
| `@types/node` | MIT | tipos |
| `libsvtav1` | BSD-3-Clause (encoder) | AV1 |
| `libvpx` | BSD-3-Clause | VP9 |
| `libopenh264` | BSD-2-Clause | H.264 opt-in, binário pré-compilado da Cisco |

As transitivas de produção (`puppeteer-core`, `parse5`, `css-tree`) estão em `THIRD-PARTY-NOTICES.md`, e
`node scripts/third-party.ts --check` reprova o gate de release se alguma faltar lá ou tiver licença fora
de MIT/ISC/Apache-2.0/BSD-2-Clause/BSD-3-Clause/0BSD/BlueOak-1.0.0/CC0-1.0.

Bibliotecas de terceiros não tornam este código derivado. Uso de biblioteca exige atribuição, não
abertura do nosso código.

## Registro

| Data | Evento |
|---|---|
| 2026-11-20 | licença proprietária atribuída a Fábio Morales Brião (CNPJ 34.681.339/0001-12) |
| 2026-11-20 | contrato próprio implementado (`packages/contract`), política de encode com guarda GPL (`packages/encode`), CLI `lint` |
| 2026-11-21 | contrato de motion (`data-enter/exit/emphasis/camera/transition`, §7b): gramática, curvas e presets em português escritos do zero a partir de CSS/WAAPI; sem nomes, sintaxe ou texto de outro framework |
| 2026-11-21 | 26 presets de motion e miniaturas geradas pelo próprio engine (EDT-51) |
| 2026-11-21 | câmera (`data-camera`: aproximar, afastar, panorâmicas, deriva) sobre `object-view-box`, em imagem e vídeo; miniaturas com foto de teste do FFmpeg (EDT-53) |
| 2026-11-21 | transições próprias por data-transition; curva de terceiros removida de docs/transitions.md (EDT-54) |
| 2026-11-24 | plataformas com pin (EDT-13): shell do Chrome 158.0.8127.36 (Chrome for Testing, `@puppeteer/browsers`) e FFmpeg LGPL `n8.1.3-39-g660b5aa7db` do BtbN em tag datada imutável (`autobuild-2026-11-23-12-43`), em `win64` e `linux64`, cada um pinado por SHA-256; plataforma sem pin falha alto. Nenhum código de terceiros; só binários executados como processo externo |
| 2026-11-24 | avisos de terceiros de produção: `puppeteer-core` (Apache-2.0) e as 22 transitivas registradas em `THIRD-PARTY-NOTICES.md`; `scripts/third-party.ts --check` verifica avisos e licenças (EDT-65) |
| 2026-11-26 | novo pin FFmpeg LGPL do BtbN em win64 e linux64 com correções de codificação AV1 Vulkan. Os shaders do compositor foram escritos para o contrato FrankFrames e rodam no libplacebo do binário externo (EDT-103) |
| 2026-11-26 | sonda original em C++ para Windows x64 usa as APIs públicas de CEF, D3D11, Vulkan e FFmpeg. CEF minimal, Vulkan-Headers e FFmpeg LGPL compartilhado são SDKs externos pinados por SHA-256 em `scripts/cef-probe/README.md` (EDT-103) |
| 2026-11-27 | o render `--vram` usa o helper CEF local no Windows x64. O grafo nativo e o shader da barra foram escritos para o FrankFrames com os mesmos SDKs da sonda (EDT-103) |
| 2026-11-27 | o rastreio local usa a API pública do MediaPipe Tasks Vision 1.2.3 e o modelo BlazeFace Full Range, ambos Apache-2.0. O modelo é pinado por revisão e SHA-256 em `packages/producer/src/face-analysis.ts`. A associação por lado, a suavização e a geração da composição foram escritas para o FrankFrames (EDT-107) |

## Efeitos sonoros originais

Os WAVs em `packages/cli/src/studio/sounds/` foram sintetizados especificamente para FrankFrames por formas de onda e ruído determinístico, sem amostras ou material de terceiros. São disponibilizados para uso livre, inclusive comercial, em vídeos produzidos com FrankFrames; nenhuma atribuição é exigida. Esta permissão refere-se aos arquivos de áudio, não ao código proprietário do projeto.
