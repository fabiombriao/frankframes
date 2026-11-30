const presets = {
  warm: { temperature: 0.38, saturation: 0.08, contrast: 0.06 },
  cool: { temperature: -0.35, tint: 0.05, contrast: 0.1 },
  mono: { saturation: -1, contrast: 0.12 },
  soft: { contrast: -0.15, saturation: -0.1, exposure: 0.1 },
};
const neutralCurve = () => [[0, 0], [1, 1]];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function setupColorEditor(save) {
  const byId = id => document.getElementById(id);
  const dialog = byId("colorGradeDialog"), form = byId("colorGradeForm"), status = byId("colorGradeStatus");
  const close = byId("closeColorGrade"), apply = byId("applyColorGrade"), reset = byId("resetColorGrade");
  const file = byId("colorGradeFile"), lutStrength = byId("colorGradeLutStrength"), name = byId("colorGradeLutName");
  const wheel = byId("colorGradeWheel"), graph = byId("colorGradeGraph"), pointList = byId("colorGradePoints");
  const hue = byId("colorGradeHue"), tone = byId("colorGradeTone"), channel = byId("colorGradeChannel");
  const addPoint = byId("addColorGradePoint");
  let draft, clipId, revision, sending = false;

  function numeric(label, value, min, max, change, locked = false) {
    const item = document.createElement("label"), input = document.createElement("input");
    item.append(label, input);
    Object.assign(input, { type: "number", inputMode: "decimal", value: String(value), min: String(min), max: String(max), step: "any", required: true, readOnly: locked });
    input.addEventListener("input", () => { if (input.validity.valid) change(input.valueAsNumber); });
    return item;
  }
  const pct = (value, initial = 0) => Number(((value ?? initial) * 100).toFixed(5));
  function scalar(root, fields, object) {
    byId(root).replaceChildren(...fields.map(([key, label, min, max, scale = 100, initial = 0]) =>
      numeric(label, Number(((object[key] ?? initial) * scale).toFixed(5)), min, max,
        value => { object[key] = value / scale; })));
  }
  function basic() {
    scalar("colorGradeBasic", [["exposure", "Exposição (EV)", -3, 3, 1], ["contrast", "Contraste (%)", -100, 100],
      ["saturation", "Saturação (%)", -100, 100], ["temperature", "Temperatura (%)", -100, 100],
      ["tint", "Matiz verde/magenta (%)", -100, 100], ["strength", "Intensidade geral (%)", 0, 100, 100, 1]], draft);
  }
  function hsl() {
    const adjusted = (draft.hsl ??= {})[hue.value] ??= {};
    scalar("colorGradeHsl", [["hue", "Matiz (°)", -180, 180, 1], ["saturation", "Saturação (%)", -100, 100],
      ["lightness", "Luminosidade (%)", -100, 100]], adjusted);
  }
  const currentWheel = () => (draft.wheels ??= {})[tone.value] ??= [0, 0, 0];
  function wheelDot() {
    const [r, g, b] = currentWheel();
    const x = (2 * r - g - b) / 3, y = (g - b) / Math.sqrt(3), scale = Math.max(1, Math.hypot(x, y));
    wheel.firstElementChild.style.left = `${50 + 50 * x / scale}%`;
    wheel.firstElementChild.style.top = `${50 - 50 * y / scale}%`;
  }
  function wheelFields() {
    const values = currentWheel();
    byId("colorGradeWheelValues").replaceChildren(...["Vermelho", "Verde", "Azul"].map((label, i) =>
      numeric(`${label} (%)`, pct(values[i]), -100, 100, value => { values[i] = value / 100; wheelDot(); })));
    wheelDot();
  }
  function wheelMove(event) {
    const rect = wheel.getBoundingClientRect();
    let x = 2 * (event.clientX - rect.left) / rect.width - 1;
    let y = 1 - 2 * (event.clientY - rect.top) / rect.height;
    const scale = Math.max(1, Math.hypot(x, y));
    x /= scale; y /= scale;
    draft.wheels[tone.value] = [x, (Math.sqrt(3) * y - x) / 2, (-Math.sqrt(3) * y - x) / 2].map(value => pct(clamp(value, -1, 1)) / 100);
    wheelFields();
  }

  const curve = () => (draft.curves ??= {})[channel.value] ??= neutralCurve();
  function graphDraw() {
    const { width, height } = graph, ctx = graph.getContext("2d");
    const x = p => 10 + p * (width - 20), y = p => height - 10 - p * (height - 20);
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = "#4b5665"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x(0), y(0)); ctx.lineTo(x(1), y(1)); ctx.stroke();
    ctx.strokeStyle = "#ff6b87"; ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [i, [a, b]] of curve().entries()) i === 0 ? ctx.moveTo(x(a), y(b)) : ctx.lineTo(x(a), y(b));
    ctx.stroke();
    for (const [a, b] of curve()) { ctx.beginPath(); ctx.arc(x(a), y(b), 4, 0, 2 * Math.PI); ctx.fill(); }
  }
  function points() {
    const list = curve();
    pointList.replaceChildren(...list.map(([x, y], i) => {
      const row = document.createElement("div");
      row.className = "color-grade-point";
      const edge = i === 0 || i === list.length - 1;
      row.append(numeric("Entrada (%)", pct(x), 0, 100, value => { list[i][0] = value / 100; graphDraw(); }, edge),
        numeric("Saída (%)", pct(y), 0, 100, value => { list[i][1] = value / 100; graphDraw(); }));
      if (!edge) {
        const remove = document.createElement("button");
        Object.assign(remove, { type: "button", textContent: "Remover", className: "tool-button" });
        remove.addEventListener("click", () => { list.splice(i, 1); points(); });
        row.append(remove);
      }
      return row;
    }));
    addPoint.disabled = list.length >= 16;
    graphDraw();
  }

  function lutLabel() {
    const src = file.files[0]?.name || draft.lut?.src.split("/").at(-1);
    name.textContent = src ?? "";
    lutStrength.disabled = !src;
    byId("clearColorGradeLut").hidden = !src;
  }
  async function submit(remove = false) {
    if (sending) return;
    if (!remove && Object.values(draft.curves ?? {}).some(list => list.some(([x], i) => i && x <= list[i - 1][0]))) {
      status.textContent = "A entrada dos pontos de curva precisa estar em ordem crescente.";
      return;
    }
    sending = true;
    close.disabled = apply.disabled = reset.disabled = true;
    status.textContent = "Aplicando…";
    try {
      const grade = remove ? null : structuredClone(draft);
      if (grade) {
        if (file.files[0]) {
          const response = await fetch(`/api/color-luts?name=${encodeURIComponent(file.files[0].name)}`, { method: "POST", body: file.files[0] });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.diagnostics?.[0]?.message ?? "Falha ao importar LUT.");
          grade.lut = { src: payload.src };
        }
        if (grade.lut) grade.lut.strength = lutStrength.valueAsNumber / 100;
      }
      const error = await save(clipId, grade, revision);
      if (error) status.textContent = error;
      else dialog.close();
    } catch (error) { status.textContent = String(error.message ?? error); }
    finally { sending = false; close.disabled = apply.disabled = reset.disabled = false; }
  }

  for (const button of dialog.querySelectorAll("[data-grade-preset]")) button.addEventListener("click", () => {
    for (const key of ["temperature", "tint", "contrast", "saturation", "exposure"]) delete draft[key];
    Object.assign(draft, presets[button.dataset.gradePreset]); basic();
  });
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (sending) event.preventDefault(); });
  form.addEventListener("submit", event => { event.preventDefault(); void submit(); });
  reset.addEventListener("click", () => void submit(true));
  hue.addEventListener("change", hsl);
  tone.addEventListener("change", wheelFields);
  channel.addEventListener("change", points);
  wheel.addEventListener("pointerdown", event => { wheel.setPointerCapture(event.pointerId); wheelMove(event); });
  wheel.addEventListener("pointermove", event => { if (wheel.hasPointerCapture(event.pointerId)) wheelMove(event); });
  file.addEventListener("change", lutLabel);
  byId("clearColorGradeLut").addEventListener("click", () => { delete draft.lut; file.value = ""; lutStrength.value = "100"; lutLabel(); });
  addPoint.addEventListener("click", () => {
    const list = curve();
    let gap = 0;
    for (let i = 1; i < list.length - 1; i++) if (list[i + 1][0] - list[i][0] > list[gap + 1][0] - list[gap][0]) gap = i;
    const [a, b] = list.slice(gap, gap + 2);
    const mid = (value, other) => pct((value + other) / 2) / 100;
    if (mid(a[0], b[0]) <= a[0] || mid(a[0], b[0]) >= b[0]) return;
    list.splice(gap + 1, 0, [mid(a[0], b[0]), mid(a[1], b[1])]); points();
    pointList.children[gap + 1].querySelector("input").focus();
  });
  return (clip, rev) => {
    clipId = clip.id; revision = rev;
    draft = structuredClone(clip.videoGrade ?? {});
    file.value = ""; status.textContent = ""; lutStrength.value = String(pct(draft.lut?.strength, 1));
    basic(); hsl(); wheelFields(); points(); lutLabel();
    dialog.showModal();
  };
}
