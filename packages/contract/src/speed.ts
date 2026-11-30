// FrankFrames — proprietário. Ver LICENSE na raiz.

/** Velocidade instantânea em um ponto do tempo local do clip. */
export interface SpeedPoint {
  time: number;
  rate: number;
}

/** Pontos da curva original, com o início visível deslocado em segundos. */
export interface SpeedCurve {
  points: readonly SpeedPoint[];
  elapsed: number;
}

/** Avanço a partir do primeiro instante visível, inclusive em clipes aparados. */
export function clipSourceTimeAt(time: number, rate: number, curve?: SpeedCurve): number {
  if (!curve) return time * rate;
  return sourceTimeAt(curve.elapsed + time, rate, curve.points) - sourceTimeAt(curve.elapsed, rate, curve.points);
}

/** Conversão inversa do avanço visível da fonte. */
export function clipTimelineTimeAt(time: number, rate: number, curve?: SpeedCurve): number {
  if (!curve) return time / rate;
  return timelineTimeAt(sourceTimeAt(curve.elapsed, rate, curve.points) + time, rate, curve.points) - curve.elapsed;
}

/** Velocidade instantânea entre os pontos autorais, com bordas constantes. */
export function speedAt(time: number, points: readonly SpeedPoint[]): number {
  const next = points.findIndex(point => point.time >= time);
  if (next === 0) return points[0]!.rate;
  if (next < 0) return points.at(-1)!.rate;
  const a = points[next - 1]!, b = points[next]!;
  return a.rate + (b.rate - a.rate) * (time - a.time) / (b.time - a.time);
}

export function parseSpeedCurve(value: unknown): SpeedCurve | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { points, elapsed = 0, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length || typeof elapsed !== "number" || !Number.isFinite(elapsed) ||
      !Array.isArray(points) || points.length < 2 || points.length > 32) return;
  let previous = -Infinity;
  let previousRate = 1;
  for (const point of points) {
    if (!point || typeof point !== "object" || Array.isArray(point) || Object.keys(point).length !== 2 ||
        !Number.isFinite(point.time) || !Number.isFinite(point.rate) || point.time <= previous ||
        !Number.isFinite((point.rate - previousRate) / (point.time - previous)) || point.rate < 0.1 || point.rate > 10) return;
    previous = point.time;
    previousRate = point.rate;
  }
  if (points[0].time !== 0 || !Number.isFinite(sourceTimeAt(previous, 1, points))) return;
  return { points, elapsed };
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
