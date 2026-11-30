// FrankFrames — proprietário. Ver LICENSE na raiz.

const WIDTH = 320;
const HEIGHT = 148;
const PAD = 13;
const LIMITS = [[0, 1], [-5, 5], [0, 1], [-5, 5]];
const clamp = (value, [low, high]) => Math.min(high, Math.max(low, value));

export function renderCurveEditor(name, duration, label, disabled, onChange) {
  const figure = document.createElement("figure");
  figure.className = "kf-curve";
  const title = document.createElement("figcaption");
  title.textContent = label;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH; canvas.height = HEIGHT;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Progresso da curva de animação ao longo do tempo");
  const status = document.createElement("p");
  status.className = "motion-note";
  status.setAttribute("role", "status");
  figure.append(title, canvas, status);

  const context = canvas.getContext("2d");
  let points;
  let samples;
  let drag;
  let limits = [0, 1];
  const fields = [];
  const x = value => PAD + value * (WIDTH - 2 * PAD);
  const y = value => HEIGHT - PAD - (value - limits[0]) / (limits[1] - limits[0]) * (HEIGHT - 2 * PAD);
  const at = event => {
    const box = canvas.getBoundingClientRect();
    return [(event.clientX - box.left) * WIDTH / box.width, (event.clientY - box.top) * HEIGHT / box.height];
  };
  const canonical = values => "cubic-bezier(" + values.map(value => Number(value.toFixed(3))).join(",") + ")";
  const line = (x0, y0, x1, y1) => { context.moveTo(x0, y0); context.lineTo(x1, y1); };
  function paint() {
    if (!context) return;
    context.clearRect(0, 0, WIDTH, HEIGHT);
    context.lineWidth = 1;
    context.strokeStyle = "#47576c";
    context.beginPath();
    line(x(0), y(0), x(1), y(0));
    line(x(0), y(1), x(1), y(1));
    line(x(0), y(0), x(0), y(1));
    line(x(1), y(0), x(1), y(1));
    context.stroke();
    context.strokeStyle = "#ff8099";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(x(0), y(0));
    if (points) context.bezierCurveTo(x(points[0]), y(points[1]), x(points[2]), y(points[3]), x(1), y(1));
    else samples.forEach((value, i) => context.lineTo(x(i / (samples.length - 1)), y(value)));
    context.stroke();
    if (!points) return;
    context.lineWidth = 1;
    context.strokeStyle = "#8b9cb3";
    context.beginPath();
    line(x(0), y(0), x(points[0]), y(points[1]));
    line(x(1), y(1), x(points[2]), y(points[3]));
    context.stroke();
    context.fillStyle = "#f9e4eb";
    for (const i of [0, 2]) {
      context.beginPath();
      context.arc(x(points[i]), y(points[i + 1]), 4, 0, 2 * Math.PI);
      context.fill();
    }
  }
  function move(event) {
    const [px, py] = at(event);
    points[drag.index] = clamp((px - PAD) / (WIDTH - 2 * PAD), LIMITS[drag.index]);
    points[drag.index + 1] = clamp(limits[0] + (HEIGHT - PAD - py) / (HEIGHT - 2 * PAD) * (limits[1] - limits[0]), LIMITS[drag.index + 1]);
    points.forEach((value, index) => { fields[index].value = String(+value.toFixed(3)); });
    paint();
  }
  function bezierControls() {
    canvas.classList.toggle("is-editable", !disabled);
    const form = document.createElement("form");
    form.className = "kf-bezier";
    for (const [index, limits] of LIMITS.entries()) {
      const field = document.createElement("label");
      field.textContent = ["X1", "Y1", "X2", "Y2"][index];
      const input = document.createElement("input");
      input.type = "number";
      input.min = String(limits[0]); input.max = String(limits[1]);
      input.step = "any"; input.required = true; input.disabled = disabled;
      input.value = String(+points[index].toFixed(3));
      field.append(input); fields.push(input); form.append(field);
    }
    const button = document.createElement("button");
    button.className = "tool-button"; button.type = "submit"; button.disabled = disabled;
    button.textContent = "Aplicar Bézier";
    form.append(button);
    form.addEventListener("submit", event => {
      event.preventDefault();
      onChange(canonical(fields.map(input => input.valueAsNumber)));
    });
    figure.append(form);
    if (disabled) return;
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 || drag) return;
      const [px, py] = at(event);
      const index = [0, 2].map(index => ({ index, distance: Math.hypot(px - x(points[index]), py - y(points[index + 1])) }))
        .sort((a, b) => a.distance - b.distance)[0];
      if (index.distance > 10) return;
      drag = { id: event.pointerId, index: index.index, initial: [...points] };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", event => { if (drag?.id === event.pointerId) move(event); });
    canvas.addEventListener("pointerup", event => {
      if (drag?.id !== event.pointerId) return;
      const initial = canonical(drag.initial);
      drag = undefined;
      const next = canonical(points);
      if (next !== initial) onChange(next);
    });
    canvas.addEventListener("lostpointercapture", event => {
      if (drag?.id !== event.pointerId) return;
      points = drag.initial;
      drag = undefined;
      points.forEach((value, index) => { fields[index].value = String(+value.toFixed(3)); });
      paint();
    });
  }
  const params = new URLSearchParams({ curve: name, duration: String(duration) });
  fetch("/api/motion/curve?" + params, { cache: "no-store" }).then(async response => {
    const payload = await response.json();
    if (!figure.isConnected) return;
    if (!response.ok) {
      canvas.hidden = true;
      status.textContent = payload.message;
      return;
    }
    points = payload.points;
    samples = payload.samples;
    const extent = points ? [points[1], points[3]] : samples;
    limits = [Math.min(0, ...extent), Math.max(1, ...extent)];
    paint();
    if (points) bezierControls();
  }).catch(() => {
    if (!figure.isConnected) return;
    canvas.hidden = true;
    status.textContent = "Não foi possível exibir a curva.";
  });
  return figure;
}
