const presets = {
  corner: { rect: [0.56, 0.06, 0.38, 0.38], opacity: 1 },
  oval: { rect: [0.15, 0.15, 0.7, 0.7], opacity: 1, mask: { shape: "ellipse", rect: [0.05, 0.05, 0.9, 0.9], feather: 0.2 } },
  blend: { rect: [0, 0, 1, 1], opacity: 0.55, blend: "screen" },
};
const defaultMask = [0.1, 0.1, 0.8, 0.8];
const percent = value => Number((value * 100).toFixed(5));
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function setupOverlayEditor(save) {
  const byId = id => document.getElementById(id);
  const dialog = byId("videoOverlayDialog"), form = byId("videoOverlayForm"), status = byId("videoOverlayStatus");
  const apply = byId("applyVideoOverlay"), close = byId("closeVideoOverlay"), remove = byId("removeVideoOverlay");
  const maskShape = byId("overlayMaskShape"), maskSettings = byId("overlayMaskSettings");
  const feather = byId("overlayFeather"), invert = byId("overlayInvert"), blend = byId("overlayBlend"), opacity = byId("overlayOpacity");
  const blur = byId("overlayBlur");
  const saved = byId("savedOverlayPresets"), presetName = byId("overlayPresetName");
  const savePreset = byId("saveOverlayPreset"), deletePreset = byId("deleteOverlayPreset");
  const display = byId("overlayDiagramClip"), displayMask = display.firstElementChild;
  let clipId, revision, pending = false, drag;
  let savedPresets = [];

  function rectFields(id, bounds) {
    return ["X", "Y", "Largura", "Altura"].map((name, index) => {
      const label = document.createElement("label"), input = document.createElement("input");
      label.append(`${name} (%)`, input);
      const [min, max] = bounds[index];
      Object.assign(input, { type: "number", inputMode: "decimal", min: String(min), max: String(max), step: "any", required: true });
      byId(id).append(label);
      return input;
    });
  }
  const geometry = rectFields("overlayGeometry", [[-400, 400], [-400, 400], [0.1, 400], [0.1, 400]]);
  const maskGeometry = rectFields("overlayMaskGeometry", [[0, 100], [0, 100], [0.1, 100], [0.1, 100]]);
  const getRect = inputs => inputs.map(input => input.valueAsNumber / 100);
  const setRect = (inputs, rect) => inputs.forEach((input, i) => { input.value = String(percent(rect[i])); });

  function draw() {
    const update = (element, rect) => {
      const [left, top, width, height] = rect.map(value => `${percent(value)}%`);
      Object.assign(element.style, { left, top, width, height });
    };
    update(display, getRect(geometry));
    update(displayMask, getRect(maskGeometry));
    displayMask.hidden = !maskShape.value;
    displayMask.classList.toggle("ellipse", maskShape.value === "ellipse");
    maskSettings.hidden = maskSettings.disabled = !maskShape.value;
  }

  function fill(settings) {
    setRect(geometry, settings.rect);
    opacity.value = String(percent(settings.opacity ?? 1));
    blend.value = settings.blend ?? "normal";
    blur.value = String(settings.blur ?? 0);
    maskShape.value = settings.mask?.shape ?? "";
    setRect(maskGeometry, settings.mask?.rect ?? defaultMask);
    feather.value = String(percent(settings.mask?.feather ?? 0.25));
    invert.checked = settings.mask?.invert === true;
    draw();
  }

  function read() {
    const settings = { rect: getRect(geometry), opacity: opacity.valueAsNumber / 100, blend: blend.value };
    if (blur.valueAsNumber > 0) settings.blur = blur.valueAsNumber;
    if (maskShape.value) {
      const rect = getRect(maskGeometry);
      if (rect[0] + rect[2] > 1 + 1e-9 || rect[1] + rect[3] > 1 + 1e-9) {
        status.textContent = "A máscara precisa caber na área do clipe.";
        return;
      }
      settings.mask = { shape: maskShape.value, rect, feather: feather.valueAsNumber / 100, invert: invert.checked };
    }
    return settings;
  }

  async function commit(removeEffect = false) {
    if (pending) return;
    const settings = removeEffect ? null : read();
    if (settings === undefined) return;
    pending = true;
    apply.disabled = close.disabled = remove.disabled = true;
    status.textContent = "Aplicando…";
    try {
      const error = await save(clipId, settings, revision);
      if (error) status.textContent = error;
      else dialog.close();
    } catch (error) { status.textContent = String(error.message ?? error); }
    finally { pending = false; apply.disabled = close.disabled = remove.disabled = false; }
  }

  async function loadPresets(change) {
    savePreset.disabled = deletePreset.disabled = true;
    try {
      const response = await fetch("/api/video-overlay-presets", change ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change) } : undefined);
      const json = await response.json();
      if (!response.ok) throw new Error(json.diagnostics?.[0]?.message ?? "Falha ao carregar modelos.");
      savedPresets = json.presets;
      saved.replaceChildren(new Option("Escolher modelo", ""), ...savedPresets.map((item, i) => new Option(item.name, String(i))));
      if (change) status.textContent = change.overlay ? "Modelo salvo no projeto." : "Modelo excluído.";
    } catch (error) { status.textContent = String(error.message ?? error); }
    finally { savePreset.disabled = false; deletePreset.disabled = saved.value === ""; }
  }

  saved.addEventListener("change", () => {
    deletePreset.disabled = saved.value === "";
    if (saved.value !== "") fill(savedPresets[Number(saved.value)].overlay);
  });
  savePreset.addEventListener("click", () => {
    if (!form.reportValidity()) return;
    const name = presetName.value.trim(), overlay = read();
    if (!name) { status.textContent = "Dê um nome ao modelo."; presetName.focus(); return; }
    if (overlay) void loadPresets({ name, overlay });
  });
  deletePreset.addEventListener("click", () => {
    if (saved.value !== "") void loadPresets({ name: savedPresets[Number(saved.value)].name, overlay: null });
  });

  for (const button of dialog.querySelectorAll("[data-overlay-preset]")) button.addEventListener("click", () => fill(presets[button.dataset.overlayPreset]));
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
  form.addEventListener("input", draw);
  form.addEventListener("submit", event => { event.preventDefault(); void commit(); });
  remove.addEventListener("click", () => void commit(true));
  display.addEventListener("pointerdown", event => {
    const region = display.parentElement.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, region, rect: getRect(geometry), resize: event.target === display.lastElementChild };
    display.setPointerCapture(event.pointerId);
  });
  display.addEventListener("pointermove", event => {
    if (!drag) return;
    const dx = (event.clientX - drag.x) / drag.region.width, dy = (event.clientY - drag.y) / drag.region.height;
    const [x, y, width, height] = drag.rect;
    setRect(geometry, drag.resize ? [x, y, clamp(width + dx, 0.001, 4), clamp(height + dy, 0.001, 4)] :
      [clamp(x + dx, -4, 4), clamp(y + dy, -4, 4), width, height]);
    draw();
  });
  display.addEventListener("lostpointercapture", () => { drag = undefined; });
  return (clip, rev) => {
    clipId = clip.id; revision = rev;
    status.textContent = "";
    remove.hidden = !clip.videoOverlay;
    fill(clip.videoOverlay ?? presets.corner);
    dialog.showModal();
    presetName.value = "";
    void loadPresets();
  };
}
