import { sourceTimeAt, speedAt } from "/speed-math.js";

export function setupSpeedEditor(save) {
  const dialog = document.getElementById("speedCurveDialog");
  const form = document.getElementById("speedCurveForm");
  const rows = document.getElementById("speedCurvePoints");
  const graph = document.getElementById("speedCurveGraph");
  const source = document.getElementById("speedCurveSource");
  const status = document.getElementById("speedCurveStatus");
  const apply = document.getElementById("applySpeedCurve");
  const remove = document.getElementById("removeSpeedCurve");
  const add = document.getElementById("addSpeedPoint");
  const close = document.getElementById("closeSpeedCurve");
  let current, revision, points;
  let saving = false;

  function read() {
    return Array.from(rows.children, row => {
      const [time, rate] = row.querySelectorAll("input");
      return { time: time.valueAsNumber, rate: rate.valueAsNumber };
    });
  }

  function valid() {
    return points.every(({ time, rate }, index) => Number.isFinite(time) && Number.isFinite(rate) && rate >= 0.1 && rate <= 10 &&
      (index === 0 || time > points[index - 1].time));
  }

  function draw() {
    const ctx = graph.getContext("2d");
    const { width, height } = graph;
    ctx.clearRect(0, 0, width, height);
    if (!valid()) {
      source.textContent = "Use pontos em ordem e velocidades de 0,1× a 10×.";
      return;
    }
    const low = Math.min(1, ...points.map(point => point.rate));
    const high = Math.max(1.25, ...points.map(point => point.rate));
    const x = time => 13 + time / current.duration * (width - 26);
    const y = rate => height - 15 - (rate - low) / (high - low) * (height - 30);
    ctx.strokeStyle = "#4a586a";
    ctx.beginPath(); ctx.moveTo(x(0), y(1)); ctx.lineTo(x(current.duration), y(1)); ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ff738f";
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    points.forEach(({ time, rate }, index) => index === 0 ? ctx.moveTo(x(time), y(rate)) : ctx.lineTo(x(time), y(rate)));
    ctx.stroke();
    for (const { time, rate } of points) {
      ctx.beginPath(); ctx.arc(x(time), y(rate), 4, 0, Math.PI * 2); ctx.fill();
    }
    const seconds = sourceTimeAt(current.duration, 1, points);
    source.textContent = `${seconds.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} s de mídia para ${current.duration.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} s na timeline`;
  }

  function field(label, value, min, max, readOnly = false) {
    const wrapper = document.createElement("label");
    wrapper.append(label);
    const input = document.createElement("input");
    Object.assign(input, { type: "number", inputMode: "decimal", step: "any", value: String(value), min: String(min), max: String(max), readOnly, required: true });
    wrapper.append(input);
    return wrapper;
  }

  function render() {
    rows.replaceChildren();
    points.forEach(({ time, rate }, index) => {
      const edge = index === 0 || index === points.length - 1;
      const row = document.createElement("div");
      row.className = "speed-curve-point";
      row.append(field(index === 0 ? "Início (s)" : edge ? "Fim (s)" : `Ponto ${index} (s)`, time, 0, current.duration, edge),
        field("Velocidade (×)", rate, 0.1, 10));
      if (!edge) {
        const trash = document.createElement("button");
        Object.assign(trash, { type: "button", className: "tool-button", textContent: "Remover" });
        trash.setAttribute("aria-label", `Remover ponto ${index}`);
        trash.addEventListener("click", () => { points = read(); points.splice(index, 1); render(); });
        row.append(trash);
      }
      rows.append(row);
    });
    add.disabled = points.length >= 32;
    draw();
  }

  async function submit(value) {
    saving = true;
    apply.disabled = remove.disabled = close.disabled = true;
    status.textContent = "Verificando a fonte…";
    try {
      const error = await save(current.id, value, revision);
      if (error) status.textContent = error;
      else dialog.close();
    } catch (error) {
      status.textContent = String(error.message ?? error);
    } finally {
      saving = false;
      apply.disabled = remove.disabled = close.disabled = false;
    }
  }

  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  rows.addEventListener("input", () => { points = read(); draw(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (saving) return;
    points = read();
    if (valid()) void submit(points);
    else status.textContent = "Os pontos precisam estar em ordem crescente.";
  });
  remove.addEventListener("click", () => { if (!saving) void submit(null); });
  add.addEventListener("click", () => {
    points = read();
    if (!valid()) return;
    let gap = 0;
    for (let i = 1; i < points.length - 1; i++) {
      if (points[i + 1].time - points[i].time > points[gap + 1].time - points[gap].time) gap = i;
    }
    const a = points[gap], b = points[gap + 1];
    points.splice(gap + 1, 0, { time: (a.time + b.time) / 2, rate: (a.rate + b.rate) / 2 });
    render();
    rows.children[gap + 1].querySelector("input").focus();
  });
  for (const preset of dialog.querySelectorAll("[data-speed-preset]")) preset.addEventListener("click", () => {
    const rate = current.playbackRate;
    const spread = Math.min(rate * 0.5, rate - 0.1, 10 - rate);
    const low = rate - spread, high = rate + spread;
    const mode = preset.dataset.speedPreset;
    points = [{ time: 0, rate: mode === "down" ? high : low }];
    if (mode === "pulse") points.push({ time: current.duration / 2, rate: high });
    points.push({ time: current.duration, rate: mode === "up" ? high : low });
    render();
  });

  return (clip, expectedRevision) => {
    current = clip;
    revision = expectedRevision;
    const curve = clip.speedCurve;
    points = curve ? [
      { time: 0, rate: speedAt(curve.elapsed, curve.points) },
      ...curve.points.filter(point => point.time > curve.elapsed && point.time < curve.elapsed + clip.duration)
        .map(point => ({ ...point, time: point.time - curve.elapsed })),
      { time: clip.duration, rate: speedAt(curve.elapsed + clip.duration, curve.points) },
    ] : [{ time: 0, rate: clip.playbackRate }, { time: clip.duration, rate: clip.playbackRate }];
    remove.hidden = !curve;
    status.textContent = "";
    render();
    dialog.showModal();
  };
}
