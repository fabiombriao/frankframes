// FrankFrames — proprietário. Ver LICENSE na raiz.
export function setupBrandPanel(studio) {
  const get = id => document.getElementById(id);
  const dialog = get("brandDialog");
  const kitSelect = get("brandKitSelect");
  const assetSelect = get("brandAssetSelect");
  const kind = get("brandAssetKind");
  const name = get("brandAssetName");
  const origin = get("brandAssetOrigin");
  const font = get("brandAssetFont");
  const shape = get("brandAssetShape");
  const color = get("brandAssetColor");
  const textColor = get("brandAssetTextColor");
  const title = get("brandAssetText");
  const image = get("brandAssetSource");
  const imageFile = get("brandImageFile");
  const diagnostics = get("brandDiagnostics");
  const categories = { color: "Cor", font: "Fonte", shape: "Forma", sticker: "Adesivo", template: "Modelo de título" };
  let kits = [];
  let fonts = [];
  let images = [];
  let active = "";
  let editing = "";
  let busy = false;
  const kit = () => kits.find(record => record.id === active);
  const item = () => kit()?.assets.find(record => record.id === editing);
  const endpoint = () => "/api/brand/kits/" + encodeURIComponent(active);
  const info = message => studio.diagnostics(diagnostics, message ? [{ severity: "info", message }] : []);
  function controls() {
    const saved = Boolean(item());
    kind.disabled = busy || saved;
    for (const id of ["brandNewKit", "brandReload", "brandSaveKit", "brandNewAsset", "brandSaveAsset", "brandImportImage", "brandKitSelect", "brandAssetSelect"]) {
      get(id).disabled = busy;
    }
    get("brandInsert").disabled = busy || !saved;
    get("brandDeleteAsset").disabled = busy || !saved;
    get("brandAssets").hidden = !kit();
    for (const field of dialog.querySelectorAll("[data-brand-kind]")) field.hidden = !field.dataset.brandKind.split(",").includes(kind.value);
  }
  function updateImages(selected = "") {
    const original = item();
    image.replaceChildren(new Option(original?.kind === "sticker" ? "Manter " + original.sourceName : "Escolha uma imagem", ""));
    for (const src of images) image.append(new Option(src, src));
    image.value = images.includes(selected) ? selected : "";
  }
  function preview(asset) {
    const view = get("brandPreview");
    view.replaceChildren();
    if (!asset) return;
    if (asset.kind === "sticker") {
      const thumbnail = document.createElement("img");
      thumbnail.src = endpoint() + "/assets/" + encodeURIComponent(asset.id) + "/image";
      thumbnail.alt = asset.name;
      view.append(thumbnail);
    } else if (asset.kind === "color" || asset.kind === "shape" || asset.kind === "template") {
      const swatch = document.createElement("div");
      swatch.className = "brand-swatch";
      swatch.style.backgroundColor = asset.color;
      if (asset.shape === "ellipse") swatch.style.borderRadius = "50%";
      if (asset.shape === "rounded") swatch.style.borderRadius = "12%";
      swatch.setAttribute("aria-hidden", "true");
      view.append(swatch);
    }
    const label = document.createElement("span");
    label.textContent = asset.kind === "font" ? asset.family : asset.name;
    if (asset.kind === "font" || asset.kind === "template") label.style.fontFamily = asset.family;
    view.append(label);
  }
  function showAsset(id = "") {
    editing = id;
    const asset = item();
    assetSelect.value = asset?.id ?? "";
    kind.value = asset?.kind ?? "color";
    name.value = asset?.name ?? "";
    origin.value = asset?.origin ?? "";
    color.value = asset?.color ?? kit()?.assets.find(record => record.kind === "color")?.color ?? "#0f1b2d";
    textColor.value = asset?.textColor ?? "#ffffff";
    shape.value = asset?.shape ?? "rectangle";
    title.value = asset?.text ?? "";
    const firstFont = fonts.find(option => option.available)?.name;
    font.value = asset?.family ?? kit()?.assets.find(record => record.kind === "font")?.family ?? firstFont ?? "";
    updateImages();
    preview(asset);
    controls();
  }
  function showKit(id = "", asset = "") {
    active = id;
    const selected = kit();
    kitSelect.value = selected?.id ?? "";
    get("brandKitName").value = selected?.name ?? "";
    get("brandKitOrigin").value = selected?.origin ?? "";
    assetSelect.replaceChildren(new Option("Novo ativo", ""));
    for (const item of selected?.assets ?? []) assetSelect.append(new Option(categories[item.kind] + " · " + item.name, item.id));
    showAsset(asset);
  }
  function syncKits(id, assetId) {
    kitSelect.replaceChildren(new Option("Novo kit", ""));
    for (const kit of kits) kitSelect.append(new Option(kit.name, kit.id));
    showKit(id, assetId);
  }
  async function loadImages() {
    const response = await fetch("/api/library", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Falha ao abrir a biblioteca de imagens.");
    images = data.filter(item => item.kind === "img" && item.available && /\.(?:png|jpe?g|webp|gif)$/i.test(item.src)).map(item => item.src);
  }
  async function reload() {
    return perform(async () => {
      const response = await fetch("/api/brand/kits", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Falha ao abrir kits.");
      kits = data.kits;
      fonts = data.fonts;
      font.replaceChildren(new Option("Escolha uma família", ""));
      for (const family of fonts) {
        const option = new Option(family.name + (family.available ? "" : " (indisponível)"), family.name);
        option.disabled = !family.available;
        font.append(option);
      }
      await loadImages();
      syncKits(kits.some(kit => kit.id === active) ? active : kits[0]?.id ?? "", editing);
    });
  }
  async function perform(task) {
    if (busy) return;
    busy = true;
    info("");
    controls();
    try { await task(); }
    catch (error) { studio.diagnostics(diagnostics, [{ severity: "error", message: error.message }]); }
    finally { busy = false; controls(); }
  }
  async function save(path, body, message) {
    const result = await studio.mutate("POST", path, body);
    if (!result.ok) {
      studio.diagnostics(diagnostics, result.diagnostics);
      return;
    }
    const updated = result.payload.kit;
    kits = kits.filter(kit => kit.id !== updated.id).concat(updated).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    syncKits(updated.id, result.payload.asset?.id);
    info(message);
  }
  get("brandButton").onclick = () => {
    if (!dialog.open) dialog.show();
    void reload();
  };
  get("brandClose").onclick = () => dialog.close();
  get("brandReload").onclick = reload;
  get("brandNewKit").onclick = () => { showKit(); info(""); get("brandKitName").focus(); };
  kitSelect.onchange = () => { showKit(kitSelect.value); info(""); };
  get("brandNewAsset").onclick = () => { showAsset(); info(""); name.focus(); };
  assetSelect.onchange = () => { showAsset(assetSelect.value); info(""); };
  kind.onchange = controls;
  get("brandImportImage").onclick = () => imageFile.click();
  imageFile.onchange = () => {
    const file = imageFile.files?.[0];
    imageFile.value = "";
    if (!file) return;
    void perform(async () => {
      const response = await fetch("/api/media?libraryOnly=1&name=" + encodeURIComponent(file.name), { method: "POST", body: file });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Falha ao importar imagem.");
      await loadImages();
      updateImages(payload.src);
      info("Imagem pronta para cadastro.");
    });
  };
  get("brandKitForm").onsubmit = event => {
    event.preventDefault();
    void perform(() => save(active ? endpoint() : "/api/brand/kits", {
      revision: kit()?.revision, name: get("brandKitName").value, origin: get("brandKitOrigin").value,
    }, "Kit salvo."));
  };
  get("brandAssetForm").onsubmit = event => {
    event.preventDefault();
    const selected = kit();
    if (!selected) return;
    const asset = { id: item()?.id, kind: kind.value, name: name.value, origin: origin.value,
      color: color.value, textColor: textColor.value, shape: shape.value, family: font.value, text: title.value,
      source: image.value || undefined };
    void perform(() => save(endpoint() + "/assets", { revision: selected.revision, asset }, "Ativo salvo."));
  };
  get("brandDeleteAsset").onclick = () => {
    const selected = item();
    if (selected) void perform(() => save(endpoint() + "/assets/" + selected.id + "/delete", { revision: kit().revision }, "Ativo removido do kit."));
  };
  get("brandInsert").onclick = () => {
    const selected = item();
    if (!selected) return;
    const revision = kit().revision;
    const path = endpoint() + "/assets/" + selected.id + "/insert";
    void perform(() => studio.run(async () => {
      const result = await studio.mutate("POST", path, { revision, ...studio.insertionContext() });
      if (!result.ok) { studio.diagnostics(diagnostics, result.diagnostics); return; }
      await studio.inserted(result.payload);
      info("Ativo inserido no playhead.");
    }));
  };
}
