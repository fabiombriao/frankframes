// FrankFrames — proprietário. Ver LICENSE na raiz.
import { textFormatControls } from "./text-format.js";
const MARKER = "data-ff-studio-layer";
const PROPERTIES = [
  ["text-align", "Alinhamento do texto"],
  ["text-transform", "Maiúsculas e minúsculas"],
  ["font-size", "Tamanho da fonte", "px"],
  ["letter-spacing", "Espaçamento entre letras", "px"],
  ["line-height", "Altura da linha"],
  ["color", "Cor do texto"],
  ["background-color", "Cor de fundo"],
  ["opacity", "Opacidade (0 a 1)"],
  ["visibility", "Visibilidade"],
  ["z-index", "Ordem de sobreposição"],
  ["width", "Largura", "px"],
  ["height", "Altura", "px"],
  ["transform", "Transformação (CSS)"],
  ["font-family", "Fonte"],
  ["font-weight", "Peso da fonte"],
  ["font-style", "Estilo da fonte"],
  ["text-decoration-line", "Decoração do texto"],
  ["border", "Borda"],
  ["border-radius", "Raio da borda", "px"],
];

function declarations(value) {
  const element = document.createElement("span");
  element.style.cssText = value;
  return element.style;
}

// Preserva declarações que o navegador atual não reconhece.
function patchDeclaration(source, property, value, priority) {
  let start = 0, quote = "", comment = false;
  const stack = [];
  const parts = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (comment) { if (c === "*" && next === "/") { comment = false; i++; } continue; }
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === "\\") { i++; continue; }
    if (c === "/" && next === "*") { comment = true; i++; continue; }
    if (c === "\"" || c === "'") { quote = c; continue; }
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.at(-1) === ({ ")": "(", "]": "[", "}": "{" })[c]) stack.pop();
    }
    if (c === ";" && stack.length === 0) { parts.push([start, i + 1]); start = i + 1; }
  }
  // Uma declaração incompleta pode engolir qualquer texto acrescentado ao fim.
  const unsafe = comment || quote || stack.length > 0;
  if (value) {
    const at = unsafe ? start : source.length;
    const before = source.slice(0, at);
    const separator = before.trim() && !before.trimEnd().endsWith(";") ? ";" : "";
    return before + separator + (before.trim() ? " " : "") + `${property}: ${value}${priority ? " !important" : ""};` + source.slice(at);
  }
  // Ao limpar o campo, remova as declarações da propriedade, mantendo comentários.
  if (!unsafe) parts.push([start, source.length]);
  let result = "", cursor = 0;
  for (const [from, to] of parts) {
    const part = source.slice(from, to);
    const name = part.replace(/\/\*[\s\S]*?\*\//g, "").split(":", 1)[0].trim().toLowerCase();
    if (name === property.toLowerCase()) {
      result += source.slice(cursor, from) + (part.match(/\/\*[\s\S]*?\*\//g) || []).join("");
      cursor = to;
    }
  }
  return result + source.slice(cursor);
}

function px(value) {
  return Math.round(value * 100) / 100 + "px";
}

function styleProperty(property, element) {
  if (property === "opacity" && /"p":"opacity"/.test(element?.getAttribute("data-ff-motion") ?? "")) {
    return "--ff-layer-opacity";
  }
  return property;
}

export function createLayerEditor({ player, button, panel, overlay, outline, save, separateBackground, duplicateLayer, dirtyChanged, showDiagnostics, selectionChanged }) {
  const picker = panel.querySelector("#layerPicker");
  const name = panel.querySelector("#layerName");
  const fields = panel.querySelector("#layerProperties");
  const textFields = panel.querySelector("#layerTextFields");
  const surfaceHint = panel.querySelector("#layerSurfaceHint");
  const raw = panel.querySelector("#layerCss");
  const apply = panel.querySelector("#layerApply");
  const separate = panel.querySelector("#layerSeparateBackground");
  const duplicate = panel.querySelector("#layerDuplicate");
  const front = panel.querySelector("#layerBringFront"), back = panel.querySelector("#layerSendBack");
  const positionLock = panel.querySelector("#layerPositionLock");
  const inputs = new Map();
  let active = false;
  let previewPending = false;
  let dirty = false;
  let saving = false;
  let request = 0;
  let layers = [];
  let selected = null;
  let clipId = null;
  let drag = null;

  for (const [property, title, unit] of PROPERTIES) {
    const label = document.createElement("label");
    label.textContent = title;
    const input = document.createElement(["visibility", "text-align", "text-transform", "font-style", "text-decoration-line"].includes(property) ? "select" : "input");
    if (property === "visibility") {
      input.add(new Option("Usar estilo da composição", ""));
      input.add(new Option("Visível", "visible"));
      input.add(new Option("Oculta", "hidden"));
    } else if (property === "text-align") {
      for (const [label, value] of [["Usar estilo da composição", ""], ["Esquerda", "left"], ["Centro", "center"], ["Direita", "right"], ["Justificado", "justify"], ["Início", "start"], ["Fim", "end"]]) input.add(new Option(label, value));
    } else if (property === "text-transform") {
      for (const [label, value] of [["Usar estilo da composição", ""], ["Original", "none"], ["Maiúsculas", "uppercase"], ["Minúsculas", "lowercase"], ["Iniciais maiúsculas", "capitalize"]]) input.add(new Option(label, value));
    } else if (property === "font-style" || property === "text-decoration-line") {
      const options = property === "font-style" ? [["Normal", "normal"], ["Itálico", "italic"], ["Oblíquo", "oblique"]] : [["Sem decoração", "none"], ["Sublinhado", "underline"], ["Tachado", "line-through"], ["Sublinhado e tachado", "underline line-through"]];
      input.add(new Option("Usar estilo da composição", ""));
      for (const [label, value] of options) input.add(new Option(label, value));
    } else input.type = "text";
    input.spellcheck = false;
    input.dataset.layerProperty = property;
    label.append(input);
    fields.append(label);
    inputs.set(property, { input, unit });
  }

  function setDirty(value) {
    dirty = value;
    apply.disabled = !dirty || saving;
    panel.querySelector("#layerReset").disabled = !dirty || saving;
    separate.disabled = selected === null || dirty || saving;
    duplicate.disabled = selected === null || dirty || saving;
    front.disabled = back.disabled = selected === null || dirty || saving || previewPending;
    dirtyChanged();
  }

  function elementFor(layer) {
    return layer === null ? null : player.contentDocument?.querySelector("[" + MARKER + '="' + CSS.escape(layer.id) + '"]') ?? null;
  }

  function hasPaint(element) {
    const css = player.contentWindow.getComputedStyle(element);
    if (css.visibility === "hidden" || Number(css.opacity) === 0) return false;
    const layer = layers.find((candidate) => candidate.id === element.getAttribute(MARKER));
    return Boolean(layer?.text.some((part) => part.text.trim())) ||
      element.matches("img,video,canvas,path,rect,circle,ellipse,line,polygon,polyline,text,use") ||
      css.backgroundImage !== "none" || css.backgroundColor !== "rgba(0, 0, 0, 0)" ||
      css.boxShadow !== "none" || parseFloat(css.borderTopWidth) > 0 || parseFloat(css.borderRightWidth) > 0 ||
      parseFloat(css.borderBottomWidth) > 0 || parseFloat(css.borderLeftWidth) > 0;
  }

  function updatePlaceholders() {
    const element = elementFor(selected);
    const computed = element ? player.contentWindow.getComputedStyle(element) : null;
    for (const [property, { input }] of inputs) {
      input.placeholder = computed?.getPropertyValue(property) ?? "";
    }
  }

  function renderFields() {
    const element = elementFor(selected);
    if (element) {
      const original = declarations(selected.style);
      const value = original.getPropertyValue("text-align");
      if (value) element.style.setProperty("text-align", value, original.getPropertyPriority("text-align"));
      else element.style.removeProperty("text-align");
    }
    const style = declarations(selected?.style ?? "");
    positionLock.disabled = selected === null || previewPending;
    positionLock.checked = selected?.positionLocked === true;
    name.disabled = selected === null;
    name.defaultValue = selected?.name ?? "";
    name.value = name.defaultValue;
    fields.hidden = selected === null;
    surfaceHint.hidden = !selected?.surface;
    surfaceHint.textContent = selected?.surface === "canvas" ? "Canvas · desenho editável como um elemento." :
      selected?.surface === "image" ? "Imagem · pixels editáveis como um elemento." : "";
    textFields.replaceChildren(...(selected?.text ?? []).map(part => {
      const { index, text } = part;
      const label = document.createElement("label");
      label.className = "text-field";
      label.textContent = "Texto";
      const field = document.createElement("textarea");
      field.rows = 2;
      field.dataset.index = String(index);
      field.defaultValue = text;
      label.append(field);
      if (part.formatUnsupported) return label;
      const group = document.createElement("div");
      group.append(label, textFormatControls(field, part, edit => submit(undefined, [edit])));
      return group;
    }));
    for (const [property, { input }] of inputs) {
      const current = style.getPropertyValue(styleProperty(property, element));
      if (["visibility", "text-align", "text-transform", "font-style", "text-decoration-line"].includes(property)) {
        input.querySelector("[data-custom]")?.remove();
        if (current && ![...input.options].some((option) => option.value === current)) {
          const option = new Option("Valor existente: " + current, current);
          option.dataset.custom = "true";
          input.add(option);
        }
      }
      input.defaultValue = current;
      input.value = input.defaultValue;
    }
    raw.defaultValue = selected?.style ?? "";
    raw.value = raw.defaultValue;
    raw.disabled = selected === null;
    updatePlaceholders();
    paint();
  }

  function pick(id) {
    selected = layers.find((layer) => layer.id === id) ?? null;
    picker.value = selected?.id ?? "";
    selectionChanged(selected?.id ?? null);
    showDiagnostics([]);
    setDirty(false);
    renderFields();
  }

  async function refresh() {
    if (!active || dirty || drag || saving) return;
    const latest = ++request;
    try {
      const response = await fetch("/api/layers", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      if (request !== latest || !active || dirty || drag || saving) return;
      const next = payload.layers;
      const changed = next.length !== layers.length || next.some((layer, index) =>
        layer.id !== layers[index].id || layer.label !== layers[index].label || layer.depth !== layers[index].depth);
      layers = next;
      previewPending = false;
      positionLock.disabled = selected === null;
      front.disabled = back.disabled = selected === null || dirty || saving;
      if (changed || picker.options.length === 0) {
        const options = layers.map((layer) => new Option("— ".repeat(layer.depth) + layer.label, layer.id));
        picker.replaceChildren(new Option("Selecione uma camada", ""), ...options);
      }
      const old = selected;
      const match = old === null ? null : layers.find((layer) => layer.id === old.id && layer.sourceId === old.sourceId);
      if (old !== null && (!match || old.revision !== match.revision)) {
        // IDs legados são posições na árvore, que podem apontar para outro elemento após edição externa.
        pick("");
        showDiagnostics([{ severity: "error", message: "O arquivo da camada mudou. Selecione novamente a camada antes de editar." }]);
        return;
      }
      if (match && old !== null && old.style === match.style && old.text.length === match.text.length &&
        old.text.every((part, index) => part.index === match.text[index].index && part.text === match.text[index].text)) {
        // O preview também recarrega depois de uma edição em outra camada: não substitua campos em uso.
        selected = match;
        positionLock.checked = match.positionLocked;
        name.defaultValue = match.name;
        name.value = match.name;
        picker.value = match.id;
        updatePlaceholders();
        paint();
      } else {
        pick(match?.id ?? layers.find((layer) => clipId !== null && layer.clipId === clipId)?.id ?? "");
      }
    } catch (error) {
      if (request === latest && active) showDiagnostics([{ severity: "error", message: "Camadas indisponíveis: " + error.message }]);
    }
  }

  function sync(id) {
    const changed = clipId !== id;
    clipId = id;
    if (!active || !changed || dirty || saving) return;
    pick(layers.find((layer) => id !== null && layer.clipId === id)?.id ?? "");
    refresh();
  }

  function scale() {
    const area = overlay.getBoundingClientRect();
    return { area, x: area.width / player.offsetWidth, y: player.getBoundingClientRect().height / player.offsetHeight };
  }

  function paint() {
    if (!active) return;
    const element = elementFor(selected);
    const rect = element?.getBoundingClientRect();
    const { x, y } = scale();
    const bar = player.contentDocument?.querySelector("[data-ff-ui]");
    if (bar) overlay.style.bottom = (bar.getBoundingClientRect().height * y) + "px";
    outline.hidden = !rect || rect.width <= 0 || rect.height <= 0;
    if (!outline.hidden) {
      outline.style.left = rect.left * x + "px";
      outline.style.top = rect.top * y + "px";
      outline.style.width = rect.width * x + "px";
      outline.style.height = rect.height * y + "px";
    }
  }

  async function persist(style, text = [], layerName, positionLocked, textFormat) {
    if (saving || selected === null) return false;
    const draftFields = () => [name, raw, ...inputs.values()].map((field) => field.input ?? field)
      .concat([...textFields.querySelectorAll("textarea")]);
    const sentFields = draftFields().map((field) => field.value);
    saving = true;
    apply.disabled = true;
    panel.setAttribute("aria-busy", "true");
    try {
      const changes = { id: selected.id, revision: selected.revision };
      if (layerName !== undefined) changes.name = layerName;
      if (positionLocked !== undefined) changes.positionLocked = positionLocked;
      if (style !== undefined) changes.style = style;
      if (text.length > 0) changes.text = text;
      if (textFormat?.length) changes.textFormat = textFormat;
      const revision = await save(changes);
      if (revision === null) return false;
      for (const layer of layers) {
        if (layer.sourceId === selected.sourceId) layer.revision = revision;
        if (layer.id === selected.id) {
          if (positionLocked !== undefined) layer.positionLocked = positionLocked;
          if (style !== undefined) layer.style = style;
          if (text.length > 0) layer.text = layer.text.map(part => ({ ...part, text: text.find(edit => edit.index === part.index)?.text ?? part.text }));
        }
      }
      const laterFields = draftFields().map((field, index) => field.value !== sentFields[index] ? field.value : null);
      setDirty(false);
      renderFields();
      const currentFields = draftFields();
      laterFields.forEach((value, index) => { if (value !== null && currentFields[index]) currentFields[index].value = value; });
      if (laterFields.some((value) => value !== null)) setDirty(true);
    } finally {
      saving = false;
      setDirty(dirty);
      panel.removeAttribute("aria-busy");
    }
    await refresh();
    return true;
  }

  async function orderLayer(direction) {
    if (!selected || dirty || saving || previewPending) return;
    const element = elementFor(selected), view = player.contentWindow;
    const parent = element?.parentElement;
    if (!element?.style || !parent || !view) return;
    const animationsFor = target => view.__ff?.animationsFor ? view.__ff.animationsFor(target) : target.getAnimations();
    const css = view.getComputedStyle(element), parentDisplay = view.getComputedStyle(parent).display;
    if (css.position === "static" && !["flex", "inline-flex", "grid", "inline-grid"].includes(parentDisplay)) {
      showDiagnostics([{ severity: "error", message: "Esta camada não aceita ordem de sobreposição na posição atual. Ajuste sua posição antes de reordenar." }]); return;
    }
    if (animationsFor(element).some(animation => animation.effect?.getKeyframes?.().some(frame => Object.hasOwn(frame, "zIndex") || Object.hasOwn(frame, "z-index")))) {
      showDiagnostics([{ severity: "error", message: "A ordem desta camada está animada. Ajuste a animação antes de reordenar." }]); return;
    }
    const indices = [...parent.children].map(sibling => {
      const value = view.getComputedStyle(sibling).zIndex;
      return value === "auto" ? 0 : Number(value);
    });
    for (const sibling of parent.children) {
      if (sibling === element) continue;
      const animated = animationsFor(sibling).filter(animation => animation.effect?.getKeyframes?.().some(frame => Object.hasOwn(frame, "zIndex") || Object.hasOwn(frame, "z-index")));
      if (!animated.length) continue;
      const effect = animated[0].effect, frames = effect.getKeyframes();
      const timing = effect.getTiming();
      const boundedEasing = value => ["linear", "ease", "ease-in", "ease-out", "ease-in-out"].includes(value);
      const finiteUnfilled = Number.isFinite(timing.iterations) && timing.iterations > 0 && ["none", "backwards"].includes(timing.fill);
      const persistent = timing.iterations === Infinity || (Number.isFinite(timing.iterations) && timing.iterations > 0 && ["forwards", "both"].includes(timing.fill));
      const originalBefore = timing.delay > 0 && !["backwards", "both"].includes(timing.fill);
      const values = frames.map(frame => {
        const value = frame.zIndex ?? frame["z-index"];
        return typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : NaN;
      });
      if (animated.length !== 1 || !(animated[0] instanceof view.CSSAnimation) || effect.composite !== "replace" || (effect.iterationComposite && effect.iterationComposite !== "replace") || !boundedEasing(timing.easing) || !(persistent || finiteUnfilled) || !Number.isFinite(timing.delay) || timing.endDelay !== 0 || !Number.isFinite(timing.duration) || !(timing.duration > 0) || frames.length < 2 || frames[0].computedOffset !== 0 || frames.at(-1).computedOffset !== 1 || frames.some(frame => !boundedEasing(frame.easing) || (frame.composite && frame.composite !== "replace" && frame.composite !== "auto")) || values.some(value => !Number.isSafeInteger(value))) {
        showDiagnostics([{ severity: "error", message: "A ordem de uma camada irmã está animada e seus limites não podem ser determinados com segurança." }]); return;
      }
      if (finiteUnfilled || originalBefore) {
        const animation = animated[0], current = animation.currentTime, activeDuration = effect.getComputedTiming().activeDuration;
        if (animation.playState !== "paused" || typeof current !== "number" || !Number.isFinite(current) || (!originalBefore && !Number.isFinite(activeDuration))) {
          showDiagnostics([{ severity: "error", message: "A ordem de uma camada irmã está animada e seus limites não podem ser determinados com segurança." }]); return;
        }
        let original;
        try {
          animation.currentTime = originalBefore ? 0 : timing.delay + activeDuration + 1;
          const value = view.getComputedStyle(sibling).zIndex;
          original = value === "auto" ? 0 : Number(value);
        } finally { animation.currentTime = current; }
        if (!Number.isSafeInteger(original)) {
          showDiagnostics([{ severity: "error", message: "Não foi possível determinar a ordem original da camada irmã." }]); return;
        }
        values.push(original);
      }
      indices.push(...values);
    }
    if (indices.some(value => !Number.isSafeInteger(value))) {
      showDiagnostics([{ severity: "error", message: "Não foi possível determinar a ordem das camadas irmãs." }]); return;
    }
    const extreme = indices.reduce((value, index) => direction > 0 ? Math.max(value, index) : Math.min(value, index), direction > 0 ? -Infinity : Infinity);
    const next = extreme + direction;
    if (!Number.isSafeInteger(next) || Math.abs(next) > 2147483646) {
      showDiagnostics([{ severity: "error", message: "A ordem das camadas atingiu o limite. Ajuste os valores existentes." }]); return;
    }
    const prior = element.style.getPropertyValue("z-index"), priority = element.style.getPropertyPriority("z-index");
    element.style.setProperty("z-index", String(next), priority);
    const effective = view.getComputedStyle(element).zIndex;
    if (prior) element.style.setProperty("z-index", prior, priority); else element.style.removeProperty("z-index");
    if (effective !== String(next)) {
      showDiagnostics([{ severity: "error", message: "A ordem não pode ser alterada porque outro estilo ou animação prevalece." }]); return;
    }
    showDiagnostics([]);
    await persist(patchDeclaration(selected.style, "z-index", String(next), priority));
  }
  front.addEventListener("click", () => orderLayer(1));
  back.addEventListener("click", () => orderLayer(-1));

  function submit(event, textFormat) {
    event?.preventDefault();
    if ((!dirty && !textFormat?.length) || !selected) return;
    const rawChanged = raw.value !== raw.defaultValue;
    const style = declarations(raw.value);
    let styleText = raw.value;
    const element = elementFor(selected);
    const invalid = [];
    let editedStyle = false;
    for (const [property, { input, unit }] of inputs) {
      if (input.value === input.defaultValue) continue;
      let value = input.value.trim();
      if (unit && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && value !== "0") value += unit;
      const name = styleProperty(property, element);
      const invalidOpacity = name === "--ff-layer-opacity" && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1);
      if (value !== "" && (!CSS.supports(property, value) || invalidOpacity)) {
        invalid.push({ severity: "error", message: input.parentElement.textContent + ": valor CSS inválido." });
        continue;
      }
      const priority = style.getPropertyPriority(name);
      style.removeProperty(name);
      if (value !== "") style.setProperty(name, value, priority);
      styleText = patchDeclaration(styleText, name, value, priority);
      editedStyle = true;
    }
    if (invalid.length) {
      showDiagnostics(invalid);
      return;
    }
    const text = [...textFields.querySelectorAll("textarea")].filter((field) => field.value !== field.defaultValue)
      .map((field) => ({ index: Number(field.dataset.index), original: field.defaultValue, text: field.value }));
    const layerName = name.value !== name.defaultValue ? name.value : undefined;
    if (!editedStyle && !rawChanged && text.length === 0 && layerName === undefined && !textFormat?.length) {
      setDirty(false);
      if (previewPending) refresh();
      return;
    }
    return persist(editedStyle ? styleText : rawChanged ? raw.value : undefined, text, layerName, undefined, textFormat);
  }

  function pointerDown(event) {
    if (event.button !== 0 || saving || dirty || previewPending) return;
    const { area, x, y } = scale();
    if (!(x > 0 && y > 0)) return;
    const corner = event.altKey ? null : event.target.closest("[data-corner]")?.dataset.corner ?? null;
    const hits = player.contentDocument?.elementsFromPoint((event.clientX - area.left) / x, (event.clientY - area.top) / y)
      .map((element) => element.closest("[" + MARKER + "]")).filter(Boolean) ?? [];
    const distinct = [...new Set(hits)];
    const behind = event.altKey ? distinct.indexOf(elementFor(selected)) + 1 : 0;
    const hit = event.altKey ? distinct[behind % distinct.length] : distinct.find(hasPaint) ?? distinct[0];
    const id = corner === null ? hit?.getAttribute(MARKER) : selected?.id;
    if (!id) return;
    event.preventDefault();
    button.focus({ preventScroll: true });
    if (selected?.id !== id) pick(id);
    if (!selected || event.altKey || selected.positionLocked) return;
    const element = elementFor(selected);
    if (!element?.style) return;
    const computed = player.contentWindow.getComputedStyle(element);
    let scaleX = 1, scaleY = 1, unsupported = false;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const css = player.contentWindow.getComputedStyle(parent);
      const matrix = new DOMMatrixReadOnly(css.transform === "none" ? undefined : css.transform);
      const axes = css.scale === "none" ? [1] : css.scale.trim().split(/\s+/)
        .map(value => value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : Number(value));
      const [horizontal, vertical = horizontal, depth = 1] = axes;
      if (!matrix.is2D || matrix.b !== 0 || matrix.c !== 0 || matrix.a <= 0 || matrix.d <= 0 ||
          css.rotate !== "none" || depth !== 1 || !(horizontal > 0) || !(vertical > 0) || css.perspective !== "none" ||
          (css.zoom !== "normal" && css.zoom !== "1")) unsupported = true;
      scaleX *= matrix.a * horizontal; scaleY *= matrix.d * vertical;
    }
    const ownMatrix = new DOMMatrixReadOnly(computed.transform === "none" ? undefined : computed.transform);
    const animations = element.getAnimations();
    const animatedTransform = animations.some((animation) => animation.effect?.getKeyframes?.().some((frame) =>
      ["transform", "translate", "scale"].some((name) => Object.hasOwn(frame, name)))) ||
      (animations.length > 0 && element.hasAttribute("data-enter") && (computed.translate !== "none" || computed.scale !== "none"));
    const animatedRotation = animations.some((animation) => animation.effect?.getKeyframes?.().some((frame) => Object.hasOwn(frame, "rotate")));
    if (animatedRotation) unsupported = true;
    let resizeProbe = null;
    let positionedMove = animatedTransform && !declarations(selected.style).transform && computed.rotate === "none" &&
      ownMatrix.is2D && ownMatrix.b === 0 && ownMatrix.c === 0 && ownMatrix.a > 0 && ownMatrix.d > 0 && computed.position === "absolute" &&
      /^-?[\d.]+px$/.test(computed.left) && /^-?[\d.]+px$/.test(computed.top);
    if (positionedMove) {
      // Testa o par de bordas no layout real antes de gravar pixels fixos.
      const names = ["left", "right", "top", "bottom"];
      const values = Object.fromEntries(names.map((name) => [name, parseFloat(computed[name])]));
      const saved = names.map((name) => [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
      const rect = element.getBoundingClientRect();
      for (const name of names) element.style.setProperty(name, px(values[name] + (name === "left" || name === "top" ? 1 : -1)), element.style.getPropertyPriority(name));
      const probe = element.getBoundingClientRect();
      positionedMove = computed.direction === "ltr" && computed.writingMode === "horizontal-tb" &&
        names.every((name) => Number.isFinite(values[name])) &&
        Math.abs(probe.width - rect.width) < 0.01 && Math.abs(probe.height - rect.height) < 0.01 &&
        Math.abs(probe.x - rect.x - scaleX) < 0.01 && Math.abs(probe.y - rect.y - scaleY) < 0.01;
      for (const [name, value, priority] of saved) {
        if (value) element.style.setProperty(name, value, priority); else element.style.removeProperty(name);
      }
      if (animations.some((animation) => animation.effect?.getKeyframes?.().some((frame) =>
        ["left", "top", "right", "bottom", "inset", "width", "height"].some((name) => Object.hasOwn(frame, name))))) positionedMove = false;
      if (positionedMove && corner !== null) {
        // Mede o efeito da origem (inclusive percentual) e da escala no retângulo visual.
        const dims = ["width", "height"];
        const prior = dims.map((name) => [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
        const w = parseFloat(computed.width), h = parseFloat(computed.height);
        element.style.setProperty("width", px(w)); element.style.setProperty("height", px(h));
        const baseRect = element.getBoundingClientRect();
        element.style.setProperty("width", px(w + 10));
        const wr = element.getBoundingClientRect();
        element.style.setProperty("width", px(w)); element.style.setProperty("height", px(h + 10));
        const hr = element.getBoundingClientRect();
        resizeProbe = { wx: (wr.x - baseRect.x) / 10, ww: (wr.width - baseRect.width) / 10,
          hy: (hr.y - baseRect.y) / 10, hh: (hr.height - baseRect.height) / 10 };
        positionedMove = Math.abs(baseRect.x - rect.x) < .05 && Math.abs(baseRect.y - rect.y) < .05 &&
          Math.abs(baseRect.width - rect.width) < .05 && Math.abs(baseRect.height - rect.height) < .05 &&
          Math.abs(wr.y - baseRect.y) < .05 && Math.abs(hr.x - baseRect.x) < .05 &&
          resizeProbe.ww > .01 && resizeProbe.hh > .01 && Number.isFinite(w * h);
        for (const [name, value, priority] of prior) {
          if (value) element.style.setProperty(name, value, priority); else element.style.removeProperty(name);
        }
      }
    }
    if (!positionedMove && (animatedTransform || computed.rotate !== "none" || computed.scale !== "none" ||
        (corner !== null && (!ownMatrix.is2D || ownMatrix.a !== 1 || ownMatrix.b !== 0 || ownMatrix.c !== 0 || ownMatrix.d !== 1)) ||
        (computed.transform !== "none" && !declarations(selected.style).transform))) unsupported = true;
    if (unsupported || !Number.isFinite(scaleX * scaleY) || scaleX * scaleY === 0) {
      showDiagnostics([{ severity: "error", message: "Este gesto não preserva a geometria desta camada transformada. Edite os valores no inspetor." }]);
      return;
    }
    const base = declarations(selected.style).transform || computed.transform;
    const shift = /^translate\(([+\d.-]+)px,\s*([+\d.-]+)px\)\s*/.exec(base);
    drag = {
      element, corner, x: x * scaleX, y: y * scaleY, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      tx: shift ? Number(shift[1]) : 0, ty: shift ? Number(shift[2]) : 0,
      transform: shift ? base.slice(shift[0].length) : base === "none" ? "" : base,
      width: parseFloat(computed.width) || element.getBoundingClientRect().width,
      height: parseFloat(computed.height) || element.getBoundingClientRect().height,
      inline: computed.display === "inline", saved: new Map(), changes: {},
      positionedMove, resizeProbe, parentScaleX: scaleX, parentScaleY: scaleY, left: parseFloat(computed.left), right: parseFloat(computed.right), top: parseFloat(computed.top), bottom: parseFloat(computed.bottom),
    };
    overlay.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const sx = event.clientX - drag.clientX;
    const sy = event.clientY - drag.clientY;
    if (Math.hypot(sx, sy) < 2 && Object.keys(drag.changes).length === 0) return;
    const dx = sx / drag.x;
    const dy = sy / drag.y;
    const changes = {};
    if (drag.inline) changes.display = "inline-block";
    let tx = dx;
    let ty = dy;
    if (drag.corner !== null && !drag.positionedMove) {
      const west = drag.corner.includes("w");
      const north = drag.corner.includes("n");
      let width = Math.max(1, drag.width + (west ? -dx : dx));
      let height = Math.max(1, drag.height + (north ? -dy : dy));
      if (panel.querySelector("#layerAspectLock").checked && drag.width > 0 && drag.height > 0) {
        const dw = (west ? -dx : dx) / drag.width;
        const dh = (north ? -dy : dy) / drag.height;
        const factor = Math.max(1 / drag.width, 1 / drag.height, 1 + (Math.abs(dw) >= Math.abs(dh) ? dw : dh));
        width = drag.width * factor;
        height = drag.height * factor;
      }
      changes.width = px(width);
      changes.height = px(height);
      tx = west ? drag.width - width : 0;
      ty = north ? drag.height - height : 0;
    }
    if (drag.positionedMove && drag.corner !== null) {
      const west = drag.corner.includes("w"), north = drag.corner.includes("n");
      let dw = (west ? -dx : dx) * drag.parentScaleX / drag.resizeProbe.ww;
      let dh = (north ? -dy : dy) * drag.parentScaleY / drag.resizeProbe.hh;
      if (panel.querySelector("#layerAspectLock").checked) {
        const factor = Math.max(1 / drag.width, 1 / drag.height, 1 + (Math.abs(dw / drag.width) >= Math.abs(dh / drag.height) ? dw / drag.width : dh / drag.height));
        dw = drag.width * (factor - 1); dh = drag.height * (factor - 1);
      }
      dw = Math.max(1 - drag.width, dw); dh = Math.max(1 - drag.height, dh);
      changes.width = px(drag.width + dw); changes.height = px(drag.height + dh);
      changes.left = px(drag.left - (drag.resizeProbe.wx + (west ? drag.resizeProbe.ww : 0)) * dw / drag.parentScaleX);
      changes.top = px(drag.top - (drag.resizeProbe.hy + (north ? drag.resizeProbe.hh : 0)) * dh / drag.parentScaleY);
    } else if (drag.positionedMove) {
      changes.left = px(drag.left + dx);
      changes.right = px(drag.right - dx);
      changes.top = px(drag.top + dy);
      changes.bottom = px(drag.bottom - dy);
    } else if (tx !== 0 || ty !== 0 || Object.hasOwn(drag.changes, "transform")) {
      changes.transform = `translate(${px(drag.tx + tx)}, ${px(drag.ty + ty)})${drag.transform ? " " + drag.transform : ""}`;
    }
    const style = drag.element.style;
    for (const [name, value] of Object.entries(changes)) {
      if (!drag.saved.has(name)) drag.saved.set(name, [style.getPropertyValue(name), style.getPropertyPriority(name)]);
      style.setProperty(name, value, drag.saved.get(name)[1]);
    }
    drag.changes = changes;
    paint();
  }

  function pointerEnd(event) {
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const { element, saved, changes } = drag;
    drag = null;
    const restore = () => {
      for (const [name, [value, priority]] of saved) {
        if (value === "") element.style.removeProperty(name);
        else element.style.setProperty(name, value, priority);
      }
      paint();
    };
    if (event.type === "pointerup" && saved.size > 0 && selected !== null) {
      const style = declarations(selected.style);
      let styleText = selected.style;
      for (const [name, value] of Object.entries(changes)) styleText = patchDeclaration(styleText, name, value, style.getPropertyPriority(name));
      persist(styleText).then((ok) => { if (!ok) restore(); });
    } else restore();
  }

  button.addEventListener("click", () => {
    if (saving || dirty || drag) return;
    active = !active;
    button.setAttribute("aria-pressed", String(active));
    overlay.hidden = !active;
    panel.hidden = !active;
    if (active) {
      panel.parentElement.scrollTop = 0;
      const play = player.contentDocument?.querySelector("[data-ff-play]");
      if (play?.textContent === "pause") play.click();
      refresh();
    }
  });
  picker.addEventListener("change", () => {
    if (dirty || saving) {
      picker.value = selected?.id ?? "";
      return;
    }
    pick(picker.value);
  });
  positionLock.addEventListener("change", () => {
    if (!selected || saving || drag) { renderFields(); return; }
    if (dirty) { positionLock.checked = selected.positionLocked; return; }
    const value = positionLock.checked;
    persist(undefined, [], undefined, value).then((ok) => { if (!ok) renderFields(); });
  });
  panel.addEventListener("input", (event) => {
    if (event.target.closest?.(".text-format-controls")) return;
    if (event.target.dataset.layerProperty === "text-align") {
      const element = elementFor(selected);
      if (element) {
        const original = declarations(selected.style);
        const value = event.target.value;
        if (value) element.style.setProperty("text-align", value, original.getPropertyPriority("text-align"));
        else element.style.removeProperty("text-align");
      }
    }
    if (event.target.matches("input, textarea, select[data-layer-property]") && event.target.id !== "layerAspectLock" && event.target.id !== "layerPositionLock") setDirty(true);
  });
  panel.addEventListener("submit", submit);
  panel.querySelector("#layerReset").addEventListener("click", () => {
    if (!saving) {
      pick(selected?.id ?? "");
      if (previewPending) refresh();
    }
  });
  duplicate.addEventListener("click", async () => {
    if (!selected || dirty || saving || drag) return;
    const layer = selected;
    saving = true;
    setDirty(false);
    try { await duplicateLayer({ id: layer.id, revision: layer.revision }); }
    finally { saving = false; setDirty(false); }
  });
  separate.addEventListener("click", async () => {
    if (!selected || dirty || saving || drag) return;
    const layer = selected;
    saving = true;
    setDirty(false);
    try {
      const ok = await separateBackground({ id: layer.id, revision: layer.revision });
      if (!ok) return;
      selected = null;
      saving = false;
      await refresh();
      const match = /^(.*?)(\d+)$/.exec(layer.id);
      const ordinal = match ? Number(match[2]) : NaN;
      if (Number.isSafeInteger(ordinal) && Number.isSafeInteger(ordinal + 1)) pick(match[1] + String(ordinal + 1));
    } finally { saving = false; setDirty(false); }
  });
  overlay.addEventListener("pointerdown", pointerDown);
  overlay.addEventListener("pointermove", pointerMove);
  overlay.addEventListener("pointerup", pointerEnd);
  overlay.addEventListener("pointercancel", pointerEnd);
  player.addEventListener("load", () => {
    previewPending = true;
    positionLock.disabled = true;
    front.disabled = back.disabled = true;
    refresh();
  });
  async function select(layer) {
    if (dirty || saving || drag) return;
    if (!active) button.click();
    await refresh();
    if (layers.some((item) => item.id === layer.id && item.sourceId === layer.sourceId && item.revision === layer.revision)) pick(layer.id);
    else { pick(""); showDiagnostics([{ severity: "error", message: "O arquivo da camada mudou. Selecione novamente após atualizar a timeline." }]); }
  }
  return { sync, refresh, paint, select, dirty: () => dirty };
}
