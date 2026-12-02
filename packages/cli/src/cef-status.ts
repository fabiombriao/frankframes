// FrankFrames — proprietário. Ver LICENSE na raiz.
import { cefSupportsIsolatedRoot } from "@frankframes/producer";

/** O helper é opcional; esta consulta não testa o funcionamento da GPU. */
export async function cefStatus(executable: string | undefined, check = cefSupportsIsolatedRoot): Promise<string> {
  if (!executable) return "opcional — não instalado ou plataforma não suportada";
  try {
    return await check(executable)
      ? `disponível ${executable} (cache isolado; GPU ainda não verificada)`
      : `desatualizado ${executable} — reconstrua e reinstale o helper CEF para isolar o cache; GPU não verificada`;
  } catch (error) {
    return `não foi possível verificar o helper ${executable}: ${error instanceof Error ? error.message : String(error)}`;
  }
}
