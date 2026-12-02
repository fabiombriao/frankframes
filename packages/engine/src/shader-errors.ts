// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Libplacebo pode desativar um shader e retornar sucesso; distingue isso de "0 errors". */
export function hasShaderFailure(log: string): boolean {
  return /shaderc[^\r\n]*(?:\bstatus\s*['"]?error\b|\berror\s*:|\b[1-9]\d*\s+errors?\b)|shader compilation failed|failed (?:parsing[^\r\n]*shader|to (?:parse|compile) (?:custom )?shader|executing hook)/i.test(log);
}
