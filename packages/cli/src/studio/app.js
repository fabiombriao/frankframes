import { MAX_PX_PER_FRAME, chooseStep, clampZoom, lastFrameTime, isFrameLevel, nextTrack, peakSlice, pxSpan, roundToFrame, snap as snapTarget, snapMove, snapToFrame, tickLabel, trackGroup, trackRows, zoomAround } from "/timeline-math.js";
import { initialTransitionDuration, keyframeMarks, keyframePropsFor, renderKeyframeSection, renderMotionSection, renderTransitionSection, transitionParams, transitionPartner } from "/motion.js";
import { compositionFields, compositionPatch, pastEndNotice } from "/composition.js";
import { activeCueIndices, captionFrame, captionMatches, captionsSrt, captionsSrtCanReimport, displayNumber, numericChanges, quickAudioFades } from "/inspector.js";
import { fitPlayerBox, playerViewport } from "/player-fit.js";
import { createLayerEditor } from "/layers.js";
import { setupBrandPanel } from "/brand.js";
import { setupProjectsPanel } from "/projects.js";
import { textFormatControls } from "/text-format.js";
import { setupTranscriptReview } from "/transcript-review.js";
import { clipSourceTimeAt, clipTimelineTimeAt } from "/speed-math.js";
import { setupSpeedEditor } from "/speed-editor.js";
import { setupColorEditor } from "/color-editor.js";
import { setupOverlayEditor } from "/overlay-editor.js";

