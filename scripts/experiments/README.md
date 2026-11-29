# Experimento: duas fontes Vulkan

Execute no Windows com GPU NVIDIA, FFmpeg com decodificação Vulkan, libplacebo, h264_nvenc e av1_vulkan:

```powershell
$env:FFMPEG_PATH = 'C:\caminho\ffmpeg.exe'
node scripts/experiments/vulkan-two-sources.mjs
```

O teste gera duas fontes animadas de 256×256 em H.264 com NVENC, decodifica ambas em Vulkan, atrasa a segunda em 0,5 s, aplica alfa 0,5 com shader e compõe no libplacebo. A saída é limitada a oito quadros e codificada com AV1 Vulkan. Para comparar, o teste decodifica as duas fontes e o resultado em Vulkan, reduz cada quadro para 64×64 no libplacebo e só então transfere os pixels ao host. A checagem do log do compositor detecta `hwdownload` ou `auto_scale` registrados pelo FFmpeg; não mede cópias internas do driver. O grafo não é usado pela produção.

Para testar a ponte com o shader e o grafo experimentais do produtor, execute o mesmo comando com `--producer-blend`. O teste automatizado mantém os mesmos limites e verifica o início anterior à segunda fonte, a mistura, as entradas Vulkan e o encoder Vulkan. Em 2026-11-29, com FFmpeg 9.0.2 Gyan local e RTX 4060, o grafo original passou (erro médio da mistura 11,08); a variante do produtor falhou no limite de 12 (erro 13,83, contra 60,58 sem mistura). A diferença ainda não foi diagnosticada; não relaxar o limite nem ativar a rota no render. Repetir com o FFmpeg fixado e investigar conversões de cor e alfa antes de avaliar equivalência. O download das amostras ocorre apenas na verificação, depois da redução; os logs não demonstram ausência de cópias internas do driver.

Execução em 2026-11-29: RTX 4060, driver 610.88, FFmpeg n8.1.3-39-g660b5aa7db-20261123, SHA-256 `51f05f24611d447de5b562ed2f0daf72327f7f1413ca0e83086324b9d00f74dd`. O erro médio RGB foi 2,62 antes da entrada, 11,43 na mistura e 66,71 comparando a saída à fonte sem mistura. Alterar alfa para 1 fez o teste falhar. Este executável não corresponde ao hash do manifesto do checkout; repetir com o FFmpeg fixado antes de considerar a rota validada para o produto. A negociação e o log não provam ausência de cópias internas do driver.

Execução com FFmpeg do manifesto em 2026-11-29: SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`, RTX 4060, driver 610.88. Os logs mostram entradas Vulkan no compositor e nas três verificações, e quadros Vulkan no encoder AV1. Erros RGB: 1,10 no início, 3,36 na mistura e 56,30 sem mistura. Com alfa 1,0 o teste falhou (erro 56,66); sem atraso, falhou no primeiro quadro (erro 58,03). As amostras são transferidas explicitamente após a redução; o log não comprova ausência de cópias internas do driver.

Investigação com o FFmpeg fixado (SHA-256 `B70E75DE18CE17C53D228BCE738C661E1B351145C49847401F5D8D3DD2D26087`), RTX 4060, 2026-11-29: a variante do produtor produz RGBA com matriz GBR e a conversão final para NV12 sem matriz explícita foi seguida por falha do encoder ao criar os parâmetros da sessão. A herança de metadados GBR é uma hipótese para essa falha, ainda não isolada. Ao especificar `colorspace=bt709:range=tv` na conversão final, o encoder abriu e os erros médios RGB foram 1,76 no início e 3,40 na mistura (56,70 contra a fonte sem mistura). Isso demonstra o efeito da conversão e dos metadados nesta entrada; não isola a causa da diferença medida com o outro FFmpeg nem estabelece equivalência para outras matrizes, gamas ou fontes HDR. As fontes de teste têm metadados de cor desconhecidos, e a referência usa imagens reduzidas e codificação com perdas.

Para repetir, defina `FFMPEG_PATH` para o executável fixado e execute `node --test scripts/experiments/vulkan-two-sources.test.mjs`. O teste roda o grafo do produtor e exige falha por erro de pixels ao substituir alfa 0,5 por 1 ou eliminar o atraso. As opções `--negative-alpha` e `--negative-delay` são controles de teste, usadas com `--producer-blend`. Nenhuma alteração ativa o caminho em produção; a verificação dos logs não exclui transferências internas do driver.

A variante do produtor também exercita o plano de cena para um quadro: calcula os índices independentes dos dois clips, seleciona esses quadros com `trim` e os compõe em Vulkan. A prova usa geometria e alfa declarados para fontes sintéticas e não valida a inspeção real do navegador nem uma sequência de transição.
