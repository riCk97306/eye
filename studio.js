(() => {
  "use strict";

  const RAW_CHARS = " .,:;~-+*!iIlrvcxoa0OZX#%&B@$";
  const CW = 8;
  const CH = 11;

  const studioWrap = document.getElementById("studio-wrap");
  const fileInput = document.getElementById("file-input");
  const dropZone = document.getElementById("drop-zone");
  const resultStage = document.getElementById("result-stage");
  const stageTitle = document.getElementById("stage-title");
  const statusLine = document.getElementById("status-line");
  const dimsBadge = document.getElementById("dims-badge");

  const asciiCanvas = document.getElementById("ascii-canvas");
  const asciiCtx = asciiCanvas.getContext("2d", { willReadFrequently: false });
  const replayBtn = document.getElementById("replay-btn");
  const playPauseBtn = document.getElementById("playpause-btn");
  const muteBtn = document.getElementById("mute-btn");

  const saveImgBtn = document.getElementById("save-img-btn");
  const saveVidBtn = document.getElementById("save-vid-btn");
  const saveVidText = document.getElementById("save-vid-text");
  const exportHud = document.getElementById("export-hud");
  const exportLabel = document.getElementById("export-label");
  const exportPct = document.getElementById("export-pct");
  const exportBar = document.getElementById("export-bar");
  const cancelExportBtn = document.getElementById("cancel-export-btn");
  const sourceVideo = document.getElementById("source-video");

  const sampleCanvas = document.createElement("canvas");
  const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

  const state = {
    mode: null, // "image" | "video"
    style: "color",
    cols: 120,
    clipSeconds: 15,
    fileName: "ascii_output",
    bitmap: null,
    rows: 90,
    wFull: 960,
    hFull: 990,
    animStart: 0,
    rafId: null,
    motion: null,
    exporting: false,
    abortExport: false,
    videoUrl: null,
    touch: { active: false, nx: 0.5, ny: 0.5, energy: 0 },
  };

  let frameImgData = null;

  const ATLAS = (() => {
    const c = document.createElement("canvas");
    c.width = CW;
    c.height = CH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.font = `700 ${CH - 1}px "JetBrains Mono", Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const items = [];
    for (const ch of RAW_CHARS) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, CW, CH);
      ctx.fillStyle = "#fff";
      ctx.fillText(ch, CW / 2, CH / 2 + 0.5);
      const data = ctx.getImageData(0, 0, CW, CH).data;
      const mask = new Float32Array(CW * CH);
      let sum = 0;
      for (let i = 0; i < CW * CH; i++) {
        const v = data[i * 4] / 255;
        mask[i] = v;
        sum += v;
      }
      items.push({ ch, cov: sum / (CW * CH), mask });
    }

    const sorted = [items[0], ...items.slice(1).sort((a, b) => a.cov - b.cov)];
    return {
      masks: sorted.map((x) => x.mask),
      covs: new Float32Array(sorted.map((x) => x.cov)),
      len: sorted.length,
    };
  })();

  function syncPillThumbs() {
    document.querySelectorAll(".pill-switch").forEach((group) => {
      const btns = [...group.querySelectorAll(".sw-btn")];
      const thumb = group.querySelector(".pill-thumb");
      const activeIdx = Math.max(0, btns.findIndex((b) => b.classList.contains("active")));
      const count = btns.length || 1;
      thumb.style.width = `calc(${100 / count}% - 3px)`;
      thumb.style.transform = `translateX(${activeIdx * 100}%)`;
    });
  }

  function setupGrid(srcW, srcH) {
    const cols = state.cols;
    const rows = Math.max(Math.round((cols * CW * (srcH / Math.max(srcW, 1))) / CH), 1);
    const wFull = Math.max(Math.floor((cols * CW) / 2) * 2, 2);
    const hFull = Math.max(Math.floor((rows * CH) / 2) * 2, 2);

    state.rows = rows;
    state.wFull = wFull;
    state.hFull = hFull;

    sampleCanvas.width = cols;
    sampleCanvas.height = rows;
    asciiCanvas.width = wFull;
    asciiCanvas.height = hFull;
    frameImgData = asciiCtx.createImageData(wFull, hFull);
    dimsBadge.textContent = `${cols}×${rows} GRID`;

    const count = cols * rows;
    const gx = new Int16Array(count);
    const gy = new Int16Array(count);
    const sx = new Int16Array(count);
    const sy = new Int16Array(count);
    const delay = new Float32Array(count);
    const phase = new Float32Array(count);

    const cy = (rows - 1) / 2 || 1;
    const cx = (cols - 1) / 2 || 1;
    let maxDist = 0.001;
    const dists = new Float32Array(count);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        gx[i] = c * CW;
        gy[i] = r * CH;
        sx[i] = Math.floor(Math.random() * Math.max(wFull - CW, 1));
        sy[i] = Math.floor(Math.random() * Math.max(hFull - CH, 1));
        const d = Math.hypot((r - cy) / cy, (c - cx) / cx);
        dists[i] = d;
        if (d > maxDist) maxDist = d;
        phase[i] = Math.random() * Math.PI * 2;
      }
    }

    const introDur = 2.2;
    for (let i = 0; i < count; i++) {
      delay[i] = (1 - dists[i] / maxDist) * (introDur * 0.35) + Math.random() * (introDur * 0.25);
    }

    state.motion = { gx, gy, sx, sy, delay, phase, moveDur: introDur * 0.45 };
  }

  function renderFrameToCanvas(sourceEl, tSec, animateScatter, allowTouch = true) {
    const { cols, rows, wFull, hFull, style, motion, touch } = state;
    const bw = style === "bw";

    sampleCtx.drawImage(sourceEl, 0, 0, cols, rows);
    const srcData = sampleCtx.getImageData(0, 0, cols, rows).data;
    const dst = frameImgData.data;

    const masks = ATLAS.masks;
    const covs = ATLAS.covs;
    const maxGlyph = ATLAS.len - 1;
    const totalCells = cols * rows;

    if (allowTouch) {
      touch.energy *= touch.active ? 0.98 : 0.90;
    }

    if (!animateScatter && (!allowTouch || touch.energy < 0.02)) {
      for (let cellIdx = 0; cellIdx < totalCells; cellIdx++) {
        const sOff = cellIdx * 4;
        const rCol = srcData[sOff];
        const gCol = srcData[sOff + 1];
        const bCol = srcData[sOff + 2];
        const lum = (0.299 * rCol + 0.587 * gCol + 0.114 * bCol) / 255;

        const gIdx = Math.min(maxGlyph, Math.max(0, Math.round(lum * maxGlyph)));
        const mask = masks[gIdx];
        const r0 = Math.floor(cellIdx / cols) * CH;
        const c0 = (cellIdx % cols) * CW;

        if (bw) {
          const val = Math.min(255, lum * 255 * 1.45);
          for (let py = 0; py < CH; py++) {
            const rowBase = ((r0 + py) * wFull + c0) * 4;
            const mRow = py * CW;
            for (let px = 0; px < CW; px++) {
              const outV = (val * mask[mRow + px]) | 0;
              const pOff = rowBase + px * 4;
              dst[pOff] = outV;
              dst[pOff + 1] = outV;
              dst[pOff + 2] = outV;
              dst[pOff + 3] = 255;
            }
          }
        } else {
          const bgRatio = 0.36;
          const cov = Math.max(covs[gIdx], 0.1);
          const fgGain = Math.min(2.3, Math.max(1.0, (1 - bgRatio * (1 - cov)) / cov));
          const bgR = rCol * bgRatio;
          const bgG = gCol * bgRatio;
          const bgB = bCol * bgRatio;
          const fgR = Math.min(255, rCol * fgGain);
          const fgG = Math.min(255, gCol * fgGain);
          const fgB = Math.min(255, bCol * fgGain);

          for (let py = 0; py < CH; py++) {
            const rowBase = ((r0 + py) * wFull + c0) * 4;
            const mRow = py * CW;
            for (let px = 0; px < CW; px++) {
              const m = mask[mRow + px];
              const inv = 1 - m;
              const pOff = rowBase + px * 4;
              dst[pOff] = (bgR * inv + fgR * m) | 0;
              dst[pOff + 1] = (bgG * inv + fgG * m) | 0;
              dst[pOff + 2] = (bgB * inv + fgB * m) | 0;
              dst[pOff + 3] = 255;
            }
          }
        }
      }
      asciiCtx.putImageData(frameImgData, 0, 0);
      return;
    }

    dst.fill(0);
    for (let i = 3; i < dst.length; i += 4) dst[i] = 255;

    const ptrPxX = touch.nx * wFull;
    const ptrPxY = touch.ny * hFull;
    const touchRadius = Math.min(wFull, hFull) * 0.22;
    const hasTouchForce = allowTouch && touch.energy > 0.02;

    for (let cellIdx = 0; cellIdx < totalCells; cellIdx++) {
      const progress = animateScatter
        ? Math.min(1, Math.max(0, (tSec - motion.delay[cellIdx]) / motion.moveDur))
        : 1;
      if (progress <= 0) continue;

      const sOff = cellIdx * 4;
      const rCol = srcData[sOff];
      const gCol = srcData[sOff + 1];
      const bCol = srcData[sOff + 2];
      const lum = (0.299 * rCol + 0.587 * gCol + 0.114 * bCol) / 255;

      const baseIdx = Math.min(maxGlyph, Math.max(0, Math.round(lum * maxGlyph)));
      const ph = motion.phase[cellIdx];
      const shimmer = animateScatter ? 1 + 0.14 * Math.sin(tSec * 4.5 + ph) : 1;
      const animIdx = !animateScatter || baseIdx === 0
        ? baseIdx
        : Math.min(maxGlyph, Math.max(1, Math.round(baseIdx + 0.6 * Math.sin(tSec * 3.0 + ph))));
      const mask = masks[animIdx];

      const ease = (1 - progress) ** 3;
      let x = Math.round(motion.gx[cellIdx] + (motion.sx[cellIdx] - motion.gx[cellIdx]) * ease);
      let y = Math.round(motion.gy[cellIdx] + (motion.sy[cellIdx] - motion.gy[cellIdx]) * ease);

      let voltBoost = 0;
      if (hasTouchForce) {
        const dx = x - ptrPxX;
        const dy = y - ptrPxY;
        const dist = Math.hypot(dx, dy);
        if (dist < touchRadius) {
          const f = (1 - dist / touchRadius) * touch.energy;
          x += Math.round((dx / (dist || 1)) * f * 24);
          y += Math.round((dy / (dist || 1)) * f * 24);
          voltBoost = f;
        }
      }

      if (x < 0 || y < 0 || x > wFull - CW || y > hFull - CH) continue;

      if (progress >= 1 && voltBoost < 0.08) {
        if (bw) {
          const val = Math.min(255, lum * 255 * 1.45 * shimmer);
          for (let py = 0; py < CH; py++) {
            const rowBase = ((y + py) * wFull + x) * 4;
            const mRow = py * CW;
            for (let px = 0; px < CW; px++) {
              const outV = (val * mask[mRow + px]) | 0;
              const pOff = rowBase + px * 4;
              dst[pOff] = outV;
              dst[pOff + 1] = outV;
              dst[pOff + 2] = outV;
            }
          }
        } else {
          const bgRatio = 0.36;
          const cov = Math.max(covs[animIdx], 0.1);
          const fgGain = Math.min(2.3, Math.max(1.0, (1 - bgRatio * (1 - cov)) / cov));
          const bgR = Math.min(255, rCol * bgRatio * shimmer);
          const bgG = Math.min(255, gCol * bgRatio * shimmer);
          const bgB = Math.min(255, bCol * bgRatio * shimmer);
          const fgR = Math.min(255, rCol * fgGain * shimmer);
          const fgG = Math.min(255, gCol * fgGain * shimmer);
          const fgB = Math.min(255, bCol * fgGain * shimmer);

          for (let py = 0; py < CH; py++) {
            const rowBase = ((y + py) * wFull + x) * 4;
            const mRow = py * CW;
            for (let px = 0; px < CW; px++) {
              const m = mask[mRow + px];
              const inv = 1 - m;
              const pOff = rowBase + px * 4;
              dst[pOff] = (bgR * inv + fgR * m) | 0;
              dst[pOff + 1] = (bgG * inv + fgG * m) | 0;
              dst[pOff + 2] = (bgB * inv + fgB * m) | 0;
            }
          }
        }
      } else {
        const fgBoost = (bw ? 1.45 : 1.65) * shimmer;
        const cr = (bw ? lum * 255 * fgBoost : rCol * fgBoost) + voltBoost * 100;
        const cg = (bw ? lum * 255 * fgBoost : gCol * fgBoost) + voltBoost * 170;
        const cb = (bw ? lum * 255 * fgBoost : bCol * fgBoost) + voltBoost * 240;

        for (let py = 0; py < CH; py++) {
          const rowBase = ((y + py) * wFull + x) * 4;
          const mRow = py * CW;
          for (let px = 0; px < CW; px++) {
            const m = mask[mRow + px];
            if (m <= 0.02) continue;
            const pOff = rowBase + px * 4;
            dst[pOff] = Math.min(255, dst[pOff] + cr * m);
            dst[pOff + 1] = Math.min(255, dst[pOff + 1] + cg * m);
            dst[pOff + 2] = Math.min(255, dst[pOff + 2] + cb * m);
          }
        }
      }
    }

    asciiCtx.putImageData(frameImgData, 0, 0);
  }

  function stopActiveLoop() {
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    sourceVideo.pause();
  }

  function startImageLoop() {
    stopActiveLoop();
    state.animStart = performance.now();
    const loop = (now) => {
      if (state.mode !== "image" || !state.bitmap || state.exporting) return;
      renderFrameToCanvas(state.bitmap, (now - state.animStart) * 0.001, true, true);
      state.rafId = requestAnimationFrame(loop);
    };
    state.rafId = requestAnimationFrame(loop);
  }

  function startVideoLoop() {
    stopActiveLoop();
    sourceVideo.play().catch(() => {});
    const loop = (now) => {
      if (state.mode !== "video" || state.exporting) return;
      if (sourceVideo.readyState >= 2) {
        renderFrameToCanvas(sourceVideo, now * 0.001, false, true);
      }
      state.rafId = requestAnimationFrame(loop);
    };
    state.rafId = requestAnimationFrame(loop);
  }

  function revealLiveResult(mode, label) {
    resultStage.classList.remove("hidden");
    studioWrap.classList.add("has-result");
    saveImgBtn.disabled = false;
    saveVidBtn.disabled = false;

    if (mode === "image") {
      replayBtn.classList.remove("hidden");
      playPauseBtn.classList.add("hidden");
      muteBtn.classList.add("hidden");
      saveVidText.textContent = `DOWNLOAD ${state.clipSeconds}S VIDEO`;
      stageTitle.textContent = `LIVE OUTPUT // ${label}`;
      statusLine.textContent = `Ready • Save PNG or ${state.clipSeconds}s moving video`;
    } else {
      replayBtn.classList.add("hidden");
      playPauseBtn.classList.remove("hidden");
      muteBtn.classList.remove("hidden");
      playPauseBtn.textContent = "PAUSE";
      muteBtn.textContent = sourceVideo.muted ? "MUTED" : "SOUND";
      saveVidText.textContent = "EXPORT ASCII VIDEO";
      stageTitle.textContent = `LIVE OUTPUT // ${label}`;
      statusLine.textContent = "Live ASCII video running • Tap Export to save";
    }

    if (window.innerWidth < 860) {
      resultStage.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  async function loadImageFile(file) {
    stopActiveLoop();
    if (state.videoUrl) {
      URL.revokeObjectURL(state.videoUrl);
      state.videoUrl = null;
    }
    const bitmap = await createImageBitmap(file);
    state.mode = "image";
    state.bitmap = bitmap;
    state.fileName = file.name.replace(/\.[^.]+$/, "") || "ascii_image";
    setupGrid(bitmap.width, bitmap.height);
    revealLiveResult("image", file.name);
    startImageLoop();
  }

  function loadVideoFile(file) {
    stopActiveLoop();
    if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
    const url = URL.createObjectURL(file);
    state.videoUrl = url;
    state.mode = "video";
    state.bitmap = null;
    state.fileName = file.name.replace(/\.[^.]+$/, "") || "ascii_video";

    sourceVideo.src = url;
    sourceVideo.muted = true;
    sourceVideo.onloadedmetadata = () => {
      setupGrid(sourceVideo.videoWidth || 640, sourceVideo.videoHeight || 480);
      revealLiveResult("video", file.name);
      startVideoLoop();
    };
  }

  function handleFile(file) {
    if (!file) return;
    if (file.type.startsWith("image/")) {
      loadImageFile(file).catch((err) => { statusLine.textContent = `Error: ${err.message}`; });
    } else if (file.type.startsWith("video/")) {
      loadVideoFile(file);
    } else {
      statusLine.textContent = "Unsupported format — please choose an image or video.";
    }
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function pickRecorderMime() {
    const candidates = [
      "video/mp4;codecs=avc1.42E01E",
      "video/mp4",
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
    ];
    if (typeof MediaRecorder === "undefined") return null;
    return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";
  }

  function exportPng() {
    if (!state.mode) return;
    const wasImg = state.mode === "image" && state.bitmap;
    if (wasImg) renderFrameToCanvas(state.bitmap, 99, false, false);
    asciiCanvas.toBlob((blob) => {
      if (blob) {
        triggerDownload(blob, `${state.fileName}_ascii_${state.style}.png`);
        statusLine.textContent = "Downloaded PNG image";
      }
      if (wasImg) startImageLoop();
    }, "image/png");
  }

  async function exportMovingVideo() {
    if (!state.mode || state.exporting) return;
    if (typeof asciiCanvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
      statusLine.textContent = "Video recording is not supported in this browser";
      return;
    }

    const mime = pickRecorderMime();
    const ext = mime && mime.includes("mp4") ? "mp4" : "webm";

    state.exporting = true;
    state.abortExport = false;
    stopActiveLoop();

    exportHud.classList.remove("hidden");
    exportPct.textContent = "0%";
    exportBar.style.width = "0%";

    const stream = asciiCanvas.captureStream(30);
    const chunks = [];
    const recorder = mime
      ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_500_000 })
      : new MediaRecorder(stream);

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise((resolve) => { recorder.onstop = () => resolve(); });

    if (state.mode === "image" && state.bitmap) {
      const durationSec = state.clipSeconds;
      exportLabel.textContent = `RENDERING ${durationSec}S VIDEO`;
      recorder.start(250);

      const startTime = performance.now();
      const totalMs = durationSec * 1000;

      await new Promise((resolve) => {
        function step(now) {
          if (state.abortExport) { resolve(); return; }
          const elapsed = now - startTime;
          const pct = Math.min(100, Math.round((elapsed / totalMs) * 100));
          exportPct.textContent = `${pct}%`;
          exportBar.style.width = `${pct}%`;
          renderFrameToCanvas(state.bitmap, elapsed * 0.001, true, false);
          if (elapsed >= totalMs) { resolve(); return; }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    } else if (state.mode === "video") {
      const capSec = Math.min(sourceVideo.duration || state.clipSeconds, state.clipSeconds);
      exportLabel.textContent = `RECORDING ${capSec.toFixed(0)}S VIDEO`;

      sourceVideo.loop = false;
      sourceVideo.currentTime = 0;
      await new Promise((r) => { sourceVideo.onseeked = r; });

      recorder.start(250);
      await sourceVideo.play().catch(() => {});

      await new Promise((resolve) => {
        function step(now) {
          if (state.abortExport || sourceVideo.ended || sourceVideo.currentTime >= capSec) {
            sourceVideo.pause();
            resolve();
            return;
          }
          const pct = Math.min(100, Math.round((sourceVideo.currentTime / Math.max(capSec, 0.1)) * 100));
          exportPct.textContent = `${pct}%`;
          exportBar.style.width = `${pct}%`;
          if (sourceVideo.readyState >= 2) {
            renderFrameToCanvas(sourceVideo, now * 0.001, false, false);
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
      sourceVideo.loop = true;
    }

    recorder.stop();
    await donePromise;
    stream.getTracks().forEach((t) => t.stop());

    exportHud.classList.add("hidden");
    state.exporting = false;

    if (!state.abortExport && chunks.length) {
      const blob = new Blob(chunks, { type: mime || "video/webm" });
      triggerDownload(blob, `${state.fileName}_ascii_${state.style}_${state.clipSeconds}s.${ext}`);
      statusLine.textContent = `Saved ${state.clipSeconds}s .${ext.toUpperCase()} — live preview active below`;
    } else {
      statusLine.textContent = "Export canceled";
    }

    if (state.mode === "image") startImageLoop();
    else if (state.mode === "video") startVideoLoop();
  }

  // Touch interaction on ASCII output canvas
  function updateCanvasTouch(clientX, clientY) {
    const rect = asciiCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    state.touch.nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    state.touch.ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    state.touch.energy = 1.0;
    state.touch.active = true;
  }

  asciiCanvas.addEventListener("pointerdown", (e) => updateCanvasTouch(e.clientX, e.clientY));
  asciiCanvas.addEventListener("pointermove", (e) => {
    if (e.buttons > 0 || e.pointerType === "mouse") updateCanvasTouch(e.clientX, e.clientY);
  });
  asciiCanvas.addEventListener("pointerup", () => { state.touch.active = false; });
  asciiCanvas.addEventListener("pointerleave", () => { state.touch.active = false; });
  asciiCanvas.addEventListener("touchstart", (e) => {
    if (e.touches[0]) updateCanvasTouch(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  asciiCanvas.addEventListener("touchmove", (e) => {
    if (e.touches[0]) updateCanvasTouch(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  asciiCanvas.addEventListener("touchend", () => { state.touch.active = false; });

  fileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    fileInput.value = "";
  });

  ["dragenter", "dragover"].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
  });
  ["dragleave", "drop"].forEach((evt) => {
    dropZone.addEventListener(evt, (e) => { e.preventDefault(); dropZone.classList.remove("drag-over"); });
  });
  dropZone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });

  document.querySelectorAll("[data-style]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-style]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.style = btn.dataset.style;
      syncPillThumbs();
      if (state.mode === "image" && state.bitmap) {
        renderFrameToCanvas(state.bitmap, (performance.now() - state.animStart) * 0.001, true, true);
      }
    });
  });

  document.querySelectorAll("[data-cols]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-cols]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.cols = parseInt(btn.dataset.cols, 10);
      syncPillThumbs();
      dimsBadge.textContent = `${state.cols} COLS`;
      if (state.mode === "image" && state.bitmap) {
        setupGrid(state.bitmap.width, state.bitmap.height);
        startImageLoop();
      } else if (state.mode === "video") {
        setupGrid(sourceVideo.videoWidth || 640, sourceVideo.videoHeight || 480);
      }
    });
  });

  document.querySelectorAll("[data-dur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-dur]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.clipSeconds = parseInt(btn.dataset.dur, 10);
      syncPillThumbs();
      if (state.mode === "image") {
        saveVidText.textContent = `DOWNLOAD ${state.clipSeconds}S VIDEO`;
        statusLine.textContent = `Ready • Save PNG or ${state.clipSeconds}s moving video`;
      }
    });
  });

  replayBtn.addEventListener("click", () => { if (state.mode === "image") startImageLoop(); });
  playPauseBtn.addEventListener("click", () => {
    if (state.mode !== "video") return;
    if (sourceVideo.paused) { sourceVideo.play().catch(() => {}); playPauseBtn.textContent = "PAUSE"; }
    else { sourceVideo.pause(); playPauseBtn.textContent = "PLAY"; }
  });
  muteBtn.addEventListener("click", () => {
    if (state.mode !== "video") return;
    sourceVideo.muted = !sourceVideo.muted;
    muteBtn.textContent = sourceVideo.muted ? "MUTED" : "SOUND";
  });

  saveImgBtn.addEventListener("click", exportPng);
  saveVidBtn.addEventListener("click", exportMovingVideo);
  cancelExportBtn.addEventListener("click", () => { state.abortExport = true; });

  syncPillThumbs();
})();
