// FrankFrames — proprietário. Ver LICENSE na raiz.
async function catalog() {
  const response = await fetch("/api/brand/kits", { cache: "no-store" });
  if (!response.ok) throw new Error("Catálogo de fontes indisponível.");
  const { fonts, kits } = await response.json();
  return { fonts: fonts.filter(font => font.available), colors: kits.flatMap(kit => kit.assets
    .filter(asset => asset.kind === "color").map(asset => ({ label: kit.name + " · " + asset.name, color: asset.color }))) };
}

export function textFormatControls(field, part, save) {
  const details = document.createElement("details");
  details.className = "text-format-controls";
  const summary = document.createElement("summary");
  summary.textContent = "Formatar seleção";
  details.append(summary);
  const mount = () => {
    if (!details.open) return;
    details.removeEventListener("toggle", mount);
    mountTextFormat(details, field, part, save);
  };
  details.addEventListener("toggle", mount);
  return details;
}

function mountTextFormat(details, field, part, save) {
  const selection = document.createElement("p");
  selection.className = "text-format-selection";
  selection.setAttribute("aria-live", "polite");
  const grid = document.createElement("div");
  grid.className = "field-grid";
  const label = (container, name, input) => {
    const wrapper = document.createElement("label");
    wrapper.textContent = name;
    wrapper.append(input);
    container.append(wrapper);
    return input;
  };
  const control = (id, name, type, placeholder, container = grid) => {
    const input = document.createElement("input");
    input.type = type;
    if (type === "number") input.step = "any";
    input.placeholder = placeholder;
    input.dataset.formatField = id;
    return label(container, name, input);
  };
  const select = (id, name, placeholder) => {
    const input = document.createElement("select");
    input.dataset.formatField = id;
    input.add(new Option(placeholder, ""));
    return label(grid, name, input);
  };
  const family = select("family", "Fonte local", "Manter fonte");
  const size = control("size", "Tamanho (px)", "number", "");
  const weight = select("weight", "Peso", "Manter peso");
  for (const value of [100, 200, 300, 400, 500, 600, 700, 800, 900]) weight.add(new Option(String(value), String(value)));
  const color = control("color", "Cor", "text", "#ffffff");
  const palette = select("palette", "Cores da marca", "Escolher cor");
  palette.hidden = palette.parentElement.hidden = true;
  palette.addEventListener("change", () => {
    if (palette.value) color.value = palette.value;
  });
  const effects = document.createElement("details");
  const effectsTitle = document.createElement("summary");
  effectsTitle.textContent = "Contorno e sombra";
  const effectFields = document.createElement("div");
  effectFields.className = "field-grid";
  const outlineWidth = control("strokeWidth", "Contorno (px)", "number", "0", effectFields);
  const outlineColor = control("strokeColor", "Cor do contorno", "text", "#000000", effectFields);
  const shadowX = control("shadowX", "Sombra X (px)", "number", "0", effectFields);
  const shadowY = control("shadowY", "Sombra Y (px)", "number", "2", effectFields);
  const shadowBlur = control("shadowBlur", "Desfoque (px)", "number", "4", effectFields);
  const shadowColor = control("shadowColor", "Cor da sombra", "text", "#000000", effectFields);
  effects.append(effectsTitle, effectFields);
  const actions = document.createElement("div");
  actions.className = "export-actions";
  const button = (name, action, run) => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "tool-button";
    element.dataset.formatAction = action;
    element.textContent = name;
    element.addEventListener("click", run);
    actions.append(element);
    return element;
  };
  const selectionRange = () => [field.selectionStart, field.selectionEnd];
  let lastRange = "";
  let loaded = false;
  let loading = false;
  let pendingFamily = "";
  function syncSelection() {
    const [start, end] = selectionRange();
    selection.textContent = start === end ? "Selecione um trecho no campo de texto." : field.value.slice(start, end);
    apply.disabled = clear.disabled = start === end;
    const key = start + ":" + end + ":" + field.value;
    if (key === lastRange) return;
    lastRange = key;
    const run = field.value === field.defaultValue && start < end ? part.runs?.find(run => run.start <= start && run.end >= end)?.style : undefined;
    pendingFamily = run?.family ?? "";
    family.value = pendingFamily;
    size.value = run?.size ?? "";
    weight.value = run?.weight ?? "";
    color.value = run?.color ?? "";
    palette.value = "";
    outlineWidth.value = run?.stroke?.width ?? "";
    outlineColor.value = run?.stroke?.color ?? "";
    shadowX.value = run?.shadow?.x ?? "";
    shadowY.value = run?.shadow?.y ?? "";
    shadowBlur.value = run?.shadow?.blur ?? "";
    shadowColor.value = run?.shadow?.color ?? "";
  }
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const submit = async (clearStyle) => {
    const [start, end] = selectionRange();
    if (start === end) { syncSelection(); return; }
    const style = {};
    if (family.value) style.family = family.value;
    if (size.value !== "") style.size = size.valueAsNumber;
    if (weight.value) style.weight = Number(weight.value);
    if (color.value.trim()) style.color = color.value.trim();
    if (outlineWidth.value !== "" || outlineColor.value.trim()) {
      style.stroke = { width: outlineWidth.value === "" ? 1 : outlineWidth.valueAsNumber, color: outlineColor.value.trim() || "#000000" };
    }
    if ([shadowX, shadowY, shadowBlur, shadowColor].some(input => input.value.trim())) {
      style.shadow = { x: shadowX.value === "" ? 0 : shadowX.valueAsNumber,
        y: shadowY.value === "" ? 2 : shadowY.valueAsNumber, blur: shadowBlur.value === "" ? 4 : shadowBlur.valueAsNumber,
        color: shadowColor.value.trim() || "#000000" };
    }
    if (!clearStyle && Object.keys(style).length === 0) {
      status.textContent = "Escolha um estilo para aplicar.";
      return;
    }
    status.textContent = "";
    apply.disabled = clear.disabled = true;
    try { await save({ index: part.index, original: field.defaultValue, start, end, style: clearStyle ? null : style }); }
    catch (error) { status.textContent = error.message; }
    finally { apply.disabled = clear.disabled = field.selectionStart === field.selectionEnd; }
  };
  button("Selecionar todo o texto", "select-all", () => { field.setSelectionRange(0, field.value.length); syncSelection(); });
  const apply = button("Aplicar ao trecho", "apply", () => { void submit(false); });
  const clear = button("Limpar estilo do trecho", "clear", () => { void submit(true); });
  for (const event of ["select", "input", "pointerup", "keyup"]) field.addEventListener(event, syncSelection);
  const loadCatalog = async () => {
    if (!details.open) return;
    syncSelection();
    if (loaded || loading) return;
    loading = true;
    try {
      const { fonts, colors } = await catalog();
      for (const font of fonts) family.add(new Option(font.name, font.name));
      for (const entry of colors) palette.add(new Option(entry.label, entry.color));
      palette.hidden = palette.parentElement.hidden = colors.length === 0;
      family.value = pendingFamily;
      loaded = true;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      loading = false;
    }
  };
  details.addEventListener("toggle", loadCatalog);
  details.append(selection, grid, effects, actions, status);
  syncSelection();
  void loadCatalog();
}
