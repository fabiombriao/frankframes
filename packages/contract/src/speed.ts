// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Velocidade instantânea em um ponto do tempo local do clip. */
export interface SpeedPoint {
  time: number;
  rate: number;
}

/** Segundos consumidos da fonte a partir do início da reprodução. */
export function sourceTimeAt(time: number, rate: number, points?: readonly SpeedPoint[]): number {
  if (!points?.length) return time * rate;
  if (time <= 0) return time * points[0]!.rate;
  let sourceTime = 0;
  for (let index = 1; index < points.length; index++) {
    const left = points[index - 1]!;
    const right = points[index]!;
    const span = right.time - left.time;
    if (time <= right.time) {
      const elapsed = time - left.time;
      const currentRate = left.rate + (right.rate - left.rate) * elapsed / span;
      return sourceTime + elapsed * (left.rate + currentRate) / 2;
    }
    sourceTime += span * (left.rate + right.rate) / 2;
  }
  const last = points.at(-1)!;
  return sourceTime + (time - last.time) * last.rate;
}

/** Tempo local correspondente ao avanço pela fonte, antes de aplicar a direção. */
export function timelineTimeAt(sourceTime: number, rate: number, points?: readonly SpeedPoint[]): number {
  if (!points?.length) return sourceTime / rate;
  if (sourceTime <= 0) return sourceTime / points[0]!.rate;
  let remaining = sourceTime;
  for (let index = 1; index < points.length; index++) {
    const left = points[index - 1]!;
    const right = points[index]!;
    const span = right.time - left.time;
    const area = span * (left.rate + right.rate) / 2;
    if (remaining <= area) {
      const slope = (right.rate - left.rate) / span;
      const currentRate = Math.sqrt(Math.max(0, left.rate ** 2 + 2 * slope * remaining));
      // Forma da raiz quadrática estável perto de velocidades iguais.
      return left.time + 2 * remaining / (left.rate + currentRate);
    }
    remaining -= area;
  }
  const last = points.at(-1)!;
  return last.time + remaining / last.rate;
}
