// FrankFrames — proprietário. Ver LICENSE na raiz.
// Inspetor de clip (EDT-85): lógica pura, sem DOM. ESM servido ao navegador e importado pelo Node nos testes.

/** Texto que o inspetor mostra para um número: arredondado a milissegundo, só para exibição (nunca vai para o HTML). */
export function displayNumber(value) {
  if (value === null || value === undefined) return "";
  return String(Math.round(value * 1000) / 1000);
}

/** Primeiro frame em `seconds` ou depois dele: onde o playhead para ao clicar no tempo de uma legenda (EDT-97). */
export function captionFrame(seconds, fps) {
  return Math.max(0, Math.ceil((seconds * fps.num) / fps.den - 1e-6));
}

/**
 * Índice da legenda visível em `local` (segundos desde o início do host), ou -1. Vale `[start, end)`, com folga
 * de meio milissegundo nas duas pontas: somar e tirar o início do host não devolve o número exato.
 */
export function activeCueIndex(cues, local) {
  return cues.findIndex((cue) => local >= cue.start - 0.0005 && local < cue.end - 0.0005);
}

/** Índices de todas as legendas ativas, inclusive intervalos sobrepostos. */
export function activeCueIndices(cues, local) {
  return cues.flatMap((cue, index) => local >= cue.start - 0.0005 && local < cue.end - 0.0005 ? [index] : []);
}

/**
 * Atributos numéricos que o usuário mudou. Cada entrada traz `shown` (o texto que o inspetor exibiu ao preencher),
 * `text` (o que está no campo agora) e `original` (o valor real da fonte, `null` se o atributo não existe).
 * Campo cujo texto é o exibido não foi tocado: fica de fora e o HTML não é regravado, mesmo que o valor exibido
 * seja uma versão arredondada do original (`68.165` para `68.164583`).
 * Devolve `{ attributes, errors }`; `attributes[chave] = null` remove o atributo.
 */
export function numericChanges(entries) {
  const attributes = {};
  const errors = [];
  for (const { key, shown, text, original } of entries) {
    const raw = String(text).trim();
    if (raw === String(shown).trim()) continue;
    if (raw === "") {
      if (original !== null) attributes[key] = null;
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      errors.push(key + " precisa ser um número.");
      continue;
    }
    if (original === null || Math.abs(value - original) > 1e-9) attributes[key] = String(value);
  }
  return { attributes, errors };
}

/** Serializa legendas salvas em SRT, com início absoluto na composição. */
export function captionsSrt(cues, base, duration) {
  if (!Number.isFinite(duration) || duration < 0) throw new Error("Duração do host inválida.");
  if (!Number.isFinite(base) || base < 0) throw new Error("Início do host inválido.");
  const time = (seconds) => {
    const ms = Math.round(seconds * 1000);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor(ms / 60000) % 60;
    const s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
  };
  const entries = [];
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start || typeof cue.text !== "string" || !cue.text.trim()) throw new Error("Legenda inválida para SRT.");
    if (cue.start >= duration) continue;
    const start = time(base + cue.start), end = time(base + Math.min(cue.end, duration));
    if (start === end) throw new Error("Legenda curta demais para SRT.");
    entries.push(`${entries.length + 1}\n${start} --> ${end}\n${cue.text.replace(/\r\n?/g, "\n")}\n`);
  }
  return entries.join("\n");
}

/** O importador do Studio exige cues em ordem sem sobreposição. */
export function captionsSrtCanReimport(cues, base, duration) {
  let previousEnd = -Infinity;
  for (const cue of cues) {
    if (cue.start >= duration) continue;
    const start = Math.round((base + cue.start) * 1000);
    const end = Math.round((base + Math.min(cue.end, duration)) * 1000);
    if (start < previousEnd) return false;
    previousEnd = end;
  }
  return true;
}

export function captionMatches(text, query) {
  const normalize = (value) => value.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return normalize(text).includes(normalize(query.trim()));
}

/** Duração de cada rampa rápida, sem sobreposição. */
export function quickAudioFades(duration) {
  return Number.isFinite(duration) && duration > 0 ? Math.min(0.5, duration / 2) : null;
}
