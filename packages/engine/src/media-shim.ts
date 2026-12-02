// FrankFrames — proprietário. Ver LICENSE na raiz.
import { sourceTimeAt } from "@frankframes/contract";
/**
 * Substitui `<video>` por `<img>` servido pelo host. O Chrome nunca decodifica
 * vídeo durante a captura — é a maior fonte de não-determinismo depois do relógio.
 *
 * O swap é preguiçoso: acontece no primeiro seek, quando fontes e layout já
 * assentaram. Cada troca de frame espera `img.decode()`, então o screenshot
 * nunca pega um frame meio decodificado.
 *
 * A <img> herda os valores computados das propriedades visuais do vídeo (enquadramento,
 * filter, opacity, borda, clip-path, máscara, mix-blend-mode, z-index, transform…)
 * e leva o motion dele (`data-ff-motion`, `data-ff-comp-start`): enter/exit/emphasis e
 * a câmera animam a <img>. Limite: a cópia dos estilos computados acontece uma vez, no
 * primeiro seek, exceto opacity, sincronizada a cada seek; a <img> é `position:fixed`, então motion num ANCESTRAL do vídeo não a move.
 */
export const MEDIA_SHIM_SOURCE = `(() => {
  const sourceTimeAt = ${sourceTimeAt.toString()};
  const manifest = window.__ffMedia;
  if (!manifest || !manifest.clips || manifest.clips.length === 0) {
    window.__ffMediaReady = Promise.resolve(false);
    return;
  }
  const fps = manifest.fps.num / manifest.fps.den;
  // Quem o shim vai trocar: o runtime do motion confere antes de aceitar motion num <video>.
  window.__ffMediaShim = new Set(manifest.clips.map((clip) => clip.clipId));
  const entries = [];
  let swapped = false;
  // <img> com decode() em andamento: se o seek estourar o prazo, a sonda da sessão lista estas.
  const decoding = new Set();
  window.__ff.decoding = decoding;

  const VISUAL_PROPS = [
    "object-fit",
    "object-position",
    "filter",
    "backdrop-filter",
    "opacity",
    "mix-blend-mode",
    "isolation",
    "clip-path",
    "mask-image",
    "mask-size",
    "mask-position",
    "mask-repeat",
    "mask-origin",
    "mask-clip",
    "mask-mode",
    "mask-composite",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
    "border-top-width",
    "border-top-style",
    "border-top-color",
    "border-right-width",
    "border-right-style",
    "border-right-color",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
    "border-left-width",
    "border-left-style",
    "border-left-color",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "box-shadow",
    "outline-width",
    "outline-style",
    "outline-color",
    "outline-offset",
    "background-color",
    "background-image",
    "background-size",
    "background-position",
    "background-repeat",
    "background-origin",
    "background-clip",
    "overflow-x",
    "overflow-y",
    "image-rendering",
    "transform",
    "transform-origin",
    "translate",
    "rotate",
    "scale",
  ];
  const TRANSFORM_PROPS = ["transform", "translate", "rotate", "scale"];

  const swap = () => {
    for (const clip of manifest.clips) {
      const video = [...document.querySelectorAll("video")].find(
        (element) => (element.getAttribute("data-ff-instance-id") ?? element.getAttribute("data-clip-id")) === clip.clipId,
      );
      if (!video) continue;
      const style = getComputedStyle(video);
      const computed = [];
      let hasTransform = false;
      for (const prop of VISUAL_PROPS) {
        const value = style.getPropertyValue(prop);
        if (value !== "") {
          computed.push([prop, value]);
          if (TRANSFORM_PROPS.includes(prop) && value !== "none") hasTransform = true;
        }
      }
      const displayValue = style.display === "none" ? "none" : "block";
      const positionValue = style.position;
      const zIndexValue = style.zIndex;
      const visibilityValue = style.visibility;
      const parentDisplay = video.parentElement ? getComputedStyle(video.parentElement).display : "";
      const positioned = positionValue !== "static" || /flex|grid/.test(parentDisplay);

      // Com transform no próprio <video>, getBoundingClientRect() devolveria o retângulo já girado/escalado;
      // medir sem transform garante a caixa base antes de copiar transform/translate/rotate/scale para a <img>.
      let box;
      if (hasTransform) {
        const saved = [];
        for (const prop of TRANSFORM_PROPS) {
          saved.push([prop, video.style.getPropertyValue(prop), video.style.getPropertyPriority(prop)]);
          video.style.setProperty(prop, "none", "important");
        }
        box = video.getBoundingClientRect();
        for (const item of saved) {
          if (item[1] === "") video.style.removeProperty(item[0]);
          else video.style.setProperty(item[0], item[1], item[2]);
        }
      } else {
        box = video.getBoundingClientRect();
      }

      const img = document.createElement(clip.videoProxy ? "video" : "img");
      if (manifest.layered) {
        const size = clip.orientation;
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size.displayWidth +
          '" height="' + size.displayHeight + '"/>';
        img.src = "data:image/svg+xml," + encodeURIComponent(svg);
      } else if (clip.videoProxy) {
        img.muted = true;
        img.playsInline = true;
        img.preload = "auto";
        img.src = "/__ff_media/" + clip.dir + "/proxy.mp4";
      } else {
        img.src = "/__ff_media/" + clip.dir + "/000000.jpg";
      }
      img.setAttribute("data-ff-media", clip.clipId);
      if (video.hasAttribute("data-ff-studio-selected")) {
        video.removeAttribute("data-ff-studio-selected");
        img.setAttribute("data-ff-studio-selected", "");
      }
      // A <img> substituta precisa participar da mesma janela de visibilidade.
      for (const attribute of ["data-ff-start", "data-ff-end", "data-ff-comp-start", "data-ff-motion", "data-video-overlay"]) {
        const value = video.getAttribute(attribute);
        if (value !== null) img.setAttribute(attribute, value);
      }
      img.style.cssText =
        "position:fixed;left:" + box.left + "px;top:" + box.top + "px;width:" + box.width + "px;height:" +
        box.height + "px;box-sizing:border-box;margin:0;display:" + displayValue + ";animation:none;transition:none;";
      for (const item of computed) img.style.setProperty(item[0], item[1]);
      const overlay = video.getAttribute("data-video-overlay");
      if (overlay && !manifest.layered) {
        // Os dados já passaram pelo contrato. O blur no preview acontece antes da máscara CSS.
        const blur = JSON.parse(overlay).blur;
        if (Number.isFinite(blur) && blur > 0) img.style.setProperty("filter", (style.filter === "none" ? "" : style.filter + " ") + "blur(" + blur + "px)");
      }
      if (positioned && zIndexValue !== "" && zIndexValue !== "auto") img.style.setProperty("z-index", zIndexValue);
      if (!video.hasAttribute("data-ff-start") && visibilityValue !== "" && visibilityValue !== "visible") {
        img.style.setProperty("visibility", visibilityValue);
      }
      video.parentNode.insertBefore(img, video.nextSibling);
      video.style.setProperty("visibility", "hidden", "important");
      if (img.hasAttribute("data-ff-motion")) {
        if (!window.__ffMotion) {
          throw new Error("E_MOTION_TARGET: o runtime do motion não está na página; o movimento do <video> " + clip.clipId + " não pode ser aplicado");
        }
        window.__ffMotion.attach(img);
      }
      entries.push({ clip, video, img, lastFrame: -1 });
    }
  };

  const apply = async (ms) => {
    if (!swapped) {
      swapped = true;
      swap();
      // A <img> acabou de nascer: precisa da mesma visibilidade e do mesmo instante de animação deste frame.
      window.__ff.stage("syncAnimations");
      window.__ff.syncAnimations();
      window.__ff.syncVisibility();
      if (manifest.layered) await Promise.all(entries.map(({ img }) => img.decode()));
    }
    for (const entry of entries) {
      const currentStyle = getComputedStyle(entry.video);
      entry.img.style.setProperty("opacity", currentStyle.opacity);
      if (manifest.layered && !entry.img.hasAttribute("data-ff-motion")) {
        for (const prop of TRANSFORM_PROPS) entry.img.style.setProperty(prop, currentStyle.getPropertyValue(prop));
      }
      entry.video.style.setProperty("visibility", "hidden", "important");
    }
    if (manifest.layered) return;
    const seconds = ms / 1000;
    const pending = [];
    const requested = [];
    for (const entry of entries) {
      const local = seconds - entry.clip.start;
      const curve = entry.clip.speedCurve;
      const proxy = entry.clip.videoProxy;
      const raw = proxy ? proxy.timelineClock && Number.isInteger(proxy.firstTimelineFrame)
        ? Math.floor((seconds + 1e-9) * proxy.fps) - proxy.firstTimelineFrame
        : Math.floor((proxy.elapsed + local) * (proxy.timelineClock ? 1 : entry.clip.playbackRate) * proxy.fps + 1e-9) : entry.clip.freezeFrame ? 0 : curve ?
        Math.floor(sourceTimeAt(curve.elapsed + local, 1, curve.points) * fps + 1e-9) - entry.clip.advanceBefore :
        Math.floor(local * entry.clip.playbackRate * fps + 1e-9);
      const index = entry.clip.reversePlayback ? entry.clip.frameCount - 1 - raw : raw;
      const frame = Math.max(0, Math.min(entry.clip.frameCount - 1, index));
      if (frame === entry.lastFrame) continue;
      const img = entry.img;
      decoding.add(img);
      if (!proxy) img.src = "/__ff_media/" + entry.clip.dir + "/" + String(frame).padStart(6, "0") + ".jpg";
      const url = img.src;
      requested.push(url);
      const wait = (target, event) => new Promise((resolve, reject) => {
        const timer = window.__ff.realSetTimeout(() => finish(new Error("tempo esgotado ao buscar proxy de vídeo")), 15000);
        const done = () => finish();
        const failed = () => finish(new Error("falha ao carregar proxy de vídeo"));
        function finish(error) {
          window.__ff.realClearTimeout(timer); target.removeEventListener(event, done); target.removeEventListener("error", failed);
          error ? reject(error) : resolve();
        }
        target.addEventListener(event, done, { once: true }); target.addEventListener("error", failed, { once: true });
      });
      const decode = async () => {
        if (!proxy) return img.decode();
        if (img.readyState < 1) await wait(img, "loadedmetadata");
        const time = Math.min((frame + 0.1) / proxy.fps, Math.max(0, img.duration - 0.000001));
        if (Math.abs(img.currentTime - time) > 0.000001) {
          const seek = wait(img, "seeked"); img.currentTime = time; await seek;
        } else if (img.readyState < 2) await wait(img, "loadeddata");
      };
      pending.push(
        decode().then(
          () => {
            decoding.delete(img);
            entry.lastFrame = frame;
          },
          (error) => {
            decoding.delete(img);
            entry.lastFrame = -1;
            throw new Error("frame de mídia não carregou: " + url + ": " + (error && error.message ? error.message : String(error)), { cause: error });
          },
        ),
      );
    }
    // As URLs vão junto: se a página parar de responder à sonda, o erro ainda diz o que este seek pediu.
    if (pending.length > 0) window.__ff.stage(["video-frame-decode", ...requested].join(" "));
    // Mesmo após uma falha, aguarda os demais decodes antes de trocar qualquer src.
    const results = await Promise.allSettled(pending);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  };

  // Decodes são serializados; o relógio continua imediato para a interface.
  let queue = Promise.resolve();
  const enqueue = (operation) => {
    const result = queue.then(operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };
  // No máximo um tick pendente; seeks explícitos continuam na fila, sem coalescência.
  let livePending = null;
  let liveScheduled = false;
  const scheduleLive = () => {
    if (liveScheduled || livePending === null) return;
    liveScheduled = true;
    enqueue(async () => {
      const ms = livePending;
      livePending = null;
      if (ms !== null) await apply(ms);
    }).catch((error) => {
      window.__ff.liveErrors.push(String(error && error.message ? error.message : error));
    }).finally(() => {
      liveScheduled = false;
      scheduleLive();
    });
  };
  let generation = 0;
  if (window.__ff.liveHooks) window.__ff.liveHooks.push((ms) => {
    generation++;
    livePending = ms;
    scheduleLive();
  });
  if (window.__ff.transportHooks) window.__ff.transportHooks.push((event) => {
    if (event.type === "stop") {
      livePending = event.ms;
      scheduleLive();
    } else if (event.type === "seek") livePending = null;
  });

  const baseSeek = window.__ff.seek;
  window.__ff.seek = (ms) => {
    livePending = null;
    let requested;
    try {
      requested = baseSeek(ms);
    } catch (error) {
      const result = Promise.reject(error);
      result.catch((failure) => {
        window.__ff.liveErrors.push(String(failure && failure.message ? failure.message : failure));
      });
      return result;
    }
    const current = ++generation;
    const result = enqueue(async () => {
      if (current !== generation) throw new Error("E_SEEK_SUPERSEDED: seek substituído por atualização posterior");
      await apply(requested);
      if (current !== generation) throw new Error("E_SEEK_SUPERSEDED: seek substituído por atualização posterior");
      return requested;
    });
    // O preview ignora a promessa; consumidores que a aguardam ainda recebem a rejeição.
    result.catch((error) => {
      if (!String(error && error.message).includes("E_SEEK_SUPERSEDED")) {
        window.__ff.liveErrors.push(String(error && error.message ? error.message : error));
      }
    });
    return result;
  };
  window.__ffMediaReady = Promise.resolve(true);
})();`;