(() => {
  "use strict";

  /* Passo das setas ao mover o clip selecionado. */
  const NUDGE = 0.05;
  /* Ímã (EDT-44): distância em px da tela até onde a borda gruda. O limiar em segundos é SNAP_PX / pxPerSecond. */
  const SNAP_PX = 8;
  const MIN_DURATION = 0.1;
  /* Passo do zoom da timeline. */
  const ZOOM_STEP = 1.15;
  const FRAME_POLL_MS = 100;
  const TRANSITION_DRAG_TYPE = "application/x-frankframes-transition";

  const fileNameEl = document.getElementById("fileName");
  const totalDurationEl = document.getElementById("totalDuration");
  const compositionFpsEl = document.getElementById("compositionFps");
  const durationKindEl = document.getElementById("durationKind");
  const compositionButton = document.getElementById("compositionButton");
  const compositionForm = document.getElementById("compositionForm");
  const compositionIdEl = document.getElementById("compositionId");
  const compDuration = document.getElementById("compDuration");
  const compDerived = document.getElementById("compDerived");
  const compSizePreset = document.getElementById("compSizePreset");
  const compWidth = document.getElementById("compWidth");
  const compHeight = document.getElementById("compHeight");
  const compFps = document.getElementById("compFps");
  const compositionNote = document.getElementById("compositionNote");
  const compositionFormDiagnostics = document.getElementById("compositionFormDiagnostics");
  const endNotice = document.getElementById("endNotice");
  const endNoticeText = document.getElementById("endNoticeText");
  const endNoticeButton = document.getElementById("endNoticeButton");
  const connectionEl = document.getElementById("connection");
  const player = document.getElementById("player");
  const playerPanel = document.getElementById("playerPanel");
  const playerFrame = document.getElementById("playerFrame");
  const playerScroll = document.getElementById("playerScroll");
  const playerZoom = document.getElementById("playerZoom");
  const inspector = document.getElementById("inspector");
  const inspectorEmpty = document.getElementById("inspectorEmpty");
  const clipTagEl = document.getElementById("clipTag");
  const clipIdEl = document.getElementById("clipId");
  const fieldLabel = document.getElementById("fieldLabel");
  const clipBrandOrigin = document.getElementById("clipBrandOrigin");
  let inspectorRevision = null;
  const fieldStart = document.getElementById("fieldStart");
  const fieldDuration = document.getElementById("fieldDuration");
  const fieldOffset = document.getElementById("fieldOffset");
  const fieldVolume = document.getElementById("fieldVolume");
  const fieldGainDb = document.getElementById("fieldGainDb");
  const audioEqFields = [document.getElementById("audioEqLow"), document.getElementById("audioEqMid"), document.getElementById("audioEqHigh")];
  const fieldFadeIn = document.getElementById("fieldFadeIn");
  const fieldFadeOut = document.getElementById("fieldFadeOut");
  const fieldRole = document.getElementById("fieldRole");
  const fieldRate = document.getElementById("fieldRate");
  const fieldPreservePitch = document.getElementById("fieldPreservePitch");
  const freezeControls = document.getElementById("freezeControls");
  const freezeDuration = document.getElementById("freezeDuration");
  const freezeButton = document.getElementById("freezeAtPlayhead");
  const reverseButton = document.getElementById("reversePlayback");
  const speedButton = document.getElementById("editSpeedCurve");
  const colorButton = document.getElementById("editColorGrade");
  const overlayButton = document.getElementById("editVideoOverlay");
  const fieldInterpolation = document.getElementById("fieldInterpolation");
  const fieldDenoise = document.getElementById("fieldDenoise");
  const denoisePreviewStatus = document.getElementById("denoisePreviewStatus");
  let denoisePreviewWindow = null;
  let denoisePreviewReady = false;
  let denoisePreviewFailed = false;
  let denoisePreviewGeneration = 0;
  const fieldStabilize = document.getElementById("fieldStabilize");
  const fieldMatte = document.getElementById("fieldMatte");
  const clipTextFields = document.getElementById("clipTextFields");
  const inspectorPanel = inspector.closest(".inspector-panel");
  const applyButton = document.getElementById("applyButton");
  const layerDiagnostics = document.getElementById("layerDiagnostics");
  let selectedLayerId = null;
  const layerEditor = createLayerEditor({
    player,
    button: document.getElementById("layersButton"),
    panel: document.getElementById("layerPanel"),
    overlay: document.getElementById("layerOverlay"),
    outline: document.getElementById("layerOutline"),
    dirtyChanged: () => updateExportButton(),
    selectionChanged: (id) => {
      selectedLayerId = id;
      for (const bar of timelineRows.querySelectorAll(".layer-bar")) {
        const selected = bar.dataset.layerId === id;
        bar.classList.toggle("is-selected", selected);
        bar.setAttribute("aria-pressed", String(selected));
      }
    },
    showDiagnostics: (diagnostics) => renderDiagnostics(layerDiagnostics, diagnostics),
    duplicateLayer: async (changes) => {
      const result = await mutate("POST", "/api/layers/duplicate", changes);
      if (!result.ok) { renderDiagnostics(layerDiagnostics, result.diagnostics); return false; }
      applyHistory(result.payload.history);
      await refreshComposition();
      return true;
    },
    separateBackground: async (changes) => {
      const result = await mutate("POST", "/api/layers/separate-background", changes);
      if (!result.ok) { renderDiagnostics(layerDiagnostics, result.diagnostics); return false; }
      applyHistory(result.payload.history);
      await refreshComposition();
      return true;
    },
    save: async (changes) => {
      const result = await mutate("POST", "/api/layers", changes);
      if (result.ok) applyHistory(result.payload.history);
      else renderDiagnostics(layerDiagnostics, result.diagnostics);
      return result.ok ? result.payload.revision : null;
    },
  });
  const compositionDiagnostics = document.getElementById("compositionDiagnostics");
  const inspectorDiagnostics = document.getElementById("inspectorDiagnostics");
  const captionsSection = document.getElementById("captionsSection");
  const captionsStatus = document.getElementById("captionsStatus");
  const captionsBackground = document.getElementById("captionsBackground");
  const captionsOpacity = document.getElementById("captionsOpacity");
  const captionsBackgroundApply = document.getElementById("captionsBackgroundApply");
  const captionsHighlight = document.getElementById("captionsHighlight");
  const captionsHighlightApply = document.getElementById("captionsHighlightApply");
  const captionsShadowColor = document.getElementById("captionsShadowColor"), captionsShadowOpacity = document.getElementById("captionsShadowOpacity"), captionsShadowBlur = document.getElementById("captionsShadowBlur"), captionsShadowApply = document.getElementById("captionsShadowApply"), captionsShadowStatus = document.getElementById("captionsShadowStatus");
  const captionsStrokeColor = document.getElementById("captionsStrokeColor");
  const captionsStrokeWidth = document.getElementById("captionsStrokeWidth");
  const captionsStrokeApply = document.getElementById("captionsStrokeApply");
  const captionsColor = document.getElementById("captionsColor");
  const captionsColorApply = document.getElementById("captionsColorApply");
  const captionsFont = document.getElementById("captionsFont");
  const captionsFontApply = document.getElementById("captionsFontApply");
  const captionsFontSize = document.getElementById("captionsFontSize");
  const captionsFontSizeApply = document.getElementById("captionsFontSizeApply");
  const captionsTextAlign = document.getElementById("captionsTextAlign");
  const captionsTextAlignApply = document.getElementById("captionsTextAlignApply");
  const captionsAlign = document.getElementById("captionsAlign");
  const captionsAlignApply = document.getElementById("captionsAlignApply");
  const captionsBottom = document.getElementById("captionsBottom");
  const captionsBottomApply = document.getElementById("captionsBottomApply");
  const captionsPreset = document.getElementById("captionsPreset");
  const captionsPresetApply = document.getElementById("captionsPresetApply");
  const captionsDiagnostics = document.getElementById("captionsDiagnostics");
  const captionsList = document.getElementById("captionsList");
  const captionsSearch = document.getElementById("captionsSearch");
  const captionsSrtButton = document.getElementById("captionsSrt");
  const motionSection = document.getElementById("motionSection");
  const transitionSection = document.getElementById("transitionSection");
  const keyframeSection = document.getElementById("keyframeSection");
  const blocksStatus = document.getElementById("blocksStatus");
  const blocksList = document.getElementById("blocksList");
  const blocksDiagnostics = document.getElementById("blocksDiagnostics");
  const ruler = document.getElementById("ruler");
  const timelineScroll = document.getElementById("timelineScroll");
  const timelineCanvas = document.getElementById("timelineCanvas");
  const timelineGutter = document.querySelector(".timeline-gutter");
  const zoomOutButton = document.getElementById("zoomOut");
  const zoomInButton = document.getElementById("zoomIn");
  const zoomFitButton = document.getElementById("zoomFit");
  const zoomLevelEl = document.getElementById("zoomLevel");
  const timelineRows = document.getElementById("timelineRows");
  const timelineEmpty = document.getElementById("timelineEmpty");
  const playheadEl = document.getElementById("playhead");
  const snapGuideEl = document.getElementById("snapGuide");
  const importButton = document.getElementById("importButton");
  const generationDialog = document.getElementById("generationDialog");
  const generationErrors = document.getElementById("generationErrors");
  const generationJobs = document.getElementById("generationJobs");
  const generationReview = document.getElementById("generationReview");
  const generationVariables = document.getElementById("generationVariables");
  const generationVariants = document.getElementById("generationVariants");
  const generationVariantSets = document.getElementById("generationVariantSets");
  const generationInspections = document.getElementById("generationInspections");
  let generationSelection = null;
  let generationTimer = null;
  async function refreshGeneration() {
    clearTimeout(generationTimer);
    generationTimer = null;
    try {
      const response = await fetch("/api/generation", { cache: "no-store" });
      if (!response.ok) throw new Error("Não foi possível consultar as gerações.");
      const { jobs } = await response.json();
      const inspectionResponse = await fetch("/api/generation-inspections", { cache: "no-store" });
      if (!inspectionResponse.ok) throw new Error("Não foi possível consultar as inspeções.");
      const inspections = (await inspectionResponse.json()).jobs;
      generationInspections.replaceChildren();
      for (const job of inspections.filter(item => item.generationId === generationSelection?.id)) {
        const row = document.createElement("div");
        const status = document.createElement("p");
        status.textContent = job.status === "queued" || job.status === "running" ? "Inspeção: " + job.stage + " · " + Math.round(job.percent) + "%" :
          job.status === "done" ? "Inspeção concluída · " + (job.result?.videoRoute || "rota não informada") : (job.message || job.status);
        row.append(status);
        if (job.status === "running" || job.status === "queued") {
          const cancel = document.createElement("button");
          cancel.type = "button";
          cancel.textContent = "Cancelar inspeção";
          cancel.addEventListener("click", async () => {
            cancel.disabled = true;
            const result = await mutate("POST", "/api/generation-inspections/" + encodeURIComponent(job.id) + "/cancel", {});
            if (!result.ok) renderDiagnostics(generationErrors, result.diagnostics);
            await refreshGeneration();
          });
          row.append(cancel);
        }
        if (job.result?.frames) {
          const list = document.createElement("ul");
          for (const frame of job.result.frames) {
            const item = document.createElement("li");
            item.textContent = frame.t + " s: " + (frame.uniform ? "quadro uniforme — confira a cena" : "variação visual detectada");
            list.append(item);
          }
          row.append(list);
        }
        generationInspections.append(row);
      }
      generationJobs.replaceChildren();
      for (const job of jobs) {
        const row = document.createElement("div");
        const label = document.createElement("span");
        const names = { queued: "Na fila", running: "Gerando", done: "Concluída", failed: "Falhou", canceled: "Cancelada" };
        label.textContent = (job.name ? job.name + " · " : "") + (names[job.status] || job.status) + (job.event?.kind === "attempt-start" ? " · tentativa " + job.event.n : "") + (job.message ? " · " + job.message : "");
        row.append(label);
        if (job.status === "done") {
          const review = document.createElement("button");
          review.type = "button";
          review.className = "tool-button";
          review.textContent = "Revisar";
          review.addEventListener("click", async () => {
            const response = await fetch("/api/generation/" + encodeURIComponent(job.id));
            const data = await response.json();
            if (!response.ok) { renderDiagnostics(generationErrors, [{ severity: "error", message: data.message }]); return; }
            generationSelection = { id: job.id, revision: state.markerRevision };
            generationVariables.replaceChildren();
            for (const name of data.variables) {
              const label = document.createElement("label");
              label.className = "text-field";
              const title = document.createElement("span");
              title.textContent = name;
              const input = document.createElement("input");
              input.dataset.variable = name;
              input.value = data.defaults?.[name] ?? "";
              label.append(title, input);
              generationVariables.append(label);
            }
            generationReview.hidden = false;
            generationInspections.replaceChildren();
            generationVariantSets.replaceChildren();
            generationVariants.hidden = !data.variables.length;
            renderDiagnostics(generationErrors, []);
            if (!data.variables.length) document.getElementById("generationPreview").click();
          });
          row.append(review);
        }
        if (job.status === "queued" || job.status === "running") {
          const cancel = document.createElement("button");
          cancel.type = "button";
          cancel.className = "tool-button";
          cancel.textContent = "Cancelar";
          cancel.addEventListener("click", async () => {
            cancel.disabled = true;
            const result = await mutate("POST", "/api/generation/" + encodeURIComponent(job.id) + "/cancel", {});
            if (!result.ok) renderDiagnostics(generationErrors, result.diagnostics);
            await refreshGeneration();
          });
          row.append(cancel);
        }
        generationJobs.append(row);
      }
      if (generationDialog.open) generationTimer = setTimeout(refreshGeneration, 1500);
    } catch (error) {
      renderDiagnostics(generationErrors, [{ severity: "error", message: error.message }]);
    }
  }
  document.getElementById("generationButton").addEventListener("click", () => {
    generationDialog.showModal();
    refreshGeneration();
  });
  document.getElementById("generationClose").addEventListener("click", () => generationDialog.close());
  generationDialog.addEventListener("close", () => { clearTimeout(generationTimer); generationTimer = null; });
  generationDialog.addEventListener("keydown", event => event.stopPropagation());
  document.getElementById("generationAddVariant").addEventListener("click", () => {
    if (generationVariantSets.children.length >= 8) {
      renderDiagnostics(generationErrors, [{ severity: "error", message: "O lote aceita até oito versões." }]);
      return;
    }
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "Versão " + (generationVariantSets.children.length + 1);
    group.append(legend);
    for (const source of generationVariables.querySelectorAll("[data-variable]")) {
      const label = document.createElement("label");
      label.className = "text-field";
      const title = document.createElement("span");
      title.textContent = source.dataset.variable;
      const input = document.createElement("input");
      input.dataset.variable = source.dataset.variable;
      input.value = source.value;
      label.append(title, input);
      group.append(label);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remover versão";
    remove.addEventListener("click", () => {
      group.remove();
      Array.from(generationVariantSets.children).forEach((item, index) => { item.querySelector("legend").textContent = "Versão " + (index + 1); });
    });
    group.append(remove);
    generationVariantSets.append(group);
    renderDiagnostics(generationErrors, []);
  });
  document.getElementById("generationCreateVariants").addEventListener("click", async event => {
    if (!generationSelection) return;
    const button = event.currentTarget;
    const sets = Array.from(generationVariantSets.children, group => Object.fromEntries(Array.from(group.querySelectorAll("[data-variable]"), input => [input.dataset.variable, input.value])));
    button.disabled = true;
    try {
      const result = await mutate("POST", "/api/generation/" + encodeURIComponent(generationSelection.id) + "/variants", { sets });
      if (!result.ok) { renderDiagnostics(generationErrors, result.diagnostics); return; }
      generationVariantSets.replaceChildren();
      renderDiagnostics(generationErrors, []);
      await refreshGeneration();
    } finally { button.disabled = false; }
  });
  document.getElementById("generationInspect").addEventListener("click", async event => {
    if (!generationSelection) return;
    const button = event.currentTarget;
    const variables = Object.fromEntries(Array.from(generationVariables.querySelectorAll("[data-variable]"), input => [input.dataset.variable, input.value]));
    button.disabled = true;
    try {
      const result = await mutate("POST", "/api/generation/" + encodeURIComponent(generationSelection.id) + "/inspect", { variables });
      if (!result.ok) { renderDiagnostics(generationErrors, result.diagnostics); return; }
      renderDiagnostics(generationErrors, []);
      await refreshGeneration();
    } finally { button.disabled = false; }
  });
  for (const action of ["preview", "apply"]) {
    const button = document.getElementById(action === "preview" ? "generationPreview" : "generationApply");
    button.addEventListener("click", async () => {
      if (!generationSelection) return;
      const variables = Object.fromEntries(Array.from(generationVariables.querySelectorAll("[data-variable]"), input => [input.dataset.variable, input.value]));
      button.disabled = true;
      try {
        const result = await mutate("POST", "/api/generation/" + encodeURIComponent(generationSelection.id) + "/" + action, {
          variables, revision: generationSelection.revision,
        });
        if (!result.ok) { renderDiagnostics(generationErrors, result.diagnostics); return; }
        renderDiagnostics(generationErrors, []);
        if (action === "preview") document.getElementById("generationPlayer").srcdoc = result.payload.html;
        else {
          if (result.payload.history) applyHistory(result.payload.history);
          generationDialog.close();
          generationReview.hidden = true;
          state.inspectorDirty = false;
          await refreshComposition();
          reloadPreview();
        }
      } finally { button.disabled = false; }
    });
  }
  document.getElementById("generationForm").addEventListener("submit", async event => {
    event.preventDefault();
    const duration = document.getElementById("generationDuration").valueAsNumber;
    const result = await mutate("POST", "/api/generation", {
      request: document.getElementById("generationRequest").value,
      format: document.getElementById("generationFormat").value,
      count: document.getElementById("generationCount").valueAsNumber,
      ...(Number.isFinite(duration) ? { duration } : {}),
    });
    if (!result.ok) { renderDiagnostics(generationErrors, result.diagnostics); return; }
    renderDiagnostics(generationErrors, []);
    clearTimeout(generationTimer);
    await refreshGeneration();
  });
  const importInput = document.getElementById("importInput");
  const insertRectangleButton = document.getElementById("insertRectangleButton");
  const insertTextButton = document.getElementById("insertTextButton");
  const extractAudioButton = document.getElementById("extractAudioButton");
  const splitButton = document.getElementById("splitButton");
  const linkButton = document.getElementById("linkButton");
  const unlinkButton = document.getElementById("unlinkButton");
  const duplicateButton = document.getElementById("duplicateButton");
  const closeGapButton = document.getElementById("closeGapButton");
  const deleteRippleButton = document.getElementById("deleteRippleButton");
  const timelineAdjustButton = document.getElementById("timelineAdjustButton");
  const deleteButton = document.getElementById("deleteButton");
  const undoButton = document.getElementById("undoButton");
  const redoButton = document.getElementById("redoButton");
  const dropOverlay = document.getElementById("dropOverlay");
  const exportButton = document.getElementById("exportButton");
  const exportDialog = document.getElementById("exportDialog");
  const exportForm = document.getElementById("exportForm");
  const exportKind = document.getElementById("exportKind");
  const exportCoverFrame = document.getElementById("exportCoverFrame");
  const exportBatchFields = document.getElementById("exportBatchFields");
  const exportBatchList = document.getElementById("exportBatchList");
  const exportBatchReport = document.getElementById("exportBatchReport");
  const exportBatchRefresh = document.getElementById("exportBatchRefresh");
  let exportBatchRows = [];
  let exportBatchLoading = false;
  let exportBatchRead = 0;
  let exportBatchCoverageRequest;
  let exportBatchCoveragePending = false;
  const exportQueue = document.getElementById("exportQueue");
  const exportQueuePanel = document.getElementById("exportQueuePanel");
  const exportCaptionDelivery = document.getElementById("exportCaptionDelivery");
  const exportCaptionSrtFields = document.getElementById("exportCaptionSrtFields");
  const exportCaptionTrack = document.getElementById("exportCaptionTrack");
  const exportCaptionDownload = document.getElementById("exportCaptionDownload");
  const exportBurnCaptions = document.getElementById("exportBurnCaptions");
  const exportResolution = document.getElementById("exportResolution");
  const exportFps = document.getElementById("exportFps");
  const exportColorProfile = document.getElementById("exportColorProfile");
  const exportResize = document.getElementById("exportResize");
  const exportResolutionFields = document.getElementById("exportResolutionFields");
  const exportWidth = document.getElementById("exportWidth");
  const exportHeight = document.getElementById("exportHeight");
  const exportBitrateFields = document.getElementById("exportBitrateFields");
  const exportBitrate = document.getElementById("exportBitrate");
  const exportSizeEstimate = document.getElementById("exportSizeEstimate");
  let exportCaptionPending = false;
  const exportSetup = document.getElementById("exportSetup");
  const exportPreset = document.getElementById("exportPreset");
  const exportCodec = document.getElementById("exportCodec");
  const exportAcceleration = document.getElementById("exportAcceleration");
  const exportOutput = document.getElementById("exportOutput");
  const exportCapability = document.getElementById("exportCapability");
  const exportCoverage = document.getElementById("exportCoverage");
  let exportCoverageRequest;
  let exportCoveragePending = false;
  let exportProbe;
  let exportProbePending = false;
  const exportProgress = document.getElementById("exportProgress");
  const exportStages = document.getElementById("exportStages");
  const exportBar = document.getElementById("exportBar");
  const exportMessage = document.getElementById("exportMessage");
  const exportDiagnostics = document.getElementById("exportDiagnostics");
  const exportCloseButton = document.getElementById("exportClose");
  const exportCancelButton = document.getElementById("exportCancel");
  const exportOpenButton = document.getElementById("exportOpen");
  const exportRevealButton = document.getElementById("exportReveal");
  const exportCopyButton = document.getElementById("exportCopy");
  const exportCopyStatus = document.getElementById("exportCopyStatus");
  const exportAgainButton = document.getElementById("exportAgain");
  const exportLastButton = document.getElementById("exportLast");
  const exportStartButton = document.getElementById("exportStart");
  /* Estágios do pipeline, na ordem em que aparecem no progresso. */
  const EXPORT_STAGES = ["compile", "probe", "extract", "capture", "audio", "encode", "assemble"];
  const toolDiagnostics = document.getElementById("toolDiagnostics");
  /* Mesma folga do servidor: corte colado na borda geraria um pedaço vazio. */
  const MIN_SPLIT_PIECE = 0.001;

  const state = {
    clips: [],
    instances: [],
    selectedInstance: null,
    total: 0,
    fps: 30,
    /* Raiz como o arquivo a declara (EDT-84): id, durationKind, duration, width, height, fps, contentEnd. */
    composition: null,
    fileName: "index.html",
    selectedId: null,
    selectedIds: new Set(),
    /* Área de transferência por referência: o id do clip copiado, não o conteúdo. */
    clipboard: null,
    /* Mudança no inspetor ainda não aplicada; o botão Exportar acompanha (só vale o que está salvo). */
    _inspectorDirty: false,
    get inspectorDirty() {
      return this._inspectorDirty;
    },
    set inspectorDirty(value) {
      this._inspectorDirty = value;
      updateExportButton();
    },
    playhead: 0,
    markers: [],
    rangeIn: null,
    rangeOut: null,
    selectedMarker: null,
    history: { canUndo: false, canRedo: false, undo: null, redo: null },
    busy: false,
    motionPresets: null,
    /* Legendas do host selecionado (EDT-97), ou null: { hostId, cues, rows, request, current }. */
    captions: null,
    /* Keyframe selecionado: { clipId, time } com o tempo local ao clip, em segundos. */
    selectedKeyframe: null,
    keyframeProp: "opacity",
    keyframeBatchCurve: "linear",
    /* Escala da timeline (EDT-45): px por segundo. Em "ajustar" (zoomFit) o valor acompanha a largura visível. */
    pxPerSecond: 1,
    zoomFit: true,
    /* Waveform por fonte (mediaSrc): a promessa é buscada uma vez; o resultado fica em waveformResults. */
    waveforms: new Map(),
    waveformResults: new Map(),
    /* Ids de clips com data-track cujo elemento não é posicionado no preview (z-index sem efeito). */
    layerWarnings: new Set(),
    /* Pedidos de edição em andamento. */
    inflight: 0,
    /* Export (EDT-46): o job vem do servidor; exportView escolhe entre o formulário e o progresso. */
    exportJob: null,
    exportJobs: new Map(),
    exportHasCaptions: false,
    exportDefaults: null,
    exportView: "setup",
    exportShownId: null,
    exportSubmitting: false,
    exportCanceling: false,
  };

  let drag = null;
  let mutationQueue = Promise.resolve();
  let pendingCaptionSaves = 0;

  /* Helpers */

  function asNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /* Instante sem ímã: o frame mais próximo, truncado em ms (ver floorMs), em qualquer zoom. */
  function toFrame(value) {
    return snapToFrame(value, state.fps);
  }

  /* Só exibição (3 casas): o valor que vai para o HTML nunca sai daqui. */
  function formatNumber(value) {
    return displayNumber(value);
  }

  /* Preenche um campo numérico e guarda o texto exibido: "Aplicar" só envia o que o usuário editou em cima dele. */
  function showField(element, text) {
    element.value = text;
    element.dataset.shown = text;
  }

  function formatSeconds(value) {
    return Math.round(value * 100) / 100 + "s";
  }

  function baseName(path) {
    const parts = String(path ?? "").split(/[\\/]/);
    return parts[parts.length - 1] || "index.html";
  }

  function normalizeFps(fps) {
    if (asNumber(fps)) return fps;
    if (fps && typeof fps === "object") {
      const num = asNumber(fps.num);
      const den = asNumber(fps.den);
      if (num !== null && num > 0) return num / (den !== null && den > 0 ? den : 1);
    }
    return 30;
  }

  function normalizeClip(raw, index) {
    const start = asNumber(raw.start);
    let duration = asNumber(raw.duration) ?? asNumber(raw.authoredDuration);
    const end = asNumber(raw.end);
    if (duration === null && start !== null && end !== null) duration = Math.max(0, end - start);
    const role = raw.role ?? raw.audioRole;
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : "clip-" + index,
      label: typeof raw.label === "string" ? raw.label : null,
      brandOrigin: typeof raw.brandOrigin === "string" ? raw.brandOrigin : null,
      linkGroup: typeof raw.linkGroup === "string" ? raw.linkGroup : null,
      isSubComposition: raw.isSubComposition === true,
      tag: typeof raw.tag === "string" && raw.tag ? raw.tag : "div",
      start,
      duration,
      end: end !== null ? end : start !== null && duration !== null ? start + duration : null,
      offset: asNumber(raw.offset) ?? 0,
      volume: asNumber(raw.volume),
      audioEq: Array.isArray(raw.audioEq) && raw.audioEq.length === 3 ? raw.audioEq : null,
      role: role === "voice" || role === "music" || role === "sfx" ? role : null,
      playbackRate: asNumber(raw.playbackRate) ?? 1,
      speedCurve: raw.speedCurve ?? null,
      videoGrade: raw.videoGrade ?? null,
      videoOverlay: raw.videoOverlay ?? null,
      hasExplicitDuration: raw.hasExplicitDuration === true,
      freezeFrame: raw.freezeFrame === true,
      reversePlayback: raw.reversePlayback === true,
      preservePitch: raw.preservePitch !== false,
      frameInterpolation: typeof raw.frameInterpolation === "string" ? raw.frameInterpolation : "",
      videoDenoise: asNumber(raw.videoDenoise) ?? 0,
      videoStabilize: asNumber(raw.videoStabilize) ?? 0,
      videoMatte: asNumber(raw.videoMatte) ?? 0,
      textParts: Array.isArray(raw.textParts) ? raw.textParts : [],
      track: asNumber(raw.track) ?? 0,
      kind: raw.kind === "audio" || raw.kind === "video" ? raw.kind : "text",
      hasAudio: raw.hasAudio === true,
      mediaSrc: typeof raw.mediaSrc === "string" ? raw.mediaSrc : null,
      fadeIn: asNumber(raw.fadeIn),
      fadeOut: asNumber(raw.fadeOut),
      hasKeyframes: raw.hasKeyframes === true,
      animationElapsed: asNumber(raw.animationElapsed) ?? 0,
      separateVolumeKeyframes: raw.separateVolumeKeyframes === true,
      motion: raw.motion !== null && typeof raw.motion === "object" ? raw.motion : {},
      /* Um ponto por tempo: { time, volume?, <propriedades visuais>, curve? } (docs/contract.md §9d). */
      keyframes: Array.isArray(raw.keyframes) ? raw.keyframes : [],
      descendantKeyframeTimes: Array.isArray(raw.descendantKeyframeTimes) ? raw.descendantKeyframeTimes : [],
      hasChildren: raw.hasChildren === true,
      captions: raw.captions === true,
      parentId: typeof raw.parentId === "string" ? raw.parentId : null,
      editable: raw.editable === true,
    };
  }

  /* O playhead vai de 0 ao início do último frame, não ao fim da composição. */
  function maxPlayhead() {
    return state.total > 0 ? lastFrameTime(state.total, state.fps) : 0;
  }

  function findClip(id) {
    return state.clips.find((clip) => clip.id === id) ?? null;
  }

  function setConnection(text, isError) {
    connectionEl.textContent = text;
    connectionEl.classList.toggle("is-error", Boolean(isError));
    connectionEl.classList.toggle("is-live", !isError);
  }

  function renderDiagnostics(container, diagnostics) {
    container.replaceChildren();
    for (const diagnostic of diagnostics) {
      const item = document.createElement("p");
      const severity = diagnostic.severity === "warning" ? "warning" : diagnostic.severity === "info" ? "info" : "error";
      item.className = "diagnostic " + severity;
      item.textContent = diagnostic.message;
      if (diagnostic.hint) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = diagnostic.hint;
        item.append(hint);
      }
      container.append(item);
    }
  }

  function normalizeDiagnostics(payload) {
    const output = [];
    const add = (value, forced) => {
      if (!value) return;
      if (typeof value === "string") {
        output.push({ severity: forced || "error", message: value });
        return;
      }
      if (typeof value !== "object" || typeof value.message !== "string") return;
      const severity = value.severity === "warning" ? "warning" : value.severity === "info" ? "info" : forced || "error";
      output.push({
        severity,
        message: value.message,
        hint: typeof value.hint === "string" ? value.hint : undefined,
        code: typeof value.code === "string" ? value.code : undefined,
        clipId: typeof value.clipId === "string" ? value.clipId : undefined,
      });
    };
    if (Array.isArray(payload)) {
      for (const entry of payload) add(entry);
    } else if (payload && typeof payload === "object") {
      for (const entry of Array.isArray(payload.diagnostics) ? payload.diagnostics : []) add(entry);
      for (const entry of Array.isArray(payload.errors) ? payload.errors : []) add(entry, "error");
      for (const entry of Array.isArray(payload.warnings) ? payload.warnings : []) add(entry, "warning");
      if (payload.ok === false) add(payload.message, "error");
    }
    return output;
  }

  async function readJson(response) {
    const text = await response.text();
    if (!text.trim()) return {};
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error("resposta inválida do servidor (HTTP " + response.status + ")");
    }
  }

  /* Composição */

  function applyComposition(payload) {
    const data = payload && typeof payload.composition === "object" && payload.composition !== null ? payload.composition : payload;
    if (!data || typeof data !== "object") throw new Error("composição inválida");

    document.getElementById("trackingReview").hidden = data.trackingReview !== true;
    state.fileName = baseName(data.entry ?? data.file ?? data.fileName ?? data.id);
    state.fps = normalizeFps(data.fps);
    state.markers = Array.isArray(data.markers) ? data.markers : [];
    state.rangeIn = data.frameRange?.in ?? null;
    state.rangeOut = data.frameRange?.out ?? null;
    state.audioMixer = Array.isArray(data.audioMixer) ? data.audioMixer : [];
    state.trackLocks = new Set(Array.isArray(data.trackLocks) ? data.trackLocks : []);
    state.audioNormalization = data.audioNormalization !== false;
    state.exportHasCaptions = data.exportHasCaptions === true;
    state.markerRevision = data.revision;
    state.clips = (Array.isArray(data.clips) ? data.clips : []).map(normalizeClip);
    state.instanceRevision = data.instanceRevision;
    state.instanceColors = data.instanceColors || {};
    state.instanceProperties = data.instanceProperties || {};
    state.instances = Array.isArray(data.instances) ? data.instances : [];
    if (!state.instances.some(item => item.instanceId === state.selectedInstance)) state.selectedInstance = null;

    const declared = asNumber(data.duration) ?? asNumber(data.seconds);
    const maxEnd = state.clips.reduce((max, clip) => (clip.end !== null && clip.end > max ? clip.end : max), 0);
    state.total = Math.max(0, declared !== null ? declared : maxEnd);
    state.composition = {
      id: typeof data.id === "string" ? data.id : "",
      durationKind: data.durationKind === "authored" || data.durationKind === "derived" ? data.durationKind : "unresolved",
      duration: declared,
      width: asNumber(data.width),
      height: asNumber(data.height),
      fps: data.fps,
      contentEnd: asNumber(data.contentEnd),
    };
    if (!state.markers.includes(state.selectedMarker) || state.selectedMarker >= state.total) state.selectedMarker = null;
    state.playhead = clamp(state.playhead, 0, maxPlayhead());
    if (state.rangeIn !== null) state.rangeIn = Math.min(state.rangeIn, Math.round(maxPlayhead() * state.fps));
    if (state.rangeOut !== null) state.rangeOut = Math.min(state.rangeOut, Math.round(maxPlayhead() * state.fps));
    state.selectedIds = new Set([...state.selectedIds].filter((id) => findClip(id)));
    keepKeyframeSelection();

    fitPlayer();
    renderTop();
    renderTimeline();
    paintPlayhead();

    if (state.selectedId !== null && !findClip(state.selectedId)) {
      clearInspector();
    } else if (state.selectedId !== null) {
      updateSelectionStyles();
      if (!state.inspectorDirty) fillInspector();
    } else if (!state.inspectorDirty) {
      fillComposition();
    }
    /* A releitura vale mesmo com o inspetor sujo: desfazer e edição por fora mudam o arquivo das legendas. */
    const previousCaptions = state.captions;
    syncCaptions();
    if (previousCaptions !== null && state.captions === previousCaptions) loadCaptions();
    checkLayerEffect();
    loadTimelineLayers();
  }

  let compositionRequest = 0;

  async function refreshComposition() {
    const request = ++compositionRequest;
    try {
      const response = await fetch("/api/composition", { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (request !== compositionRequest) return;
      if (!response.ok) throw new Error(payload.message || "HTTP " + response.status);
      applyComposition(payload);
      const diagnostics = arrayOrEmpty(payload.diagnostics).length
        ? normalizeDiagnostics(payload.diagnostics)
        : normalizeDiagnostics(payload.composition ? payload.composition.diagnostics : []);
      renderDiagnostics(compositionDiagnostics, diagnostics);
      renderEndNotice(pastEndNotice(diagnostics));
      setConnection("ao vivo", false);
    } catch (error) {
      if (request !== compositionRequest) return;
      setConnection("desconectado", true);
      renderDiagnostics(compositionDiagnostics, [
        { severity: "error", message: "Não foi possível carregar a composição: " + error.message },
      ]);
    }
  }

  function arrayOrEmpty(value) {
    return Array.isArray(value) ? value : [];
  }

  function renderTop() {
    fileNameEl.textContent = state.fileName;
    totalDurationEl.textContent = state.total > 0 ? formatSeconds(state.total) : "--";
    const fps = state.fps;
    compositionFpsEl.textContent = Number.isInteger(fps) ? fps + " fps" : fps.toFixed(2) + " fps";
    const kind = state.composition === null ? "unresolved" : state.composition.durationKind;
    durationKindEl.textContent = kind === "authored" ? "fixa (data-duration)" : kind === "derived" ? "derivada dos clips" : "";
  }

  /*
   * Faixa sobre a timeline: o playhead e o preview param no fim autoral da raiz, então, se um clip passa dele,
   * o Studio diz isso em vez de cortar em silêncio (W_CLIP_PAST_END, docs/contract.md §7).
   */
  function renderEndNotice(notice) {
    endNotice.hidden = notice === null;
    durationKindEl.classList.toggle("is-warning", notice !== null);
    if (notice === null) {
      endNoticeText.textContent = "";
      endNotice.removeAttribute("title");
      return;
    }
    const subject = notice.count === 1 && notice.ids.length === 1 ? 'o clip "' + notice.ids[0] + '" passa' : notice.count + " clips passam";
    endNoticeText.textContent =
      "A composição termina em " + formatSeconds(state.total) + " (data-duration fixo) e " + subject + " do fim: o excedente não entra no preview nem no render.";
    endNotice.title = notice.message + (notice.hint ? " — " + notice.hint : "");
  }

  /* Inspetor de Composição (EDT-84): a raiz, quando nenhum clip está selecionado. */

  function compositionNoteText(data) {
    const end = data.contentEnd === null ? null : formatSeconds(data.contentEnd);
    if (data.durationKind === "authored") {
      return "Duração fixa pelo arquivo: clips depois dela não entram no preview nem no render." + (end === null ? "" : " Os clips vão até " + end + ".");
    }
    if (data.durationKind === "derived") return "Sem data-duration: a duração acompanha o fim do último clip (" + (end ?? "--") + ").";
    return "Duração não resolvida: informe data-duration ou dê duração aos clips.";
  }

  const sizePresets = { portrait: ["1080", "1920"], landscape: ["1920", "1080"], square: ["1080", "1080"] };
  function syncSizePreset() {
    compSizePreset.value = Object.keys(sizePresets).find((key) => sizePresets[key][0] === compWidth.value && sizePresets[key][1] === compHeight.value) || "custom";
  }

  let compositionDraftBase = null;

  function fillComposition() {
    const data = state.composition;
    if (data === null) return;
    compositionDraftBase = { ...data, revision: state.markerRevision };
    const fields = compositionFields(data);
    compositionIdEl.textContent = data.id;
    compDuration.value = fields.duration;
    compDerived.checked = fields.derived;
    compDuration.disabled = fields.derived;
    compWidth.value = fields.width;
    compHeight.value = fields.height;
    syncSizePreset();
    compFps.value = fields.fps;
    compositionNote.textContent = compositionNoteText(data);
    compositionForm.hidden = false;
    state.inspectorDirty = false;
  }

  /* Abre o inspetor de Composição (botão do topo e faixa de aviso): tira a seleção de clip e foca a duração. */
  function openComposition() {
    clearInspector();
    fillComposition();
    compositionForm.scrollIntoView({ block: "nearest" });
    (compDuration.disabled ? compDerived : compDuration).focus();
  }

  function submitComposition() {
    if (compositionDraftBase === null) return mutationQueue;
    const { body, error } = compositionPatch(compositionDraftBase, {
      duration: compDuration.value,
      derived: compDerived.checked,
      width: compWidth.value,
      height: compHeight.value,
      fps: compFps.value,
    });
    if (error !== null) {
      renderDiagnostics(compositionFormDiagnostics, [{ severity: "error", message: error }]);
      return mutationQueue;
    }
    if (body === null) {
      state.inspectorDirty = false;
      renderDiagnostics(compositionFormDiagnostics, [{ severity: "info", message: "Nada mudou na composição." }]);
      return mutationQueue;
    }
    return queueComposition({ ...body, revision: compositionDraftBase.revision });
  }

  /* POST /api/composition: contrato inválido volta como E_CONTRACT_INVALID e o arquivo fica como estava. */
  function queueComposition(body) {
    mutationQueue = mutationQueue
      .then(async () => {
        const result = await mutate("POST", "/api/composition", body);
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (result.ok) state.inspectorDirty = false;
        await refreshComposition();
        renderDiagnostics(compositionFormDiagnostics, result.ok ? [] : withCodes(result.diagnostics, result.payload));
      })
      .catch((error) => {
        renderDiagnostics(compositionFormDiagnostics, [{ severity: "error", message: "Falha ao salvar a composição: " + error.message }]);
      });
    return mutationQueue;
  }

  /* Inspector */

  function clearInspector() {
    document.getElementById("instanceColorForm").hidden = true;
    state.selectedId = null;
    state.selectedIds.clear();
    layerEditor.sync(null);
    state.inspectorDirty = false;
    transcribeSection.hidden = true;
    transcribeSelection = null;
    resetTranscription();
    cancelTranscription.hidden = true;
    document.getElementById("generateCaptionsButton").disabled = false;
    ++transcribeRequest;
    document.getElementById("transcribeButton").disabled = false;
    inspector.hidden = true;
    fillComposition();
    motionSection.hidden = true;
    motionCopy.hidden = true;
    transitionSection.hidden = true;
    keyframeSection.hidden = true;
    state.selectedKeyframe = null;
    inspectorEmpty.hidden = false;
    renderDiagnostics(inspectorDiagnostics, []);
    updateSelectionStyles();
    syncCaptions();
  }

  const transcribeSection = document.getElementById("transcribeSection");
  const transcribeResult = document.getElementById("transcribeResult");
  const transcriptReview = setupTranscriptReview(player, async (body) => {
    const result = await mutate("POST", "/api/transcribe/cuts", body);
    if (!result.ok) throw new Error(result.diagnostics?.map(item => item.message).join(" ") || "Falha ao aplicar os cortes.");
    applyHistory(result.payload.history);
    resetTranscription();
    await refreshComposition();
    transcribeResult.textContent = "Cortes aplicados.";
  });
  let transcribeSelection = null;
  let transcribeRequest = 0;
  let transcription = null;
  const transcribeApply = document.getElementById("transcribeApply");
  const translationSection = document.getElementById("transcribeTranslation");
  const translationLanguage = document.getElementById("transcribeTranslationLanguage");
  const translateButton = document.getElementById("transcribeTranslate");
  let transcribeController = null;
  const cancelTranscription = document.getElementById("cancelTranscription");
  const providerSelect = document.getElementById("transcribeProvider");
  const modelSection = document.getElementById("transcribeModels");
  const modelSelect = document.getElementById("transcribeModel");
  const modelStatus = document.getElementById("transcribeModelsStatus");
  let modelsProvider = providerSelect.value;
  let modelsRequest = 0;
  function resetTranscription() {
    transcribeController?.abort();
    transcription = null;
    transcribeApply.hidden = true;
    translationSection.hidden = true;
    transcriptReview.setTranscription(null);
  }
  providerSelect.addEventListener("change", async () => {
    const provider = providerSelect.value;
    modelsProvider = provider;
    const request = ++modelsRequest;
    modelSection.hidden = provider !== "faster-whisper";
    modelSelect.replaceChildren(new Option("Modelo configurado", ""));
    modelStatus.textContent = "";
    if (provider !== "faster-whisper") return;
    modelStatus.textContent = "Buscando modelos locais…";
    try {
      const response = await fetch("/api/transcribe/models");
      if (!response.ok) throw new Error("models");
      const data = await response.json();
      if (!Array.isArray(data.models) || !data.models.every(m => typeof m.id === "string" && typeof m.name === "string" && typeof m.available === "boolean")) throw new Error("models");
      if (request !== modelsRequest || providerSelect.value !== provider) return;
      const available = data.models.filter(m => m.available);
      for (const model of available) modelSelect.add(new Option(model.name, model.id));
      modelStatus.textContent = available.length ? "Escolha um modelo local ou use o configurado." : "Nenhum modelo local encontrado. Você pode usar o modelo configurado.";
    } catch (error) {
      if (request === modelsRequest && providerSelect.value === provider) modelStatus.textContent = "Não foi possível consultar os modelos locais. Você pode usar o modelo configurado.";
    }
  });
  const preset = () => document.querySelector('input[name="captionPreset"]:checked').value;
  cancelTranscription.addEventListener("click", () => { ++transcribeRequest; resetTranscription(); transcribeController = null; cancelTranscription.hidden = true; document.getElementById("transcribeButton").disabled = false; document.getElementById("generateCaptionsButton").disabled = false; transcribeResult.textContent = "Transcrição cancelada. O provedor remoto pode continuar processando."; });
  async function runTranscription(generate) {
    const clipId = state.selectedId;
    const provider = document.getElementById("transcribeProvider").value;
    if (!clipId) return;
    if (provider !== modelsProvider) { transcribeResult.textContent = "Aguarde a seleção do provedor."; return; }
    if (!provider) { transcribeResult.textContent = "Escolha um provedor para transcrever."; return; }
    resetTranscription();
    const request = ++transcribeRequest;
    const button = document.getElementById("transcribeButton");
    const generateButton = document.getElementById("generateCaptionsButton");
    const style = preset();
    transcribeController = new AbortController();
    cancelTranscription.hidden = false;
    button.disabled = true; generateButton.disabled = true;
    transcribeResult.textContent = "Transcrevendo… O progresso e o tempo restante não estão disponíveis.";
    try {
      const language = document.getElementById("transcribeLanguage").value.trim();
      const response = await fetch("/api/transcribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, provider, ...(language && { language }), ...(provider === "faster-whisper" && modelSelect.value && { modelId: modelSelect.value }) }), signal: transcribeController.signal });
      const result = await response.json();
      if (request === transcribeRequest && state.selectedId === clipId) {
        transcribeResult.textContent = response.ok ? "Transcrição concluída:\n" + (result.text || "Nenhuma fala encontrada.") : "Falha na transcrição: " + (result.message || "Erro desconhecido.") + (result.diagnostics?.some(d => d.hint) ? "\n" + result.diagnostics.filter(d => d.hint).map(d => d.hint).join(" ") : "");
        if (response.ok) {
          const { token, revision, words, segments, canTranslate } = result;
          transcription = { token, revision, clipId, segmentOnly: !words?.length && segments?.length > 0, warnings: Array.isArray(result.warnings) ? result.warnings : [] };
          if (transcription.warnings.length) transcribeResult.textContent += "\n" + transcription.warnings.join("\n");
          if (transcription.segmentOnly) transcribeResult.textContent += "\nSem tempos por palavra: o karaokê não terá destaque por palavra.";
          transcribeApply.hidden = false;
          translationSection.hidden = generate || !canTranslate || !(words?.length || segments?.length);
          if (!generate && words?.length) transcriptReview.setTranscription({ token, revision, clipId });
          if (generate) {
            cancelTranscription.hidden = true;
            await applyTranscription(style);
          }
        }
      }
    } catch (error) {
      if (request === transcribeRequest && state.selectedId === clipId) transcribeResult.textContent = "Falha ao solicitar transcrição.";
    } finally { if (request === transcribeRequest) { button.disabled = false; generateButton.disabled = false; cancelTranscription.hidden = true; transcribeController = null; } }
  }
  document.getElementById("transcribeButton").addEventListener("click", () => runTranscription(false));
  document.getElementById("generateCaptionsButton").addEventListener("click", () => runTranscription(true));

  async function applyTranscription(style, translateTo) {
    const session = transcription;
    if (!session || state.selectedId !== session.clipId || transcribeApply.disabled) return;
    transcribeApply.disabled = translateButton.disabled = true;
    transcribeResult.textContent = translateTo ? "Traduzindo as legendas…" : "Aplicando legendas…";
    try {
      const result = await mutate("POST", "/api/transcribe/apply", { ...session, style, translateTo });
      if (!result.ok) {
        if (transcription === session) transcribeResult.textContent = "Falha ao aplicar: " + (result.diagnostics?.map(d => d.message).join(" ") || "erro desconhecido");
        return;
      }
      applyHistory(result.payload.history);
      if (transcription === session) resetTranscription();
      await refreshComposition();
      if (state.selectedId === session.clipId && !transcription) {
        transcribeResult.textContent = (translateTo ? "Legendas bilíngues aplicadas."
          : "Legendas aplicadas." + (session.segmentOnly ? " Sem tempos por palavra: o karaokê não terá destaque por palavra." : "")) + (session.warnings?.length ? "\n" + session.warnings.join("\n") : "");
      }
    } catch (error) {
      if (state.selectedId === session.clipId) transcribeResult.textContent = "Falha ao aplicar: " + error.message;
    } finally { transcribeApply.disabled = translateButton.disabled = false; }
  }
  transcribeApply.addEventListener("click", () => applyTranscription(preset()));
  translateButton.addEventListener("click", () => {
    const language = translationLanguage.value.trim();
    if (language) void applyTranscription(preset(), language);
    else {
      transcribeResult.textContent = "Informe o idioma da tradução.";
      translationLanguage.focus();
    }
  });

  function fillInspector() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip) {
      clearInspector();
      return;
    }
    transcribeSection.hidden = !["audio", "video"].includes(clip.tag.toLowerCase()) || !clip.hasAudio || clip.reversePlayback;
    if (transcribeSelection !== clip.id) {
      resetTranscription();
      cancelTranscription.hidden = true;
      document.getElementById("generateCaptionsButton").disabled = false;
      ++transcribeRequest;
      document.getElementById("transcribeButton").disabled = false;
      transcribeResult.textContent = "";
      transcribeSelection = clip.id;
    }
    inspector.hidden = false;
    inspectorEmpty.hidden = true;
    compositionForm.hidden = true;
    clipTagEl.textContent = clip.tag;
    clipIdEl.textContent = clip.id;
    inspectorRevision = state.markerRevision;
    fieldLabel.value = clip.label ?? "";
    fieldLabel.defaultValue = fieldLabel.value;
    fieldLabel.disabled = !clip.editable;
    clipBrandOrigin.hidden = !clip.brandOrigin;
    clipBrandOrigin.textContent = clip.brandOrigin ? "Procedência · " + clip.brandOrigin : "";
    showField(fieldStart, formatNumber(clip.start));
    showField(fieldDuration, formatNumber(clip.duration));
    showField(fieldOffset, formatNumber(clip.offset));
    showField(fieldVolume, formatNumber(clip.volume));
    showField(fieldGainDb, clip.volume === 0 ? "" : formatNumber(20 * Math.log10(clip.volume ?? 1)));
    document.getElementById("audioEqFields").hidden = !clip.editable || !clip.hasAudio || !clip.mediaSrc;
    audioEqFields.forEach((field, index) => showField(field, formatNumber(clip.audioEq?.[index] ?? 0)));
    showField(fieldFadeIn, formatNumber(clip.fadeIn));
    showField(fieldFadeOut, formatNumber(clip.fadeOut));
    updateFadeWarning();
    document.getElementById("quickAudioFades").hidden = !clip.editable || !clip.hasAudio;
    document.getElementById("silenceClip").hidden = !clip.editable || !clip.hasAudio;
    fieldRole.value = clip.role ?? "";
    showField(fieldRate, formatNumber(clip.playbackRate));
    fieldRate.readOnly = clip.speedCurve !== null;
    document.getElementById("pitchField").hidden = !clip.hasAudio || !clip.editable;
    fieldPreservePitch.checked = clip.preservePitch;
    freezeControls.hidden = clip.tag !== "video" || !clip.editable || !clip.mediaSrc || clip.freezeFrame || clip.parentId !== null;
    reverseButton.hidden = !["video", "audio"].includes(clip.tag) || !clip.editable || !clip.mediaSrc || clip.freezeFrame || clip.parentId !== null;
    reverseButton.textContent = clip.reversePlayback ? "Reproduzir para frente" : "Inverter reprodução";
    speedButton.hidden = reverseButton.hidden || !clip.hasExplicitDuration || !(clip.duration > 0) || Boolean(clip.frameInterpolation);
    speedButton.textContent = clip.speedCurve ? "Editar curva de velocidade" : "Curva de velocidade";
    const hideVideoEffects = clip.tag.toLowerCase() !== "video" || !clip.editable || !clip.mediaSrc;
    colorButton.hidden = hideVideoEffects || clip.parentId !== null;
    overlayButton.hidden = colorButton.hidden;
    document.getElementById("interpolationField").hidden = hideVideoEffects || clip.speedCurve !== null;
    document.getElementById("denoiseField").hidden = hideVideoEffects;
    document.getElementById("stabilizeField").hidden = hideVideoEffects;
    document.getElementById("matteField").hidden = hideVideoEffects;
    fieldInterpolation.value = clip.frameInterpolation;
    fieldInterpolation.dataset.shown = fieldInterpolation.value;
    showField(fieldDenoise, formatNumber(clip.videoDenoise));
    updateDenoisePreviewStatus();
    showField(fieldStabilize, formatNumber(clip.videoStabilize));
    showField(fieldMatte, formatNumber(clip.videoMatte));
    clipTextFields.replaceChildren(...clip.textParts.map((part) => {
      const label = document.createElement("label");
      label.className = "text-field";
      const title = document.createElement("span");
      title.textContent = clip.textParts.length === 1 ? "Texto" : "Texto " + (part.index + 1) + " · " + part.tag;
      const field = document.createElement("textarea");
      field.dataset.textPart = String(part.index);
      field.rows = 2;
      field.defaultValue = part.text;
      label.append(title, field);
      if (!clip.editable || part.formatUnsupported) return label;
      const group = document.createElement("div");
      group.append(label, textFormatControls(field, part, edit => applyChanges([edit])));
      return group;
    }));
    state.inspectorDirty = false;
    renderDiagnostics(inspectorDiagnostics, []);
    if (state.motionPresets === null) {
      motionSection.hidden = true;
      transitionSection.hidden = true;
    } else {
      renderMotionSection(motionSection, clip, state.motionPresets, ({ attribute, value }) => queuePatch(clip.id, { [attribute]: value }));
      renderTransitionSection(transitionSection, clip, state.clips, state.motionPresets, (change) => queueTransition(clip.id, change));
    }
    syncMotionCopy(clip);
    renderKeyframes(clip);
    syncCaptions();
  }

  /* Legendas (EDT-97): o texto de cada legenda do host selecionado, editado aqui e gravado no arquivo delas. */

  const captionVisualInputs = [captionsBackground, captionsOpacity, captionsHighlight, captionsShadowColor, captionsShadowOpacity, captionsShadowBlur, captionsStrokeColor, captionsStrokeWidth, captionsColor, captionsFont, captionsFontSize, captionsTextAlign, captionsAlign, captionsBottom];
  function syncCaptionValue(input, value) {
    const saved = String(value);
    if (input.dataset.saved === undefined || input.value === input.dataset.saved) input.value = saved;
    input.dataset.saved = saved;
  }

  const captionPanels = new Map();
  /* Mantém rascunhos ao trocar a seleção. */
  function syncCaptions() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || !clip.captions) {
      captionsSection.hidden = true;
      if (state.captions === null) return;
      state.captions = null;
      captionsList.replaceChildren();
      updateExportButton();
      return;
    }
    captionsSection.hidden = false;
    if (state.captions !== null && state.captions.hostId === clip.id) return;
    /* `request` numera as leituras: resposta atrasada não pinta por cima de uma mais nova. */
    state.captions = captionPanels.get(clip.id) ?? { hostId: clip.id, cues: [], rows: new Map(), request: 0, current: null };
    captionPanels.set(clip.id, state.captions);
    captionsList.replaceChildren();
    for (const row of state.captions.rows.values()) captionsList.append(row.item);
    for (const input of captionVisualInputs) delete input.dataset.saved;
    captionsPreset.value = "";
    captionsPreset.disabled = true;
    captionsPresetApply.disabled = true;
    renderDiagnostics(captionsDiagnostics, []);
    captionsStatus.hidden = false;
    captionsStatus.textContent = "carregando";
    updateExportButton();
    loadCaptions();
  }

  /* Texto digitado e ainda não aplicado: como no resto do inspetor, o Exportar espera. */
  function captionsDirty() {
    for (const panel of captionPanels.values()) for (const row of panel.rows.values()) {
      if (row.input.value !== row.input.dataset.serverText || row.start.value !== row.start.dataset.saved || row.end.value !== row.end.dataset.saved || [...row.words.querySelectorAll(".caption-word")].some(field => field.value !== field.dataset.saved || field.dataset.conflict === "true")) return true;
    }
    return false;
  }

  /* No Studio a recusa mostra o código além da mensagem e do hint. */
  function withCodes(diagnostics, payload) {
    return diagnostics.map((item) => {
      const code = item.code ?? (payload && item.message === payload.message ? payload.code : undefined);
      return code ? { ...item, message: code + ": " + item.message } : item;
    });
  }

  function loadCaptions() {
    const panel = state.captions;
    if (panel === null) return Promise.resolve();
    const loading = readCaptions(panel);
    panel.loading = loading;
    return loading;
  }

  async function readCaptions(panel) {
    if (panel === null) return;
    panel.request += 1;
    panel.revision = null;
    captionsPreset.disabled = true;
    captionsPresetApply.disabled = true;
    captionsColor.disabled = true; captionsColorApply.disabled = true;
    captionsShadowColor.disabled = true; captionsShadowOpacity.disabled = true; captionsShadowBlur.disabled = true; captionsShadowApply.disabled = true;
    captionsStrokeColor.disabled = true; captionsStrokeWidth.disabled = true; captionsStrokeApply.disabled = true;
    captionsBackground.disabled = true; captionsOpacity.disabled = true; captionsBackgroundApply.disabled = true;
    captionsHighlight.disabled = true; captionsHighlightApply.disabled = true;
    captionsFont.disabled = true; captionsFontApply.disabled = true;
    captionsFontSize.disabled = true; captionsFontSizeApply.disabled = true;
    captionsBottom.disabled = true; captionsBottomApply.disabled = true;
    captionsTextAlign.disabled = true; captionsTextAlignApply.disabled = true;
    captionsAlign.disabled = true; captionsAlignApply.disabled = true;
    const request = panel.request;
    const stale = () => state.captions !== panel || panel.request !== request;
    try {
      const response = await fetch("/api/captions/" + encodeURIComponent(panel.hostId), { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (stale()) return;
      if (!response.ok) {
        panel.revision = null;
        captionsPreset.disabled = true;
        captionsPresetApply.disabled = true;
        updateExportButton();
        const diagnostics = normalizeDiagnostics(payload);
        renderDiagnostics(
          captionsDiagnostics,
          diagnostics.length ? withCodes(diagnostics, payload) : [{ severity: "error", message: payload.message || "HTTP " + response.status }],
        );
        return;
      }
      panel.revision = payload.revision;
      panel.compositionRevision = payload.compositionRevision;
      for (const [input, value] of [[captionsBackground, payload.options.backgroundColor ?? "#000000"], [captionsOpacity, payload.options.backgroundOpacity ?? 62]]) syncCaptionValue(input, value);
      captionsBackground.disabled = false; captionsOpacity.disabled = false; captionsBackgroundApply.disabled = false;
      syncCaptionValue(captionsHighlight, /^#[0-9a-f]{6}$/i.test(payload.options.highlight) ? payload.options.highlight : "#ffd400");
      captionsHighlight.disabled = false; captionsHighlightApply.disabled = false;
      const shadow = payload.options.shadow;
      captionsShadowStatus.textContent = shadow ? "Sombra personalizada" : "Sombra: modelo original";
      syncCaptionValue(captionsShadowColor, shadow?.color ?? "#000000"); syncCaptionValue(captionsShadowOpacity, shadow?.opacity ?? 100); syncCaptionValue(captionsShadowBlur, shadow?.blur ?? 5);
      captionsShadowColor.disabled = false; captionsShadowOpacity.disabled = false; captionsShadowBlur.disabled = false; captionsShadowApply.disabled = false;
      syncCaptionValue(captionsStrokeColor, payload.options.strokeColor ?? "#000000"); syncCaptionValue(captionsStrokeWidth, payload.options.strokeWidth ?? 0);
      captionsStrokeColor.disabled = false; captionsStrokeWidth.disabled = false; captionsStrokeApply.disabled = false;
      syncCaptionValue(captionsColor, payload.options.textColor ?? "#ffffff");
      captionsColor.disabled = false; captionsColorApply.disabled = false;
      const fontDraft = captionsFont.value;
      captionsFont.replaceChildren();
      for (const font of payload.fonts) {
        const option = document.createElement("option"); option.value = font.name; option.textContent = font.name + (font.available ? "" : " (indisponível)"); option.disabled = !font.available; captionsFont.append(option);
      }
      if (!payload.fonts.some(font => font.name === payload.currentFont && font.available)) {
        const option = document.createElement("option"); option.value = ""; option.textContent = "Fonte atual personalizada ou indisponível"; option.disabled = true; captionsFont.prepend(option);
      }
      captionsFont.value = fontDraft;
      syncCaptionValue(captionsFont, payload.fonts.some(font => font.name === payload.currentFont && font.available) ? payload.currentFont : "");
      captionsFont.disabled = false; captionsFontApply.disabled = false;
      syncCaptionValue(captionsFontSize, payload.options.fontSize);
      captionsFontSize.max = Math.min(payload.options.width, payload.options.height);
      captionsFontSize.disabled = false; captionsFontSizeApply.disabled = false;
      syncCaptionValue(captionsTextAlign, payload.options.textAlign ?? "center"); captionsTextAlign.disabled = false; captionsTextAlignApply.disabled = false;
      syncCaptionValue(captionsAlign, payload.options.align ?? "center"); captionsAlign.disabled = false; captionsAlignApply.disabled = false;
      syncCaptionValue(captionsBottom, payload.options.bottom);
      captionsBottom.max = payload.options.height - 1;
      captionsBottom.disabled = false; captionsBottomApply.disabled = false;
      captionsPreset.disabled = false;
      captionsPresetApply.disabled = !captionsPreset.value;
      renderDiagnostics(captionsDiagnostics, panel.srtNotice ? [panel.srtNotice] : []);
      renderCaptions(panel, arrayOrEmpty(payload.cues));
    } catch (error) {
      if (stale()) return;
      renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Não foi possível ler as legendas: " + error.message }]);
    }
  }

  /*
   * Atualiza as linhas no lugar: linha que continua não sai do DOM (o foco fica nela) e texto ainda não aplicado
   * não é sobrescrito. Os tempos mostrados são os da timeline (início do host mais o da legenda).
   */
  function renderCaptions(panel, cues) {
    panel.cues = cues;
    const host = findClip(panel.hostId);
    const base = host !== null && host.start !== null ? host.start : 0;
    const keep = new Set(cues.map((cue) => cue.id));
    for (const [id, row] of panel.rows) {
      if (keep.has(id)) continue;
      if (row.input.value !== row.input.dataset.serverText || row.start.value !== row.start.dataset.saved || row.end.value !== row.end.dataset.saved || [...row.words.querySelectorAll(".caption-word")].some(field => field.value !== field.dataset.saved)) {
        renderDiagnostics(row.diagnostics, [{ severity: "error", message: "A legenda de origem mudou ou foi removida; descarte o rascunho explicitamente." }]);
        continue;
      }
      row.item.remove();
      panel.rows.delete(id);
    }
    cues.forEach((cue, index) => {
      let row = panel.rows.get(cue.id);
      if (row === undefined) {
        row = createCaptionRow(panel, cue.id);
        panel.rows.set(cue.id, row);
      }
      row.time.textContent = formatSeconds(base + cue.start) + " – " + formatSeconds(base + cue.end);
      if (row.input.value === row.input.dataset.serverText) row.input.value = cue.text;
      row.input.dataset.serverText = cue.text;
      const existing = [...row.words.querySelectorAll(".caption-word")];
      const words = cue.words ?? [];
      if (existing.some((field, index) => field.value !== field.dataset.saved && (!words[index] || words[index].word !== field.dataset.saved))) {
        for (const field of existing) if (field.value !== field.dataset.saved) field.dataset.conflict = "true";
        renderDiagnostics(row.diagnostics, [{ severity: "error", message: "A palavra de origem mudou; descarte o rascunho antes de continuar." }]);
      }
      for (const [index, word] of words.entries()) {
        let field = existing[index];
        if (!field) {
          field = document.createElement("input");
          field.className = "caption-word";
          field.addEventListener("input", updateExportButton);
          field.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
          field.setAttribute("aria-label", "Palavra " + (index + 1) + " da legenda " + cue.id);
          const button = document.createElement("button");
          button.type = "button"; button.textContent = "Salvar palavra " + (index + 1);
          button.addEventListener("click", () => {
            const current = panel.cues.find(entry => entry.id === cue.id);
            if (field.dataset.conflict === "true" || !current?.words?.[index] || field.dataset.saved !== current.words[index].word) {
              renderDiagnostics(row.diagnostics, [{ severity: "error", message: "A palavra de origem mudou; descarte o rascunho antes de continuar." }]); return;
            }
            if (row.input.value !== row.input.dataset.serverText || panel.captionChain || pendingCaptionSaves || state.inflight) {
              renderDiagnostics(row.diagnostics, [{ severity: "error", message: "Aguarde a gravação ou aplique o texto antes de editar uma palavra." }]); return;
            }
            const value = field.value.trim();
            if (!value || /\s/.test(value)) {
              renderDiagnostics(row.diagnostics, [{ severity: "error", message: "Informe uma única palavra sem espaços." }]); return;
            }
            const tokens = current.words.map(entry => entry.word);
            tokens[index] = value;
            row.input.value = tokens.join(" ");
            updateExportButton();
            const savedValue = value;
            queueCaption(panel, row.input, row.diagnostics, cue.id, () => { field.dataset.saved = savedValue; updateExportButton(); });
          });
          row.words.append(field, button);
        }
        if (field.dataset.saved === undefined || field.value === field.dataset.saved) field.value = word.word;
        if (field.dataset.conflict !== "true") field.dataset.saved = word.word;
        field.title = word.start + " – " + word.end + " s";
      }
      for (const field of existing.slice(words.length)) {
        if (field.value !== field.dataset.saved) { field.dataset.conflict = "true"; continue; }
        field.nextElementSibling?.remove(); field.remove();
      }
      for (const [field, value] of [[row.start, cue.start], [row.end, cue.end]]) {
        if (field.value === field.dataset.saved) field.value = String(value);
        field.dataset.saved = String(value);
      }
      if (captionsList.children[index] !== row.item) captionsList.insertBefore(row.item, captionsList.children[index] ?? null);
    });
    filterCaptions();
    captionsStatus.hidden = true;
    panel.current = undefined;
    paintCurrentCaption();
    updateExportButton();
  }

  document.getElementById("captionsReload").addEventListener("click", () => loadCaptions());
  captionsBackgroundApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsOpacity.reportValidity()) return;
    const color = captionsBackground.value, opacity = Number(captionsOpacity.value), revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsBackground.disabled = true; captionsOpacity.disabled = true; captionsBackgroundApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/background", { color, opacity, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar fundo: " + error.message }]); });
  });
  captionsShadowApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsShadowOpacity.reportValidity() || !captionsShadowBlur.reportValidity()) return;
    const body = { color: captionsShadowColor.value, opacity: Number(captionsShadowOpacity.value), blur: Number(captionsShadowBlur.value), revision: panel.revision, compositionRevision: panel.compositionRevision };
    captionsShadowApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/shadow", body);
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar sombra: " + error.message }]); });
  });
  captionsStrokeApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsStrokeWidth.reportValidity()) return;
    const color = captionsStrokeColor.value, width = Number(captionsStrokeWidth.value), revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsStrokeColor.disabled = true; captionsStrokeWidth.disabled = true; captionsStrokeApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/stroke", { color, width, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar contorno: " + error.message }]); });
  });
  captionsColorApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision) return;
    const color = captionsColor.value, revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsColor.disabled = true; captionsColorApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/color", { color, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar cor: " + error.message }]); });
  });
  captionsHighlightApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision) return;
    const color = captionsHighlight.value, revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsHighlight.disabled = true; captionsHighlightApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/highlight", { color, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar destaque: " + error.message }]); });
  });
  captionsFontApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsFont.value) return;
    const font = captionsFont.value, revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsFont.disabled = true; captionsFontApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/font", { font, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar fonte: " + error.message }]); });
  });
  captionsFontSizeApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsFontSize.reportValidity() || captionsFontSize.value === "") return;
    const fontSize = Number(captionsFontSize.value);
    const revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsFontSize.disabled = true; captionsFontSizeApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/font-size", { fontSize, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar tamanho: " + error.message }]); });
  });


  captionsTextAlignApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision) return;
    const align = captionsTextAlign.value;
    const revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsTextAlign.disabled = true; captionsTextAlignApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/text-align", { align, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar alinhamento: " + error.message }]); });
  });

  captionsAlignApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision) return;
    const align = captionsAlign.value;
    const revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsAlign.disabled = true; captionsAlignApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/align", { align, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar alinhamento: " + error.message }]); });
  });

  captionsBottomApply.addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || !captionsBottom.reportValidity() || captionsBottom.value === "") return;
    const bottom = Number(captionsBottom.value);
    const revision = panel.revision, compositionRevision = panel.compositionRevision;
    captionsBottom.disabled = true; captionsBottomApply.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/position", { bottom, revision, compositionRevision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { panel.revision = null; renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao ajustar posição: " + error.message }]); });
  });

  captionsPreset.addEventListener("change", () => { captionsPresetApply.disabled = !captionsPreset.value; });
  captionsPresetApply.addEventListener("click", () => {
    const panel = state.captions;
    const preset = captionsPreset.value;
    if (!panel || !preset || !panel.revision || !panel.compositionRevision) return;
    const revision = panel.revision;
    const compositionRevision = panel.compositionRevision;
    captionsPresetApply.disabled = true;
    captionsPreset.disabled = true;
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/preset", {
        preset, revision, compositionRevision,
      });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) {
        renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload));
        // Uma revisão recusada não deve ser reutilizada; a próxima seleção exige releitura.
        panel.revision = null;
        captionsPreset.disabled = true;
        captionsPresetApply.disabled = true;
        return;
      }
      captionsPreset.value = "";
      await refreshComposition();
      reloadPreview();
    }).catch((error) => {
      if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao trocar modelo: " + error.message }]);
    });
  });

  document.getElementById("captionsShiftApply").addEventListener("click", () => {
    const panel = state.captions;
    const input = document.getElementById("captionsShift");
    if (!panel || !panel.revision || !panel.compositionRevision || captionsDirty() || input.value === "" || !Number.isFinite(input.valueAsNumber)) {
      renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Salve as edições e informe o deslocamento em segundos." }]); return;
    }
    const body = { delta: input.valueAsNumber, revision: panel.revision, compositionRevision: panel.compositionRevision };
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/shift", body);
      if (result.payload?.history) applyHistory(result.payload.history);
      if (state.captions !== panel) return;
      if (!result.ok) { renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      await refreshComposition(); reloadPreview();
    }).catch(error => { if (state.captions === panel) renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao deslocar legendas: " + error.message }]); });
  });

  let captionSearchIndex = -1;
  const captionSearchStatus = document.getElementById("captionsSearchStatus");
  const captionPrevious = document.getElementById("captionsPrevious");
  const captionNext = document.getElementById("captionsNext");
  function captionSearchResults() {
    const panel = state.captions;
    if (!panel || !captionsSearch.value.trim()) return [];
    return panel.cues.filter(cue => captionMatches(panel.rows.get(cue.id).input.value, captionsSearch.value));
  }
  function filterCaptions() {
    if (state.captions === null) return;
    for (const row of state.captions.rows.values()) row.item.hidden = !captionMatches(row.input.value, captionsSearch.value);
    captionSearchIndex = -1;
    const count = captionSearchResults().length;
    captionPrevious.disabled = captionNext.disabled = count === 0;
    captionSearchStatus.textContent = captionsSearch.value.trim() ? count + " resultado(s)" : "";
  }
  function navigateCaption(direction) {
    const results = captionSearchResults();
    if (!results.length) return;
    captionSearchIndex = captionSearchIndex < 0 ? (direction > 0 ? 0 : results.length - 1) : (captionSearchIndex + direction + results.length) % results.length;
    const cue = results[captionSearchIndex];
    const host = findClip(state.captions.hostId);
    if (host && host.start !== null) seekPreview(host.start + cue.start);
    state.captions.rows.get(cue.id).item.scrollIntoView({ block: "nearest" });
    captionSearchStatus.textContent = (captionSearchIndex + 1) + " de " + results.length;
  }
  captionsSearch.addEventListener("input", filterCaptions);
  captionsSearch.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); navigateCaption(event.shiftKey ? -1 : 1); }
  });
  document.getElementById("captionsClearSearch").addEventListener("click", () => {
    captionsSearch.value = "";
    filterCaptions();
    captionsSearch.focus();
  });
  captionPrevious.addEventListener("click", () => navigateCaption(-1));
  captionNext.addEventListener("click", () => navigateCaption(1));
  document.getElementById("captionsReplaceAll").addEventListener("click", () => {
    const panel = state.captions;
    const query = captionsSearch.value;
    if (!panel || !query.trim()) return;
    const replacement = document.getElementById("captionsReplace").value;
    let count = 0;
    for (const row of panel.rows.values()) {
      if (!row.input.value.includes(query)) continue;
      const next = row.input.value.split(query).join(replacement);
      if (next === row.input.value) continue;
      row.input.value = next;
      count++;
    }
    updateExportButton();
    if (count) captionsSearch.value = "";
    filterCaptions();
    captionSearchStatus.textContent = count + " legenda(s) alterada(s) em rascunho";
  });
  document.getElementById("captionsApplyDrafts").addEventListener("click", () => {
    const panel = state.captions;
    if (!panel || !panel.revision || !panel.compositionRevision || panel.captionChain || pendingCaptionSaves > 0 || state.inflight > 0) {
      renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Aguarde a gravação ou recarregue as legendas." }]); return;
    }
    const edits = [...panel.rows].filter(([, row]) => row.input.value !== row.input.dataset.serverText).map(([id, row]) => ({ id, text: row.input.value }));
    if (!edits.length) return;
    const body = { edits, revision: panel.revision, compositionRevision: panel.compositionRevision };
    pendingCaptionSaves++; updateToolbar();
    mutationQueue = mutationQueue.then(async () => {
      const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/batch-text", body);
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(captionsDiagnostics, withCodes(result.diagnostics, result.payload)); return; }
      panel.request += 1;
      panel.revision = null; panel.compositionRevision = result.payload.compositionRevision;
      for (const edit of edits) { const row = panel.rows.get(edit.id); if (row) row.input.dataset.serverText = edit.text; }
      updateExportButton(); renderDiagnostics(captionsDiagnostics, []);
      await refreshComposition(); reloadPreview();
    }).catch(error => renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Falha ao salvar legendas: " + error.message }]))
      .finally(() => { pendingCaptionSaves--; updateToolbar(); });
  });
  captionsSrtButton.addEventListener("click", () => {
    const panel = state.captions;
    const host = panel && findClip(panel.hostId);
    if (panel) panel.srtNotice = null;
    if (panel && captionsDirty()) {
      panel.srtNotice = { severity: "error", message: "Carregue as legendas e aplique os textos antes de exportar SRT." };
      renderDiagnostics(captionsDiagnostics, [panel.srtNotice]);
      return;
    }
    if (panel && (pendingCaptionSaves > 0 || !panel.revision)) {
      panel.srtNotice = { severity: "error", message: "Aguarde a gravação e a releitura das legendas antes de exportar SRT; depois, tente novamente." };
      renderDiagnostics(captionsDiagnostics, [panel.srtNotice]);
      return;
    }
    if (!panel || !host || host.start === null || host.duration === null || !panel.cues.length || captionsDirty()) {
      renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: "Carregue as legendas e aplique os textos antes de exportar SRT." }]);
      return;
    }
    try {
      const srt = captionsSrt(panel.cues, host.start, host.duration);
      downloadCaptionFile(srt, "legendas.srt");
      panel.srtNotice = captionsSrtCanReimport(panel.cues, host.start, host.duration) ? null : { severity: "warning", message: "SRT exportado. Algumas legendas estão sobrepostas ou fora de ordem: para reimportar no Studio, ajuste os tempos antes da exportação." };
      renderDiagnostics(captionsDiagnostics, panel.srtNotice ? [panel.srtNotice] : []);
    } catch (error) {
      renderDiagnostics(captionsDiagnostics, [{ severity: "error", message: error.message }]);
    }
  });

  function createCaptionRow(panel, cueId) {
    const item = document.createElement("li");
    item.className = "caption-row";
    item.dataset.cueId = cueId;
    const form = document.createElement("form");
    form.noValidate = true;
    const time = document.createElement("button");
    time.type = "button";
    time.className = "caption-time";
    time.title = "Levar o playhead ao início desta legenda";
    const edit = document.createElement("div");
    edit.className = "caption-edit";
    const input = document.createElement("textarea");
    input.rows = 2;
    input.title = "Enter aplica; Shift+Enter insere quebra de linha; Alt+setas navega entre legendas";
    input.addEventListener("keydown", (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      const visible = panel.cues.map(cue => panel.rows.get(cue.id)).filter(row => row && !row.item.hidden);
      const index = visible.findIndex(row => row.input === input);
      const target = visible[index + (event.key === "ArrowDown" ? 1 : -1)];
      event.preventDefault();
      if (index >= 0 && target) target.input.focus();
    });
    input.className = "caption-text";
    input.autocomplete = "off";
    input.enterKeyHint = "done";
    input.setAttribute("aria-label", "Texto da legenda " + cueId);
    input.dataset.serverText = "";
    const apply = document.createElement("button");
    apply.type = "submit";
    apply.className = "primary-button caption-apply";
    apply.textContent = "Aplicar";
    const start = document.createElement("input");
    const end = document.createElement("input");
    for (const [field, label] of [[start, "Início"], [end, "Fim"]]) {
      field.type = "number"; field.min = "0"; field.step = "0.001"; field.placeholder = label + " (s)"; field.title = label + " em segundos locais ao host";
      field.setAttribute("aria-label", label + " da legenda " + cueId + " (segundos locais)");
      field.dataset.saved = "";
      field.addEventListener("input", updateExportButton);
    }
    const timingApply = document.createElement("button");
    timingApply.type = "button"; timingApply.className = "caption-timing-apply"; timingApply.textContent = "Aplicar tempos";
    timingApply.addEventListener("click", () => {
      if (start.value === "" || end.value === "") {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Informe início e fim antes de aplicar os tempos." }]);
        return;
      }
      const requested = { start: Number(start.value), end: Number(end.value) };
      pendingCaptionSaves++; updateToolbar();
      mutationQueue = mutationQueue.then(async () => {
        // A releitura pode estar em curso quando o clique chega: espera, relê e só então desiste.
        for (let attempt = 0; attempt < 3 && (!panel.revision || !panel.compositionRevision); attempt++) {
          if (panel.loading) await panel.loading;
          if ((!panel.revision || !panel.compositionRevision) && !panel.loading) await loadCaptions();
        }
        if (!panel.revision || !panel.compositionRevision) throw new Error("Recarregue as legendas antes de aplicar os tempos.");
        const body = { ...requested, revision: panel.revision, compositionRevision: panel.compositionRevision };
        const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/" + encodeURIComponent(cueId), body);
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (!result.ok) { renderDiagnostics(diagnostics, withCodes(result.diagnostics, result.payload)); return; }
        // Uma leitura iniciada antes da gravação não pode restaurar tempos antigos.
        panel.request += 1;
        const cue = panel.cues.find(entry => entry.id === cueId);
        if (cue) { cue.start = body.start; cue.end = body.end; }
        start.dataset.saved = String(body.start); end.dataset.saved = String(body.end);
        const host = findClip(panel.hostId);
        if (host && host.start !== null) time.textContent = formatSeconds(host.start + body.start) + " – " + formatSeconds(host.start + body.end);
        panel.revision = result.payload.revision; panel.compositionRevision = result.payload.compositionRevision;
        if (state.captions === panel) { panel.current = undefined; paintCurrentCaption(); updateExportButton(); }
        renderDiagnostics(diagnostics, []); await refreshComposition();
        while (state.captions === panel && panel.loading) {
          const loading = panel.loading;
          await loading;
          if (panel.loading === loading) break;
        }
        reloadPreview();
      }).catch((error) => renderDiagnostics(diagnostics, [{ severity: "error", message: error.message }]))
        .finally(() => { pendingCaptionSaves--; updateToolbar(); });
    });
    const diagnostics = document.createElement("div");
    diagnostics.className = "diagnostics";
    diagnostics.setAttribute("role", "status");
    const position = document.createElement("input");
    position.type = "number"; position.min = "1"; position.step = "1"; position.placeholder = "Após palavra nº";
    position.setAttribute("aria-label", "Dividir após palavra da legenda " + cueId);
    const splitTime = document.createElement("input");
    splitTime.type = "number"; splitTime.min = "0"; splitTime.step = "0.001"; splitTime.placeholder = "Tempo de divisão (s, frases)";
    splitTime.setAttribute("aria-label", "Tempo de divisão da legenda " + cueId);
    const split = document.createElement("button"); split.type = "button"; split.className = "caption-split"; split.textContent = "Dividir";
    const merge = document.createElement("button"); merge.type = "button"; merge.className = "caption-merge"; merge.textContent = "Unir à próxima";
    const structural = (operation) => {
      if (pendingCaptionSaves > 0) {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Aguarde a gravação e a releitura das legendas antes de continuar." }]); return;
      }
      if (captionsDirty() || !panel.revision || !panel.compositionRevision) {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Aplique os rascunhos e recarregue as legendas antes de continuar." }]); return;
      }
      const cue = panel.cues.find(c => c.id === cueId);
      const index = panel.cues.indexOf(cue);
      if (operation === "split" && (!position.value || (!cue.words && !splitTime.value))) {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Informe a posição e, para frases, o tempo de divisão." }]); return;
      }
      if (operation === "merge" && !panel.cues[index + 1]) {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Não há próxima legenda." }]); return;
      }
      const body = { op: operation, id: cueId, revision: panel.revision, compositionRevision: panel.compositionRevision };
      if (operation === "split") { body.wordCount = Number(position.value); if (!cue.words) body.time = Number(splitTime.value); }
      else body.secondId = panel.cues[index + 1].id;
      pendingCaptionSaves++; updateToolbar();
      mutationQueue = mutationQueue.then(async () => {
        const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/structure", body);
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (!result.ok) { renderDiagnostics(diagnostics, withCodes(result.diagnostics, result.payload)); return; }
        await refreshComposition();
        while (state.captions === panel && panel.loading) {
          const loading = panel.loading;
          await loading;
          if (panel.loading === loading) break;
        }
        reloadPreview();
        renderDiagnostics(captionsDiagnostics, [{ severity: "info", message: operation === "split" ? "Legenda dividida." : "Legendas unidas." }]);
      }).catch(error => renderDiagnostics(diagnostics, [{ severity: "error", message: error.message }]))
        .finally(() => { pendingCaptionSaves--; updateToolbar(); });
    };
    split.addEventListener("click", () => structural("split"));
    merge.addEventListener("click", () => structural("merge"));
    const discard = document.createElement("button");
    discard.type = "button"; discard.className = "caption-discard"; discard.textContent = "Descartar rascunho";
    discard.setAttribute("aria-label", "Descartar rascunho da legenda " + cueId);
    discard.addEventListener("click", () => {
      if (state.inflight > 0 || panel.captionChain || !panel.revision) {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Aguarde a gravação ou recarregue as legendas antes de descartar." }]); return;
      }
      input.value = input.dataset.serverText; start.value = start.dataset.saved; end.value = end.dataset.saved;
      const cue = panel.cues.find(entry => entry.id === cueId);
      for (const [index, field] of [...words.querySelectorAll(".caption-word")].entries()) {
        if (!cue?.words?.[index]) { field.nextElementSibling?.remove(); field.remove(); continue; }
        field.value = cue.words[index].word; field.dataset.saved = field.value; delete field.dataset.conflict;
      }
      renderDiagnostics(diagnostics, []); filterCaptions(); updateExportButton();
    });
    const words = document.createElement("div");
    words.className = "caption-words";
    edit.append(input, apply, words, start, end, timingApply, discard, position, splitTime, split, merge);
    form.append(time, edit, diagnostics);
    item.append(form);

    time.addEventListener("click", () => {
      const host = findClip(panel.hostId);
      const cue = panel.cues.find((entry) => entry.id === cueId);
      if (host !== null && host.start !== null && cue !== undefined) seekPreview(host.start + cue.start);
    });
    input.addEventListener("input", () => { updateExportButton(); filterCaptions(); });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    });
    for (const field of [start, end, position, splitTime]) {
      field.addEventListener("keydown", (event) => { if (event.key === "Enter") event.preventDefault(); });
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      queueCaption(panel, input, diagnostics, cueId);
    });
    return { item, time, input, start, end, diagnostics, words };
  }

  /* POST /api/captions/<host>/<legenda>; recusa aparece na própria linha, com o arquivo intacto. */
  function queueCaption(panel, input, diagnostics, cueId, onSaved) {
    const text = input.value;
    const chain = panel.captionChain ?? { revision: panel.revision, compositionRevision: panel.compositionRevision, pending: 0 };
    panel.captionChain = chain;
    chain.pending += 1;
    pendingCaptionSaves += 1;
    updateToolbar();
    mutationQueue = mutationQueue
      .then(async () => {
        // A releitura pode estar em andamento ou começar enquanto o texto é aplicado: espere a última,
        // releia uma vez se não houver leitura e só então desista. Tentativas limitadas para falhar alto.
        for (let attempt = 0; attempt < 3 && (!chain.revision || !chain.compositionRevision); attempt++) {
          if (panel.loading) await panel.loading;
          chain.revision = panel.revision;
          chain.compositionRevision = panel.compositionRevision;
          if ((!chain.revision || !chain.compositionRevision) && !panel.loading) await loadCaptions();
        }
        if (!chain.revision || !chain.compositionRevision) throw new Error("Recarregue as legendas antes de aplicar o texto.");
        const result = await mutate("POST", "/api/captions/" + encodeURIComponent(panel.hostId) + "/" + encodeURIComponent(cueId), { text, revision: chain.revision, compositionRevision: chain.compositionRevision });
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (!result.ok) {
          renderDiagnostics(diagnostics, withCodes(result.diagnostics, result.payload));
          return;
        }
        chain.revision = result.payload.revision;
        chain.compositionRevision = result.payload.compositionRevision;
        renderDiagnostics(diagnostics, []);
        /* Uma leitura iniciada antes da gravação não pode restaurar o texto antigo por cima do salvo. */
        panel.request += 1;
        /* O que foi enviado deixa de ser rascunho: a releitura traz o texto como ficou no arquivo. */
        panel.revision = null;
        input.dataset.serverText = text;
        if (onSaved) onSaved();
        updateExportButton();
        await refreshComposition();
      })
      .catch((error) => {
        renderDiagnostics(diagnostics, [{ severity: "error", message: "Falha ao salvar a legenda: " + error.message }]);
      }).finally(() => {
        chain.pending -= 1;
        pendingCaptionSaves -= 1;
        updateToolbar();
        if (chain.pending === 0 && panel.captionChain === chain) panel.captionChain = null;
      });
    return mutationQueue;
  }

  /* Marca a legenda sob o playhead e a mantém à vista; com o foco na lista, a rolagem fica com quem edita. */
  function paintCurrentCaption() {
    const panel = state.captions;
    if (panel === null) return;
    const host = findClip(panel.hostId);
    let ids = [];
    if (host !== null && host.start !== null) {
      const local = state.playhead - host.start;
      const inside = host.duration === null || local < host.duration - 0.0005;
      if (inside) ids = activeCueIndices(panel.cues, local).map(index => panel.cues[index].id);
    }
    const key = JSON.stringify(ids);
    if (key === panel.current) return;
    panel.current = key;
    const active = new Set(ids);
    for (const [cueId, row] of panel.rows) {
      row.item.classList.toggle("is-current", active.has(cueId));
      if (active.has(cueId)) row.item.setAttribute("aria-current", "true");
      else row.item.removeAttribute("aria-current");
    }
    const current = panel.rows.get(ids[0]);
    if (current === undefined || captionsList.contains(document.activeElement) || captionsList.matches(":hover")) return;
    const top = current.item.offsetTop;
    const bottom = top + current.item.offsetHeight;
    if (top < captionsList.scrollTop) captionsList.scrollTop = top;
    else if (bottom > captionsList.scrollTop + captionsList.clientHeight) captionsList.scrollTop = bottom - captionsList.clientHeight;
  }

  /* Keyframes (EDT-47) */

  const motionCopy = document.getElementById("motionCopy");
  const motionCopySource = document.getElementById("motionCopySource");
  const motionCopyApply = document.getElementById("motionCopyApply");
  const motionCopyStatus = document.getElementById("motionCopyStatus");
  let motionCopyRunning = false;
  function syncMotionCopy(clip) {
    const origins = state.clips.filter(other => other.id !== clip.id && other.parentId === null && other.editable &&
      other.tag !== "audio" && (["enter", "exit", "emphasis", "camera"].some(kind => other.motion[kind]) ||
        other.keyframes.some(point => Object.keys(point).some(key => !["time", "curve", "volume"].includes(key)))));
    motionCopy.hidden = !clip.editable || clip.parentId !== null || clip.tag === "audio" || origins.length === 0;
    if (motionCopy.dataset.target !== clip.id) {
      motionCopy.dataset.target = clip.id;
      motionCopyStatus.textContent = "";
    }
    const picked = motionCopySource.value;
    motionCopySource.replaceChildren(new Option("Escolha um clip", ""),
      ...origins.map(other => new Option(other.label || other.id, other.id)));
    if (origins.some(other => other.id === picked)) motionCopySource.value = picked;
    motionCopyApply.disabled = !motionCopySource.value || motionCopyRunning;
  }
  motionCopySource.addEventListener("change", () => { motionCopyApply.disabled = !motionCopySource.value || motionCopyRunning; });
  motionCopyApply.addEventListener("click", async () => {
    const to = state.selectedId;
    if (!to || motionCopyRunning || !motionCopySource.value) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      motionCopyStatus.textContent = "Aplique ou descarte a edição em curso primeiro.";
      return;
    }
    motionCopyRunning = motionCopyApply.disabled = true;
    try {
      const result = await mutate("POST", "/api/motion/copy", { from: motionCopySource.value, to, revision: state.markerRevision });
      if (result.ok) {
        applyHistory(result.payload.history);
        await refreshComposition();
      }
      if (state.selectedId === to) motionCopyStatus.textContent = result.ok ? "Movimento visual copiado." : result.diagnostics.map(item => item.message).join(" ");
    } finally {
      motionCopyRunning = false;
      motionCopyApply.disabled = !motionCopySource.value;
    }
  });

  function renderKeyframes(clip) {
    const marked = markedKeyframes.clipId === clip.id ? markedKeyframes.times : new Set();
    renderKeyframeSection(keyframeSection, clip, {
      playhead: state.playhead,
      selected: state.selectedKeyframe === null ? null : state.selectedKeyframe.time,
      prop: state.keyframeProp,
      onProp: (prop) => {
        state.keyframeProp = prop;
        renderKeyframes(clip);
        keyframeSection.querySelector(".kf-prop")?.focus({ preventScroll: true });
      },
      onAdd: (prop) => addKeyframe(prop),
      onSelect: (time) => selectKeyframe(clip.id, time),
      onEdit: (change) => queueKeyframe(clip.id, { op: "edit", ...change }),
      marked,
      batchCurve: state.keyframeBatchCurve,
      onBatchCurveChoice: (curve) => { state.keyframeBatchCurve = curve; },
      onMark: (time, checked) => {
        if (markedKeyframes.clipId !== clip.id) markedKeyframes = { clipId: clip.id, times: new Set() };
        if (checked) markedKeyframes.times.add(time); else markedKeyframes.times.delete(time);
      },
      onBatchCurve: (times, curve) => queueKeyframe(clip.id, { op: "curve-batch", times, curve, revision: state.markerRevision }),
      onRemove: (time) => queueKeyframe(clip.id, { op: "remove", time, track: state.keyframeProp === "volume" ? "volume" : "visual" }),
    });
  }
  let markedKeyframes = { clipId: null, times: new Set() };

  function sameKeyframeTime(a, b) {
    return Math.abs(a - b) <= 0.0005;
  }

  function roundMs(value) {
    return Math.round(value * 1000) / 1000;
  }

  /* Depois de recarregar (edição, undo, redo): a seleção só sobrevive se o ponto ainda existe. */
  function keepKeyframeSelection() {
    const selected = state.selectedKeyframe;
    if (selected === null) return;
    const clip = findClip(selected.clipId);
    if (!clip || !clip.keyframes.some((point) => sameKeyframeTime(point.time, selected.time))) state.selectedKeyframe = null;
  }

  function selectKeyframe(clipId, time) {
    state.selectedKeyframe = time === null ? null : { clipId, time };
    paintKeyframeSelection();
    const clip = findClip(clipId);
    if (clip && time !== null && clip.start !== null) seekPreview(clamp(clip.start + time, 0, maxPlayhead()), true);
    if (clip && clip.id === state.selectedId) renderKeyframes(clip);
  }

  function paintKeyframeSelection() {
    const selected = state.selectedKeyframe;
    for (const mark of timelineRows.querySelectorAll(".kf-mark")) {
      const on = selected !== null && mark.dataset.clipId === selected.clipId && sameKeyframeTime(Number(mark.dataset.time), selected.time);
      mark.classList.toggle("is-selected", on);
    }
  }

  /* "Adicionar no playhead" só vale com o playhead dentro do clip. */
  function refreshKeyframeAddState() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    const add = keyframeSection.querySelector(".kf-add-button");
    if (!clip || !add || clip.start === null || clip.duration === null) return;
    const local = state.playhead - clip.start;
    const inside = local >= -0.0005 && local <= clip.duration + 0.0005;
    add.disabled = clip.editable !== true || !inside;
    add.title = inside ? "Atalho: K" : "Posicione o playhead dentro do clip";
  }

  function addKeyframe(requestedProp) {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || clip.start === null || clip.duration === null) return mutationQueue;
    const local = roundMs(roundToFrame(state.playhead, state.fps) - clip.start);
    if (clip.editable !== true || local < -0.0005 || local > clip.duration + 0.0005) {
      renderDiagnostics(inspectorDiagnostics, [
        { severity: "info", message: "Selecione um clip editável e posicione o playhead dentro dele para adicionar um keyframe." },
      ]);
      return mutationQueue;
    }
    const allowed = keyframePropsFor(clip);
    const prop = allowed.some((item) => item.prop === requestedProp) ? requestedProp : allowed[0].prop;
    state.keyframeProp = prop;
    return queueKeyframe(clip.id, { op: "add", time: clamp(local, 0, roundMs(clip.duration)), prop });
  }

  function removeSelectedKeyframe() {
    const selected = state.selectedKeyframe;
    if (selected === null) return mutationQueue;
    return queueKeyframe(selected.clipId, { op: "remove", time: selected.time, track: state.keyframeProp === "volume" ? "volume" : "visual" });
  }

  /* POST /api/clips/<id>/keyframes; a seleção acompanha o ponto (add/move) ou some (remove). */
  function queueKeyframe(id, body) {
    mutationQueue = mutationQueue
      .then(async () => {
        const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/keyframes", body);
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (result.ok) {
          if (body.op === "add") state.selectedKeyframe = { clipId: id, time: roundMs(body.time) };
          else if (body.op === "move") state.selectedKeyframe = { clipId: id, time: roundMs(body.to) };
          else if (body.op === "remove") state.selectedKeyframe = null;
        }
        state.inspectorDirty = false;
        await refreshComposition();
        if (!result.ok) renderDiagnostics(inspectorDiagnostics, result.diagnostics);
      })
      .catch((error) => {
        renderDiagnostics(inspectorDiagnostics, [{ severity: "error", message: "Falha ao salvar o keyframe: " + error.message }]);
      });
    return mutationQueue;
  }

  async function loadMotionPresets() {
    try {
      const response = await fetch("/api/motion/presets", { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(payload.message || "HTTP " + response.status);
      state.motionPresets = payload;
      populateTransitionGallery(payload.transition ?? []);
      if (state.selectedId !== null && !state.inspectorDirty) fillInspector();
    } catch (error) {
      renderDiagnostics(toolDiagnostics, [
        { severity: "error", message: "Não foi possível carregar os presets de movimento: " + error.message },
      ]);
    }
  }

  const transitionGalleryStatus = document.getElementById("transitionGalleryStatus");
  function galleryPartner(clip) {
    if (!clip || !clip.editable || clip.parentId !== null || clip.linkGroup || clip.tag === "audio") return null;
    const partner = transitionPartner(state.clips, clip);
    return partner?.tag === "audio" ? null : partner;
  }

  function useGalleryTransition(clip, preset) {
    const choices = state.motionPresets?.transition ?? [];
    const partner = galleryPartner(clip);
    if (!partner || !choices.some(choice => choice.name === preset)) {
      transitionGalleryStatus.textContent = "Escolha um clipe visual encostado no anterior.";
      return;
    }
    if (state.inspectorDirty || layerEditor.dirty()) {
      transitionGalleryStatus.textContent = "Aplique ou descarte a edição em curso primeiro.";
      return;
    }
    const entry = clip.motion?.transition;
    const dur = entry?.dur ?? initialTransitionDuration(partner, clip);
    selectClip(clip.id);
    transitionGalleryStatus.textContent = "";
    void queueTransition(clip.id, {
      preset, dur, params: transitionParams(preset, entry?.params ?? {}, choices), revision: state.markerRevision,
    });
  }

  function populateTransitionGallery(choices) {
    const list = document.getElementById("transitionGalleryList");
    list.replaceChildren(...choices.map(preset => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tool-button transition-gallery-preset";
      button.dataset.transitionPreset = preset.name;
      button.draggable = true;
      const preview = document.createElement("img");
      preview.alt = "";
      preview.loading = "lazy";
      preview.src = "/__ff_motion/" + encodeURIComponent(preset.name) + ".gif";
      button.append(preview, document.createTextNode(preset.label));
      button.addEventListener("click", () => useGalleryTransition(findClip(state.selectedId), preset.name));
      button.addEventListener("dragstart", event => {
        if (!event.dataTransfer) return;
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(TRANSITION_DRAG_TYPE, preset.name);
      });
      item.append(button);
      return item;
    }));
  }

  let transitionDrop;
  function markTransitionDrop(target) {
    if (transitionDrop === target) return;
    transitionDrop?.classList.remove("is-transition-drop");
    transitionDrop = target;
    transitionDrop?.classList.add("is-transition-drop");
  }
  function transitionDropTarget(event) {
    const item = event.target instanceof Element && event.target.closest(".clip-bar, .ff-transition");
    return item || null;
  }
  timelineRows.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes(TRANSITION_DRAG_TYPE)) return;
    const target = transitionDropTarget(event);
    const clip = target && findClip(target.dataset.clipId);
    if (!galleryPartner(clip)) { markTransitionDrop(null); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    markTransitionDrop(target);
  });
  timelineRows.addEventListener("dragleave", event => {
    if (!transitionDrop?.contains(event.relatedTarget)) markTransitionDrop(null);
  });
  timelineRows.addEventListener("drop", event => {
    if (!event.dataTransfer?.types.includes(TRANSITION_DRAG_TYPE)) return;
    event.preventDefault();
    const target = transitionDropTarget(event);
    markTransitionDrop(null);
    if (target) useGalleryTransition(findClip(target.dataset.clipId), event.dataTransfer.getData(TRANSITION_DRAG_TYPE));
  });
  document.addEventListener("dragend", () => markTransitionDrop(null));

  function selectClip(id, toggle = false) {
    if (!findClip(id)) return;
    state.selectedInstance = null;
    document.getElementById("instanceColorForm").hidden = true;
    highlightInstance();
    if (toggle && state.selectedIds.has(id)) {
      state.selectedIds.delete(id);
      if (state.selectedIds.size === 0) { clearInspector(); return; }
      if (state.selectedId !== id) { updateSelectionStyles(); return; }
      id = [...state.selectedIds].at(-1);
    } else if (toggle) {
      state.selectedIds.add(id);
    } else {
      state.selectedIds = new Set([id]);
    }
    const changed = state.selectedId !== id || inspector.hidden;
    if (!changed && state.inspectorDirty) { updateSelectionStyles(); return; }
    if (state.selectedKeyframe !== null && state.selectedKeyframe.clipId !== id) state.selectedKeyframe = null;
    state.selectedId = id;
    layerEditor.sync(id);
    state.inspectorDirty = false;
    updateSelectionStyles();
    fillInspector();
    if (changed) inspectorPanel.scrollTop = 0;
  }

  function updateSelectionStyles() {
    for (const bar of timelineRows.querySelectorAll(".clip-bar")) {
      const selected = state.selectedIds.has(bar.dataset.clipId);
      bar.classList.toggle("is-selected", selected);
      bar.setAttribute("aria-pressed", String(selected));
    }
    for (const strip of timelineRows.querySelectorAll(".ff-transition")) {
      strip.classList.toggle("is-selected", state.selectedIds.has(strip.dataset.clipId));
    }
    for (const bar of timelineRows.querySelectorAll("[data-instance-id]")) {
      const selected = bar.dataset.instanceId === state.selectedInstance;
      bar.classList.toggle("is-selected", selected);
      bar.setAttribute("aria-pressed", String(selected));
    }
    updateToolbar();
    updateLibraryRelink();
  }

  /* Ferramentas: importar, dividir, desfazer/refazer */

  function splittable() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || clip.start === null || clip.end === null) return null;
    const at = state.playhead;
    if (at <= clip.start + MIN_SPLIT_PIECE || at >= clip.end - MIN_SPLIT_PIECE) return null;
    return { clip, at };
  }

  /** Clip selecionado que dá para excluir (da raiz, com data-clip-id explícito), ou null. */
  function deletable() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    return clip && clip.editable === true ? clip : null;
  }

  function updateToolbar() {
    const history = state.history;
    undoButton.disabled = state.busy || pendingCaptionSaves > 0 || !history.canUndo;
    redoButton.disabled = state.busy || pendingCaptionSaves > 0 || !history.canRedo;
    undoButton.title = pendingCaptionSaves > 0 ? "Aguarde a gravação das legendas" : history.undo ? "Desfazer: " + history.undo + " (Ctrl+Z)" : "Nada para desfazer (Ctrl+Z)";
    redoButton.title = pendingCaptionSaves > 0 ? "Aguarde a gravação das legendas" : history.redo ? "Refazer: " + history.redo + " (Ctrl+Shift+Z)" : "Nada para refazer (Ctrl+Shift+Z)";
    const selected = state.selectedId === null ? null : findClip(state.selectedId);
    const locked = isTrackLocked(selected);
    document.getElementById("detectScenes").disabled = state.busy || state.selectedIds.size !== 1 || !selected || selected.tag.toLowerCase() !== "video" || selected.start === null || selected.end === null || !state.markerRevision;
    document.getElementById("reframeButton").disabled = state.busy || !reframeSelection();
    extractAudioButton.disabled = state.busy || !selected || selected.tag.toLowerCase() !== "video" || !selected.hasAudio || !selected.editable || !state.markerRevision;
    document.getElementById("multicamButton").disabled = extractAudioButton.disabled || state.selectedIds.size !== 1 ||
      selected?.parentId !== null || selected.start === null || selected.end === null || Boolean(selected.linkGroup);
    splitButton.disabled = state.busy || locked || splittable() === null;
    deleteButton.disabled = state.busy || locked || deletable() === null;
    deleteRippleButton.disabled = deleteButton.disabled;
    timelineAdjustButton.disabled = deleteButton.disabled || state.selectedIds.size !== 1 || selected?.parentId !== null;
    closeGapButton.disabled = state.busy || locked || state.selectedIds.size !== 1 || deletable() === null;
    const selectedClips = [...state.selectedIds].map(findClip);
    for (const id of ["moveFrameLeft", "moveFrameRight"]) document.getElementById(id).disabled = state.busy || !state.markerRevision || !selectedClips.length || selectedClips.some(clip => !clip || !clip.editable || clip.parentId !== null || clip.start === null);
    document.getElementById("moveToPlayhead").disabled = state.busy || !state.markerRevision || selectedClips.length !== 1 || selectedClips.some(clip => !clip || !clip.editable || clip.parentId !== null || clip.start === null);
    linkButton.disabled = state.busy || selectedClips.length < 2 || selectedClips.some((clip) => !clip || !clip.editable || clip.isSubComposition);
    unlinkButton.disabled = state.busy || !selectedClips.some((clip) => clip && clip.linkGroup);
    duplicateButton.disabled = state.busy || locked || deletable() === null;
    duplicateButton.textContent = selected?.linkGroup ? "Duplicar grupo" : "Duplicar";
    importButton.disabled = state.busy;
    insertTextButton.disabled = state.busy;
    insertRectangleButton.disabled = state.busy;
    updateExportButton();
  }

  /* Exportar (EDT-46) */

  function exportRunning() {
    return state.exportJob !== null && state.exportJob.status === "running";
  }

  /* Com export rodando o botão reabre o progresso; senão só vale sem edição pendente nem inspetor sujo. */
  function updateExportButton() {
    const running = exportRunning();
    const blocked = !running && (state.busy || state.inflight > 0 || state.inspectorDirty || captionsDirty() || layerEditor.dirty());
    exportButton.disabled = blocked || state.exportDefaults === null;
    exportButton.textContent = running ? "Exportando " + Math.round(state.exportJob.percent) + "%" : "Exportar";
    exportButton.title = blocked
      ? "aplique as alterações antes de exportar"
      : running
        ? "Ver o progresso do export"
        : "Exportar o vídeo (renderiza o arquivo salvo)";
  }

  function applyExportJob(job) {
    state.exportJobs.set(job.id, job);
    if (job.status === "running" || state.exportJob?.id === job.id) state.exportJob = job;
    renderExport();
  }

  async function loadExport() {
    const before = new Map(state.exportJobs);
    try {
      const response = await fetch("/api/export", { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(payload.message || "HTTP " + response.status);
      state.exportDefaults = payload.defaults;
      // Um evento pode chegar depois de o servidor montar o GET, mas antes de o cliente ler a resposta.
      for (const job of payload.jobs ?? (payload.job ? [payload.job] : [])) {
        if (state.exportJobs.get(job.id) === before.get(job.id)) state.exportJobs.set(job.id, job);
      }
      const jobs = [...state.exportJobs.values()];
      state.exportJob = jobs.find(job => job.status === "running") ?? (payload.job ? state.exportJobs.get(payload.job.id) : null);
      fillExportForm();
      renderExport();
    } catch (error) {
      renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "Não foi possível ler o estado do export: " + error.message }]);
    }
  }

  function fillExportForm() {
    const defaults = state.exportDefaults;
    if (defaults === null) return;
    if (exportPreset.options.length === 0) {
      for (const name of defaults.presets) exportPreset.add(new Option(name, name));
      exportPreset.value = defaults.presets.includes("standard") ? "standard" : defaults.presets[0];
    }
    if (exportCodec.options.length === 0) {
      for (const name of defaults.codecs) exportCodec.add(new Option(name, name));
      exportCodec.value = defaults.codecs[0];
    }
    if (exportOutput.value === "") exportOutput.value = defaults.output;
    if (Number.isSafeInteger(defaults.maxTargetVideoBitrate)) exportBitrate.max = String(defaults.maxTargetVideoBitrate / 1_000_000);
    if (Number.isSafeInteger(defaults.maxOutputEdge)) exportWidth.max = exportHeight.max = String(defaults.maxOutputEdge);
  }

  /* Trocar o codec troca a extensão do destino (vp9 = .webm; av1 e h264 = .mp4). */
  function syncExportExtension() {
    const wanted = exportKind.value === "cover" ? ".avif" : exportKind.value === "render" && exportCodec.value === "vp9" ? ".webm" : ".mp4";
    exportOutput.value = exportOutput.value.replace(/\.(mp4|webm|avif)$/i, wanted);
    if (exportKind.value === "batch") {
      for (const row of exportBatchRows) row.output.value = row.output.value.replace(/\.(mp4|webm)$/i, exportCodec.value === "vp9" ? ".webm" : ".mp4");
    }
  }

  async function loadExportSequences() {
    const version = ++exportBatchRead;
    exportBatchLoading = true;
    renderExport();
    try {
      const response = await fetch("/api/export/sequences", { cache: "no-store" });
      const payload = await readJson(response);
      if (version !== exportBatchRead) return;
      if (!response.ok) throw new Error(payload.message || "Falha ao carregar as sequências.");
      const previous = new Map(exportBatchRows.map(row => [row.sequence.id, row]));
      exportBatchRows = payload.sequences.map(sequence => {
        const former = previous.get(sequence.id);
        const item = document.createElement("div");
        item.className = "export-batch-item";
        const heading = document.createElement("label");
        const choice = document.createElement("input");
        choice.type = "checkbox";
        choice.checked = former ? former.choice.checked : sequence.current;
        choice.addEventListener("change", () => { renderExport(); void updateBatchCoverage(); });
        const title = document.createElement("span");
        title.textContent = " " + sequence.name + " · " + sequence.id;
        heading.append(choice, title);
        const output = document.createElement("input");
        output.type = "text";
        output.required = true;
        output.value = former ? former.output.value : sequence.suggestedOutput;
        output.setAttribute("aria-label", "Destino de " + sequence.name);
        const destination = document.createElement("label");
        destination.className = "text-field";
        destination.append("Destino", output);
        const range = document.createElement("select");
        range.setAttribute("aria-label", "Trecho de " + sequence.name);
        range.addEventListener("change", () => { renderExportBitrate(false); void updateBatchCoverage(); });
        range.append(new Option("Sequência inteira", ""));
        if (sequence.selection) range.append(new Option("Marcas I/O " + sequence.selection.startFrame + "–" + (sequence.selection.endFrame - 1), "selection"));
        if (former?.range.value === "selection" && sequence.selection) range.value = "selection";
        const interval = document.createElement("label");
        interval.className = "text-field";
        interval.hidden = !sequence.selection;
        interval.append("Trecho", range);
        const coverage = document.createElement("div");
        coverage.className = "diagnostics";
        coverage.setAttribute("role", "status");
        coverage.setAttribute("aria-live", "polite");
        item.append(heading, destination, interval, coverage);
        return { sequence, choice, output, range, item, coverage, coverageRevision: null };
      });
      exportBatchList.replaceChildren(...exportBatchRows.map(row => row.item));
      syncExportExtension();
      renderDiagnostics(exportBatchReport, exportBatchRows.length ? [] : [{ severity: "info", message: "Nenhuma sequência encontrada no projeto." }]);
      void updateBatchCoverage();
    } catch (error) {
      if (version === exportBatchRead) renderDiagnostics(exportBatchReport, [{ severity: "error", message: error.message }]);
    } finally {
      if (version === exportBatchRead) {
        exportBatchLoading = false;
        renderExport();
      }
    }
  }

  async function updateBatchCoverage() {
    if (exportBatchCoverageRequest) exportBatchCoverageRequest.abort();
    exportBatchCoverageRequest = null;
    if (exportKind.value !== "batch") { exportBatchCoveragePending = false; renderExport(); return; }
    const pending = exportBatchRows.filter(row => row.choice.checked && row.coverageRevision !== row.sequence.revision + ":" + row.range.value);
    if (!pending.length) { exportBatchCoveragePending = false; renderExport(); return; }
    const controller = new AbortController();
    exportBatchCoverageRequest = controller;
    exportBatchCoveragePending = true;
    for (const row of pending) renderDiagnostics(row.coverage, [{ severity: "info", message: "Verificando fontes…" }]);
    renderExport();
    try {
      for (const row of pending) {
        if (controller.signal.aborted) return;
        try {
          const coverageKey = row.sequence.revision + ":" + row.range.value;
          const response = await fetch("/api/export/coverage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sequence: row.sequence.id, revision: row.sequence.revision, useSelection: row.range.value === "selection" }), signal: controller.signal });
          const result = await response.json();
          if (!response.ok) throw new Error(result.message || "verificação falhou");
          if (result.revision !== row.sequence.revision) throw new Error("A sequência mudou; atualize a lista.");
          const warnings = Array.isArray(result.warnings) ? result.warnings.filter(item => typeof item === "string") : [];
          row.coverageRevision = coverageKey;
          renderDiagnostics(row.coverage, warnings.length ? warnings.map(message => ({ severity: "warning", message })) : [{ severity: "info", message: "Nenhuma fonte curta identificada nos metadados." }]);
        } catch (error) {
          if (controller.signal.aborted) return;
          renderDiagnostics(row.coverage, [{ severity: "warning", message: "Não foi possível verificar as fontes: " + error.message }]);
        }
      }
    } finally {
      if (exportBatchCoverageRequest === controller) { exportBatchCoverageRequest = null; exportBatchCoveragePending = false; renderExport(); }
    }
  }

  function exportJobDiagnostics(job) {
    if (job.status === "failed" && job.error) {
      const items = [
        { severity: "error", message: job.error.code + (job.error.stage ? " (" + job.error.stage + ")" : "") + ": " + job.error.message + (job.error.workDir ? " · Diretório preservado: " + job.error.workDir : "") },
      ];
      for (const item of job.error.diagnostics || []) {
        items.push({ severity: item.severity === "warning" ? "warning" : "error", message: item.code + (item.clipId ? " [" + item.clipId + "]" : "") });
      }
      return items;
    }
    if (["queued", "running", "done"].includes(job.status)) return job.warnings.map((message) => ({ severity: "warning", message }));
    return [];
  }

  function selectedExportJob() {
    return state.exportJobs.get(state.exportShownId) ?? null;
  }

  function renderExportQueue() {
    const labels = { queued: "Na fila", running: "Exportando", done: "Concluído", canceled: "Cancelado", failed: "Falhou" };
    exportQueuePanel.hidden = state.exportJobs.size === 0;
    const keep = new Set([""]);
    for (const job of state.exportJobs.values()) {
      const label = labels[job.status] + " · " + job.output.split(/[\\/]/).pop() + (job.sequence ? " · " + job.sequence : "");
      let option = exportQueue.options.namedItem(job.id);
      if (option === null) {
        option = new Option(label, job.id);
        option.id = job.id;
        option.title = job.output;
        exportQueue.add(option);
      } else if (option.text !== label) option.text = label;
      keep.add(job.id);
    }
    for (const option of [...exportQueue.options]) if (!keep.has(option.value)) option.remove();
    const selected = state.exportView === "job" ? state.exportShownId ?? "" : "";
    if (exportQueue.value !== selected) exportQueue.value = selected;
  }

  function renderExportCaptions(review, cover, batch) {
    const tracks = state.clips.filter(clip => clip.captions);
    exportCaptionDelivery.hidden = review || (!batch && !state.exportHasCaptions && tracks.length === 0);
    exportCaptionSrtFields.hidden = cover || batch || tracks.length === 0;
    if (exportCaptionDelivery.hidden || exportCaptionSrtFields.hidden) return;
    const options = Array.from(exportCaptionTrack.options);
    if (options.length !== tracks.length || tracks.some((clip, index) => options[index].value !== clip.id || options[index].text !== (clip.label || clip.id))) {
      const previous = exportCaptionTrack.value;
      exportCaptionTrack.replaceChildren(...tracks.map(clip => new Option(clip.label || clip.id, clip.id)));
      if (tracks.some(clip => clip.id === previous)) exportCaptionTrack.value = previous;
    }
    exportCaptionDownload.disabled = exportCaptionPending;
  }

  function supportsVulkanDelivery() {
    return exportKind.value === "cover" || (exportCodec.value === "av1" && exportAcceleration.value === "strict");
  }

  function exportTargetRate() {
    return exportKind.value !== "cover" && supportsVulkanDelivery() && exportBitrate.value !== "" && exportBitrate.validity.valid
      ? Math.round(exportBitrate.valueAsNumber * 1_000_000)
      : undefined;
  }

  function renderExportBitrate(review) {
    exportBitrateFields.hidden = review || !supportsVulkanDelivery();
    if (exportBitrateFields.hidden) return;
    const rate = exportTargetRate();
    const selection = document.getElementById("exportRange").value === "selection";
    let seconds = state.total;
    if (exportKind.value === "batch") {
      const durations = exportBatchRows.filter(row => row.choice.checked).map(row => row.range.value === "selection" ? row.sequence.selectionDuration : row.sequence.duration);
      seconds = durations.every(value => Number.isFinite(value)) ? durations.reduce((sum, value) => sum + value, 0) : 0;
    } else if (selection) {
      seconds = state.rangeIn !== null && state.rangeOut !== null ? (state.rangeOut - state.rangeIn + 1) / state.fps : 0;
    }
    const estimate = rate === undefined || seconds <= 0 ? undefined : ((rate + 192_000) * seconds) / 8_000_000;
    exportSizeEstimate.textContent = estimate === undefined ? "" : "Tamanho aproximado de " + estimate.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " MB com áudio AAC. A taxa variável muda o tamanho real.";
  }

  function exportOutputSize() {
    if (!supportsVulkanDelivery() || !exportResize.checked || !exportWidth.validity.valid || !exportHeight.validity.valid) return undefined;
    return { width: exportWidth.valueAsNumber, height: exportHeight.valueAsNumber };
  }

  function exportOutputFps() {
    if (exportKind.value === "cover" || !supportsVulkanDelivery() || exportFps.value === "") return undefined;
    const [num, den] = exportFps.value.split("/").map(Number);
    return { num, den };
  }

  function coverFromPlayhead() {
    exportCoverFrame.max = String(Math.round(maxPlayhead() * state.fps));
    const time = (readPlayerTime() ?? state.playhead * 1000) / 1000;
    exportCoverFrame.value = String(Math.round(clamp(time, 0, maxPlayhead()) * state.fps));
  }

  function renderExport() {
    updateExportButton();
    if (!exportDialog.open) return;
    renderExportQueue();
    const job = selectedExportJob();
    const showJob = state.exportView === "job" && job !== null;
    const running = exportRunning();
    const review = exportKind.value === "review";
    const cover = exportKind.value === "cover";
    const batch = exportKind.value === "batch";
    if (!showJob) {
      renderExportCaptions(review, cover, batch);
      renderExportBitrate(review || cover);
      exportBatchFields.hidden = !batch;
      exportBatchRefresh.disabled = exportBatchLoading;
      document.getElementById("exportOutputField").hidden = batch;
      document.getElementById("exportCoverField").hidden = !cover;
      for (const id of ["exportCodecField", "exportRangeField", "exportAccelerationField", "exportAccelerationNote", "exportFpsField"]) {
        document.getElementById(id).hidden = cover;
      }
      document.getElementById("exportRangeField").hidden = cover || batch;
      exportResolution.hidden = review || !supportsVulkanDelivery();
      exportResolutionFields.hidden = !exportResize.checked;
    }
    exportSetup.hidden = showJob;
    exportProgress.hidden = !showJob;
    exportStartButton.hidden = showJob;
    exportStartButton.textContent = batch ? "Adicionar lote à fila" : running && !review ? "Adicionar à fila" : cover ? "Exportar capa" : "Exportar";
    exportStartButton.disabled = state.exportSubmitting || (!review && !batch && exportCoveragePending) || (review ? running : exportProbePending && !running) ||
      (batch && (exportBatchLoading || exportBatchCoveragePending || !exportBatchRows.some(row => row.choice.checked)));
    exportCancelButton.hidden = !(showJob && (job.status === "running" || job.status === "queued"));
    exportCancelButton.disabled = state.exportCanceling;
    exportOpenButton.hidden = !(showJob && job.status === "done");
    exportOpenButton.textContent = job?.kind === "cover" ? "Abrir imagem" : "Abrir vídeo";
    exportRevealButton.hidden = !(showJob && job.status === "done");
    exportCopyButton.hidden = !(showJob && job.status === "done");
    if (exportCopyButton.hidden) exportCopyStatus.textContent = "";
    exportAgainButton.hidden = !showJob;
    exportLastButton.hidden = showJob || state.exportJob === null || running;
    if (!showJob) return;

    const current = job.stage === null ? -1 : EXPORT_STAGES.indexOf(job.stage);
    exportStages.replaceChildren(
      ...EXPORT_STAGES.map((name, index) => {
        const item = document.createElement("li");
        item.textContent = name;
        if (job.status === "done" || index < current) item.className = "is-done";
        else if (index === current && job.status === "running") item.className = "is-current";
        return item;
      }),
    );
    exportStages.hidden = job.kind === "review";
    if (job.kind === "review" && job.status === "running") exportBar.removeAttribute("value");
    else exportBar.value = job.status === "done" ? 100 : job.percent;
    if (job.status === "queued") {
      const position = [...state.exportJobs.values()].filter(item => item.status === "queued").findIndex(item => item.id === job.id) + 1;
      exportMessage.textContent = "Na fila · posição " + position;
    }
    else if (job.status === "running") exportMessage.textContent = job.waitingResources ? "Aguardando recursos de vídeo e IA…" : job.kind === "review" ? "Gerando cópia de revisão na GPU…" : job.stage === null ? "iniciando…" : job.stage + " · " + Math.round(job.percent) + "%";
    else if (job.status === "done") {
      const routes = { "cef-vulkan": "CEF e Vulkan em VRAM", "vulkan-camadas": "Vulkan com captura de camadas", camadas: "render por camadas", integral: "render integral" };
      const route = job.result && routes[job.result.videoRoute];
      const size = job.result && Number.isSafeInteger(job.result.sizeBytes) && job.result.sizeBytes >= 0 ? " · Tamanho: " + job.result.sizeBytes.toLocaleString("pt-BR") + " bytes" : "";
      const result = job.result || {};
      const frames = Number.isSafeInteger(result.frames) && result.frames >= 0 ? " · " + result.frames.toLocaleString("pt-BR") + " quadros" : "";
      const duration = Number.isFinite(result.durationSeconds) && result.durationSeconds >= 0 ? " · " + result.durationSeconds.toLocaleString("pt-BR", { maximumFractionDigits: 3 }) + " s" : "";
      const audio = typeof result.hasAudio === "boolean" ? (result.hasAudio ? " · Com áudio" : " · Sem áudio") : "";
      const rate = job.targetVideoBitrate ? " · Alvo de " + (job.targetVideoBitrate / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 6 }) + " Mbit/s" : "";
      const resolution = result.outputSize ? " · " + result.outputSize.width + " × " + result.outputSize.height : "";
      const fps = result.outputFps ? " · " + (result.outputFps.num / result.outputFps.den).toLocaleString("pt-BR", { maximumFractionDigits: 3 }) + " FPS" : "";
      const color = result.outputColorProfile === "rec709" ? " · Rec.709 SDR" : "";
      exportMessage.textContent = job.kind === "cover"
        ? "Capa exportada: " + job.output + " · Quadro " + job.coverFrame + resolution + color + size + (route ? " · " + route : "")
        : "Exportado: " + job.output + resolution + fps + color + size + frames + duration + audio + rate + (job.omitCaptions ? " · Sem legendas gravadas" : "") + (job.kind === "review" ? " · Rota solicitada: CUDA/NVENC" : "") + (route ? " · " + route : "");
    }
    else if (job.status === "canceled") exportMessage.textContent = job.message || "Export cancelado.";
    else exportMessage.textContent = job.published ? "O arquivo foi publicado em: " + job.output + "; a limpeza falhou." : "O export falhou.";
    renderDiagnostics(exportDiagnostics, exportJobDiagnostics(job));
  }

  async function updateExportCapability() {
    if (exportProbe) exportProbe.abort();
    const cover = exportKind.value === "cover";
    if (exportKind.value === "batch") {
      exportProbePending = false;
      exportCapability.textContent = "A rota será verificada para cada sequência quando começar.";
      renderExport();
      return;
    }
    if (exportRunning()) {
      exportProbe = null;
      exportProbePending = false;
      exportCapability.textContent = "A rota será verificada quando o item começar.";
      renderExport();
      return;
    }
    if (exportKind.value === "review" || (!cover && exportAcceleration.value === "standard")) { exportProbePending = false; exportCapability.textContent = "Rota padrão selecionada."; renderExport(); return; }
    if (cover && !exportCoverFrame.validity.valid) {
      exportProbePending = false;
      exportCapability.textContent = "Informe um quadro dentro da composição.";
      renderExport();
      return;
    }
    const selectedRange = !cover && document.getElementById("exportRange").value === "selection";
    if (selectedRange && (state.rangeIn === null || state.rangeOut === null)) {
      exportProbe = null;
      exportProbePending = false;
      exportCapability.textContent = "Marque entrada (I) e saída (O) na timeline antes de sondar a seleção.";
      renderExport();
      return;
    }
    const controller = new AbortController();
    exportProbe = controller;
    exportProbePending = true;
    renderExport();
    exportCapability.textContent = "Verificando GPU, fontes e CEF…";
    try {
      const targetVideoBitrate = exportTargetRate();
      const outputSize = exportOutputSize();
      const outputFps = exportOutputFps();
      const body = { codec: cover ? "av1" : exportCodec.value, preset: exportPreset.value };
      if (cover) body.cover = true;
      if (cover) body.frameRange = { startFrame: exportCoverFrame.valueAsNumber, endFrame: exportCoverFrame.valueAsNumber + 1 };
      if (selectedRange) body.frameRange = { startFrame: state.rangeIn, endFrame: state.rangeOut + 1 };
      if (!exportBurnCaptions.checked) body.omitCaptions = true;
      if (targetVideoBitrate !== undefined) body.targetVideoBitrate = targetVideoBitrate;
      if (outputSize !== undefined) body.outputSize = outputSize;
      if (outputFps !== undefined) body.outputFps = outputFps;
      if (supportsVulkanDelivery() && exportColorProfile.value) body.outputColorProfile = exportColorProfile.value;
      const response = await fetch("/api/export/preflight", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "sondagem falhou");
      exportCapability.textContent = result.route === "cpu" && result.available ? "Nenhuma GPU física detectada; exportação em CPU será verificada durante o render." : result.available ? "Pré-requisitos aprovados; captura em VRAM será verificada durante o render." : "Rota indisponível: " + result.reason + ". CPU só será usada se a ausência de GPU física for confirmada.";
    } catch (error) { if (!controller.signal.aborted) exportCapability.textContent = "Não foi possível sondar: " + error.message; }
    finally { if (exportProbe === controller) { exportProbePending = false; renderExport(); } }
  }

  async function updateExportCoverage() {
    if (exportCoverageRequest) exportCoverageRequest.abort();
    exportCoverageRequest = null;
    if (["review", "batch"].includes(exportKind.value)) {
      exportCoveragePending = false;
      renderDiagnostics(exportCoverage, []);
      renderExport();
      return;
    }
    if (!state.markerRevision || state.inspectorDirty || captionsDirty() || layerEditor.dirty()) {
      exportCoveragePending = false;
      renderDiagnostics(exportCoverage, [{ severity: "warning", message: "Aplique as alterações e reabra a exportação para verificar as fontes." }]);
      renderExport();
      return;
    }
    const body = { revision: state.markerRevision };
    if (exportKind.value === "cover") {
      if (!exportCoverFrame.validity.valid || !Number.isSafeInteger(exportCoverFrame.valueAsNumber)) {
        exportCoveragePending = false; renderDiagnostics(exportCoverage, [{ severity: "info", message: "Informe um quadro válido para verificar as fontes." }]); renderExport(); return;
      }
      body.frameRange = { startFrame: exportCoverFrame.valueAsNumber, endFrame: exportCoverFrame.valueAsNumber + 1 };
      body.cover = true;
    } else if (document.getElementById("exportRange").value === "selection") {
      if (state.rangeIn === null || state.rangeOut === null) {
        exportCoveragePending = false; renderDiagnostics(exportCoverage, [{ severity: "info", message: "Marque entrada e saída para verificar a seleção." }]); renderExport(); return;
      }
      body.frameRange = { startFrame: state.rangeIn, endFrame: state.rangeOut + 1 };
    }
    const controller = new AbortController(), revision = state.markerRevision;
    exportCoverageRequest = controller;
    exportCoveragePending = true;
    renderDiagnostics(exportCoverage, [{ severity: "info", message: "Verificando duração das fontes da composição…" }]);
    renderExport();
    try {
      const response = await fetch("/api/export/coverage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "verificação falhou");
      if (state.markerRevision !== revision || result.revision !== revision) throw new Error("A composição mudou; reabra a exportação.");
      const warnings = Array.isArray(result.warnings) ? result.warnings.filter(item => typeof item === "string") : [];
      renderDiagnostics(exportCoverage, warnings.length ? warnings.map(message => ({ severity: "warning", message })) : [{ severity: "info", message: "Nenhuma fonte curta identificada nos metadados da composição." }]);
    } catch (error) {
      if (!controller.signal.aborted) renderDiagnostics(exportCoverage, [{ severity: "warning", message: "Não foi possível verificar as fontes: " + error.message }]);
    } finally {
      if (exportCoverageRequest === controller) { exportCoverageRequest = null; exportCoveragePending = false; renderExport(); }
    }
  }

  function openExportDialog() {
    if (state.exportDefaults === null) return;
    state.exportView = exportRunning() ? "job" : "setup";
    state.exportShownId = exportRunning() ? state.exportJob.id : null;
    renderDiagnostics(exportDiagnostics, []);
    fillExportForm();
    if (exportKind.value === "cover") coverFromPlayhead();
    if (exportKind.value === "batch" && !exportRunning()) void loadExportSequences();
    if (!exportRunning()) updateExportCapability();
    if (!exportRunning()) void updateExportCoverage();
    if (!exportDialog.open) exportDialog.showModal();
    renderExport();
  }

  function downloadCaptionFile(srt, name) {
    const url = URL.createObjectURL(new Blob([srt], { type: "application/x-subrip;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportCaptionFile() {
    exportCaptionPending = true;
    renderExport();
    try {
      await mutationQueue;
      if (state.inspectorDirty || captionsDirty() || layerEditor.dirty()) {
        renderDiagnostics(exportDiagnostics, [{ severity: "error", message: "Aplique as alterações antes de baixar as legendas." }]);
        return;
      }
      const selected = document.getElementById("exportRange").value === "selection";
      if (selected && (state.rangeIn === null || state.rangeOut === null)) {
        renderDiagnostics(exportDiagnostics, [{ severity: "error", message: "Marque entrada (I) e saída (O) na timeline antes de baixar as legendas do trecho." }]);
        return;
      }
      const body = { hostId: exportCaptionTrack.value, revision: state.markerRevision };
      if (selected) body.frameRange = { startFrame: state.rangeIn, endFrame: state.rangeOut + 1 };
      const name = baseName(exportOutput.value || "legendas.mp4").replace(/\.(mp4|webm)$/i, "") + ".srt";
      const result = await mutate("POST", "/api/export/srt", body);
      if (!result.ok) { renderDiagnostics(exportDiagnostics, result.diagnostics); return; }
      downloadCaptionFile(result.payload.srt, name);
      renderDiagnostics(exportDiagnostics, result.payload.reimportable ? [] : [
        { severity: "warning", message: "SRT baixado. Há legendas sobrepostas ou fora de ordem. Ajuste os tempos se quiser reimportar no Studio." },
      ]);
    } finally {
      exportCaptionPending = false;
      renderExport();
    }
  }

  async function submitExport(overwrite) {
    state.exportSubmitting = true;
    renderExport();
    try {
      // Edição pendente termina antes: o export lê o arquivo que está salvo.
      await mutationQueue;
      if (state.inspectorDirty || captionsDirty() || layerEditor.dirty()) {
        renderDiagnostics(exportDiagnostics, [{ severity: "error", message: "Há alterações do inspetor sem aplicar; aplique antes de exportar." }]);
        return;
      }
      if (exportKind.value === "review") {
        const result = await mutate("POST", "/api/export/iphone-review", { input: document.getElementById("reviewInput").value, output: exportOutput.value, allowH264: document.getElementById("reviewConsent").checked });
        if (!result.ok) { renderDiagnostics(exportDiagnostics, result.diagnostics); return; }
        document.getElementById("reviewConsent").checked = false;
        state.exportShownId = result.payload.id; state.exportView = "job"; await loadExport(); return;
      }
      const cover = exportKind.value === "cover";
      const batch = exportKind.value === "batch";
      if (cover && !exportCoverFrame.reportValidity()) return;
      if (supportsVulkanDelivery()) {
        if (!cover && !exportBitrate.reportValidity()) return;
        if (exportResize.checked && (!exportWidth.reportValidity() || !exportHeight.reportValidity())) return;
      }
      const selectedRange = !cover && !batch && document.getElementById("exportRange").value === "selection";
      if (selectedRange && (state.rangeIn === null || state.rangeOut === null)) {
        renderDiagnostics(exportDiagnostics, [{ severity: "error", message: "Marque entrada (I) e saída (O) na timeline antes de exportar a seleção." }]);
        return;
      }
      const body = { preset: exportPreset.value, codec: cover ? "av1" : exportCodec.value, output: exportOutput.value, vram: cover || exportAcceleration.value !== "standard", strictVram: cover || exportAcceleration.value === "strict" };
      if (cover) body.coverFrame = exportCoverFrame.valueAsNumber;
      const targetVideoBitrate = exportTargetRate();
      if (targetVideoBitrate !== undefined) body.targetVideoBitrate = targetVideoBitrate;
      const outputSize = exportOutputSize();
      if (outputSize !== undefined) body.outputSize = outputSize;
      const outputFps = exportOutputFps();
      if (outputFps !== undefined) body.outputFps = outputFps;
      if (supportsVulkanDelivery() && exportColorProfile.value) body.outputColorProfile = exportColorProfile.value;
      if (!exportBurnCaptions.checked) body.omitCaptions = true;
      if (batch) {
        const rows = exportBatchRows.filter(row => row.choice.checked);
        if (!rows.length || rows.some(row => !row.output.reportValidity())) return;
        const { output: _output, ...options } = body;
        const items = rows.map(row => ({ sequence: row.sequence.id, revision: row.sequence.revision, output: row.output.value, useSelection: row.range.value === "selection" }));
        const result = await mutate("POST", "/api/export/batch", { options, items });
        if (!result.ok) {
          renderDiagnostics(exportBatchReport, result.diagnostics);
          return;
        }
        const accepted = result.payload.results.filter(item => item.id);
        const rejected = result.payload.results.filter(item => item.error);
        renderDiagnostics(exportBatchReport, [
          ...(accepted.length ? [{ severity: "info", message: accepted.length + " trabalho(s) adicionado(s) à fila." }] : []),
          ...rejected.map(item => ({ severity: "error", message: item.sequence + " · " + item.error.message })),
        ]);
        if (accepted.length) { state.exportShownId = accepted[0].id; state.exportView = "job"; await loadExport(); }
        return;
      }
      if (exportRunning()) body.enqueue = true;
      if (selectedRange) body.frameRange = { startFrame: state.rangeIn, endFrame: state.rangeOut + 1 };
      if (overwrite === true) body.overwrite = true;
      const result = await mutate("POST", "/api/export", body);
      if (!result.ok) {
        const code = result.payload ? result.payload.code : null;
        if (code === "E_EXPORT_EXISTS" && overwrite !== true) {
          const name = exportOutput.value.split(/[\\/]/).pop();
          if (window.confirm("Substituir " + name + "?")) {
            state.exportSubmitting = false;
            await submitExport(true);
          }
          return;
        }
        renderDiagnostics(exportDiagnostics, result.diagnostics);
        return;
      }
      renderDiagnostics(exportDiagnostics, []);
      state.exportShownId = result.payload.id;
      state.exportView = "job";
      await loadExport();
    } finally {
      state.exportSubmitting = false;
      renderExport();
    }
  }

  async function cancelExport() {
    const job = selectedExportJob();
    if (job === null) return;
    state.exportCanceling = true;
    renderExport();
    try {
      const result = await mutate("POST", "/api/export/cancel", { id: job.id });
      if (!result.ok) renderDiagnostics(exportDiagnostics, result.diagnostics);
      await loadExport();
    } finally {
      state.exportCanceling = false;
      renderExport();
    }
  }

  async function openExport() {
    const job = selectedExportJob();
    if (job === null) return;
    const result = await mutate("POST", "/api/export/open", { id: job.id });
    if (!result.ok) renderDiagnostics(exportDiagnostics, result.diagnostics);
  }

  async function revealExport() {
    const job = selectedExportJob();
    if (job === null) return;
    const result = await mutate("POST", "/api/export/reveal", { id: job.id });
    if (!result.ok) renderDiagnostics(exportDiagnostics, result.diagnostics);
  }

  async function copyExportPath() {
    const job = selectedExportJob();
    if (state.exportView !== "job" || !job || job.status !== "done") return;
    exportCopyStatus.textContent = "";
    let message;
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      message = "Área de transferência indisponível; copie o caminho exibido acima.";
    } else {
      try {
        await navigator.clipboard.writeText(job.output);
        message = "Caminho copiado para a área de transferência.";
      } catch (error) {
        message = "Não foi possível copiar o caminho; copie o texto exibido acima.";
      }
    }
    if (exportDialog.open && state.exportView === "job" && state.exportShownId === job.id) exportCopyStatus.textContent = message;
  }

  let historyVersion = 0;
  function applyHistory(value) {
    if (!value || typeof value !== "object") return;
    historyVersion += 1;
    state.history = {
      canUndo: value.canUndo === true,
      canRedo: value.canRedo === true,
      undo: typeof value.undo === "string" ? value.undo : null,
      redo: typeof value.redo === "string" ? value.redo : null,
    };
    updateToolbar();
  }

  async function refreshHistory() {
    const version = historyVersion;
    try {
      const response = await fetch("/api/history", { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(payload.message || "HTTP " + response.status);
      if (version === historyVersion) {
        applyHistory(payload);
        if (typeof payload.notice?.message === "string") {
          renderDiagnostics(toolDiagnostics, [{ severity: "warning", message: payload.notice.message }]);
        }
      }
    } catch (error) {
      renderDiagnostics(toolDiagnostics, [
        { severity: "error", message: "Não foi possível ler o histórico: " + error.message },
      ]);
    }
  }

  /** Enfileira atrás das edições pendentes e trava as ferramentas enquanto roda. */
  function runTool(task) {
    mutationQueue = mutationQueue
      .then(async () => {
        state.busy = true;
        updateToolbar();
        try {
          await task();
        } finally {
          state.busy = false;
          updateToolbar();
        }
      })
      .catch((error) => {
        renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "Falha na edição: " + error.message }]);
      });
    return mutationQueue;
  }

  function toggleSelectedMixer(property) {
    const clip = state.selectedIds.size === 1 ? findClip(state.selectedId) : null;
    if (!clip?.hasAudio || !state.markerRevision) return false;
    const id = clip.id, group = clip.kind === "audio" ? "audio" : "visual", track = clip.track ?? 0;
    runTool(async () => {
      const currentClip = findClip(id);
      if (!currentClip?.hasAudio || (currentClip.kind === "audio" ? "audio" : "visual") !== group || (currentClip.track ?? 0) !== track) {
        renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "A faixa selecionada mudou; selecione o clipe novamente." }]); return;
      }
      const current = state.audioMixer.find(item => item.group === group && item.track === track) || { group, track, gain: 1, mute: false };
      const updated = { ...current, [property]: !current[property] };
      if (!updated.solo) delete updated.solo;
      const mixer = state.audioMixer.filter(item => item.group !== group || item.track !== track);
      mixer.push(updated);
      const result = await mutate("POST", "/api/composition", { audioMixer: mixer, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      renderDiagnostics(toolDiagnostics, result.ok ? [] : result.diagnostics);
      await refreshComposition();
      if (result.ok) reloadPreview();
    });
    return true;
  }

  function toggleSelectedTrackLock() {
    const clip = state.selectedIds.size === 1 ? findClip(state.selectedId) : null;
    if (!clip || !state.markerRevision) return false;
    const id = clip.id, kind = clip.kind, track = clip.track ?? 0, key = kind + ":" + track;
    runTool(async () => {
      const current = findClip(id);
      if (!current || current.kind !== kind || (current.track ?? 0) !== track) {
        renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "A faixa selecionada mudou; selecione o clipe novamente." }]); return;
      }
      const result = await mutate("POST", "/api/tracks/lock", { kind, track, locked: !state.trackLocks.has(key), revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
      renderDiagnostics(toolDiagnostics, []);
    });
    return true;
  }

  function travel(direction) {
    return runTool(async () => {
      const selected = state.selectedInstance;
      const selectedRevision = state.selectedInstanceRevision;
      const selectedCompositionRevision = state.selectedInstanceCompositionRevision;
      const result = await mutate("POST", "/api/" + direction, {});
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(toolDiagnostics, result.diagnostics);
        if (result.payload && result.payload.code === "E_HISTORY_STALE") await refreshHistory();
        return;
      }
      if (result.payload.changed === false) return;
      state.inspectorDirty = false;
      await refreshComposition();
      const revisions = result.payload.instanceRevisions;
      if (selected && state.selectedInstance === selected &&
          state.selectedInstanceRevision === selectedRevision && state.selectedInstanceCompositionRevision === selectedCompositionRevision &&
          revisions?.before.revision === selectedCompositionRevision && revisions?.before.instanceRevision === selectedRevision &&
          revisions?.after.revision === state.markerRevision && revisions?.after.instanceRevision === state.instanceRevision) {
        state.selectedInstanceRevision = state.instanceRevision;
        state.selectedInstanceCompositionRevision = state.markerRevision;
        document.getElementById("instanceColor").value = state.instanceColors[selected] || "#000000";
        setInstanceProperties(selected);
        document.getElementById("instanceColorStatus").textContent = "";
      }
      reloadPreview();
    });
  }

  function extractSelectedAudio() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip) return mutationQueue;
    const revision = state.markerRevision;
    return runTool(async () => {
      const result = await mutate("POST", "/api/clips/" + encodeURIComponent(clip.id) + "/extract-audio", { revision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      state.inspectorDirty = false;
      await refreshComposition();
      reloadPreview();
      if (typeof result.payload.id === "string" && findClip(result.payload.id)) selectClip(result.payload.id);
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Áudio separado. Vídeo e áudio podem ser movidos independentemente." }]);
    });
  }

  function splitSelected() {
    const target = splittable();
    if (target === null) {
      renderDiagnostics(toolDiagnostics, [
        {
          severity: "info",
          message: "Selecione um clip e posicione o playhead dentro dele para dividir.",
        },
      ]);
      return mutationQueue;
    }
    const revision = state.markerRevision;
    return runTool(async () => {
      const result = await mutate("POST", "/api/clips/" + encodeURIComponent(target.clip.id) + "/split", { at: target.at, revision });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(toolDiagnostics, result.diagnostics);
        return;
      }
      state.inspectorDirty = false;
      await refreshComposition();
      if (typeof result.payload.id === "string" && findClip(result.payload.id)) selectClip(result.payload.id);
      renderDiagnostics(toolDiagnostics, [
        { severity: "info", message: target.clip.id + " dividido em " + formatSeconds(target.at) + "." },
      ]);
    });
  }

  function deleteSelected(ripple = false) {
    const clip = deletable();
    if (clip === null) {
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Selecione um clip editável para excluir." }]);
      return mutationQueue;
    }
    return runTool(async () => {
      const ids = [...state.selectedIds];
      const result = ripple || ids.length > 1
        ? await mutate("POST", ripple ? "/api/clips/delete-ripple" : "/api/clips/delete-batch", { ids, revision: state.markerRevision })
        : await mutate("POST", "/api/clips/" + encodeURIComponent(clip.id) + "/delete", {});
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(toolDiagnostics, result.diagnostics);
        return;
      }
      clearInspector();
      await refreshComposition();
      const message = ripple ? result.payload.count + " clip(s) excluído(s) com ripple." :
        ids.length > 1 ? ids.length + " clips excluídos." : clip.id + " excluído; o resto da timeline não se moveu.";
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message }]);
    });
  }

  /** Ctrl+C captura o clip selecionado quando possível; nada muda no arquivo. */
  function copySelected() {
    const clip = deletable();
    if (clip === null) {
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Selecione um clip editável para copiar." }]);
      return;
    }
    const clipboard = { id: clip.id, mode: "pending", token: null };
    state.clipboard = clipboard;
    return runTool(async () => {
      let result;
      try { result = await mutate("POST", "/api/clipboard/" + encodeURIComponent(clip.id) + "/copy", {}); }
      catch (error) { clipboard.mode = "failed"; if (state.clipboard === clipboard) state.clipboard = null; throw error; }
      if (!result.ok) { clipboard.mode = "failed"; if (state.clipboard === clipboard) state.clipboard = null; renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      clipboard.mode = result.payload.mode;
      clipboard.token = result.payload.token;
      const sharedMedia = result.payload.sharedMedia === true;
      const groupLabel = result.payload.count > 1 ? " e seu grupo de " + result.payload.count + " clips" : "";
      const message = clipboard.mode === "snapshot"
        ? "copiado " + clip.id + groupLabel + " como snapshot independente." + (sharedMedia ? " O arquivo de mídia continua compartilhado; alterações nele afetam os clips." : "")
        : "copiado " + clip.id + " por referência; alterações ou exclusão do original afetam a colagem.";
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message }]);
    });
  }

  /** Cola (`paste`, no playhead) ou duplica (`duplicate`, logo depois do original); seleciona a cópia. */
  function copyClip(mode, id, clipboard = null) {
    return runTool(async () => {
      if (mode === "paste" && clipboard && clipboard.mode === "failed") return;
      const body = mode === "paste" ? { at: toFrame(Math.max(0, state.playhead)), token: clipboard && clipboard.token } : { revision: state.markerRevision };
      const result = await mutate("POST", mode === "paste" && clipboard && clipboard.mode === "snapshot" ? "/api/clipboard/paste" : "/api/clips/" + encodeURIComponent(id) + "/" + mode, body);
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(toolDiagnostics, result.diagnostics);
        return;
      }
      state.inspectorDirty = false;
      await refreshComposition();
      if (typeof result.payload.id === "string" && findClip(result.payload.id)) selectClip(result.payload.id);
      const warnings = Array.isArray(result.payload.warnings) ? result.payload.warnings : [];
      renderDiagnostics(toolDiagnostics, [
        { severity: "info", message: Array.isArray(result.payload.ids)
          ? "Grupo " + (mode === "paste" ? "colado" : "duplicado") + " com " + result.payload.ids.length + " clips."
          : (mode === "paste" ? "colado" : "duplicado") + " " + id + " como " + result.payload.id + "." },
        ...warnings.map((message) => ({ severity: "warning", message: String(message) })),
      ]);
    });
  }

  function pasteClipboard() {
    if (state.clipboard === null) return mutationQueue;
    return copyClip("paste", state.clipboard.id, state.clipboard);
  }

  function duplicateSelected() {
    const clip = deletable();
    if (clip === null) {
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Selecione um clip editável para duplicar." }]);
      return mutationQueue;
    }
    return copyClip("duplicate", clip.id);
  }

  function importFiles(files, volume = null, requestedStart = toFrame(Math.max(0, state.playhead))) {
    const list = Array.from(files);
    if (!list.length) return mutationQueue;
    return runTool(async () => {
      let start = requestedStart;
      const notes = [];
      let lastId = null;
      for (const file of list) {
        notes.push({ severity: "info", message: "Enviando " + file.name + "…" });
        renderDiagnostics(toolDiagnostics, notes);
        let payload;
        let response;
        try {
          response = await fetch(
            "/api/media?name=" + encodeURIComponent(file.name) + "&start=" + encodeURIComponent(String(start)) + (volume === null ? "" : "&volume=" + encodeURIComponent(String(volume))),
            { method: "POST", cache: "no-store", body: file, headers: { accept: "application/json" } },
          );
          payload = await readJson(response);
        } catch (error) {
          notes[notes.length - 1] = { severity: "error", message: file.name + ": falha de rede: " + error.message };
          break;
        }
        if (payload.history) applyHistory(payload.history);
        if (!response.ok || payload.ok === false) {
          const diagnostics = normalizeDiagnostics(payload);
          notes[notes.length - 1] = diagnostics.length
            ? { ...diagnostics[0], message: file.name + ": " + diagnostics[0].message }
            : { severity: "error", message: file.name + ": " + (payload.message || "HTTP " + response.status) };
          break;
        }
        const duration = asNumber(payload.duration) ?? 0;
        notes[notes.length - 1] = {
          severity: "info",
          message:
            file.name + " → " + payload.src + " em " + formatSeconds(/\.srt$/i.test(file.name) ? 0 : start) + " (" + formatSeconds(duration) + ")" +
            (payload.reused ? ", arquivo idêntico reaproveitado" : ""),
        };
        lastId = typeof payload.id === "string" ? payload.id : lastId;
        // Vários arquivos de uma vez entram em sequência, um depois do outro; o início segue exato (sem arredondar a ms).
        start = Math.round((start + duration) * 1e6) / 1e6;
      }
      state.inspectorDirty = false;
      await refreshComposition();
      if (lastId && findClip(lastId)) selectClip(lastId);
      renderDiagnostics(toolDiagnostics, notes);
    });
  }

  function hasFiles(event) {
    return Boolean(event.dataTransfer) && Array.from(event.dataTransfer.types).includes("Files");
  }

  let dragDepth = 0;

  function setDropOverlay(visible) {
    dropOverlay.hidden = !visible;
  }

  function originalFor(clip, key) {
    switch (key) {
      case "data-start":
        return clip.start;
      case "data-duration":
        return clip.duration;
      case "data-offset":
        return clip.offset;
      case "data-volume":
        return clip.volume;
      case "data-fade-in":
        return clip.fadeIn;
      case "data-fade-out":
        return clip.fadeOut;
      case "data-audio-role":
        return clip.role;
      case "data-playback-rate":
        return clip.playbackRate;
      case "data-video-denoise":
        return clip.videoDenoise;
      case "data-video-stabilize":
        return clip.videoStabilize;
      case "data-video-matte":
        return clip.videoMatte;
      default:
        return null;
    }
  }

  const openOverlayEditor = setupOverlayEditor(async (id, overlay, revision) => {
    const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/video-overlay", { overlay, revision });
    if (!result.ok) return result.diagnostics.map(item => item.message).join(" ") || "Falha ao salvar a sobreposição.";
    applyHistory(result.payload.history);
    await refreshComposition();
  });
  overlayButton.addEventListener("click", () => {
    const clip = findClip(state.selectedId);
    if (!clip || overlayButton.hidden) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Aplique ou descarte a edição em curso primeiro." }]);
      return;
    }
    openOverlayEditor(clip, state.markerRevision);
  });

  const openColorEditor = setupColorEditor(async (id, grade, revision) => {
    const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/color-grade", { grade, revision });
    if (!result.ok) return result.diagnostics.map(item => item.message).join(" ") || "Falha ao salvar a correção de cor.";
    applyHistory(result.payload.history);
    await refreshComposition();
  });
  colorButton.addEventListener("click", () => {
    const clip = findClip(state.selectedId);
    if (!clip || colorButton.hidden) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Aplique ou descarte a edição em curso primeiro." }]);
      return;
    }
    openColorEditor(clip, state.markerRevision);
  });

  const openSpeedEditor = setupSpeedEditor(async (id, points, revision) => {
    const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/speed-curve", { points, revision });
    if (!result.ok) return result.diagnostics.map(item => item.message).join(" ") || "Falha ao salvar a curva.";
    applyHistory(result.payload.history);
    await refreshComposition();
  });
  speedButton.addEventListener("click", () => {
    const clip = findClip(state.selectedId);
    if (!clip || speedButton.hidden) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Aplique ou descarte a edição em curso primeiro." }]);
      return;
    }
    openSpeedEditor(clip, state.markerRevision);
  });

  reverseButton.addEventListener("click", async () => {
    const clip = findClip(state.selectedId);
    if (!clip || reverseButton.hidden || reverseButton.disabled) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Aplique ou descarte a edição em curso primeiro." }]);
      return;
    }
    reverseButton.disabled = true;
    try {
      const result = await mutate("POST", "/api/clips/" + encodeURIComponent(clip.id) + "/direction", {
        reverse: !clip.reversePlayback, revision: state.markerRevision,
      });
      if (!result.ok) {
        renderDiagnostics(inspectorDiagnostics, result.diagnostics);
        return;
      }
      applyHistory(result.payload.history);
      await refreshComposition();
    } finally { reverseButton.disabled = false; }
  });

  freezeButton.addEventListener("click", async () => {
    const clip = findClip(state.selectedId);
    if (!clip || freezeControls.hidden || freezeButton.disabled) return;
    if (state.inspectorDirty || layerEditor.dirty()) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Aplique ou descarte a edição em curso primeiro." }]);
      return;
    }
    const framesPerSecond = state.fps;
    const frame = Math.round(state.playhead * framesPerSecond);
    const count = Math.round(freezeDuration.valueAsNumber * framesPerSecond);
    const at = frame / framesPerSecond;
    if (!Number.isSafeInteger(count) || count < 1 || clip.start === null || clip.end === null || at < clip.start - 1e-8 || at >= clip.end - 1e-8) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Posicione o playhead no vídeo e informe uma pausa de pelo menos um quadro." }]);
      return;
    }
    freezeButton.disabled = true;
    try {
      const result = await mutate("POST", "/api/clips/" + encodeURIComponent(clip.id) + "/freeze", { frame, count, revision: state.markerRevision });
      if (!result.ok) {
        renderDiagnostics(inspectorDiagnostics, result.diagnostics);
        return;
      }
      applyHistory(result.payload.history);
      await refreshComposition();
      if (state.selectedId === clip.id && findClip(result.payload.freezeId)) {
        selectClip(result.payload.freezeId);
        seekPreview(at, true);
      }
    } finally {
      freezeButton.disabled = false;
    }
  });
  freezeDuration.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    freezeButton.click();
  });

  async function applyChanges(textFormat) {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || applyButton.disabled) return;

    /* Só vai o campo que o usuário editou (texto diferente do exibido): o resto fica byte a byte no HTML. */
    const numericFields = [
      [fieldStart, "data-start"],
      [fieldDuration, "data-duration"],
      [fieldOffset, "data-offset"],
      [fieldVolume, "data-volume"],
      [fieldFadeIn, "data-fade-in"],
      [fieldFadeOut, "data-fade-out"],
      [fieldRate, "data-playback-rate"],
      [fieldDenoise, "data-video-denoise"],
      [fieldStabilize, "data-video-stabilize"],
      [fieldMatte, "data-video-matte"],
    ];
    const changes = numericChanges(
      numericFields.map(([element, key]) => ({
        key,
        shown: element.dataset.shown ?? "",
        text: element.value,
        original: originalFor(clip, key),
      })),
    );
    const attributes = changes.attributes;
    if (!document.getElementById("pitchField").hidden && fieldPreservePitch.checked !== clip.preservePitch) {
      attributes["data-preserve-pitch"] = fieldPreservePitch.checked ? null : "false";
    }
    if (fieldInterpolation.value !== fieldInterpolation.dataset.shown) attributes["data-frame-interpolation"] = fieldInterpolation.value || null;
    if (fieldLabel.value !== fieldLabel.defaultValue) attributes["data-ff-label"] = fieldLabel.value || null;
    if (!document.getElementById("audioEqFields").hidden && audioEqFields.some(field => field.value !== field.dataset.shown)) {
      const values = audioEqFields.map(field => field.value.trim() === "" ? NaN : Number(field.value));
      if (values.some(value => !Number.isFinite(value) || value < -12 || value > 12)) changes.errors.push("Informe ganhos de EQ entre -12 e 12 dB.");
      else attributes["data-audio-eq"] = values.every(value => value === 0) ? null : JSON.stringify(values);
    }
    if (fieldGainDb.value !== fieldGainDb.dataset.shown) {
      const db = Number(fieldGainDb.value);
      const gain = 10 ** (db / 20);
      if (fieldGainDb.value.trim() === "" || !Number.isFinite(db) || !Number.isFinite(gain) || gain === 0) {
        changes.errors.push("Ganho em dB inválido; use ganho linear 0 para silêncio.");
      } else if (fieldVolume.value !== fieldVolume.dataset.shown) {
        changes.errors.push("Edite apenas um dos campos de ganho por vez.");
      } else {
        attributes["data-volume"] = String(gain);
      }
    }
    const errors = changes.errors.map((message) => ({ severity: "error", message }));

    const role = fieldRole.value;
    if (role === "") {
      if (clip.role !== null) attributes["data-audio-role"] = null;
    } else if (role !== clip.role) {
      attributes["data-audio-role"] = role;
    }

    if (errors.length) {
      renderDiagnostics(inspectorDiagnostics, errors);
      return;
    }

    const textParts = Array.from(clipTextFields.querySelectorAll("[data-text-part]")).flatMap((field) => {
      const index = Number(field.dataset.textPart);
      const original = field.defaultValue;
      return field.value === original ? [] : [{ index, original, text: field.value }];
    });
    if (!Object.keys(attributes).length && textParts.length === 0 && !textFormat?.length) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "info", message: "Nenhuma alteração para aplicar." }]);
      return;
    }

    const body = { attributes, revision: inspectorRevision };
    if (textParts.length > 0) body.textParts = textParts;
    if (textFormat?.length) body.textFormat = textFormat;

    applyButton.disabled = true;
    try {
      const result = await mutate("POST", "/api/clips/" + encodeURIComponent(clip.id), body);
      if (!result.ok) {
        renderDiagnostics(inspectorDiagnostics, result.diagnostics);
        return;
      }
      applyHistory(result.payload.history);
      state.inspectorDirty = false;
      await refreshComposition();
      if (findClip(clip.id)) {
        state.selectedId = clip.id;
        fillInspector();
      }
      const diagnostics = result.diagnostics.length
        ? result.diagnostics
        : [{ severity: "info", message: "Alterações aplicadas." }];
      renderDiagnostics(inspectorDiagnostics, diagnostics);
    } finally {
      applyButton.disabled = false;
    }
  }

  /* Timeline */

  /* Escala (EDT-45): tudo na timeline é px = segundos * state.pxPerSecond. */

  function gutterWidth() {
    return timelineGutter.offsetWidth;
  }

  /** Largura visível da pista (sem a coluna de rótulos), em px inteiros. */
  function laneViewWidth() {
    return Math.max(1, Math.floor(timelineScroll.clientWidth - gutterWidth()));
  }

  function fitPps() {
    return state.total > 0 ? laneViewWidth() / state.total : 1;
  }

  function maxPps() {
    return state.fps * MAX_PX_PER_FRAME;
  }

  function laneWidthPx() {
    return state.total * state.pxPerSecond;
  }

  /** Recalcula o pps (em "ajustar" acompanha a largura visível), a largura da pista e os controles de zoom. */
  function applyScale() {
    const fit = fitPps();
    state.pxPerSecond = state.zoomFit ? fit : clampZoom(state.pxPerSecond, { fitPps: fit, fps: state.fps });
    if (state.pxPerSecond <= fit + 1e-9) state.zoomFit = true;
    timelineCanvas.style.setProperty("--lane-width", laneWidthPx() + "px");
    const { major } = state.total > 0 ? chooseStep(state.pxPerSecond, state.fps) : { major: 1 };
    timelineCanvas.style.setProperty("--tick-size", Math.max(8, major * state.pxPerSecond) + "px");
    paintZoomControls(fit);
  }

  function paintZoomControls(fit) {
    const pps = state.pxPerSecond;
    zoomLevelEl.textContent =
      state.total <= 0
        ? ""
        : isFrameLevel(pps, state.fps)
          ? "1 frame = " + Math.round((pps / state.fps) * 10) / 10 + " px"
          : (pps < 10 ? Math.round(pps * 10) / 10 : Math.round(pps)) + " px/s";
    zoomOutButton.disabled = state.total <= 0 || pps <= fit + 1e-9;
    zoomInButton.disabled = state.total <= 0 || pps >= maxPps() - 1e-9;
    zoomFitButton.disabled = state.total <= 0 || state.zoomFit;
  }

  /**
   * Muda o zoom por `factor` mantendo parado o instante sob `pointerX` (px da pista a partir da borda
   * esquerda da área visível; padrão: o centro).
   */
  function zoomBy(factor, pointerX) {
    if (state.total <= 0) return;
    const anchorX = clamp(pointerX ?? laneViewWidth() / 2, 0, laneViewWidth());
    const fit = fitPps();
    const current = state.pxPerSecond;
    const target = clampZoom(current * factor, { fitPps: fit, fps: state.fps });
    if (Math.abs(target - current) < 1e-9) return;
    const anchorTime = (timelineScroll.scrollLeft + anchorX) / current;
    const next = zoomAround(current, target / current, anchorTime, anchorX);
    state.zoomFit = false;
    state.pxPerSecond = next.pps;
    applyScale();
    timelineScroll.scrollLeft = next.scrollLeft;
    redrawTimeline();
  }

  function zoomFitAll() {
    state.zoomFit = true;
    applyScale();
    timelineScroll.scrollLeft = 0;
    redrawTimeline();
  }

  /** Reposiciona tudo que depende da escala sem refazer as linhas. */
  function redrawTimeline() {
    for (const bar of timelineRows.querySelectorAll(".clip-bar")) {
      const clip = findClip(bar.dataset.clipId);
      if (!clip) continue;
      positionBar(bar, clip);
      const strip = timelineRows.querySelector('.ff-transition[data-clip-id="' + CSS.escape(clip.id) + '"]');
      if (strip) positionStrip(strip, clip);
      positionKeyframeMarks(clip);
    }
    for (const bar of timelineRows.querySelectorAll(".layer-bar, .layer-expand")) {
      const clip = findClip(bar.dataset.ownerId);
      if (clip) {
        const label = bar.getAttribute("aria-label");
        positionBar(bar, clip);
        bar.setAttribute("aria-label", label);
      }
    }
    paintPlayhead();
    scheduleRuler();
    scheduleWaveforms();
  }

  /* Régua: só os tiques da janela visível (mais uma tela de folga), redesenhados em rAF ao rolar ou dar zoom. */

  let rulerFrame = 0;

  function scheduleRuler() {
    if (rulerFrame !== 0) return;
    rulerFrame = requestAnimationFrame(() => {
      rulerFrame = 0;
      paintRuler();
    });
  }

  function paintRuler() {
    const focusedMarker = document.activeElement?.classList.contains("timeline-marker")
      ? document.activeElement.dataset.markerTime : null;
    ruler.replaceChildren();
    document.getElementById("removeMarker").disabled = state.selectedMarker === null;
    document.getElementById("moveMarker").disabled = state.selectedMarker === null;
    if (state.total <= 0) return;
    const pps = state.pxPerSecond;
    const status = document.getElementById("rangeStatus");
    status.textContent = "Entrada: " + (state.rangeIn ?? "—") + " · Saída: " + (state.rangeOut ?? "—") + " (quadros; disponível na exportação)";
    if (state.rangeIn !== null && state.rangeOut !== null) {
      const band = document.createElement("div");
      band.className = "range-band";
      band.style.left = (state.rangeIn / state.fps * pps) + "px";
      band.style.width = ((state.rangeOut - state.rangeIn + 1) / state.fps * pps) + "px";
      ruler.append(band);
    }
    const { major, minor } = chooseStep(pps, state.fps);
    const frameLevel = isFrameLevel(pps, state.fps);
    const viewWidth = laneViewWidth();
    const from = Math.max(0, (timelineScroll.scrollLeft - viewWidth) / pps);
    const to = Math.min(state.total, (timelineScroll.scrollLeft + viewWidth * 2) / pps);
    const first = Math.floor(from / minor + 1e-9);
    const fragment = document.createDocumentFragment();
    for (let index = first; index * minor <= to + 1e-9; index++) {
      const time = index * minor;
      const isMajor = Math.abs(time / major - Math.round(time / major)) < 1e-6;
      const tick = document.createElement("div");
      tick.className = "tick" + (isMajor ? "" : " is-minor");
      tick.style.left = time * pps + "px";
      if (isMajor) {
        const label = document.createElement("span");
        label.textContent = tickLabel(time, state.fps, frameLevel);
        tick.append(label);
      }
      fragment.append(tick);
    }
    for (const time of state.markers) {
      if (time >= state.total) continue;
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "timeline-marker";
      marker.dataset.markerTime = String(time);
      marker.setAttribute("aria-pressed", String(state.selectedMarker === time));
      marker.style.left = time * pps + "px";
      marker.setAttribute("aria-label", "Ir ao marcador em " + time.toFixed(2) + " segundos; Alt+clique ou Delete para remover");
      marker.title = marker.getAttribute("aria-label");
      const removeMarker = () => {
        saveMarkers((markers) => markers.filter((item) => item !== time));
      };
      marker.addEventListener("click", (event) => {
        event.stopPropagation();
        if (event.altKey) removeMarker();
        else {
          state.selectedMarker = time;
          scheduleRuler();
          seekPreview(clamp(time, 0, maxPlayhead()), true);
        }
      });
      marker.addEventListener("keydown", (event) => {
        if (event.key !== "Delete" && event.key !== "Backspace") return;
        event.preventDefault();
        event.stopPropagation();
        removeMarker();
      });
      fragment.append(marker);
    }
    ruler.append(fragment);
    if (focusedMarker !== null) {
      const restored = Array.from(ruler.querySelectorAll(".timeline-marker"))
        .find((marker) => marker.dataset.markerTime === focusedMarker);
      restored?.focus({ preventScroll: true });
    }
  }

  const thumbnailUrl = (src, time) => "/api/library/thumbnail?" + new URLSearchParams({ src, t: time.toFixed(3) });
  const visibleThumbs = new Set();
  let thumbnailRequest = null;
  const timelineThumbs = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.target.isConnected) visibleThumbs.add(entry.target);
      else visibleThumbs.delete(entry.target);
    }
    void loadVisibleThumb();
  }, { root: timelineScroll });

  async function loadVisibleThumb() {
    if (thumbnailRequest !== null) return;
    const image = visibleThumbs.values().next().value;
    if (!image) return;
    visibleThumbs.delete(image);
    timelineThumbs.unobserve(image);
    const controller = new AbortController();
    thumbnailRequest = controller;
    let objectUrl;
    try {
      const response = await fetch(image.dataset.url, { signal: controller.signal });
      if (!response.ok) throw new Error("Miniatura indisponível");
      const body = await response.blob();
      if (!image.isConnected) return;
      objectUrl = URL.createObjectURL(body);
      image.src = objectUrl;
      await image.decode();
      image.classList.add("is-ready");
    } catch {
      image.remove();
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      thumbnailRequest = null;
      void loadVisibleThumb();
    }
  }

  /* Waveform (EDT-45) */

  /** Clips que mostram forma de onda: mídia com som e posição resolvida. */
  function hasWave(clip) {
    return (clip.kind === "audio" || clip.kind === "video") && clip.hasAudio && clip.mediaSrc !== null && clip.start !== null && clip.duration !== null;
  }

  /** Busca a waveform da fonte uma vez; falha vira resultado `{ error }` e fica visível na faixa. */
  function ensureWaveform(clip) {
    const key = clip.mediaSrc;
    if (state.waveforms.has(key)) return;
    const promise = fetch("/api/waveform/" + encodeURIComponent(clip.id), { headers: { accept: "application/json" } })
      .then(async (response) => {
        const payload = await readJson(response);
        if (!response.ok) {
          const code = typeof payload.code === "string" ? payload.code : "E_WAVEFORM_FAILED";
          throw Object.assign(new Error(typeof payload.message === "string" ? payload.message : "HTTP " + response.status), { code });
        }
        if (!Array.isArray(payload.peaks) || !(payload.peaksPerSecond > 0)) {
          throw Object.assign(new Error("resposta de waveform inválida"), { code: "E_WAVEFORM_FAILED" });
        }
        return payload;
      });
    state.waveforms.set(key, promise);
    promise.then(
      (waveform) => state.waveformResults.set(key, { waveform }),
      (error) => state.waveformResults.set(key, { error: typeof error.code === "string" ? error : Object.assign(error, { code: "E_WAVEFORM_FAILED" }) }),
    ).then(scheduleWaveforms);
  }

  let waveFrame = 0;

  function scheduleWaveforms() {
    if (waveFrame !== 0) return;
    waveFrame = requestAnimationFrame(() => {
      waveFrame = 0;
      paintWaveforms();
    });
  }

  function paintWaveforms() {
    const scroll = timelineScroll.scrollLeft;
    const viewWidth = laneViewWidth();
    const pps = state.pxPerSecond;
    const dpr = window.devicePixelRatio || 1;
    for (const bar of timelineRows.querySelectorAll(".clip-bar")) {
      const clip = findClip(bar.dataset.clipId);
      const canvas = bar.querySelector(".wave");
      const failed = bar.querySelector(".wave-error");
      if (!clip || !canvas || !failed) continue;
      const result = state.waveformResults.get(clip.mediaSrc ?? "");
      failed.hidden = result === undefined || result.error === undefined;
      if (result !== undefined && result.error !== undefined) {
        failed.title = result.error.code;
        failed.setAttribute("aria-label", "Waveform indisponível: " + result.error.code);
      }
      const span = pxSpan(clip.start ?? 0, clip.duration ?? 0, state.total, pps);
      const left = Math.max(span.left, scroll);
      const right = Math.min(span.left + span.width, scroll + viewWidth);
      if (result === undefined || result.waveform === undefined || right - left < 1) {
        canvas.hidden = true;
        continue;
      }
      const width = Math.ceil(right - left);
      const height = Math.max(1, bar.clientHeight);
      /* O canvas fica dentro da borda da barra (1 px): o deslocamento desconta a borda. */
      canvas.hidden = false;
      canvas.style.left = left - span.left - 1 + "px";
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
      drawWave(canvas, result.waveform, clip, left, width, height, dpr);
    }
  }

  /** Desenha o máximo dos picos de cada coluna de px; a janela de picos sai de `peakSlice` (só a parte visível). */
  function drawWave(canvas, waveform, clip, left, width, height, dpr) {
    const context = canvas.getContext("2d");
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const pps = state.pxPerSecond;
    const rate = clip.playbackRate > 0 ? clip.playbackRate : 1;
    const sourceSpan = clipSourceTimeAt(clip.duration, rate, clip.speedCurve);
    const perSecond = waveform.peaksPerSecond;
    const at = column => {
      const local = clamp((left + column) / pps - clip.start, 0, clip.duration);
      const source = clipSourceTimeAt(local, rate, clip.speedCurve);
      return clip.offset + (clip.reversePlayback ? sourceSpan - source : source);
    };
    const from = Math.min(at(0), at(width));
    const to = Math.max(at(0), at(width));
    const slice = peakSlice(waveform, from, to - from, 1);
    if (slice.length === 0) return;
    const base = Math.floor(from * perSecond);
    context.fillStyle = clip.id === state.selectedId ? "rgba(23, 10, 13, 0.75)" : "rgba(142, 203, 255, 0.85)";
    const middle = height / 2;
    for (let column = 0; column < width; column++) {
      const a = at(column), b = at(column + 1);
      const t0 = Math.min(a, b), t1 = Math.max(a, b);
      const i0 = Math.floor(t0 * perSecond) - base;
      const i1 = Math.max(i0 + 1, Math.ceil(t1 * perSecond) - base);
      let peak = 0;
      for (let index = Math.max(0, i0); index < Math.min(slice.length, i1); index++) {
        if (slice[index] > peak) peak = slice[index];
      }
      if (peak === 0) continue;
      const half = Math.max(1, (peak / 255) * (middle - 1));
      context.fillRect(column, middle - half, 1, half * 2);
    }
  }

  const expandedLayers = new Set();
  let timelineLayers = [];
  let layerRequest = 0;
  let layersRenderPending = false;
  async function loadTimelineLayers() {
    const request = ++layerRequest;
    try {
      const response = await fetch("/api/layers", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      if (request !== layerRequest) return;
      timelineLayers = payload.layers;
      if (drag !== null || keyframeDrag !== null) layersRenderPending = true;
      else renderTimeline();
    } catch (error) {
      renderDiagnostics(layerDiagnostics, [{ severity: "error", message: "Camadas indisponíveis: " + error.message }]);
    }
  }
  function childrenOfClip(id) {
    const index = timelineLayers.findIndex((layer) => layer.clipId === id);
    if (index < 0) return [];
    const parent = timelineLayers[index];
    const children = [];
    let skippedDepth = null;
    for (const layer of timelineLayers.slice(index + 1)) {
      if (layer.depth <= parent.depth) break;
      if (skippedDepth !== null && layer.depth > skippedDepth) continue;
      skippedDepth = null;
      const independent = layer.clipId != null && (layer.authoredTiming || findClip(layer.clipId)?.parentId === id);
      if (independent) { skippedDepth = layer.depth; continue; }
      children.push(layer);
    }
    return children;
  }

  /* Uma linha por (tipo, faixa); clips que se sobrepõem na mesma linha ganham sub-raias (docs/contract.md §9d). */
  function renderTimeline() {
    const scrollTop = timelineScroll.scrollTop;
    const scrollLeft = timelineScroll.scrollLeft;
    timelineThumbs.disconnect();
    visibleThumbs.clear();
    thumbnailRequest?.abort();
    timelineRows.replaceChildren();
    applyScale();
    paintRuler();

    if (!state.clips.length) {
      timelineEmpty.hidden = false;
      timelineScroll.scrollTop = 0;
      return;
    }
    timelineEmpty.hidden = true;

    const rows = trackRows(state.clips);
    renderMixer(rows);
    const hasVisual = rows.some((row) => row.group === "visual");
    const hasAudio = rows.some((row) => row.group === "audio");
    if (hasVisual) timelineRows.append(trackZone("visual"));
    for (const row of rows) {
      timelineRows.append(trackRowElement(row));
      for (const clip of row.lanes.flat()) {
        if (expandedLayers.has(clip.id)) {
          for (const layer of childrenOfClip(clip.id)) timelineRows.append(layerRow(clip, layer));
        }
      }
    }
    if (hasAudio) timelineRows.append(trackZone("audio"));
    for (const instance of state.instances.filter(item => item.origin !== state.fileName && item.absoluteStart !== null && item.absoluteEnd !== null)) {
      const row = document.createElement("div");
      row.className = "track-row";
      const label = document.createElement("div");
      label.className = "row-label";
      label.textContent = instance.origin + " · " + instance.instanceId;
      const lane = document.createElement("div"); lane.className = "lane";
      const sub = document.createElement("div"); sub.className = "sublane";
      const bar = document.createElement("button"); bar.type = "button"; bar.className = "clip-bar instance-bar";
      bar.dataset.instanceId = instance.instanceId;
      bar.textContent = instance.id;
      bar.style.left = (instance.absoluteStart * state.pxPerSecond) + "px";
      bar.style.width = (Math.max(0, instance.absoluteEnd - instance.absoluteStart) * state.pxPerSecond) + "px";
      bar.addEventListener("click", () => {
        if (instanceSaving) { document.getElementById("instanceColorStatus").textContent = "Aguarde o salvamento antes de trocar de instância."; return; }
        clearInspector(); state.selectedInstance = instance.instanceId; state.selectedInstanceRevision = state.instanceRevision; state.selectedInstanceCompositionRevision = state.markerRevision; updateSelectionStyles(); highlightInstance();
        const form = document.getElementById("instanceColorForm");
        form.hidden = false;
        document.getElementById("instanceColorId").textContent = instance.instanceId;
        document.getElementById("instanceColor").value = state.instanceColors[instance.instanceId] || "#000000";
        setInstanceProperties(instance.instanceId);
        document.getElementById("instanceColorStatus").textContent = "";
      });
      sub.append(bar); lane.append(sub); row.append(label, lane); timelineRows.append(row);
    }
    updateSelectionStyles();

    timelineScroll.scrollTop = scrollTop;
    timelineScroll.scrollLeft = scrollLeft;
    scheduleWaveforms();
  }

  function renderMixer(rows) {
    const container = document.getElementById("mixerTracks");
    container.replaceChildren();
    const normalizationLabel = document.createElement("label");
    const normalization = document.createElement("input"); normalization.type = "checkbox"; normalization.id = "audioNormalization"; normalization.checked = state.audioNormalization;
    normalizationLabel.append(normalization, " Normalizar áudio de entrega (−14 LUFS, −1 dBTP)");
    normalization.addEventListener("change", () => {
      const enabled = normalization.checked;
      runTool(async () => {
        const result = await mutate("POST", "/api/composition", { audioNormalization: enabled, revision: state.markerRevision });
        if (result.payload?.history) applyHistory(result.payload.history);
        renderDiagnostics(document.getElementById("mixerDiagnostics"), result.ok ? [] : result.diagnostics);
        await refreshComposition();
        if (result.ok) reloadPreview();
      });
    });
    container.append(normalizationLabel);
    const clearSolos = document.createElement("button");
    clearSolos.type = "button"; clearSolos.id = "clearMixerSolos"; clearSolos.textContent = "Desativar todos os solos";
    clearSolos.disabled = !state.audioMixer.some(item => item.solo === true);
    clearSolos.addEventListener("click", () => runTool(async () => {
      const mixer = state.audioMixer.map(({ solo, ...item }) => item);
      const result = await mutate("POST", "/api/composition", { audioMixer: mixer, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      renderDiagnostics(document.getElementById("mixerDiagnostics"), result.ok ? [] : result.diagnostics);
      await refreshComposition();
      if (result.ok) reloadPreview();
    }));
    container.append(clearSolos);
    const clearMutes = document.createElement("button");
    clearMutes.type = "button"; clearMutes.id = "clearMixerMutes"; clearMutes.textContent = "Reativar todas as faixas";
    clearMutes.disabled = !state.audioMixer.some(item => item.mute);
    clearMutes.addEventListener("click", () => runTool(async () => {
      const mixer = state.audioMixer.map(item => ({ ...item, mute: false }));
      const result = await mutate("POST", "/api/composition", { audioMixer: mixer, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      renderDiagnostics(document.getElementById("mixerDiagnostics"), result.ok ? [] : result.diagnostics);
      await refreshComposition();
      if (result.ok) reloadPreview();
    }));
    container.append(clearMutes);
    const audible = rows.filter(row => row.clips.some(clip => clip.hasAudio));
    if (!audible.length) container.append(document.createTextNode("Nenhuma faixa com áudio conhecido."));
    for (const row of audible) {
      const current = state.audioMixer.find(item => item.group === row.group && item.track === row.track) || { group: row.group, track: row.track, gain: 1, mute: false };
      const field = document.createElement("fieldset");
      const legend = document.createElement("legend"); legend.textContent = "Faixa " + row.label;
      const label = document.createElement("label"); label.textContent = "Ganho linear ";
      const gain = document.createElement("input"); gain.type = "number"; gain.min = "0"; gain.step = "0.1"; gain.value = current.gain; label.append(gain);
      const dbLabel = document.createElement("label"); dbLabel.textContent = "Ganho (dB) ";
      const db = document.createElement("input"); db.type = "number"; db.step = "any"; db.dataset.mixerDb = "";
      db.value = current.gain === 0 ? "" : String(Number((20 * Math.log10(current.gain)).toFixed(3)));
      db.placeholder = current.gain === 0 ? "silêncio" : ""; dbLabel.append(db);
      const muteLabel = document.createElement("label"); const mute = document.createElement("input"); mute.type = "checkbox"; mute.dataset.mixerMute = ""; mute.checked = current.mute; muteLabel.append(mute, " Silenciar");
      const soloLabel = document.createElement("label"); const solo = document.createElement("input"); solo.type = "checkbox"; solo.dataset.mixerSolo = ""; solo.checked = current.solo === true; soloLabel.append(solo, " Solo");
      const save = (value = gain.valueAsNumber) => {
        if (!Number.isFinite(value) || value < 0) { renderDiagnostics(document.getElementById("mixerDiagnostics"), [{ severity: "error", message: "Informe ganho finito não negativo." }]); return; }
        const muted = mute.checked;
        const isolated = solo.checked;
        return runTool(async () => {
          const revision = state.markerRevision;
          const mixer = state.audioMixer.filter(item => item.group !== row.group || item.track !== row.track);
          mixer.push({ group: row.group, track: row.track, gain: value, mute: muted, ...(isolated ? { solo: true } : {}) });
          const result = await mutate("POST", "/api/composition", { audioMixer: mixer, revision });
          if (result.payload?.history) applyHistory(result.payload.history);
          renderDiagnostics(document.getElementById("mixerDiagnostics"), result.ok ? [] : result.diagnostics);
          await refreshComposition();
          if (result.ok) reloadPreview();
        });
      };
      gain.addEventListener("change", () => save()); mute.addEventListener("change", () => save()); solo.addEventListener("change", () => save());
      db.addEventListener("change", () => {
        const value = db.valueAsNumber;
        const linear = 10 ** (value / 20);
        if (!Number.isFinite(value) || !Number.isFinite(linear) || linear === 0) {
          renderDiagnostics(document.getElementById("mixerDiagnostics"), [{ severity: "error", message: "Informe um ganho em dB representável; para silêncio use ganho linear zero." }]);
          return;
        }
        save(linear);
      });
      field.append(legend, label, dbLabel, muteLabel, soloLabel);
      if (row.group === "audio" || row.group === "visual") {
        const inLabel = document.createElement("label"); inLabel.textContent = "Fade entrada (s) ";
        const fadeIn = document.createElement("input"); fadeIn.type = "number"; fadeIn.min = "0"; fadeIn.step = "any"; fadeIn.dataset.trackFadeIn = ""; inLabel.append(fadeIn);
        const outLabel = document.createElement("label"); outLabel.textContent = "Fade saída (s) ";
        const fadeOut = document.createElement("input"); fadeOut.type = "number"; fadeOut.min = "0"; fadeOut.step = "any"; fadeOut.dataset.trackFadeOut = ""; outLabel.append(fadeOut);
        const replaceLabel = document.createElement("label");
        const replace = document.createElement("input"); replace.type = "checkbox"; replace.dataset.trackFadeReplace = "";
        replaceLabel.append(replace, " Substituir fades existentes");
        const apply = document.createElement("button"); apply.type = "button"; apply.textContent = "Aplicar fades à faixa";
        apply.addEventListener("click", () => runTool(async () => {
          if (!Number.isFinite(fadeIn.valueAsNumber) || !Number.isFinite(fadeOut.valueAsNumber)) { renderDiagnostics(document.getElementById("mixerDiagnostics"), [{ severity: "error", message: "Informe os dois fades em segundos." }]); return; }
          const result = await mutate("POST", "/api/clips/fade-track", { group: row.group, track: row.track, fadeIn: fadeIn.valueAsNumber, fadeOut: fadeOut.valueAsNumber, replaceExisting: row.group === "visual" && replace.checked, revision: state.markerRevision });
          if (result.payload?.history) applyHistory(result.payload.history);
          renderDiagnostics(document.getElementById("mixerDiagnostics"), result.ok ? [] : result.diagnostics);
          await refreshComposition(); if (result.ok) reloadPreview();
        }));
        field.append(inLabel, outLabel);
        if (row.group === "visual") field.append(replaceLabel);
        field.append(apply);
      }
      container.append(field);
    }
  }

  /* Zona "+ nova faixa": solta aqui, o clip ganha a próxima faixa do grupo (acima da maior, ou abaixo da última de áudio). */
  function trackZone(group) {
    const zone = document.createElement("div");
    zone.className = "track-zone";
    zone.dataset.group = group;
    zone.dataset.track = String(nextTrack(state.clips, group));
    const label = document.createElement("div");
    label.className = "row-label";
    label.textContent = "+ nova faixa";
    const lane = document.createElement("div");
    lane.className = "lane";
    zone.append(label, lane);
    return zone;
  }

  function isTrackLocked(clip) {
    return clip != null && state.trackLocks?.has(clip.kind + ":" + (clip.track ?? 0)) === true;
  }

  function trackRowElement(row) {
    const rowEl = document.createElement("div");
    rowEl.className = "timeline-row";
    rowEl.dataset.rowKey = row.key;
    rowEl.dataset.group = row.group;
    rowEl.dataset.track = String(row.track);
    const locked = state.trackLocks.has(row.key);
    rowEl.classList.toggle("is-locked", locked);

    const label = document.createElement("div");
    label.className = "row-label";
    const tag = document.createElement("span");
    tag.className = "row-tag";
    tag.textContent = row.label;
    const name = document.createElement("span");
    name.className = "row-name";
    name.textContent = row.kind === "audio" ? "áudio" : row.kind === "video" ? "vídeo" : "texto";
    const lock = document.createElement("button");
    lock.type = "button";
    lock.className = "track-lock";
    lock.setAttribute("aria-label", "Bloquear faixa " + row.label);
    lock.setAttribute("aria-pressed", String(locked));
    lock.title = (locked ? "Desbloquear" : "Bloquear") + " faixa " + row.label;
    lock.textContent = locked ? "🔒" : "🔓";
    lock.addEventListener("click", () => runTool(async () => {
      const result = await mutate("POST", "/api/tracks/lock", {
        kind: row.kind, track: row.track, locked: !state.trackLocks.has(row.key), revision: state.markerRevision,
      });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
      timelineRows.querySelector(`[data-row-key="${row.key}"] .track-lock`)?.focus();
      renderDiagnostics(toolDiagnostics, []);
    }));
    label.append(tag, name, lock);

    const lane = document.createElement("div");
    lane.className = "lane";
    for (const clips of row.lanes) {
      const sub = document.createElement("div");
      sub.className = "sublane";
      for (const clip of clips) appendClip(sub, clip);
      lane.append(sub);
    }
    rowEl.append(label, lane);
    return rowEl;
  }

  /* Barra do clip + faixa de transição + losangos de keyframe, na sub-raia dele. */
  function appendClip(sub, clip) {
    const bar = document.createElement("button");
    bar.type = "button";
    bar.className = "clip-bar";
    bar.dataset.clipId = clip.id;
    if (clip.start === null) bar.classList.add("is-unresolved");
    if (state.selectedIds.has(clip.id)) bar.classList.add("is-selected");
    bar.setAttribute("aria-pressed", String(state.selectedIds.has(clip.id)));
    bar.dataset.start = formatNumber(clip.start);
    bar.dataset.duration = formatNumber(clip.duration);
    positionBar(bar, clip);
    bar.addEventListener("pointerdown", onBarPointerDown);
    bar.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectClip(clip.id);
      }
    });

    if (clip.kind === "video" && clip.parentId === null && clip.mediaSrc && clip.start !== null && clip.duration > 0) {
      const image = document.createElement("img");
      image.className = "clip-thumb";
      image.alt = "";
      const local = clip.reversePlayback && !clip.freezeFrame ? Math.max(0, clip.duration - 1 / state.fps) : 0;
      const time = (clip.offset ?? 0) + clipSourceTimeAt(local, clip.playbackRate ?? 1, clip.speedCurve);
      image.dataset.url = thumbnailUrl(clip.mediaSrc, time);
      bar.append(image);
      timelineThumbs.observe(image);
    }
    if (hasWave(clip)) {
      ensureWaveform(clip);
      const canvas = document.createElement("canvas");
      canvas.className = "wave";
      canvas.hidden = true;
      canvas.setAttribute("aria-hidden", "true");
      const failed = document.createElement("span");
      failed.className = "wave-error";
      failed.hidden = true;
      bar.append(canvas, failed);
    }

    const title = document.createElement("span");
    title.className = "bar-name";
    title.textContent = (clip.label || clip.id) + (clip.linkGroup ? " 🔗" : "");
    if (clip.linkGroup) bar.title = "Vínculo: " + clip.linkGroup + " — arraste ou corte o grupo";
    bar.append(title);
    if (state.layerWarnings.has(clip.id)) {
      const warn = document.createElement("span");
      warn.className = "bar-warn";
      warn.textContent = "⚠";
      warn.title = "camada sem efeito: elemento não posicionado";
      bar.append(warn);
    }

    if (trimmable(clip)) {
      const startHandle = document.createElement("span");
      startHandle.className = "resize-handle-start";
      startHandle.dataset.handle = "trim-start";
      startHandle.setAttribute("aria-hidden", "true");
      bar.append(startHandle);
    }

    if (clip.start !== null) {
      const handle = document.createElement("span");
      handle.className = "resize-handle";
      handle.dataset.handle = "resize";
      handle.setAttribute("aria-hidden", "true");
      bar.append(handle);
    }

    sub.append(bar);
    if (childrenOfClip(clip.id).length) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "layer-expand";
      toggle.dataset.ownerId = clip.id;
      toggle.textContent = expandedLayers.has(clip.id) ? "▾" : "▸";
      toggle.setAttribute("aria-label", "Camadas de " + clip.id);
      toggle.setAttribute("aria-expanded", String(expandedLayers.has(clip.id)));
      positionBar(toggle, clip);
      toggle.setAttribute("aria-label", "Camadas de " + clip.id);
      toggle.addEventListener("click", () => {
        if (expandedLayers.has(clip.id)) expandedLayers.delete(clip.id);
        else expandedLayers.add(clip.id);
        renderTimeline();
      });
      sub.append(toggle);
    }
    const strip = transitionStrip(clip);
    if (strip !== null) sub.append(strip);
    for (const mark of keyframeMarkElements(clip)) sub.append(mark);
  }

  function layerRow(clip, layer) {
    const row = document.createElement("div");
    row.className = "timeline-row layer-row";
    const label = document.createElement("div");
    label.className = "row-label";
    label.textContent = layer.label;
    const lane = document.createElement("div");
    lane.className = "lane";
    const bar = document.createElement("button");
    bar.type = "button";
    bar.className = "layer-bar";
    bar.dataset.layerId = layer.id;
    bar.dataset.ownerId = clip.id;
    bar.classList.toggle("is-selected", selectedLayerId === layer.id);
    bar.setAttribute("aria-pressed", String(selectedLayerId === layer.id));
    bar.textContent = layer.label;
    positionBar(bar, clip);
    bar.setAttribute("aria-label", "Selecionar camada " + layer.label);
    bar.addEventListener("click", async () => {
      if (layerEditor.dirty()) return;
      selectClip(clip.id);
      await layerEditor.select(layer);
    });
    lane.append(bar);
    row.append(label, lane);
    return row;
  }

  /* Faixa hachurada da transição: largura = sobreposição (dur), no começo da barra de B. */
  function transitionStrip(clip) {
    const entry = clip.motion.transition;
    if (!entry || typeof entry.dur !== "number" || entry.dur <= 0 || clip.start === null) return null;
    const strip = document.createElement("button");
    strip.type = "button";
    strip.className = "ff-transition";
    strip.dataset.clipId = clip.id;
    if (state.selectedIds.has(clip.id)) strip.classList.add("is-selected");
    positionStrip(strip, clip);
    strip.addEventListener("click", () => {
      selectClip(clip.id);
      transitionSection.scrollIntoView({ block: "nearest", behavior: "smooth" });
      transitionSection.querySelector("[data-motion-picker]")?.focus();
    });
    return strip;
  }

  /* Losangos dos keyframes na faixa do clip: mesma régua da barra (px = segundos * pxPerSecond). */
  function keyframeMarkElements(clip) {
    if (clip.start === null || state.total <= 0) return [];
    const marks = keyframeMarks(clip, (time) => pxSpan(clip.start + time, 0, state.total, state.pxPerSecond).left);
    const selected = state.selectedKeyframe;
    return marks.map((mark) => {
      const node = document.createElement("span");
      node.className = "kf-mark" + (mark.readOnly ? " is-readonly" : "");
      if (!mark.readOnly && selected !== null && selected.clipId === clip.id && sameKeyframeTime(selected.time, mark.time)) {
        node.classList.add("is-selected");
      }
      node.dataset.clipId = clip.id;
      node.dataset.time = String(mark.time);
      node.style.left = mark.x + "px";
      node.title = mark.readOnly
        ? "Keyframe de elemento interno, " + formatNumber(mark.time) + "s (só leitura)"
        : "Keyframe em " + formatNumber(mark.time) + "s: " + mark.props.join(", ");
      node.addEventListener("pointerdown", onKeyframePointerDown);
      return node;
    });
  }

  function positionKeyframeMarks(clip) {
    if (clip.start === null || state.total <= 0) return;
    for (const mark of timelineRows.querySelectorAll(".kf-mark")) {
      if (mark.dataset.clipId !== clip.id) continue;
      mark.style.left = pxSpan(clip.start + Number(mark.dataset.time), 0, state.total, state.pxPerSecond).left + "px";
    }
  }

  function positionStrip(strip, clip) {
    const entry = clip.motion.transition;
    const span = pxSpan(clip.start ?? 0, entry.dur, state.total, state.pxPerSecond);
    strip.style.left = span.left + "px";
    strip.style.width = span.width + "px";
    strip.title = "Transição " + (entry.preset ?? "") + " com " + (entry.partner ?? "?") + ", " + formatNumber(entry.dur) + "s";
    strip.setAttribute("aria-label", strip.title + ". Abre a seção Transição.");
  }

  function barLabel(clip) {
    const start = clip.start === null ? "início não resolvido" : "início " + formatNumber(clip.start) + "s";
    const duration = clip.duration === null ? "duração não definida" : "duração " + formatNumber(clip.duration) + "s";
    return "Clip " + clip.id + " (" + clip.tag + "), " + start + ", " + duration;
  }

  function positionBar(bar, clip) {
    const start = clip.start ?? 0;
    const duration = clip.duration ?? 0;
    const span = pxSpan(start, duration, state.total, state.pxPerSecond);
    bar.style.left = span.left + "px";
    bar.style.width = span.width + "px";
    bar.dataset.start = formatNumber(clip.start);
    bar.dataset.duration = formatNumber(clip.duration);
    bar.setAttribute("aria-label", barLabel(clip));
  }

  function updateBarGeometry(clip, bar) {
    const target = bar ?? findBar(clip.id);
    if (target) positionBar(target, clip);
    const strip = timelineRows.querySelector('.ff-transition[data-clip-id="' + CSS.escape(clip.id) + '"]');
    if (strip) positionStrip(strip, clip);
    positionKeyframeMarks(clip);
    scheduleWaveforms();
    if (!state.inspectorDirty) {
      if (clip.start !== null) showField(fieldStart, formatNumber(clip.start));
      if (clip.duration !== null) showField(fieldDuration, formatNumber(clip.duration));
      clipIdEl.textContent = clip.id;
    }
  }

  function findBar(id) {
    for (const bar of timelineRows.querySelectorAll(".clip-bar")) {
      if (bar.dataset.clipId === id) return bar;
    }
    return null;
  }

  /** Com o playhead andando (tocando ou arrastado no player), a timeline rola para mantê-lo visível. */
  function followPlayhead() {
    if (state.total <= 0 || drag !== null || keyframeDrag !== null) return;
    const x = state.playhead * state.pxPerSecond;
    const viewWidth = laneViewWidth();
    const left = timelineScroll.scrollLeft;
    if (x >= left && x <= left + viewWidth) return;
    timelineScroll.scrollLeft = Math.max(0, x - viewWidth * 0.1);
  }

  function paintPlayhead() {
    playheadEl.style.left = (state.total > 0 ? clamp(state.playhead, 0, state.total) * state.pxPerSecond : 0) + "px";
    playheadEl.hidden = state.total <= 0;
    refreshKeyframeAddState();
    paintCurrentCaption();
  }

  /* Arrasto */

  /** Borda esquerda para clips editáveis sem filhos; o servidor valida o corte. */
  function trimmable(clip) {
    return clip.editable === true && clip.start !== null && clip.duration !== null && !clip.hasChildren;
  }

  function onBarPointerDown(event) {
    if (event.button !== 0) return;
    const bar = event.currentTarget;
    const clip = findClip(bar.dataset.clipId);
    if (!clip) return;
    if (event.ctrlKey || event.metaKey) {
      selectClip(clip.id, true);
      seekTimeline(event.clientX);
      event.preventDefault();
      return;
    }
    const handle = event.target instanceof Element ? event.target.closest(".resize-handle") : null;
    const startHandle = event.target instanceof Element ? event.target.closest(".resize-handle-start") : null;
    if (handle || startHandle || !state.selectedIds.has(clip.id)) selectClip(clip.id);
    if (clip.start === null || state.total <= 0 || isTrackLocked(clip) ||
        (clip.linkGroup && state.clips.some(item => item.linkGroup === clip.linkGroup && isTrackLocked(item)))) {
      seekTimeline(event.clientX);
      return;
    }

    drag = {
      bar,
      clip,
      group: !handle && !startHandle && clip.editable && (state.selectedIds.size > 1 || clip.linkGroup) ? state.clips.filter((item) => (state.selectedIds.has(item.id) || (clip.linkGroup && item.linkGroup === clip.linkGroup)) && item.editable && item.parentId === null && item.start !== null).map((item) => ({ clip: item, start: item.start, end: item.end })) : [],
      revision: state.markerRevision,
      mode: startHandle ? "trim-start" : handle ? "resize" : "move",
      originOffset: clip.offset,
      originSpeedCurve: clip.speedCurve,
      originEnd: clip.end ?? clip.start + (clip.duration ?? 0),
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      originTrack: clip.track,
      /* Faixa de destino ao soltar: a mesma do clip até o ponteiro entrar numa linha válida. */
      targetTrack: clip.track,
      targetEl: null,
      candidates: snapCandidates(clip.id),
      originStart: clip.start,
      originDuration: clip.duration ?? 0,
      pps: state.pxPerSecond,
      moved: false,
    };
    event.preventDefault();
    try {
      bar.setPointerCapture(event.pointerId);
    } catch (error) {
      /* captura indisponível: listeners na window continuam o arrasto */
    }
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragEnd);
    window.addEventListener("pointercancel", onDragEnd);
  }

  /**
   * Alvos do ímã: início e fim dos outros clips de topo (os aninhados têm tempo local), o playhead e as pontas
   * da composição. Fora o próprio clip arrastado.
   */
  function snapCandidates(excludeId) {
    const list = [0, state.playhead];
    if (state.total > 0) list.push(state.total);
    for (const other of state.clips) {
      if (other.id === excludeId || other.parentId !== null || other.start === null) continue;
      list.push(other.start);
      if (other.end !== null) list.push(other.end);
    }
    return list;
  }

  function paintSnapGuide(time) {
    snapGuideEl.hidden = time === null;
    if (time !== null) snapGuideEl.style.left = time * state.pxPerSecond + "px";
  }

  /** Linha ou zona sob o ponteiro (só pela geometria: a barra arrastada está deslocada e taparia o hit-test). */
  function dropTargetAt(clientY) {
    for (const el of timelineRows.children) {
      const box = el.getBoundingClientRect();
      if (clientY >= box.top && clientY < box.bottom) return el;
    }
    return null;
  }

  function clearDropMarks() {
    for (const el of timelineRows.children) el.classList.remove("is-drop-target", "is-drop-invalid");
  }

  /** Move a barra com o ponteiro na vertical e escolhe a linha de destino; só o mesmo grupo (visual/áudio) vale. */
  function updateDropTarget(event) {
    const clip = drag.clip;
    drag.bar.classList.add("is-dragging");
    drag.bar.style.transform = "translateY(" + (event.clientY - drag.originY) + "px)";
    clearDropMarks();
    const el = dropTargetAt(event.clientY);
    drag.targetEl = null;
    drag.targetTrack = drag.originTrack;
    if (el === null || el.dataset.track === undefined) return;
    const valid = el.dataset.group === trackGroup(clip.kind);
    el.classList.add(valid ? "is-drop-target" : "is-drop-invalid");
    if (!valid) return;
    drag.targetEl = el;
    drag.targetTrack = Number(el.dataset.track);
  }

  function onDragMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const deltaPx = event.clientX - drag.originX;
    if (Math.abs(deltaPx) >= 2) drag.moved = true;
    if (drag.mode === "move" && Math.abs(event.clientY - drag.originY) >= 2) drag.moved = true;
    if (!drag.moved) return;
    const deltaSeconds = deltaPx / drag.pps;
    const threshold = SNAP_PX / drag.pps;
    /* Alt desliga o ímã: o instante cai no frame mais próximo. */
    const magnet = !event.altKey;
    let guide = null;

    if (drag.mode === "move") {
      const minDelta = drag.group.length > 1 ? -Math.min(...drag.group.map((item) => item.start)) : -drag.originStart;
      const raw = Math.max(drag.originStart + minDelta, drag.originStart + deltaSeconds);
      const duration = drag.clip.duration ?? 0;
      const hit = magnet ? snapMove(raw, duration, drag.candidates, threshold) : { t: raw, guide: null };
      drag.clip.start = Math.max(drag.originStart + minDelta, hit.guide === null ? toFrame(raw) : hit.t);
      guide = hit.guide;
      if (drag.clip.duration !== null) drag.clip.end = drag.clip.start + drag.clip.duration;
      if (drag.group.length > 1) {
        const delta = drag.clip.start - drag.originStart;
        for (const item of drag.group) {
          item.clip.start = item.start + delta;
          item.clip.end = item.end === null ? null : item.end + delta;
          updateBarGeometry(item.clip);
        }
      } else updateDropTarget(event);
    } else if (drag.mode === "trim-start") {
      // O fim fica parado; o início para na borda da fonte (mídia), em 0 e a MIN_DURATION do fim.
      const media = drag.clip.kind === "video" || drag.clip.kind === "audio";
      const rate = drag.clip.playbackRate > 0 ? drag.clip.playbackRate : 1;
      const keepsOffset = drag.clip.freezeFrame || drag.clip.reversePlayback;
      const lowest = media && !keepsOffset ? Math.max(0, drag.originStart + clipTimelineTimeAt(-drag.originOffset, rate, drag.originSpeedCurve)) : 0;
      const highest = Math.max(lowest, drag.originEnd - MIN_DURATION);
      const raw = drag.originStart + deltaSeconds;
      const hit = magnet ? snapTarget(raw, drag.candidates, threshold) : { t: raw, guide: null };
      const wanted = hit.guide === null ? roundToFrame(raw, state.fps) : hit.t;
      const start = clamp(wanted, lowest, highest);
      guide = hit.guide !== null && start === hit.t ? hit.guide : null;
      drag.clip.start = start;
      drag.clip.duration = drag.originEnd - start;
      drag.clip.end = drag.originEnd;
      if (media && !keepsOffset) drag.clip.offset = drag.originOffset + clipSourceTimeAt(start - drag.originStart, rate, drag.originSpeedCurve);
      if (drag.originSpeedCurve) drag.clip.speedCurve = { ...drag.originSpeedCurve, elapsed: drag.originSpeedCurve.elapsed + start - drag.originStart };
    } else {
      const start = drag.clip.start ?? 0;
      const raw = drag.originStart + drag.originDuration + deltaSeconds;
      const hit = magnet ? snapTarget(raw, drag.candidates, threshold) : { t: raw, guide: null };
      const end = hit.guide === null ? toFrame(raw) : hit.t;
      drag.clip.duration = Math.max(MIN_DURATION, end - start);
      guide = hit.guide !== null && end - start >= MIN_DURATION ? hit.guide : null;
      drag.clip.end = drag.clip.start === null ? null : drag.clip.start + drag.clip.duration;
    }
    paintSnapGuide(guide);
    updateBarGeometry(drag.clip, drag.bar);
  }

  function onDragEnd(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const finished = drag;
    drag = null;
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragEnd);
    window.removeEventListener("pointercancel", onDragEnd);
    try {
      finished.bar.releasePointerCapture(finished.pointerId);
    } catch (error) {
      /* o ponteiro já pode ter sido liberado */
    }
    paintSnapGuide(null);
    clearDropMarks();
    finished.bar.style.transform = "";
    finished.bar.classList.remove("is-dragging");
    if (layersRenderPending) { layersRenderPending = false; setTimeout(() => { if (drag === null && keyframeDrag === null) renderTimeline(); else layersRenderPending = true; }, 0); }
    if (!finished.moved) {
      if (event.type === "pointerup" && finished.mode === "move") seekTimeline(finished.originX);
      return;
    }
    if (event.type === "pointercancel") {
      for (const item of finished.group) { item.clip.start = item.start; item.clip.end = item.end; updateBarGeometry(item.clip); }
      finished.clip.start = finished.originStart;
      finished.clip.duration = finished.originDuration;
      finished.clip.end = finished.originEnd;
      finished.clip.offset = finished.originOffset;
      finished.clip.speedCurve = finished.originSpeedCurve;
      updateBarGeometry(finished.clip, finished.bar);
      return;
    }

    if (finished.mode === "trim-start") {
      if (finished.clip.start !== finished.originStart) trimClip(finished.clip.id, finished.clip.start);
    } else if (finished.mode === "move") {
      if (finished.group.length > 1) {
        const delta = finished.clip.start - finished.originStart;
        if (delta !== 0) {
          mutationQueue = mutationQueue.then(async () => {
            try {
              const result = await mutate("POST", "/api/clips/move-batch", { ids: finished.group.map((item) => item.clip.id), delta, revision: finished.revision });
              await refreshComposition();
              if (result.payload && result.payload.history) applyHistory(result.payload.history);
              if (!result.ok) renderDiagnostics(inspectorDiagnostics, result.diagnostics);
            } catch (error) {
              await refreshComposition();
              renderDiagnostics(inspectorDiagnostics, [{ severity: "error", message: "Falha ao salvar a edição: " + error.message }]);
            }
          });
        }
        return;
      }
      /* Faixa e início saem num PATCH só: um passo no histórico, um desfazer. */
      const attributes = {};
      if (finished.clip.start !== finished.originStart) attributes["data-start"] = formatNumber(finished.clip.start);
      const trackChanged = finished.targetTrack !== finished.originTrack;
      if (trackChanged) attributes["data-track"] = String(finished.targetTrack);
      if (Object.keys(attributes).length === 0) return;
      if (trackChanged) {
        finished.clip.track = finished.targetTrack;
        renderTimeline();
      }
      queuePatch(finished.clip.id, attributes);
    } else if (finished.mode === "resize" && finished.clip.duration !== finished.originDuration) {
      queuePatch(finished.clip.id, { "data-duration": formatNumber(finished.clip.duration) });
    }
  }

  /* Arrasto de um keyframe: acompanha o frame mais próximo e grava (op "move") ao soltar. */
  let keyframeDrag = null;

  function onKeyframePointerDown(event) {
    if (event.button !== 0) return;
    event.stopPropagation();
    const mark = event.currentTarget;
    const clip = findClip(mark.dataset.clipId);
    if (!clip) return;
    selectClip(clip.id);
    const time = Number(mark.dataset.time);
    if (mark.classList.contains("is-readonly")) return;
    selectKeyframe(clip.id, time);
    if (clip.editable !== true || clip.start === null || clip.duration === null || state.total <= 0) return;
    keyframeDrag = { mark, clip, time, current: time, pointerId: event.pointerId, originX: event.clientX, pps: state.pxPerSecond, moved: false };
    event.preventDefault();
    try {
      mark.setPointerCapture(event.pointerId);
    } catch (error) {
      /* captura indisponível: listeners na window continuam o arrasto */
    }
    window.addEventListener("pointermove", onKeyframeDragMove);
    window.addEventListener("pointerup", onKeyframeDragEnd);
    window.addEventListener("pointercancel", onKeyframeDragEnd);
  }

  function onKeyframeDragMove(event) {
    if (!keyframeDrag || event.pointerId !== keyframeDrag.pointerId) return;
    const drag = keyframeDrag;
    const deltaPx = event.clientX - drag.originX;
    if (Math.abs(deltaPx) >= 2) drag.moved = true;
    if (!drag.moved) return;
    const absolute = drag.clip.start + drag.time + deltaPx / drag.pps;
    const local = roundMs(roundToFrame(absolute, state.fps) - drag.clip.start);
    drag.current = clamp(local, 0, roundMs(drag.clip.duration));
    drag.mark.style.left = pxSpan(drag.clip.start + drag.current, 0, state.total, drag.pps).left + "px";
  }

  function onKeyframeDragEnd(event) {
    if (!keyframeDrag || event.pointerId !== keyframeDrag.pointerId) return;
    const finished = keyframeDrag;
    keyframeDrag = null;
    if (layersRenderPending) { layersRenderPending = false; setTimeout(() => { if (drag === null && keyframeDrag === null) renderTimeline(); else layersRenderPending = true; }, 0); }
    window.removeEventListener("pointermove", onKeyframeDragMove);
    window.removeEventListener("pointerup", onKeyframeDragEnd);
    window.removeEventListener("pointercancel", onKeyframeDragEnd);
    try {
      finished.mark.releasePointerCapture(finished.pointerId);
    } catch (error) {
      /* o ponteiro já pode ter sido liberado */
    }
    if (!finished.moved || sameKeyframeTime(finished.current, finished.time)) {
      positionKeyframeMarks(finished.clip);
      return;
    }
    queueKeyframe(finished.clip.id, { op: "move", time: finished.time, to: finished.current, track: state.keyframeProp === "volume" ? "volume" : "visual" });
  }

  function nudgeSelected(direction) {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || clip.start === null) return;
    const next = Math.max(0, Math.round((clip.start + direction * NUDGE) / NUDGE) * NUDGE);
    if (next === clip.start) return;
    clip.start = next;
    if (clip.duration !== null) clip.end = next + clip.duration;
    updateBarGeometry(clip);
    queuePatch(clip.id, { "data-start": formatNumber(clip.start) });
  }

  function queuePatch(id, attributes) {
    mutationQueue = mutationQueue
      .then(async () => {
        const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id), { attributes });
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        if (!result.ok) {
          // Recarrega antes: o refresh repinta o inspetor e apagaria o diagnóstico recém-mostrado.
          await refreshComposition();
          renderDiagnostics(inspectorDiagnostics, result.diagnostics);
          return;
        }
        if (asNumber(result.payload.duration) !== null) {
          state.total = Math.max(0, result.payload.duration);
          renderTop();
          renderTimeline();
          paintPlayhead();
        }
      })
      .catch((error) => {
        renderDiagnostics(inspectorDiagnostics, [
          { severity: "error", message: "Falha ao salvar a edição: " + error.message },
        ]);
      });
    return mutationQueue;
  }

  /** `POST /api/clips/<id>/trim`; o offset de mídia é calculado no servidor, então recarrega a composição. */
  function trimClip(id, start) {
    mutationQueue = mutationQueue
      .then(async () => {
        const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/trim", { start, revision: state.markerRevision });
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        state.inspectorDirty = false;
        await refreshComposition();
        if (!result.ok) renderDiagnostics(inspectorDiagnostics, result.diagnostics);
      })
      .catch((error) => {
        renderDiagnostics(inspectorDiagnostics, [{ severity: "error", message: "Falha ao aparar: " + error.message }]);
      });
    return mutationQueue;
  }

  /** `POST /api/clips/<id>/transition`; o início de B muda, então recarrega a composição inteira. */
  function queueTransition(id, change) {
    mutationQueue = mutationQueue
      .then(async () => {
        const result = await mutate("POST", "/api/clips/" + encodeURIComponent(id) + "/transition", change);
        if (result.payload && result.payload.history) applyHistory(result.payload.history);
        state.inspectorDirty = false;
        await refreshComposition();
        if (!result.ok) renderDiagnostics(inspectorDiagnostics, result.diagnostics);
      })
      .catch((error) => {
        renderDiagnostics(inspectorDiagnostics, [{ severity: "error", message: "Falha ao salvar a transição: " + error.message }]);
      });
    return mutationQueue;
  }

  async function loadSounds() {
    const status = document.getElementById("soundStatus");
    const list = document.getElementById("soundList");
    const search = document.getElementById("soundSearch");
    const category = document.getElementById("soundCategory");
    const volume = document.getElementById("soundVolume");
    const loop = document.getElementById("soundLoop");
    const panel = list.closest("details");
    panel.addEventListener("toggle", () => {
      if (!panel.open) for (const audio of list.querySelectorAll("audio")) audio.pause();
    });
    loop.addEventListener("change", () => {
      for (const audio of list.querySelectorAll("audio")) audio.loop = loop.checked;
    });
    volume.addEventListener("input", () => {
      document.getElementById("soundVolumeValue").textContent = Math.round(Number(volume.value) * 100) + "%";
      for (const audio of list.querySelectorAll("audio")) audio.volume = Number(volume.value);
    });
    try {
      const response = await fetch("/api/sounds");
      if (!response.ok) throw new Error("HTTP " + response.status);
      const sounds = await response.json();
      for (const name of [...new Set(sounds.map(sound => sound.category))].sort((a, b) => a.localeCompare(b, "pt-BR"))) {
        const option = document.createElement("option"); option.value = name; option.textContent = name; category.append(option);
      }
      const render = () => {
        for (const audio of list.querySelectorAll("audio")) audio.pause();
        list.replaceChildren();
        const terms = search.value.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().split(/\s+/).filter(Boolean);
        for (const sound of sounds) {
          if (category.value && sound.category !== category.value) continue;
          const searchable = (sound.name + " " + sound.category).toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          if (!terms.every(term => searchable.includes(term))) continue;
          const item = document.createElement("li");
          const label = document.createElement("span"); label.textContent = sound.name;
          const audio = document.createElement("audio"); audio.controls = true; audio.volume = Number(volume.value); audio.preload = "none"; audio.src = "/sounds/" + sound.file; audio.setAttribute("aria-label", "Pré-escutar " + sound.name);
          audio.loop = loop.checked;
          audio.addEventListener("play", () => {
            for (const other of list.querySelectorAll("audio")) if (other !== audio) other.pause();
          });
          const button = document.createElement("button"); button.type = "button"; button.textContent = "Inserir"; button.setAttribute("aria-label", "Inserir " + sound.name + " no playhead");
          button.addEventListener("click", async () => {
            try {
              const start = toFrame(Math.max(0, state.playhead));
              const level = Number(volume.value);
              const response = await fetch(audio.src);
              if (!response.ok) throw new Error("HTTP " + response.status);
              const blob = await response.blob();
              importFiles([new File([blob], sound.file, { type: "audio/wav" })], level, start);
            } catch (error) { status.textContent = "Falha ao carregar som: " + error.message; }
          });
          item.append(label, audio, button); list.append(item);
        }
        status.textContent = list.children.length ? "" : "Nenhum efeito encontrado.";
      };
      search.addEventListener("input", render); category.addEventListener("change", render); render();
    } catch (error) { status.textContent = "Falha ao carregar efeitos: " + error.message; }
  }

  /* Blocos */

  async function loadBlocks() {
    try {
      const response = await fetch("/api/blocks", { cache: "no-store", headers: { accept: "application/json" } });
      const payload = await readJson(response);
      if (!response.ok) throw new Error(payload.message || "HTTP " + response.status);
      const blocks = Array.isArray(payload) ? payload : arrayOrEmpty(payload.blocks);
      renderBlocks(blocks);
      blocksStatus.hidden = blocks.length > 0;
      blocksStatus.textContent = blocks.length ? "" : "Nenhum bloco disponível.";
    } catch (error) {
      blocksStatus.hidden = false;
      blocksStatus.textContent = "Falha ao carregar blocos.";
      renderDiagnostics(blocksDiagnostics, [
        { severity: "error", message: "Não foi possível carregar os blocos: " + error.message },
      ]);
    }
  }

  function renderBlocks(blocks) {
    blocksList.replaceChildren();
    for (const block of blocks) {
      const slug = typeof block.slug === "string" ? block.slug : "";
      const name = typeof block.name === "string" && block.name ? block.name : slug || "bloco";
      const duration = asNumber(block.durationSeconds) ?? asNumber(block.duration) ?? 0;
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "block-button";
      button.setAttribute("aria-label", "Inserir bloco " + name + ", " + formatSeconds(duration) + ", no tempo atual");
      const nameEl = document.createElement("span");
      nameEl.className = "block-name";
      nameEl.textContent = name;
      const durationEl = document.createElement("span");
      durationEl.className = "block-duration";
      durationEl.textContent = formatSeconds(duration);
      button.append(nameEl, durationEl);
      button.addEventListener("click", () => insertBlock(block, button));
      item.append(button);
      blocksList.append(item);
    }
  }

  /* Bloco do catálogo (EDT-88): o servidor copia o bloco para o projeto e insere o próprio bloco (sub-composição) no playhead. */
  async function insertBlock(block, button) {
    const slug = typeof block.slug === "string" ? block.slug : "";
    const name = String(block.name ?? slug);
    if (!slug) {
      renderDiagnostics(blocksDiagnostics, [{ severity: "error", message: "Bloco sem slug: " + name }]);
      return;
    }
    const start = toFrame(Math.max(0, state.playhead));
    button.disabled = true;
    try {
      const result = await mutate("POST", "/api/blocks", { slug, start });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(blocksDiagnostics, result.diagnostics);
        return;
      }
      await refreshComposition();
      const id = typeof result.payload.id === "string" ? result.payload.id : null;
      if (id && findClip(id)) {
        selectClip(id);
      }
      const diagnostics = result.diagnostics.length
        ? result.diagnostics
        : [{ severity: "info", message: "Bloco " + name + " inserido em " + formatSeconds(start) + " (arquivos em " + payloadDir(result.payload.src) + ")." }];
      renderDiagnostics(blocksDiagnostics, diagnostics);
    } finally {
      button.disabled = false;
    }
  }

  function payloadDir(src) {
    const text = typeof src === "string" ? src : "";
    const cut = text.lastIndexOf("/");
    return cut > 0 ? text.slice(0, cut + 1) : text;
  }

  /* Texto simples no playhead; nunca substitui um bloco do catálogo. */
  async function insertText() {
    const start = toFrame(Math.max(0, state.playhead));
    return runTool(async () => {
      const result = await mutate("POST", "/api/clips", { template: "text", start, duration: 3 });
      if (result.payload && result.payload.history) applyHistory(result.payload.history);
      if (!result.ok) {
        renderDiagnostics(toolDiagnostics, result.diagnostics);
        return;
      }
      state.inspectorDirty = false;
      await refreshComposition();
      const id = typeof result.payload.id === "string" ? result.payload.id : null;
      if (id && findClip(id)) selectClip(id);
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Texto inserido em " + formatSeconds(start) + "." }]);
    });
  }

  async function insertRectangle() {
    const start = toFrame(Math.max(0, Math.min(state.playhead, lastFrameTime(state.total, state.fps))));
    const duration = Math.min(3, state.total - start);
    if (!(duration > 0)) {
      renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "A composição precisa ter duração válida." }]);
      return;
    }
    return runTool(async () => {
      const result = await mutate("POST", "/api/clips", { template: "rectangle", start, duration });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      state.inspectorDirty = false;
      await refreshComposition();
      if (typeof result.payload.id === "string" && findClip(result.payload.id)) selectClip(result.payload.id);
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Retângulo inserido em " + formatSeconds(start) + "." }]);
    });
  }

  /* Mutação */

  async function mutate(method, url, body) {
    state.inflight += 1;
    updateExportButton();
    try {
      const response = await fetch(url, {
        method,
        cache: "no-store",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await readJson(response);
      const diagnostics = normalizeDiagnostics(payload);
      if (!response.ok || payload.ok === false) {
        if (typeof payload.message === "string" && payload.message.trim() && !diagnostics.some((item) => item.message === payload.message)) {
          diagnostics.unshift({ severity: "error", message: payload.message });
        }
        if (!diagnostics.length) {
          diagnostics.push({ severity: "error", message: "HTTP " + response.status });
        }
        return { ok: false, payload, diagnostics };
      }
      return { ok: true, payload, diagnostics };
    } catch (error) {
      return {
        ok: false,
        payload: null,
        diagnostics: [{ severity: "error", message: "Falha de rede: " + error.message }],
      };
    } finally {
      state.inflight -= 1;
      updateExportButton();
    }
  }

  /* Player, eventos e atalhos */

  let lastPlayerFit = "";

  /* O viewport do preview é o da raiz (data-width/data-height), a mesma fonte do render; escala para caber sem cortar. */
  function fitPlayer() {
    const available = { width: playerScroll.clientWidth, height: playerScroll.clientHeight };
    if (!(available.width > 0) || !(available.height > 0)) return;
    const viewport = playerViewport(state.composition);
    const key = [available.width, available.height, viewport.width, viewport.height, playerZoom.value].join("x");
    if (key === lastPlayerFit) return;
    lastPlayerFit = key;
    const scale = playerZoom.value === "fit" ? fitPlayerBox(available, viewport).scale : Number(playerZoom.value);
    player.style.width = viewport.width + "px";
    player.style.height = viewport.height + "px";
    player.style.transform = "scale(" + scale + ")";
    playerFrame.style.width = viewport.width * scale + "px";
    playerFrame.style.height = viewport.height * scale + "px";
    layerEditor.paint();
  }

  playerZoom.addEventListener("change", fitPlayer);

  function observePlayerSize() {
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => fitPlayer());
    observer.observe(playerScroll);
  }

  /* Último erro do relógio do preview já mostrado, para não repetir o aviso a cada poll. */
  let reportedLiveError = 0;

  function readPlayerTime() {
    let win;
    try {
      win = player.contentWindow;
      if (win && win.__ff && typeof win.__ff.now === "function") {
        const value = Number(win.__ff.now());
        if (!Number.isFinite(value)) {
          setConnection("preview: relógio devolveu instante inválido", true);
          return null;
        }
        const errors = win.__ff.liveErrors;
        if (Array.isArray(errors) && errors.length > reportedLiveError) {
          reportedLiveError = errors.length;
          setConnection("preview: " + errors[errors.length - 1], true);
        }
        return value;
      }
    } catch (error) {
      setConnection("preview inacessível: " + (error && error.message ? error.message : error), true);
    }
    return null;
  }

  /* O preview guarda e restaura o próprio instante e o estado de play (pagehide, em preview-ui): o Studio só recarrega. */
  function updateDenoisePreviewStatus() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    if (!clip || clip.tag.toLowerCase() !== "video" || !(clip.videoDenoise > 0)) {
      denoisePreviewStatus.textContent = "";
      return;
    }
    if (!denoisePreviewReady || denoisePreviewWindow !== player.contentWindow) {
      denoisePreviewStatus.textContent = "Aguardando a prévia para confirmar o efeito.";
      return;
    }
    if (denoisePreviewFailed) {
      denoisePreviewStatus.textContent = "Não foi possível confirmar o efeito nesta prévia.";
      return;
    }
    const item = denoisePreviewWindow.__ffMedia?.clips?.find(entry => entry.clipId === clip.id);
    denoisePreviewStatus.textContent = !item ? "Não foi possível confirmar o efeito nesta prévia."
      : item.videoProxy ? "Redução de ruído aplicada na prévia."
        : "A redução de ruído não aparece nesta prévia; confira o resultado exportado.";
  }

  async function updateDenoisePreviewReady() {
    const view = player.contentWindow;
    const generation = ++denoisePreviewGeneration;
    denoisePreviewWindow = view;
    denoisePreviewReady = false;
    denoisePreviewFailed = false;
    updateDenoisePreviewStatus();
    try {
      if (!view?.__ff?.ready || !view.__ffMedia) throw new Error("prévia indisponível");
      await view.__ff.ready;
      if (generation !== denoisePreviewGeneration || view !== player.contentWindow || view !== denoisePreviewWindow) return;
      denoisePreviewReady = true;
    } catch {
      if (generation !== denoisePreviewGeneration) return;
      denoisePreviewReady = true;
      denoisePreviewFailed = true;
    }
    updateDenoisePreviewStatus();
  }

  player.addEventListener("load", updateDenoisePreviewReady);
  if (player.contentDocument?.readyState === "complete") void updateDenoisePreviewReady();

  function reloadPreview() {
    reportedLiveError = 0;
    denoisePreviewGeneration++;
    denoisePreviewReady = false;
    updateDenoisePreviewStatus();
    try {
      if (player.contentWindow) player.contentWindow.location.reload();
      else player.src = "/preview";
    } catch (error) {
      player.src = "/preview";
    }
  }

  function connectEvents() {
    let source;
    try {
      source = new EventSource("/api/events");
    } catch (error) {
      setConnection("sem eventos", true);
      return;
    }
    let connected = false;
    source.onopen = () => {
      setConnection("ao vivo", false);
      if (connected) void loadExport();
      connected = true;
    };
    source.onerror = () => setConnection("reconectando", true);
    const onChange = () => {
      reloadPreview();
      refreshComposition();
    };
    source.addEventListener("change", onChange);
    source.addEventListener("export", (event) => {
      try {
        applyExportJob(JSON.parse(event.data));
      } catch (error) {
        renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "Evento de export ilegível: " + error.message }]);
      }
    });
    source.onmessage = (event) => {
      if (String(event.data).trim() === "change") onChange();
    };
  }

  /* Clica num botão da barra de controle do preview; falha alto se a barra não existe. */
  function clickPlayerControl(selector) {
    let button = null;
    try {
      const doc = player.contentDocument;
      button = doc ? doc.querySelector(selector) : null;
    } catch (error) {
      setConnection("preview inacessível: " + error.message, true);
      return;
    }
    if (button === null) {
      setConnection("preview sem barra de controle", true);
      return;
    }
    button.click();
  }

  /* O scrub da própria barra pausa e busca o frame. As legendas usam o primeiro frame visível. */
  function seekPreview(seconds, nearest = false) {
    let view = null;
    let range = null;
    try {
      view = player.contentWindow;
      range = player.contentDocument ? player.contentDocument.querySelector("[data-ff-scrub]") : null;
    } catch (error) {
      setConnection("preview inacessível: " + error.message, true);
      return;
    }
    const meta = view === null ? undefined : view.__ffPreviewMeta;
    if (range === null || !meta || !meta.fps) {
      setConnection("preview sem barra de controle", true);
      return;
    }
    const frame = nearest ? Math.round(seconds * meta.fps.num / meta.fps.den) : captionFrame(seconds, meta.fps);
    range.value = String(frame);
    range.dispatchEvent(new view.Event("input"));
  }

  function stepFrame(delta) {
    const doc = player.contentDocument;
    const range = doc?.querySelector("[data-ff-scrub]");
    if (!range) return;
    seekPreview(clamp((Number(range.value) + delta) / state.fps, 0, maxPlayhead()), true);
  }
  const timecode = document.getElementById("timecode");
  function formatTimecode(index) {
    const nominal = Math.max(1, Math.round(state.fps));
    const seconds = Math.floor(index / nominal);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, index % nominal].map((n) => String(n).padStart(2, "0")).join(":");
  }
  function restoreTimecode() {
    const range = player.contentDocument?.querySelector("[data-ff-scrub]");
    const index = range ? Number(range.value) : Math.round(state.playhead * state.fps);
    timecode.value = formatTimecode(index);
    timecode.removeAttribute("aria-invalid");
  }
  function commitTimecode() {
    const match = /^(\d+):(\d{2}):(\d{2}):(\d{2,})$/.exec(timecode.value.trim());
    const nominal = Math.max(1, Math.round(state.fps));
    if (!match || Number(match[2]) >= 60 || Number(match[3]) >= 60 || Number(match[4]) >= nominal) {
      timecode.setAttribute("aria-invalid", "true");
      return false;
    }
    const index = ((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * nominal + Number(match[4]));
    if (!Number.isSafeInteger(index)) {
      timecode.setAttribute("aria-invalid", "true");
      return false;
    }
    const bounded = Math.min(index, Math.round(maxPlayhead() * state.fps));
    seekPreview(bounded / state.fps, true);
    timecode.value = formatTimecode(bounded);
    timecode.removeAttribute("aria-invalid");
    return true;
  }
  let skipTimecodeBlur = false;
  timecode.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (commitTimecode()) { skipTimecodeBlur = true; timecode.blur(); }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      restoreTimecode();
      skipTimecodeBlur = true;
      timecode.blur();
    }
  });
  timecode.addEventListener("blur", () => {
    if (skipTimecodeBlur) { skipTimecodeBlur = false; return; }
    if (!commitTimecode()) restoreTimecode();
  });
  document.getElementById("framePrev").addEventListener("click", () => stepFrame(-1));
  document.getElementById("frameNext").addEventListener("click", () => stepFrame(1));
  document.getElementById("guidesToggle").addEventListener("click", (event) => {
    const guides = document.getElementById("playerGuides");
    guides.hidden = !guides.hidden;
    event.currentTarget.setAttribute("aria-pressed", String(!guides.hidden));
  });
  document.querySelectorAll("[data-panel]").forEach((button) => button.addEventListener("click", () => {
    document.body.dataset.panel = button.dataset.panel;
    document.querySelectorAll("[data-panel]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    fitPlayer();
  }));

  function navigateMarker(direction) {
    const range = player.contentDocument?.querySelector("[data-ff-scrub]");
    if (!range || state.total <= 0) return;
    const current = Number(range.value);
    const last = Math.round(maxPlayhead() * state.fps);
    const frames = state.markers.filter((time) => time >= 0 && time < state.total)
      .map((time) => Math.min(last, Math.round(time * state.fps)))
      .filter((frame) => direction < 0 ? frame < current : frame > current);
    if (frames.length) seekPreview((direction < 0 ? Math.max(...frames) : Math.min(...frames)) / state.fps, true);
  }
  document.getElementById("markerPrev").addEventListener("click", () => navigateMarker(-1));
  document.getElementById("markerNext").addEventListener("click", () => navigateMarker(1));

  function saveMarkers(update) {
    return runTool(async () => {
      const markers = update(state.markers);
      if (markers === null) return;
      const result = await mutate("POST", "/api/composition", { markers, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
    });
  }
  document.getElementById("removeMarker").addEventListener("click", () => {
    const selected = state.selectedMarker;
    if (selected !== null) saveMarkers((markers) => markers.filter((time) => time !== selected));
  });
  document.getElementById("moveMarker").addEventListener("click", () => {
    const selected = state.selectedMarker;
    if (selected === null || state.total <= 0) return;
    const time = roundToFrame(clamp((readPlayerTime() ?? state.playhead * 1000) / 1000, 0, maxPlayhead()), state.fps);
    saveMarkers((markers) => {
      if (!markers.includes(selected) || markers.some((item) => Math.round(item * state.fps) === Math.round(time * state.fps))) return null;
      return [...markers.filter((item) => item !== selected), time].sort((a, b) => a - b);
    });
  });
  function saveRange(update) {
    return runTool(async () => {
      const range = update();
      const result = await mutate("POST", "/api/composition", { frameRange: range, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
    });
  }
  function setRangePoint(point) {
    if (state.total <= 0) return;
    const frame = Math.round(clamp((readPlayerTime() ?? state.playhead * 1000) / 1000, 0, maxPlayhead()) * state.fps);
    saveRange(() => {
      let input = state.rangeIn, output = state.rangeOut;
      if (point === "in") { input = frame; if (output !== null && output < frame) output = frame; }
      else { output = frame; if (input !== null && input > frame) input = frame; }
      return { in: input, out: output };
    });
  }
  document.getElementById("rangeIn").addEventListener("click", () => setRangePoint("in"));
  document.getElementById("rangeOut").addEventListener("click", () => setRangePoint("out"));
  document.getElementById("rangeClear").addEventListener("click", () => saveRange(() => null));
  document.getElementById("addMarker").addEventListener("click", () => {
    if (state.total <= 0) return;
    const time = roundToFrame(clamp((readPlayerTime() ?? state.playhead * 1000) / 1000, 0, maxPlayhead()), state.fps);
    saveMarkers((markers) => markers.some((item) => Math.round(item * state.fps) === Math.round(time * state.fps)) ? null : [...markers, time].sort((a, b) => a - b));
  });

  function seekTimeline(clientX) {
    if (state.total <= 0) return;
    const seconds = (clientX - ruler.getBoundingClientRect().left) / state.pxPerSecond;
    seekPreview(clamp(seconds, 0, maxPlayhead()), true);
  }

  function togglePlayback() {
    clickPlayerControl("[data-ff-play]");
  }

  /* Atalhos não disparam enquanto o foco está num campo de edição. */
  function isTyping(event) {
    const target = event.target;
    return (
      target instanceof HTMLElement &&
      (target.matches("input, textarea, select") || target.isContentEditable || target.closest("[contenteditable]") !== null)
    );
  }

  function mixerShortcut(event) {
    const target = event.target;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.key.toLowerCase() !== "m") return false;
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, [contenteditable], a, [role="button"]')) return false;
    if (target?.closest?.("button") && !target?.closest?.(".clip-bar")) return false;
    if (!toggleSelectedMixer(event.shiftKey ? "solo" : "mute")) return false;
    event.preventDefault();
    return true;
  }

  function trackLockShortcut(event) {
    const target = event.target;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || !event.shiftKey || event.repeat || event.key.toLowerCase() !== "l") return false;
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, [contenteditable], a, [role="button"]')) return false;
    if (target?.closest?.("button") && !target?.closest?.(".clip-bar")) return false;
    if (!toggleSelectedTrackLock()) return false;
    event.preventDefault();
    return true;
  }

  function historyShortcut(event) {
    if (event.defaultPrevented || event.altKey || (!event.ctrlKey && !event.metaKey)) return false;
    const key = event.key.toLowerCase();
    if (key !== "z" && (key !== "y" || event.shiftKey)) return false;
    const target = event.target;
    if (target?.isContentEditable ||
        target?.matches?.("textarea, input:not([type=range]):not([type=checkbox]):not([type=radio])")) return false;
    event.preventDefault();
    travel(key === "y" || event.shiftKey ? "redo" : "undo");
    return true;
  }

  function previewNavigationShortcut(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, button, a, [contenteditable], [role="button"], [role="slider"], [role="tab"], [role="menuitem"]')) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      stepFrame(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      stepFrame((event.key === "PageUp" ? -1 : 1) * Math.max(1, Math.round(state.fps)));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      seekPreview(event.key === "Home" ? 0 : maxPlayhead(), true);
    }
  }

  const shortcutsDialog = document.getElementById("shortcutsDialog");
  document.getElementById("shortcutsButton").addEventListener("click", () => shortcutsDialog.showModal());
  shortcutsDialog.addEventListener("keydown", (event) => event.stopPropagation());

  document.addEventListener("keydown", (event) => {
    if (!event.defaultPrevented && event.code === "Space" && !isTyping(event) && !event.target?.closest?.(".track-lock") &&
        event.target !== document.getElementById("guidesToggle") && event.target !== document.getElementById("shortcutsButton")) {
      event.preventDefault();
      togglePlayback();
      return;
    }
    if (historyShortcut(event) || event.defaultPrevented || isTyping(event) || mixerShortcut(event) || trackLockShortcut(event)) return;
    if (event.key === "Escape" && state.selectedIds.size > 0) {
      event.preventDefault();
      clearInspector();
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (!mod && !event.altKey && !event.shiftKey && (event.key === "[" || event.key === "]")) {
      event.preventDefault();
      navigateMarker(event.key === "[" ? -1 : 1);
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      stepFrame(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey && (event.key === "PageUp" || event.key === "PageDown") &&
        !event.target.closest("button, a, [role=button], [role=slider], [role=tab], [role=menuitem]")) {
      event.preventDefault();
      stepFrame((event.key === "PageUp" ? -1 : 1) * Math.max(1, Math.round(state.fps)));
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey && (event.key === "Home" || event.key === "End") &&
        !event.target.closest("button, a, [role=button], [role=slider], [role=tab], [role=menuitem]")) {
      event.preventDefault();
      seekPreview(event.key === "Home" ? 0 : maxPlayhead(), true);
      return;
    }
    const key = event.key.toLowerCase();
    if (!mod && !event.altKey && !event.shiftKey && (key === "i" || key === "o")) {
      event.preventDefault();
      setRangePoint(key === "i" ? "in" : "out");
      return;
    }
    // Com um keyframe selecionado, Delete apaga o keyframe; o clip nunca some por este atalho.
    if (!mod && !event.altKey && (event.key === "Delete" || event.key === "Backspace") && state.selectedKeyframe !== null) {
      event.preventDefault();
      removeSelectedKeyframe();
      return;
    }
    // Sem keyframe selecionado, Delete/Backspace exclui o clip selecionado.
    if (!mod && !event.altKey && (event.key === "Delete" || event.key === "Backspace") && state.selectedId !== null) {
      event.preventDefault();
      deleteSelected(event.shiftKey);
      return;
    }
    if (!mod && !event.altKey && key === "k") {
      event.preventDefault();
      addKeyframe(state.keyframeProp);
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey && key === "l") {
      event.preventDefault();
      clickPlayerControl("[data-ff-loop]");
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "c" && state.selectedId !== null) {
      event.preventDefault();
      copySelected();
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "v" && state.clipboard !== null) {
      event.preventDefault();
      pasteClipboard();
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "d" && state.selectedId !== null) {
      event.preventDefault();
      duplicateSelected();
      return;
    }
    if (!mod && !event.altKey && key === "s") {
      event.preventDefault();
      splitSelected();
      return;
    }
    if (!mod && !event.altKey && (event.key === "=" || event.key === "+")) {
      event.preventDefault();
      zoomBy(ZOOM_STEP);
      return;
    }
    if (!mod && !event.altKey && (event.key === "-" || event.key === "_")) {
      event.preventDefault();
      zoomBy(1 / ZOOM_STEP);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (state.selectedId === null) return;
    event.preventDefault();
    nudgeSelected(event.key === "ArrowRight" ? 1 : -1);
  });

  const libraryPanel = document.getElementById("libraryPanel");
  const librarySelect = document.getElementById("librarySelect");
  const libraryStatus = document.getElementById("libraryStatus");
  const libraryPreview = document.getElementById("libraryPreview");
  const libraryProxy = document.getElementById("libraryProxy");
  const libraryProxyStatus = document.getElementById("libraryProxyStatus");
  let libraryMedia = null, libraryIn = null, libraryOut = null;
  let proxyRequest = null;
  const libraryRanges = new Map();
  let libraryItems = [];
  let libraryAllItems = [];
  function updateLibraryRelink() {
    const button = document.getElementById("libraryRelink");
    const info = document.getElementById("libraryRelinkInfo");
    const clip = findClip(state.selectedId);
    const item = librarySelect.value === "" ? undefined : libraryItems[Number(librarySelect.value)];
    const eligible = clip && clip.parentId === null && clip.editable && ["img", "audio", "video"].includes(clip.tag.toLowerCase());
    button.disabled = !eligible || !item || !item.available || item.kind !== clip.tag.toLowerCase() || !state.markerRevision;
    info.textContent = !eligible ? "Selecione na timeline um clip de mídia editável da composição raiz." :
      "Clip: " + clip.id + " · fonte atual: " + (clip.mediaSrc || "não informada") +
      (!item || !item.available ? " · selecione um arquivo disponível." : item.kind !== clip.tag.toLowerCase() ? " · selecione um arquivo do mesmo tipo." : " · nova fonte: " + item.src);
  }
  const selectedLibraryItem = () => librarySelect.value === "" ? undefined : libraryItems[Number(librarySelect.value)];
  function updateLibraryProxy(item) {
    const updating = proxyRequest !== null && proxyRequest.src === item?.src;
    const generating = updating && proxyRequest.enabled;
    libraryProxy.hidden = item?.kind !== "video" || !item.available;
    libraryProxy.disabled = proxyRequest !== null && !generating;
    libraryProxy.textContent = generating ? "Cancelar geração" : item?.proxy ? "Usar original" : "Gerar proxy";
    libraryProxyStatus.hidden = libraryProxy.hidden;
    libraryProxyStatus.textContent = updating ? "Preparando a prévia…" :
      item?.proxy ? "Prévia com proxy " + (item.proxy.route === "nvidia" ? "(CUDA)" : "(CPU)") + ". A exportação usa o original." : "";
  }
  function showLibrarySource(position) {
    libraryPreview.replaceChildren();
    const metadata = document.getElementById("libraryMetadata");
    metadata.textContent = "";
    libraryMedia = null; libraryIn = null; libraryOut = null;
    document.getElementById("libraryRange").hidden = true;
    const item = selectedLibraryItem();
    updateLibraryProxy(item);
    document.getElementById("libraryInsert").disabled = !item || !item.available;
    updateLibraryRelink();
    libraryStatus.textContent = !item ? "Nenhuma mídia encontrada." : item.available ? item.src : "Mídia ausente ou indisponível: " + item.src;
    if (!item || !item.available) return;
    const savedRange = libraryRanges.get(item.src);
    if (savedRange) { libraryIn = savedRange.in; libraryOut = savedRange.out; }
    const media = document.createElement(item.kind === "img" ? "img" : item.kind);
    metadata.textContent = "Carregando metadados da prévia…";
    const showMetadata = () => {
      if (!libraryPreview.contains(media)) return;
      const details = [];
      if (item.kind === "img") details.push("Dimensões: " + media.naturalWidth + " × " + media.naturalHeight + " px");
      else {
        if (Number.isFinite(media.duration)) details.push("Duração: " + media.duration.toFixed(3) + " s");
        if (item.kind === "video" && media.videoWidth && media.videoHeight) details.push("Dimensões: " + media.videoWidth + " × " + media.videoHeight + " px");
      }
      metadata.textContent = details.length ? details.join(" · ") : "Metadados indisponíveis na prévia.";
    };
    media.addEventListener(item.kind === "img" ? "load" : "loadedmetadata", showMetadata);
    if (Number.isFinite(position)) media.addEventListener("loadedmetadata", () => {
      media.currentTime = Math.min(position, media.duration);
    }, { once: true });
    const source = new URLSearchParams({ src: item.src });
    if (item.proxy) source.set("proxy", item.proxy.key);
    if (item.kind === "video") {
      media.poster = thumbnailUrl(item.src, 0);
      media.preload = "metadata";
    }
    media.src = "/api/library/preview?" + source;
    media.style.maxWidth = "240px"; media.style.maxHeight = "140px";
    if (item.kind !== "img") {
      media.controls = true; libraryMedia = media;
      document.getElementById("libraryRange").hidden = false;
      updateLibraryRange();
    }
    media.addEventListener("error", () => {
      if (!libraryPreview.contains(media)) return;
      metadata.textContent = "Metadados indisponíveis na prévia.";
      libraryStatus.textContent = "Não foi possível pré-visualizar " + item.src;
      if (item.proxy) void refreshLibrary();
    });
    libraryPreview.append(media);
  }
  function updateLibraryRange() {
    document.getElementById("libraryRangeText").textContent = "Entrada: " + (libraryIn === null ? "início" : libraryIn.toFixed(3) + " s") + " · Saída: " + (libraryOut === null ? "fim" : libraryOut.toFixed(3) + " s");
  }
  function saveLibraryRange() {
    const item = libraryItems[Number(librarySelect.value)];
    if (item) libraryRanges.set(item.src, { in: libraryIn, out: libraryOut });
    updateLibraryRange();
  }
  document.getElementById("libraryMarkIn").addEventListener("click", () => { if (!libraryMedia || !Number.isFinite(libraryMedia.duration)) return; libraryIn = libraryMedia.currentTime; saveLibraryRange(); });
  document.getElementById("libraryMarkOut").addEventListener("click", () => { if (!libraryMedia || !Number.isFinite(libraryMedia.duration)) return; libraryOut = libraryMedia.currentTime; saveLibraryRange(); });
  document.getElementById("libraryClearRange").addEventListener("click", () => { libraryIn = null; libraryOut = null; saveLibraryRange(); });
  function filterLibrary() {
    const normalize = text => text.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const terms = normalize(document.getElementById("librarySearch").value).trim().split(/\s+/).filter(Boolean);
    const previous = librarySelect.value === "" ? undefined : libraryItems[Number(librarySelect.value)];
    const kind = document.getElementById("libraryType").value;
    const folder = document.getElementById("libraryFolder").value;
    const availability = document.getElementById("libraryAvailability").value;
    libraryItems = libraryAllItems.filter(item => (!availability || (availability === "available" ? item.available : !item.available)) && terms.every(term => normalize(item.src).includes(term)) && (!kind || item.kind === kind) && (!folder || item.src.startsWith(folder + "/")));
    document.getElementById("libraryCount").textContent = libraryItems.length + " de " + libraryAllItems.length + " mídias";
    librarySelect.replaceChildren();
    libraryItems.forEach((item, i) => { const option = document.createElement("option"); option.value = String(i); option.textContent = item.src + (item.available ? "" : " (indisponível)"); librarySelect.append(option); });
    const retained = previous && libraryItems.findIndex(item => item.src === previous.src && item.kind === previous.kind && item.available === previous.available);
    if (retained !== undefined && retained >= 0) {
      librarySelect.value = String(retained);
      if (previous.proxy?.key !== selectedLibraryItem()?.proxy?.key) showLibrarySource(libraryMedia?.currentTime);
      else { updateLibraryRelink(); updateLibraryProxy(selectedLibraryItem()); }
    } else showLibrarySource();
  }
  async function refreshLibrary() {
    try {
      const response = await fetch("/api/library", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      libraryAllItems = await response.json();
      const folderSelect = document.getElementById("libraryFolder");
      const selectedFolder = folderSelect.value;
      const folders = new Set();
      for (const item of libraryAllItems) {
        const parts = item.src.split("/"); parts.pop();
        while (parts.length) { folders.add(parts.join("/")); parts.pop(); }
      }
      folderSelect.replaceChildren(new Option("Todas as pastas", ""));
      for (const folder of [...folders].sort((a, b) => a.localeCompare(b, "pt-BR"))) folderSelect.add(new Option(folder, folder));
      if (folders.has(selectedFolder)) folderSelect.value = selectedFolder;
      filterLibrary();
    } catch (error) { libraryStatus.textContent = "Falha ao carregar biblioteca: " + error.message; }
  }
  document.getElementById("libraryButton").addEventListener("click", () => { libraryPanel.hidden = !libraryPanel.hidden; if (!libraryPanel.hidden) refreshLibrary(); });
  setupProjectsPanel();
  setupBrandPanel({
    diagnostics: renderDiagnostics, mutate, run: runTool,
    insertionContext() {
      const position = (readPlayerTime() ?? state.playhead * 1000) / 1000;
      return { start: toFrame(Math.max(0, position)), compositionRevision: state.markerRevision };
    },
    async inserted(payload) {
      applyHistory(payload.history);
      state.inspectorDirty = false;
      await refreshComposition();
      if (findClip(payload.id)) selectClip(payload.id);
    },
  });
  document.getElementById("libraryRefresh").addEventListener("click", refreshLibrary);
  document.getElementById("librarySearch").addEventListener("input", filterLibrary);
  document.getElementById("libraryType").addEventListener("change", filterLibrary);
  document.getElementById("libraryFolder").addEventListener("change", filterLibrary);
  document.getElementById("libraryAvailability").addEventListener("change", filterLibrary);
  document.getElementById("libraryClearFilters").addEventListener("click", () => {
    for (const id of ["librarySearch", "libraryFolder", "libraryType", "libraryAvailability"]) document.getElementById(id).value = "";
    filterLibrary();
  });
  librarySelect.addEventListener("change", showLibrarySource);
  libraryProxy.addEventListener("click", async () => {
    const item = selectedLibraryItem();
    if (!item?.available || item.kind !== "video") return;
    if (proxyRequest) {
      if (proxyRequest.src === item.src) proxyRequest.controller.abort();
      return;
    }
    const controller = new AbortController();
    const enabled = !item.proxy;
    proxyRequest = { src: item.src, controller, enabled };
    updateLibraryProxy(item);
    let feedback = "";
    try {
      const response = await fetch("/api/library/proxy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ src: item.src, enabled }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) {
        feedback = result.diagnostics?.map(d => [d.message, d.hint].filter(Boolean).join(" ")).join(" ") || "Falha ao preparar o proxy.";
      }
      await refreshLibrary();
    } catch (error) {
      feedback = error.name === "AbortError" ? "Geração de proxy cancelada." : "Falha ao solicitar o proxy.";
      await refreshLibrary();
    } finally {
      proxyRequest = null;
      const selected = selectedLibraryItem();
      updateLibraryProxy(selected);
      if (feedback && selected?.src === item.src) libraryProxyStatus.textContent = feedback;
    }
  });
  document.getElementById("libraryRelink").addEventListener("click", () => {
    const clip = findClip(state.selectedId);
    const item = libraryItems[Number(librarySelect.value)];
    if (!clip || !item || document.getElementById("libraryRelink").disabled) return;
    const revision = state.markerRevision;
    runTool(async () => {
      const result = await mutate("POST", "/api/library/relink", { clipId: clip.id, src: item.src, revision });
      if (!result.ok) { libraryStatus.textContent = result.diagnostics.map(d => [d.message, d.hint].filter(Boolean).join(" ")).join(" "); return; }
      applyHistory(result.payload.history);
      await refreshComposition();
      await refreshLibrary();
      libraryStatus.textContent = "Fonte do clip " + clip.id + " alterada para " + item.src + ".";
    });
  });
  document.getElementById("libraryInsert").addEventListener("click", () => {
    const item = librarySelect.value === "" ? undefined : libraryItems[Number(librarySelect.value)];
    if (!item) return;
    runTool(async () => {
      const range = libraryIn !== null || libraryOut !== null ? { in: libraryIn ?? 0, out: libraryOut ?? libraryMedia?.duration } : {};
      if (Object.keys(range).length && (!Number.isFinite(range.out) || range.out <= range.in)) { libraryStatus.textContent = "Selecione uma saída posterior à entrada."; return; }
      const response = await fetch("/api/library/insert", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: item.src, start: toFrame(Math.max(0, state.playhead)), ...range }) });
      const payload = await readJson(response);
      if (!response.ok) { libraryStatus.textContent = payload.message || "Falha ao inserir fonte"; return; }
      applyHistory(payload.history); await refreshComposition();
      if (payload.id && findClip(payload.id)) selectClip(payload.id);
      libraryStatus.textContent = "Fonte inserida no playhead.";
    });
  });
  importButton.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", () => {
    const files = Array.from(importInput.files ?? []);
    importInput.value = "";
    importFiles(files);
  });
  insertTextButton.addEventListener("click", () => insertText());
  insertRectangleButton.addEventListener("click", () => insertRectangle());
  extractAudioButton.addEventListener("click", extractSelectedAudio);
  const multicamDialog = document.getElementById("multicamDialog");
  const multicamAlternate = document.getElementById("multicamAlternate");
  const multicamImport = document.getElementById("multicamImport");
  const multicamFile = document.getElementById("multicamFile");
  const multicamShift = document.getElementById("multicamShift");
  const multicamInitial = document.getElementById("multicamInitial");
  const multicamSync = document.getElementById("multicamSync");
  const multicamAdd = document.getElementById("multicamAdd");
  const multicamStatus = document.getElementById("multicamStatus");
  const multicamCuts = document.getElementById("multicamCuts");
  const multicamDiagnostics = document.getElementById("multicamDiagnostics");
  const multicamClose = document.getElementById("multicamClose");
  const multicamApply = document.getElementById("multicamApply");
  let multicamReview = null;

  function updateMulticam() {
    const applying = !multicamReview || multicamReview.applying;
    const pending = applying || multicamReview.uploading;
    const syncing = Boolean(multicamReview?.scan);
    multicamAlternate.disabled = pending;
    multicamImport.disabled = pending || syncing;
    multicamShift.disabled = pending || syncing;
    multicamInitial.disabled = pending;
    multicamSync.disabled = pending || syncing || !multicamAlternate.value;
    multicamAdd.disabled = pending;
    multicamClose.disabled = applying;
    multicamApply.disabled = pending || syncing || !multicamAlternate.value || !Number.isFinite(multicamShift.valueAsNumber) ||
      (multicamInitial.value === "main" && !multicamReview.frames.length);
    multicamCuts.replaceChildren();
    if (!multicamReview) return;
    let alternate = multicamInitial.value === "alt";
    for (const frame of multicamReview.frames) {
      alternate = !alternate;
      const row = document.createElement("li");
      const preview = document.createElement("button");
      preview.className = "tool-button";
      preview.type = "button";
      preview.textContent = formatTimecode(frame) + " · " + (alternate ? "Segunda câmera" : "Principal");
      preview.onclick = () => seekPreview(frame / state.fps, true);
      const remove = document.createElement("button");
      remove.className = "tool-button";
      remove.type = "button";
      remove.textContent = "Remover";
      remove.setAttribute("aria-label", "Remover troca em " + formatTimecode(frame));
      remove.disabled = pending;
      remove.onclick = () => {
        multicamReview.frames = multicamReview.frames.filter(value => value !== frame);
        updateMulticam();
      };
      row.append(preview, remove);
      multicamCuts.append(row);
    }
  }

  document.getElementById("multicamButton").addEventListener("click", async () => {
    if (multicamDialog.open) return;
    const clip = findClip(state.selectedId);
    const review = { clip, revision: state.markerRevision, frames: [], applying: false, scan: null, uploading: false, mediaRevision: undefined };
    multicamReview = review;
    document.getElementById("multicamMain").textContent = "Imagem e fala da câmera principal · " + clip.mediaSrc;
    multicamAlternate.replaceChildren(new Option("Escolha um vídeo", ""));
    multicamShift.value = "";
    multicamInitial.value = "main";
    multicamStatus.textContent = "Carregando câmeras da biblioteca…";
    renderDiagnostics(multicamDiagnostics, []);
    updateMulticam();
    multicamDialog.show();
    try {
      const res = await fetch("/api/library", { cache: "no-store" });
      const entries = await readJson(res);
      if (multicamReview !== review || !multicamDialog.open) return;
      if (!res.ok) throw new Error(entries.message || "Falha ao ler biblioteca.");
      for (const entry of entries) {
        if (entry.available && entry.kind === "video" && entry.src !== clip.mediaSrc && ![...multicamAlternate.options].some(option => option.value === entry.src)) {
          multicamAlternate.append(new Option(entry.src, entry.src));
        }
      }
      multicamStatus.textContent = multicamAlternate.length < 2
        ? "Importe ou adicione à biblioteca o arquivo da segunda câmera."
        : "Sincronize pelo áudio ou digite um deslocamento. Valor positivo indica que a fala aparece mais tarde no arquivo da segunda câmera.";
    } catch (error) {
      if (multicamReview === review) renderDiagnostics(multicamDiagnostics, [{ severity: "error", message: error.message }]);
    }
  });
  multicamDialog.addEventListener("close", () => {
    if (multicamDialog.open) return;
    multicamReview?.scan?.abort();
    multicamReview = null;
  });
  multicamDialog.addEventListener("cancel", event => { if (multicamReview?.applying) event.preventDefault(); });
  multicamClose.onclick = () => multicamDialog.close();
  function resetMulticamAlignment() {
    multicamReview.scan?.abort();
    multicamReview.scan = null;
    multicamReview.mediaRevision = undefined;
    multicamShift.value = "";
    multicamStatus.textContent = "Sincronize pelo áudio ou digite o deslocamento. Valor positivo indica que a fala aparece mais tarde na segunda câmera.";
    renderDiagnostics(multicamDiagnostics, []);
    updateMulticam();
  }
  multicamAlternate.onchange = resetMulticamAlignment;
  multicamImport.onclick = () => multicamFile.click();
  multicamFile.onchange = async () => {
    const review = multicamReview;
    const file = multicamFile.files?.[0];
    multicamFile.value = "";
    if (!review || !file) return;
    review.uploading = true;
    multicamStatus.textContent = "Importando " + file.name + "…";
    renderDiagnostics(multicamDiagnostics, []);
    updateMulticam();
    try {
      const res = await fetch("/api/media?libraryOnly=1&name=" + encodeURIComponent(file.name), { method: "POST", body: file });
      const result = await readJson(res);
      if (multicamReview !== review || !multicamDialog.open) return;
      if (!res.ok) throw new Error(result.message || "Falha ao importar a segunda câmera.");
      if (result.src === review.clip.mediaSrc) throw new Error("Escolha um arquivo diferente da câmera principal.");
      if (![...multicamAlternate.options].some(option => option.value === result.src)) multicamAlternate.append(new Option(result.src, result.src));
      multicamAlternate.value = result.src;
      resetMulticamAlignment();
      if (!libraryPanel.hidden) void refreshLibrary();
    } catch (error) {
      if (multicamReview === review) {
        multicamStatus.textContent = "";
        renderDiagnostics(multicamDiagnostics, [{ severity: "error", message: error.message }]);
      }
    } finally {
      review.uploading = false;
      if (multicamReview === review && multicamDialog.open) updateMulticam();
    }
  };
  multicamShift.oninput = updateMulticam;
  multicamInitial.onchange = updateMulticam;
  multicamAdd.onclick = () => {
    const review = multicamReview;
    const frame = Math.round((readPlayerTime() ?? state.playhead * 1000) * state.fps / 1000);
    const time = frame / state.fps;
    if (time <= review.clip.start || time >= review.clip.end) {
      renderDiagnostics(multicamDiagnostics, [{ severity: "error", message: "Posicione o playhead dentro do vídeo principal." }]);
      return;
    }
    if (!review.frames.includes(frame)) review.frames.push(frame);
    review.frames.sort((a, b) => a - b);
    renderDiagnostics(multicamDiagnostics, []);
    updateMulticam();
  };
  multicamSync.onclick = async () => {
    const review = multicamReview;
    const scan = new AbortController();
    review.scan = scan;
    multicamStatus.textContent = "Comparando o áudio das câmeras…";
    renderDiagnostics(multicamDiagnostics, []);
    updateMulticam();
    try {
      const res = await fetch("/api/multicam/sync", { method: "POST", signal: scan.signal,
        headers: { "content-type": "application/json" }, body: JSON.stringify({
          clipId: review.clip.id, alternate: multicamAlternate.value, revision: review.revision,
        }) });
      const result = await readJson(res);
      if (multicamReview !== review || review.scan !== scan || !multicamDialog.open) return;
      if (!res.ok) throw new Error(result.message || "Falha ao sincronizar áudio.");
      review.mediaRevision = result.mediaRevision;
      if (result.alignment) {
        multicamShift.value = String(result.alignment.shift);
        multicamStatus.textContent = "Deslocamento sugerido pelo áudio. Confira o quadro da troca ao revisar a montagem.";
      } else multicamStatus.textContent = "O áudio não indicou um deslocamento confiável. Digite o deslocamento manualmente.";
    } catch (error) {
      if (multicamReview === review && !scan.signal.aborted) {
        multicamStatus.textContent = "";
        renderDiagnostics(multicamDiagnostics, [{ severity: "error", message: error.message }]);
      }
    } finally {
      if (multicamReview === review && review.scan === scan) {
        review.scan = null;
        updateMulticam();
      }
    }
  };
  multicamApply.onclick = () => {
    const review = multicamReview;
    if (!review || multicamApply.disabled) return;
    const body = { clipId: review.clip.id, alternate: multicamAlternate.value, revision: review.revision, mediaRevision: review.mediaRevision,
      shift: multicamShift.valueAsNumber, frames: review.frames, startWithAlternate: multicamInitial.value === "alt" };
    review.applying = true;
    updateMulticam();
    runTool(async () => {
      try {
        const result = await mutate("POST", "/api/multicam/apply", body);
        if (!result.ok) {
          renderDiagnostics(multicamDiagnostics, result.diagnostics);
          return;
        }
        applyHistory(result.payload.history);
        await refreshComposition();
        multicamDialog.close();
        renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Trocas de câmera aplicadas com uma única faixa de fala." }]);
      } finally {
        review.applying = false;
        if (multicamReview === review && multicamDialog.open) updateMulticam();
      }
    });
  };

  const sceneReviewDialog = document.getElementById("sceneReviewDialog");
  const sceneReviewStatus = document.getElementById("sceneReviewStatus");
  const sceneReviewDiagnostics = document.getElementById("sceneReviewDiagnostics");
  const sceneReviewList = document.getElementById("sceneReviewList");
  const sceneReviewApply = document.getElementById("sceneReviewApply");
  let sceneReview = null;
  sceneReviewDialog.addEventListener("close", () => {
    if (sceneReviewDialog.open) return;
    sceneReview?.controller.abort();
    sceneReview = null;
  });
  document.getElementById("sceneReviewClose").addEventListener("click", () => sceneReviewDialog.close());

  function sceneMarkers(suggestions) {
    const frames = new Set(state.markers.map(time => Math.round(time * state.fps)));
    const markers = [];
    for (const time of suggestions) {
      const rounded = toFrame(time);
      if (rounded < 0 || rounded >= state.total) continue;
      const frame = Math.round(rounded * state.fps);
      if (frames.has(frame)) continue;
      frames.add(frame);
      markers.push(rounded);
    }
    return markers.sort((a, b) => a - b);
  }

  document.getElementById("detectScenes").addEventListener("click", () => {
    const clip = findClip(state.selectedId);
    if (!clip) return;
    sceneReview?.controller.abort();
    const review = { revision: null, rows: [], applying: false, controller: new AbortController() };
    sceneReview = review;
    sceneReviewStatus.textContent = "Analisando cenas…";
    sceneReviewList.replaceChildren();
    sceneReviewApply.disabled = true;
    renderDiagnostics(sceneReviewDiagnostics, []);
    if (!sceneReviewDialog.open) sceneReviewDialog.show();
    runTool(async () => {
      try {
        const response = await fetch("/api/scenes/" + encodeURIComponent(clip.id), { cache: "no-store", signal: review.controller.signal });
        const payload = await readJson(response);
        if (review !== sceneReview || !sceneReviewDialog.open) return;
        if (!response.ok) throw new Error(payload.message || "Falha na detecção.");
        if (state.markerRevision !== payload.revision) throw new Error("A composição mudou durante a análise. Analise novamente.");
        review.revision = payload.revision;
        const recommended = new Set(sceneMarkers(payload.times));
        const suggestions = sceneMarkers([...payload.times, ...payload.flashTimes]);
        for (const time of suggestions) {
          const isCut = recommended.has(time);
          const choice = document.createElement("input");
          choice.type = "checkbox";
          choice.checked = isCut;
          const label = document.createElement("label");
          label.append(choice, " " + formatTimecode(Math.round(time * state.fps)) + (isCut ? "" : " · Provável flash"));
          const preview = document.createElement("button");
          preview.type = "button";
          preview.className = "tool-button";
          preview.textContent = "Ver na prévia";
          preview.setAttribute("aria-label", "Ver na prévia em " + formatTimecode(Math.round(time * state.fps)));
          preview.addEventListener("click", () => {
            if (state.markerRevision !== review.revision) {
              renderDiagnostics(sceneReviewDiagnostics, [{ severity: "error", message: "A composição mudou. Analise novamente." }]);
              return;
            }
            seekPreview(time, true);
          });
          const item = document.createElement("li");
          item.append(label, preview);
          sceneReviewList.append(item);
          review.rows.push({ choice, time });
          choice.addEventListener("change", () => { sceneReviewApply.disabled = review.applying || !review.rows.some(row => row.choice.checked); });
        }
        sceneReviewStatus.textContent = (suggestions.length ? suggestions.length + " sugestão(ões)" : "Nenhuma nova cena detectada") + " · " + payload.route;
        sceneReviewApply.disabled = recommended.size === 0;
      } catch (error) {
        if (review === sceneReview && !review.controller.signal.aborted) {
          sceneReviewStatus.textContent = "Análise indisponível";
          renderDiagnostics(sceneReviewDiagnostics, [{ severity: "error", message: error.message }]);
        }
      }
    });
  });
  sceneReviewApply.addEventListener("click", () => {
    const review = sceneReview;
    if (!review?.revision || review.applying || sceneReviewApply.disabled) return;
    review.applying = true;
    sceneReviewApply.disabled = true;
    const selected = review.rows.filter(row => row.choice.checked).map(row => row.time);
    runTool(async () => {
      if (review !== sceneReview || !sceneReviewDialog.open) return;
      if (state.markerRevision !== review.revision) {
        renderDiagnostics(sceneReviewDiagnostics, [{ severity: "error", message: "A composição mudou. Analise novamente." }]);
        return;
      }
      const newMarkers = sceneMarkers(selected);
      if (!newMarkers.length) return;
      const markers = [...state.markers, ...newMarkers].sort((a, b) => a - b);
      const result = await mutate("POST", "/api/composition", { markers, revision: review.revision });
      if (!result.ok) {
        review.applying = false;
        if (review === sceneReview && sceneReviewDialog.open) {
          sceneReviewApply.disabled = !review.rows.some(row => row.choice.checked);
          renderDiagnostics(sceneReviewDiagnostics, result.diagnostics);
        }
        return;
      }
      applyHistory(result.payload.history);
      await refreshComposition();
      if (review === sceneReview && sceneReviewDialog.open) sceneReviewDialog.close();
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: newMarkers.length + " marcador(es) de cena adicionado(s)." }]);
    });
  });
  async function changeLinks(mode) {
    const ids = [...state.selectedIds];
    const groups = [...new Set(ids.map((id) => findClip(id)?.linkGroup).filter(Boolean))];
    if (mode === "link" && groups.length > 1) {
      renderDiagnostics(toolDiagnostics, [{ severity: "error", message: "A seleção contém grupos diferentes; desvincule antes de reuni-los." }]);
      return;
    }
    return runTool(async () => {
      const groupId = groups[0] || "grupo-" + crypto.randomUUID();
      const result = await mutate("POST", "/api/clips/" + mode, { ids, groupId, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message: mode === "link" ? "Clips vinculados." : "Clips desvinculados." }]);
    });
  }
  linkButton.addEventListener("click", () => changeLinks("link"));
  unlinkButton.addEventListener("click", () => changeLinks("unlink"));
  duplicateButton.addEventListener("click", duplicateSelected);
  function moveSelection(delta, message) {
    return runTool(async () => {
      const selected = [...state.selectedIds].map(findClip);
      const groups = new Set(selected.map(clip => clip?.linkGroup).filter(Boolean));
      const ids = state.clips.filter(clip => state.selectedIds.has(clip.id) || (clip.linkGroup && groups.has(clip.linkGroup))).map(clip => clip.id);
      const result = await mutate("POST", "/api/clips/move-batch", { ids, delta, revision: state.markerRevision });
      if (result.payload?.history) applyHistory(result.payload.history);
      if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
      await refreshComposition();
      renderDiagnostics(toolDiagnostics, [{ severity: "info", message }]);
    });
  }
  document.getElementById("moveFrameLeft").addEventListener("click", () => moveSelection(-1 / state.fps, "Deslocamento concluído: um quadro."));
  document.getElementById("moveFrameRight").addEventListener("click", () => moveSelection(1 / state.fps, "Deslocamento concluído: um quadro."));
  document.getElementById("moveToPlayhead").addEventListener("click", () => {
    const clip = findClip([...state.selectedIds][0]);
    if (clip && clip.start !== null) moveSelection(roundToFrame(state.playhead, state.fps) - clip.start, "Clip alinhado ao playhead.");
  });
  closeGapButton.addEventListener("click", () => runTool(async () => {
    const id = [...state.selectedIds][0];
    const result = await mutate("POST", "/api/clips/close-gap", { clipId: id, revision: state.markerRevision });
    if (result.payload && result.payload.history) applyHistory(result.payload.history);
    if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
    await refreshComposition();
    renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Lacuna fechada antes de " + id + "." }]);
  }));
  splitButton.addEventListener("click", () => splitSelected());
  deleteButton.addEventListener("click", () => deleteSelected());
  deleteRippleButton.addEventListener("click", () => deleteSelected(true));
  const adjustDialog = document.getElementById("timelineAdjustDialog");
  const adjustMode = document.getElementById("timelineAdjustMode");
  const adjustFrames = document.getElementById("timelineAdjustFrames");
  const adjustErrors = document.getElementById("timelineAdjustErrors");
  const adjustApply = document.getElementById("timelineAdjustApply");
  let adjustSelection = null;
  const adjustHelp = {
    roll: "Move o corte anterior ao clipe selecionado. As bordas externas ficam no mesmo lugar.",
    slip: "Muda o trecho da fonte que passa dentro do clipe. A posição e a duração na timeline ficam iguais.",
    slide: "Desloca o clipe e apara os dois vizinhos. O trecho da fonte do clipe selecionado fica igual.",
  };
  function updateAdjustHelp() {
    document.getElementById("timelineAdjustHelp").textContent = adjustHelp[adjustMode.value];
  }
  timelineAdjustButton.addEventListener("click", () => {
    const clip = deletable();
    if (!clip || timelineAdjustButton.disabled) return;
    adjustSelection = { clipId: clip.id, revision: state.markerRevision };
    adjustMode.querySelector('option[value="slip"]').disabled = !["video", "audio"].includes(clip.tag);
    if (adjustMode.selectedOptions[0]?.disabled) adjustMode.value = "roll";
    adjustFrames.value = "1";
    updateAdjustHelp();
    renderDiagnostics(adjustErrors, []);
    adjustDialog.showModal();
  });
  adjustMode.addEventListener("change", updateAdjustHelp);
  adjustDialog.addEventListener("keydown", event => event.stopPropagation());
  document.getElementById("timelineAdjustCancel").addEventListener("click", () => adjustDialog.close());
  document.getElementById("timelineAdjustForm").addEventListener("submit", event => {
    event.preventDefault();
    if (!adjustSelection || adjustApply.disabled) return;
    const body = { ...adjustSelection, mode: adjustMode.value, frames: adjustFrames.valueAsNumber };
    adjustApply.disabled = true;
    runTool(async () => {
      try {
        const result = await mutate("POST", "/api/clips/adjust-timeline", body);
        if (result.payload?.history) applyHistory(result.payload.history);
        if (!result.ok) { renderDiagnostics(adjustErrors, result.diagnostics); return; }
        adjustDialog.close();
        state.inspectorDirty = false;
        await refreshComposition();
        reloadPreview();
      } finally { adjustApply.disabled = false; }
    });
  });
  function reframeSelection() {
    const clip = state.selectedId === null ? null : findClip(state.selectedId);
    return state.markerRevision && state.clips.length === 1 && clip?.tag.toLowerCase() === "video" &&
      clip.start !== null && clip.end !== null && clip.end > clip.start && !clip.reversePlayback && !clip.freezeFrame && !clip.speedCurve && (clip.playbackRate ?? 1) === 1 ? clip : null;
  }

  const reframeDialog = document.getElementById("reframeDialog");
  const reframeStart = document.getElementById("reframeStart");
  const reframeEnd = document.getElementById("reframeEnd");
  const reframeAnalyze = document.getElementById("reframeAnalyze");
  const reframeApply = document.getElementById("reframeApply");
  const reframeStatus = document.getElementById("reframeStatus");
  const reframeGaps = document.getElementById("reframeGaps");
  const reframeClose = document.getElementById("reframeClose");
  const reframeSwap = document.getElementById("reframeSwap");
  let reframeInput = null;
  let reframeClipStart = 0;
  let reframeController = null;
  let reframeToken = null;
  let reframeApplying = false;

  document.getElementById("reframeButton").addEventListener("click", () => {
    const clip = reframeSelection();
    if (!clip) return;
    const length = clip.end - clip.start;
    reframeInput = { clipId: clip.id, revision: state.markerRevision };
    reframeClipStart = clip.start;
    const hasRange = state.rangeIn !== null && state.rangeOut !== null;
    const markedStart = hasRange ? Math.max(0, state.rangeIn / state.fps - clip.start) : 0;
    const markedEnd = hasRange ? Math.min(length, (state.rangeOut + 1) / state.fps - clip.start) : length;
    const start = markedEnd > markedStart ? markedStart : 0;
    const end = markedEnd > markedStart ? markedEnd : length;
    reframeStart.max = reframeEnd.max = String(length);
    reframeStart.value = String(start);
    reframeEnd.value = String(end);
    reframeSwap.checked = false;
    reframeStatus.textContent = "";
    reframeGaps.replaceChildren(); reframeGaps.hidden = true;
    reframeToken = null;
    reframeApply.disabled = true;
    reframeDialog.showModal();
  });

  for (const field of [reframeStart, reframeEnd]) field.addEventListener("input", () => {
    reframeToken = null;
    reframeApply.disabled = true;
    reframeStatus.textContent = "";
    reframeGaps.replaceChildren(); reframeGaps.hidden = true;
    reframeEnd.setCustomValidity("");
  });

  document.getElementById("reframeForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (reframeController || reframeApplying || !reframeInput) return;
    const start = reframeStart.valueAsNumber;
    const end = reframeEnd.valueAsNumber;
    if (!(end > start)) {
      reframeEnd.setCustomValidity("Escolha um fim posterior ao início.");
      reframeEnd.reportValidity();
      return;
    }
    reframeToken = null;
    reframeApply.disabled = true;
    reframeGaps.replaceChildren(); reframeGaps.hidden = true;
    reframeAnalyze.disabled = reframeStart.disabled = reframeEnd.disabled = true;
    reframeClose.textContent = "Cancelar análise";
    reframeStatus.textContent = "Analisando rostos na GPU…";
    const controller = new AbortController();
    reframeController = controller;
    try {
      const response = await fetch("/api/reframe/analyze", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...reframeInput, start, end }), signal: controller.signal,
      });
      const result = await response.json();
      if (reframeController !== controller) return;
      if (!response.ok) {
        reframeStatus.textContent = result.message || "A análise falhou.";
        return;
      }
      reframeToken = result.token;
      reframeApply.disabled = false;
      const gaps = [
        ...((result.missedRanges?.left ?? []).map(range => ({ ...range, side: "esquerda" }))),
        ...((result.missedRanges?.right ?? []).map(range => ({ ...range, side: "direita" }))),
      ];
      const detail = gaps.slice(0, 4).map(range => {
        const first = formatNumber(start + range.start), last = formatNumber(start + range.end);
        return `${range.side} ${first}${first === last ? "" : "–" + last} s`;
      }).join("; ");
      const more = gaps.length > 4 ? `; mais ${gaps.length - 4} trecho(s)` : "";
      reframeStatus.textContent = `Rostos encontrados em ${result.left} amostras à esquerda e ${result.right} à direita, de ${result.samples}. ${result.review ? "Houve perda ou retomada de detecção. " : ""}${detail ? `Amostras sem foco (tempo no clipe): ${detail}${more}. ` : ""}Revise o foco após aplicar.`;
      let shown = 0;
      const showMore = () => {
        reframeGaps.querySelector("[data-reframe-more]")?.parentElement?.remove();
        for (const range of gaps.slice(shown, shown + 4)) {
          const item = document.createElement("li"), button = document.createElement("button");
          const time = start + range.start;
          button.type = "button"; button.className = "tool-button"; button.dataset.reframeGap = "";
          button.textContent = `Revisar ${range.side} em ${formatNumber(time)} s`;
          button.addEventListener("click", () => {
            if (!reframeInput || reframeInput.revision !== state.markerRevision) {
              reframeStatus.textContent = "O projeto mudou; analise o trecho novamente.";
              reframeToken = null; reframeApply.disabled = true; reframeGaps.replaceChildren(); reframeGaps.hidden = true;
              return;
            }
            seekPreview(reframeClipStart + time, true);
          });
          item.append(button); reframeGaps.append(item);
        }
        shown = Math.min(shown + 4, gaps.length);
        if (shown < gaps.length) {
          const item = document.createElement("li"), button = document.createElement("button");
          button.type = "button"; button.className = "tool-button"; button.dataset.reframeMore = "";
          button.textContent = `Mostrar próximos (${gaps.length - shown})`;
          button.addEventListener("click", showMore); item.append(button); reframeGaps.append(item);
        }
      };
      showMore();
      reframeGaps.hidden = gaps.length === 0;
    } catch (error) {
      if (!controller.signal.aborted) reframeStatus.textContent = "Não foi possível concluir a análise.";
    } finally {
      if (reframeController === controller) {
        reframeController = null;
        reframeAnalyze.disabled = reframeStart.disabled = reframeEnd.disabled = false;
        reframeClose.textContent = "Fechar";
      }
    }
  });

  reframeApply.addEventListener("click", () => {
    if (!reframeToken || reframeApplying) return;
    const request = { token: reframeToken, swap: reframeSwap.checked };
    reframeApplying = true;
    reframeApply.disabled = reframeAnalyze.disabled = reframeClose.disabled = reframeStart.disabled = reframeEnd.disabled = true;
    reframeStatus.textContent = "Aplicando painéis…";
    runTool(async () => {
      try {
        const result = await mutate("POST", "/api/reframe/apply", request);
        if (!result.ok) {
          reframeStatus.textContent = result.diagnostics.map(item => item.message).join(" ");
          return;
        }
        applyHistory(result.payload.history);
        await refreshComposition();
        reloadPreview();
        reframeDialog.close();
      } finally {
        reframeApplying = false;
        reframeToken = null;
        reframeAnalyze.disabled = reframeClose.disabled = reframeStart.disabled = reframeEnd.disabled = false;
      }
    });
  });
  reframeClose.addEventListener("click", () => reframeDialog.close());
  reframeDialog.addEventListener("cancel", event => { if (reframeApplying) event.preventDefault(); });
  reframeDialog.addEventListener("close", () => {
    if (!reframeController) return;
    reframeController.abort();
    reframeController = null;
    reframeAnalyze.disabled = reframeStart.disabled = reframeEnd.disabled = false;
    reframeClose.textContent = "Fechar";
  });

  document.getElementById("swapFaces").addEventListener("click", () => runTool(async () => {
    const result = await mutate("POST", "/api/reframe/swap", { revision: state.markerRevision });
    if (!result.ok) { renderDiagnostics(toolDiagnostics, result.diagnostics); return; }
    applyHistory(result.payload.history);
    await refreshComposition();
    renderDiagnostics(toolDiagnostics, [{ severity: "info", message: "Painéis invertidos." }]);
  }));
  let instanceSaving = false;
  function setInstanceProperties(id) {
    const values = state.instanceProperties || {};
    document.getElementById("instanceColorState").textContent = state.instanceColors[id] ? "Cor definida nesta instância." : "Sem cor definida nesta instância; vale a cascata.";
    document.getElementById("instanceFontSize").value = (values[id + ":font-size"] || "").replace(/px$/, "");
    document.getElementById("instanceBackground").value = values[id + ":background-color"] || "#000000";
    document.getElementById("instanceBackgroundState").textContent = values[id + ":background-color"] ? "Fundo definido nesta instância." : "Sem fundo definido nesta instância; vale a cascata.";
    document.getElementById("instanceOpacity").value = values[id + ":opacity"] ?? "";
  }
  document.querySelectorAll("[data-instance-property], [data-instance-reset], #instanceBackgroundReset").forEach(button => button.addEventListener("click", async () => {
    if (instanceSaving) return;
    const property = button.id === "instanceBackgroundReset" ? "background-color" : button.dataset.instanceReset || button.dataset.instanceProperty;
    const input = document.getElementById(({ "font-size": "instanceFontSize", "background-color": "instanceBackground", opacity: "instanceOpacity" })[property]);
    const value = button.id === "instanceBackgroundReset" || button.dataset.instanceReset ? null : input.value + (property === "font-size" ? "px" : "");
    const selected = state.selectedInstance;
    const status = document.getElementById("instanceColorStatus");
    button.disabled = true;
    instanceSaving = true;
    status.textContent = "Salvando; aguarde antes de trocar de instância.";
    try {
      const result = await mutate("POST", "/api/instances/property", { instanceId: selected, property, value, revision: state.selectedInstanceCompositionRevision, instanceRevision: state.selectedInstanceRevision });
      if (!result.ok) { if (state.selectedInstance === selected) status.textContent = result.diagnostics.map(item => item.message).join(" "); return; }
      if (result.payload?.history) applyHistory(result.payload.history);
      await refreshComposition(); reloadPreview();
      if (state.selectedInstance === selected && state.markerRevision === result.payload.revision && state.instanceRevision === result.payload.instanceRevision) {
        state.selectedInstanceRevision = state.instanceRevision;
        state.selectedInstanceCompositionRevision = state.markerRevision;
        if (property === "color") document.getElementById("instanceColor").value = state.instanceColors[selected] || "#000000";
        setInstanceProperties(selected);
        status.textContent = "Propriedade salva. Confira o preview: estilos mais específicos ou animações podem prevalecer.";
      }
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; instanceSaving = false; }
  }));
  document.getElementById("instanceColorForm").addEventListener("submit", async event => {
    event.preventDefault();
    const status = document.getElementById("instanceColorStatus");
    const button = event.currentTarget.querySelector('button[type="submit"]');
    if (button.disabled || instanceSaving) return;
    instanceSaving = true;
    status.textContent = "Salvando; aguarde antes de trocar de instância.";
    button.disabled = true;
    const colorInput = document.getElementById("instanceColor");
    colorInput.disabled = true;
    const selected = state.selectedInstance;
    try {
      const result = await mutate("POST", "/api/instances/color", { instanceId: selected, color: document.getElementById("instanceColor").value, revision: state.selectedInstanceCompositionRevision, instanceRevision: state.selectedInstanceRevision });
      if (!result.ok) { if (state.selectedInstance === selected) status.textContent = result.diagnostics.map(item => item.message).join(" "); return; }
      if (result.payload?.history) applyHistory(result.payload.history);
      await refreshComposition(); reloadPreview();
      if (state.selectedInstance === selected && state.markerRevision === result.payload.revision && state.instanceRevision === result.payload.instanceRevision) {
        state.selectedInstanceRevision = state.instanceRevision;
        state.selectedInstanceCompositionRevision = state.markerRevision;
        document.getElementById("instanceColorState").textContent = "Cor definida nesta instância.";
        status.textContent = "Cor salva.";
      }
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; colorInput.disabled = false; instanceSaving = false; }
  });
  undoButton.addEventListener("click", () => travel("undo"));
  redoButton.addEventListener("click", () => travel("redo"));
  exportKind.addEventListener("change", (event) => {
    const review = event.target.value === "review";
    document.getElementById("reviewFields").hidden = !review;
    document.getElementById("renderFields").hidden = review;
    const job = state.exportJob;
    const source = document.getElementById("reviewInput");
    if (review && !source.value.trim() && job?.status === "done" && job.kind !== "review" && job.codec === "av1" && typeof job.output === "string" && /\.mp4$/i.test(job.output)) {
      source.value = job.output;
      const name = job.output.split(/[\\/]/).pop();
      if (!exportOutput.value.trim() || exportOutput.value === job.output || exportOutput.value === name) exportOutput.value = job.output.replace(/\.mp4$/i, "-iphone.mp4");
    }
    if (event.target.value === "cover") coverFromPlayhead();
    if (event.target.value === "batch") void loadExportSequences();
    else {
      exportBatchRead++;
      exportBatchLoading = false;
      if (exportBatchCoverageRequest) exportBatchCoverageRequest.abort();
      exportBatchCoverageRequest = null;
      exportBatchCoveragePending = false;
      renderDiagnostics(exportBatchReport, []);
    }
    syncExportExtension();
    updateExportCapability();
    void updateExportCoverage();
  });
  exportButton.addEventListener("click", () => openExportDialog());
  exportCodec.addEventListener("change", () => { syncExportExtension(); updateExportCapability(); });
  exportPreset.addEventListener("change", updateExportCapability);
  exportAcceleration.addEventListener("change", updateExportCapability);
  exportBurnCaptions.addEventListener("change", updateExportCapability);
  exportFps.addEventListener("change", updateExportCapability);
  exportColorProfile.addEventListener("change", updateExportCapability);
  exportResize.addEventListener("change", () => {
    if (exportResize.checked) {
      if (exportWidth.value === "" && Number.isSafeInteger(state.composition?.width)) exportWidth.value = String(state.composition.width);
      if (exportHeight.value === "" && Number.isSafeInteger(state.composition?.height)) exportHeight.value = String(state.composition.height);
    }
    renderExport();
  });
  exportBitrate.addEventListener("input", () => renderExportBitrate(false));
  document.getElementById("exportRange").addEventListener("change", () => { updateExportCapability(); void updateExportCoverage(); });
  exportCoverFrame.addEventListener("input", () => { updateExportCapability(); void updateExportCoverage(); });
  exportDialog.addEventListener("close", () => { if (exportProbe) exportProbe.abort(); if (exportCoverageRequest) exportCoverageRequest.abort(); if (exportBatchCoverageRequest) exportBatchCoverageRequest.abort(); exportBatchCoverageRequest = null; exportBatchCoveragePending = false; exportCoverageRequest = null; exportCoveragePending = false; });
  exportForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitExport(false);
  });
  exportCloseButton.addEventListener("click", () => exportDialog.close());
  exportCaptionDownload.addEventListener("click", () => exportCaptionFile());
  exportBatchRefresh.addEventListener("click", () => loadExportSequences());
  exportQueue.addEventListener("change", () => {
    state.exportShownId = exportQueue.value || null;
    state.exportView = state.exportShownId === null ? "setup" : "job";
    exportCopyStatus.textContent = "";
    renderDiagnostics(exportDiagnostics, []);
    if (state.exportView === "setup") updateExportCapability();
    else renderExport();
  });
  exportLastButton.addEventListener("click", () => {
    if (!state.exportJob || state.exportJob.status === "running") return;
    state.exportShownId = state.exportJob.id;
    state.exportView = "job";
    renderExport();
  });
  exportCancelButton.addEventListener("click", () => cancelExport());
  exportOpenButton.addEventListener("click", () => openExport());
  exportRevealButton.addEventListener("click", () => revealExport());
  exportCopyButton.addEventListener("click", () => copyExportPath());
  exportAgainButton.addEventListener("click", () => {
    state.exportView = "setup";
    state.exportShownId = null;
    renderDiagnostics(exportDiagnostics, []);
    updateExportCapability();
  });

  /* Arrastar arquivo para qualquer ponto da janela importa no playhead. */
  window.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    setDropOverlay(true);
  });
  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDropOverlay(false);
  });
  /* O iframe do preview engole eventos de arraste; o overlay cobre a janela assim que ele percebe um arquivo. */
  function highlightInstance() {
    const doc = player.contentDocument;
    if (!doc) return;
    doc.querySelectorAll("[data-ff-studio-selected]").forEach(el => el.removeAttribute("data-ff-studio-selected"));
    if (!doc.getElementById("ff-studio-instance-style")) {
      const style = doc.createElement("style"); style.id = "ff-studio-instance-style";
      style.textContent = "[data-ff-studio-selected] { outline: 3px solid #ffcf40 !important; outline-offset: -3px !important; }";
      doc.head.append(style);
    }
    if (!state.selectedInstance) return;
    const matches = [...doc.querySelectorAll("[data-ff-public-instance-id]")]
      .filter(el => el.getAttribute("data-ff-public-instance-id") === state.selectedInstance);
    if (matches.length === 1) {
      const target = matches[0];
      const mediaId = target.getAttribute("data-ff-instance-id") ?? target.getAttribute("data-clip-id");
      const substitute = target.tagName === "VIDEO" && mediaId !== null
        ? [...doc.querySelectorAll("[data-ff-media]")].find(el => el.getAttribute("data-ff-media") === mediaId)
        : null;
      (substitute || target).setAttribute("data-ff-studio-selected", "");
    }
  }
  player.addEventListener("load", highlightInstance);
  /* Camada sem efeito (EDT-44): clip visual com data-track cujo elemento é estático no preview — o z-index não vale. */
  function checkLayerEffect() {
    const doc = player.contentDocument;
    const view = doc ? doc.defaultView : null;
    if (!doc || !view) return;
    const warned = new Set();
    for (const clip of state.clips) {
      if (clip.kind === "audio") continue;
      const el = doc.querySelector('[data-clip-id="' + CSS.escape(clip.id) + '"]');
      if (el === null || !el.hasAttribute("data-track")) continue;
      if (view.getComputedStyle(el).position === "static") warned.add(clip.id);
    }
    const same = warned.size === state.layerWarnings.size && [...warned].every((id) => state.layerWarnings.has(id));
    if (same) return;
    state.layerWarnings = warned;
    if (drag === null) renderTimeline();
  }
  player.addEventListener("load", checkLayerEffect);
  function bindPreviewShortcuts() {
    const doc = player.contentDocument;
    if (!doc) return;
    doc.addEventListener("keydown", historyShortcut);
    doc.addEventListener("keydown", previewNavigationShortcut);
    doc.addEventListener("keydown", mixerShortcut);
    doc.addEventListener("keydown", trackLockShortcut);
  }
  bindPreviewShortcuts();
  player.addEventListener("ff-preview-dom-ready", bindPreviewShortcuts);
  player.addEventListener("load", () => {
    const doc = player.contentDocument;
    if (!doc) return;
    bindPreviewShortcuts();
    doc.addEventListener("dragenter", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 1;
      setDropOverlay(true);
    });
    doc.addEventListener("dragover", (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
  });
  window.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    setDropOverlay(false);
    importFiles(event.dataTransfer.files);
  });

  inspector.addEventListener("submit", (event) => {
    event.preventDefault();
    applyChanges();
  });

  compositionForm.addEventListener("submit", (event) => {
    event.preventDefault();
    submitComposition();
  });
  compSizePreset.addEventListener("change", () => {
    const size = sizePresets[compSizePreset.value];
    if (size) { compWidth.value = size[0]; compHeight.value = size[1]; }
    state.inspectorDirty = true;
  });
  compWidth.addEventListener("input", syncSizePreset);
  compHeight.addEventListener("input", syncSizePreset);
  compositionForm.addEventListener("input", () => {
    state.inspectorDirty = true;
  });
  /* "Derivada" tira data-duration; ao desmarcar, a caixa já vem com o fim dos clips para não ficar vazia. */
  compDerived.addEventListener("change", () => {
    compDuration.disabled = compDerived.checked;
    if (!compDerived.checked && compDuration.value === "" && state.composition !== null && state.composition.contentEnd !== null) {
      compDuration.value = formatNumber(state.composition.contentEnd);
    }
    state.inspectorDirty = true;
  });
  compositionButton.addEventListener("click", openComposition);
  endNoticeButton.addEventListener("click", openComposition);

  function updateFadeWarning() {
    const duration = fieldDuration.value === "" ? NaN : Number(fieldDuration.value);
    const exceeds = [fieldFadeIn, fieldFadeOut].some((field) => field.value !== "" && Number(field.value) > duration);
    document.getElementById("fadeWarning").hidden = !Number.isFinite(duration) || !exceeds;
  }

  document.getElementById("silenceClip").addEventListener("click", () => {
    fieldVolume.value = "0";
    fieldGainDb.value = fieldGainDb.dataset.shown ?? "";
    fieldVolume.dispatchEvent(new Event("input", { bubbles: true }));
  });

  document.getElementById("quickAudioFades").addEventListener("click", () => {
    const duration = fieldDuration.value === "" ? NaN : Number(fieldDuration.value);
    const fade = quickAudioFades(duration);
    if (fade === null) {
      renderDiagnostics(inspectorDiagnostics, [{ severity: "error", message: "Informe uma duração positiva para criar os fades." }]);
      return;
    }
    fieldFadeIn.value = String(fade);
    fieldFadeOut.value = String(fade);
    fieldFadeIn.dispatchEvent(new Event("input", { bubbles: true }));
  });

  inspector.addEventListener("input", (event) => {
    if (event.target === freezeDuration || event.target.closest?.(".text-format-controls")) return;
    updateFadeWarning();
    state.inspectorDirty = true;
  });

  inspector.addEventListener("change", (event) => {
    if (event.target === freezeDuration || event.target.closest?.(".text-format-controls")) return;
    state.inspectorDirty = true;
  });

  window.addEventListener("resize", () => {
    fitPlayer();
  });

  timelineCanvas.addEventListener("click", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (!event.target.closest(".ruler, .lane") || event.target.closest("button")) return;
    seekTimeline(event.clientX);
  });

  /* Zoom da timeline (EDT-45): Ctrl+roda ancorada no ponteiro, botões e teclas. */
  timelineScroll.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      /* 100 px de roda de mouse = 1 passo de x1,15; gestos de pinça (deltas pequenos) dão passos menores. */
      const steps = clamp(-event.deltaY / (event.deltaMode === 1 ? 3 : 100), -3, 3);
      if (steps === 0) return;
      const rect = timelineScroll.getBoundingClientRect();
      zoomBy(Math.pow(ZOOM_STEP, steps), event.clientX - rect.left - gutterWidth());
    },
    { passive: false },
  );
  timelineScroll.addEventListener(
    "scroll",
    () => {
      scheduleRuler();
      scheduleWaveforms();
    },
    { passive: true },
  );
  zoomInButton.addEventListener("click", () => zoomBy(ZOOM_STEP));
  zoomOutButton.addEventListener("click", () => zoomBy(1 / ZOOM_STEP));
  zoomFitButton.addEventListener("click", () => zoomFitAll());
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      applyScale();
      redrawTimeline();
    }).observe(timelineScroll);
  }

  setInterval(() => {
    const timeMs = readPlayerTime();
    if (timeMs === null) return;
    const previous = state.playhead;
    state.playhead = state.total > 0 ? clamp(timeMs / 1000, 0, maxPlayhead()) : Math.max(0, timeMs / 1000);
    paintPlayhead();
    if (document.activeElement !== timecode) restoreTimecode();
    layerEditor.paint();
    if (state.playhead !== previous) followPlayhead();
    updateToolbar();
  }, FRAME_POLL_MS);

  renderTop();
  renderTimeline();
  fitPlayer();
  observePlayerSize();
  refreshComposition();
  refreshHistory();
  loadMotionPresets();
  loadBlocks();
  loadSounds();
  loadExport();
  connectEvents();
})();
