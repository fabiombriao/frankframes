// FrankFrames — proprietário. Ver LICENSE na raiz.
/** Parâmetros compartilhados pelo render e pelo proxy da prévia. */
export function denoiseVulkan(strength: number): string {
  return `nlmeans_vulkan=s=${strength}:p=5:r=9:t=2`;
}
