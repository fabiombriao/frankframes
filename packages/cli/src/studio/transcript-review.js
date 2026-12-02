// FrankFrames — proprietário. Ver LICENSE na raiz.
const PAGE_SIZE = 60;

export function setupTranscriptReview(player, applyCuts) {
  const get = id => document.getElementById(id);
  const trigger = get("transcriptReviewButton");
  const panel = get("transcriptReview");
  const list = get("transcriptWords");
  const status = get("transcriptReviewStatus");
  const filter = get("transcriptFilter");
  const original = get("transcriptPlayOriginal");
  const edited = get("transcriptPlayCuts");
  const previous = get("transcriptPrevPage");
  const next = get("transcriptNextPage");
  const mark = get("transcriptMarkSuggested");
  const clear = get("transcriptClear");
  const apply = get("transcriptApplyCuts");
  const confirmation = get("transcriptConfirmCuts");
  const confirm = get("transcriptConfirmApply");
  let transcription = null;
  let selected = new Set();
  let words = [];
  let request;
  let preview;
  let page = 0;
  let applying = false;

  async function review(body) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch("/api/transcribe/review", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal,
      });
      const payload = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok) throw new Error(payload.message || "Falha ao revisar a transcrição.");
      return payload;
    } finally {
      if (request === controller) request = undefined;
    }
  }

  function showWords() {
    const query = filter.value.trim().toLocaleLowerCase("pt-BR");
    const matches = words.filter(word => word.word.toLocaleLowerCase("pt-BR").includes(query));
    list.replaceChildren();
    for (const word of matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const item = document.createElement("li");
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.wordIndex = String(word.index);
      checkbox.disabled = word.uncertain === true;
      checkbox.checked = selected.has(word.index);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(word.index); else selected.delete(word.index);
        resetPlayback();
        updateButtons();
      };
      label.append(checkbox, document.createTextNode(word.word.trim()));
      const detail = document.createElement("small");
      detail.textContent = word.start.toFixed(2) + "s" + (word.uncertain ? " · Fim incerto; amplie o trecho" : word.suggested ? " · Sugestão" : "");
      item.append(label, detail);
      list.append(item);
    }
    previous.disabled = page === 0;
    next.disabled = (page + 1) * PAGE_SIZE >= matches.length;
    updateButtons();
  }

  function updateButtons() {
    original.disabled = edited.disabled = apply.disabled = applying || selected.size === 0;
    clear.disabled = selected.size === 0;
    mark.disabled = !words.some(word => word.suggested);
    if (!preview && !applying) status.textContent = selected.size ? selected.size + " palavra(s) selecionada(s)." : "Marque as palavras que deseja revisar.";
  }

  function stopPreview() {
    if (!preview) return;
    const { clock, originalTime, wasPlaying, raf } = preview;
    preview = undefined;
    cancelAnimationFrame(raf);
    if (clock !== player.contentWindow?.__ff) return;
    clock.stopLive();
    if (wasPlaying) clock.startLive(originalTime);
    else clock.seek(originalTime);
  }

  function resetPlayback() {
    request?.abort();
    stopPreview();
    confirmation.hidden = true;
  }

  function cancel() {
    resetPlayback();
    panel.hidden = true;
    status.textContent = "";
    words = [];
    selected = new Set();
    page = 0;
    filter.value = "";
    list.replaceChildren();
  }

  function setTranscription(value) {
    cancel();
    transcription = value;
    trigger.hidden = !value;
  }

  function runPreview(plan, cut) {
    stopPreview();
    const clock = player.contentWindow?.__ff;
    if (!clock || !plan.cuts.length) throw new Error("O player ainda não está pronto para a revisão.");
    const toMs = frame => frame * 1000 * plan.fps.den / plan.fps.num;
    const omissions = plan.cuts.map(range => ({ start: toMs(range.startFrame), end: toMs(range.endFrame) }));
    const from = Math.max(plan.start * 1000, omissions[0].start - 1000);
    const to = Math.min(plan.end * 1000, omissions.at(-1).end + 1000);
    const state = { clock, originalTime: clock.now(), wasPlaying: clock.playing(), raf: 0 };
    preview = state;
    clock.stopLive();
    clock.startLive(from);
    let index = 0;
    status.textContent = cut ? "Tocando a prévia com os cortes." : "Tocando a fala original.";
    const tick = () => {
      if (preview !== state) return;
      if (clock !== player.contentWindow?.__ff || !clock.playing() || clock.now() >= to - 0.001) {
        stopPreview();
        updateButtons();
        return;
      }
      const now = clock.now();
      while (omissions[index]?.end <= now) index++;
      if (cut && omissions[index] && now >= omissions[index].start) {
        const resume = omissions[index++].end;
        clock.stopLive();
        clock.startLive(resume);
      }
      state.raf = requestAnimationFrame(tick);
    };
    state.raf = requestAnimationFrame(tick);
  }

  const play = async (cut) => {
    if (!transcription || selected.size === 0) return;
    stopPreview();
    try {
      const plan = await review({ ...transcription, selected: [...selected] });
      if (!panel.hidden) runPreview(plan, cut);
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = error.message;
    }
  };
  trigger.onclick = async () => {
    if (!panel.hidden) { cancel(); return; }
    if (!transcription) return;
    panel.hidden = false;
    updateButtons();
    status.textContent = "Carregando tempos por palavra…";
    try {
      words = (await review(transcription)).words;
      showWords();
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = error.message;
    }
  };
  filter.oninput = () => { page = 0; showWords(); };
  previous.onclick = () => { page--; showWords(); };
  next.onclick = () => { page++; showWords(); };
  mark.onclick = () => {
    resetPlayback();
    for (const word of words) if (word.suggested) selected.add(word.index);
    showWords();
  };
  clear.onclick = () => { resetPlayback(); selected.clear(); showWords(); };
  original.onclick = () => { void play(false); };
  edited.onclick = () => { void play(true); };
  apply.onclick = () => {
    resetPlayback();
    confirmation.hidden = false;
    confirm.focus();
  };
  confirm.onclick = async () => {
    if (!transcription || applying || !selected.size) return;
    const session = transcription;
    applying = true;
    confirm.disabled = true;
    updateButtons();
    status.textContent = "Aplicando os cortes…";
    try {
      await applyCuts({ ...session, selected: [...selected] });
    } catch (error) {
      if (transcription === session) status.textContent = error.message;
    } finally {
      applying = false;
      confirm.disabled = false;
      original.disabled = edited.disabled = apply.disabled = !selected.size;
    }
  };
  get("transcriptBackToReview").onclick = () => {
    confirmation.hidden = true;
    apply.focus();
  };
  get("transcriptCancelReview").onclick = cancel;
  player.addEventListener("load", stopPreview);
  return { setTranscription, cancel };
}
