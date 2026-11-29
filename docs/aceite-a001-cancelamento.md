# Cancelamento A001 com supervisor alterado

Em 2026-11-29, Windows 11, RTX 4060, driver 610.88, foi repetido o cancelamento do aceite EDT-108 com a mesma entrada `C:/Users/rober/Sync/FrankFrames/frankframes/out/a001/index.html`, SHA-256 `cec783e18ee8169086f09496ef0614ecf2f2ee81b7e588721dc82e79a412dfde`. FFmpeg do vendor principal SHA-256 `b70e75de18ce17c53d228bce738c661e1b351145c49847401f5d8d3dd2d26087`; helper copiado do vendor principal SHA-256 `73bbbc27feb7a70a50ff52a414a09bc5d6fab1070264de47c65d3441c0d84969`. Supervisor compilado do código alterado com MSVC C++17, SHA-256 `110579117f7236f3061adf3fec882fb87e19f7ebf3634f577acc506010b354ca`. O helper e o supervisor ficaram juntos numa cópia isolada; o vendor principal e as mídias não foram alterados.

Duas execuções pela API do Studio, preset standard, AV1 e VRAM estrita, cada uma com TEMP exclusivo e destino novo: ambas observaram `frame 0 Vulkan` antes de enviar cancelamento, receberam HTTP 200 e terminaram `canceled`, sem MP4, sem EBUSY nos logs e com TEMP vazio. RAM livre: aproximadamente 4 GB antes de cada execução. Logs locais: `out/accept-cef/run1.log` e `run2.log`. Uma terceira execução validou o roteiro abaixo com o mesmo resultado (`out/accept-cef/verify/run.log`). O cancelamento antecipado impede obter o resumo final de callbacks; a rota estrita e o marco Vulkan não medem transferências de quadros ao host nem comprovam um render completo sem callbacks software.

Para repetir, compile `scripts/cef-probe/supervisor-win.cc` e coloque o executável ao lado de uma cópia do helper pinado e suas dependências. Prepare uma raiz de assets isolada com acesso aos assets pinados e cache próprio. Em PowerShell, execute da raiz, escolhendo diretório inexistente para cada rodada:

```powershell
./scripts/accept/a001-cancel.ps1 -Entry <caminho-do-index.html> -AssetHome <raiz-assets-isolada> -Helper <copia-do-ff-cef-probe.exe> -RunDirectory <diretorio-novo>
```

O roteiro instrumenta temporariamente `cef-render.ts` para observar stdout em tempo real, por isso exige esse arquivo sem alterações e não deve rodar simultaneamente com outros trabalhos no repositório. Restaura os bytes no `finally`; após interrupção abrupta do PowerShell confira o arquivo antes de prosseguir. Falha se não observar o marco, se a API não cancelar, se houver EBUSY no log, MP4 ou conteúdo no TEMP. Os logs e temporários ficam no diretório escolhido.

`node --test packages/producer/test/cef-supervisor.test.ts` com `FRANKFRAMES_CEF_TEST_EXE` e `FRANKFRAMES_CEF_SUPERVISOR` apontando para os binários isolados passou 2/2. O teste sintético não reproduz o EBUSY do A001; tampouco foi demonstrado aqui que as duas rodadas falham com o supervisor anterior. Não houve gate, CI ou push, por instrução do titular.
