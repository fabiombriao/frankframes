// FrankFrames — proprietário. Ver LICENSE na raiz.
/**
 * Interpreta propriedades Media.playerPropertiesChanged de um player CDP já
 * identificado pelo chamador. Evidência observada depois da inicialização não
 * impede que o navegador tenha escolhido software antes de reportá-la.
 */
export class BrowserDecoderEvidence {
  private readonly playerId: string;
  private platform: boolean | undefined;
  private decoder: string | undefined;
  private softwareObserved = false;

  constructor(playerId: string) {
    if (!playerId) throw new Error("identificador do player é obrigatório");
    this.playerId = playerId;
  }

  observe(event: { playerId: string; properties: Array<{ name: string; value: string }> }): void {
    if (event.playerId !== this.playerId) return;
    for (const property of event.properties) {
      if (property.name === "kIsPlatformVideoDecoder") {
        let value: unknown;
        try { value = JSON.parse(property.value); } catch { value = undefined; }
        this.platform = typeof value === "boolean" ? value : undefined;
        if (value === false) this.softwareObserved = true;
      } else if (property.name === "kVideoDecoderName") {
        let value: unknown;
        try { value = JSON.parse(property.value); } catch { value = property.value; }
        this.decoder = typeof value === "string" && value.trim() ? value.trim() : undefined;
      }
    }
  }

  result(): { state: "hardware" | "software" | "unknown"; decoder?: string } {
    const decoder = this.decoder;
    if (this.softwareObserved || this.platform === false) return { state: "software", ...(decoder ? { decoder } : {}) };
    if (this.platform === true && decoder && !/ffmpeg|dav1d|libvpx|software/i.test(decoder)) return { state: "hardware", decoder };
    return { state: "unknown", ...(decoder ? { decoder } : {}) };
  }
}
