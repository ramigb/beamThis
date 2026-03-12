const MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 700;
const DEFAULT_FRAME_INTERVAL_MS = 1000;
const SCAN_UI_REFRESH_MS = 250;
const LIBRARIES = [
  { name: "qrcode-generator", check: () => typeof window.qrcode === "function" },
  { name: "jsQR", check: () => typeof window.jsQR === "function" },
];
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const sender = {
  file: null,
  frames: [],
  frameCache: new Map(),
  playbackTimer: null,
  currentFrameIndex: 0,
  intervalMs: DEFAULT_FRAME_INTERVAL_MS,
  renderPending: false,
  chunkBytes: DEFAULT_CHUNK_BYTES,
  chunkCount: 0,
};

const receiver = {
  stream: null,
  scanFrameId: 0,
  scanBusy: false,
  activeSessionId: null,
  expectedChunks: null,
  header: null,
  chunks: new Map(),
  chunkChecksums: new Map(),
  duplicateCount: 0,
  rejectedCount: 0,
  ignoredFrameCount: 0,
  objectUrl: null,
  lastSummary: "",
  scanAttempts: 0,
  decodedFrameCount: 0,
  acceptedFrameCount: 0,
  lastDecoder: "Camera offline",
  finalizeState: "idle",
  finalizeDetail: "Waiting for enough chunks to rebuild the file.",
  finalizeBusy: false,
  lastUiRefreshAt: 0,
};

const elements = {};

document.addEventListener("DOMContentLoaded", init);

function init() {
  captureElements();
  setActiveTab("sending");
  elements.frameInterval.value = formatFrameIntervalSeconds(sender.intervalMs);
  updateSenderPlaybackControls();
  bindEvents();
  if (!librariesReady()) {
    setSenderNote("External QR libraries failed to load. Check connectivity and refresh.");
    setReceiverNote("External QR libraries failed to load. The receiver cannot decode frames yet.");
    setSenderStatus("Libraries missing");
    setReceiverStatus("Libraries missing");
    updateReceiverDiagnostics(true);
    return;
  }

  setReceiverSummary(getReceiverIdleSummary());
  setReceiverNote(getReceiverIdleNote());
  updateReceiverDiagnostics(true);
}

function captureElements() {
  elements.tabButtons = Array.from(document.querySelectorAll("[data-tab-target]"));
  elements.tabPanels = Array.from(document.querySelectorAll("[data-tab-panel]"));

  elements.fileInput = document.querySelector("#file-input");
  elements.frameInterval = document.querySelector("#frame-interval");
  elements.prepareButton = document.querySelector("#prepare-button");
  elements.playButton = document.querySelector("#play-button");
  elements.stopButton = document.querySelector("#stop-button");
  elements.previousFrameButton = document.querySelector("#previous-frame-button");
  elements.nextFrameButton = document.querySelector("#next-frame-button");
  elements.resetFrameButton = document.querySelector("#reset-frame-button");
  elements.senderSummary = document.querySelector("#sender-summary");
  elements.senderStatusPill = document.querySelector("#sender-status-pill");
  elements.qrImage = document.querySelector("#qr-image");
  elements.frameKind = document.querySelector("#frame-kind");
  elements.frameProgress = document.querySelector("#frame-progress");
  elements.senderNote = document.querySelector("#sender-note");

  elements.cameraButton = document.querySelector("#camera-button");
  elements.stopCameraButton = document.querySelector("#stop-camera-button");
  elements.resetButton = document.querySelector("#reset-button");
  elements.video = document.querySelector("#camera-video");
  elements.canvas = document.querySelector("#scan-canvas");
  elements.receiverSummary = document.querySelector("#receiver-summary");
  elements.receiverStatusPill = document.querySelector("#receiver-status-pill");
  elements.progressLabel = document.querySelector("#progress-label");
  elements.progressCount = document.querySelector("#progress-count");
  elements.progressBar = document.querySelector("#progress-bar");
  elements.downloadLink = document.querySelector("#download-link");
  elements.receiverNote = document.querySelector("#receiver-note");
  elements.scanDetailValue = document.querySelector("#scan-detail-value");
  elements.scanDetailCopy = document.querySelector("#scan-detail-copy");
  elements.sessionDetailValue = document.querySelector("#session-detail-value");
  elements.sessionDetailCopy = document.querySelector("#session-detail-copy");
  elements.chunkDetailValue = document.querySelector("#chunk-detail-value");
  elements.chunkDetailCopy = document.querySelector("#chunk-detail-copy");
  elements.verificationDetailValue = document.querySelector("#verification-detail-value");
  elements.verificationDetailCopy = document.querySelector("#verification-detail-copy");
  elements.scanStageBadge = document.querySelector("#scan-stage-badge");
  elements.scanStageCopy = document.querySelector("#scan-stage-copy");
  elements.headerStageBadge = document.querySelector("#header-stage-badge");
  elements.headerStageCopy = document.querySelector("#header-stage-copy");
  elements.chunkStageBadge = document.querySelector("#chunk-stage-badge");
  elements.chunkStageCopy = document.querySelector("#chunk-stage-copy");
  elements.verifyStageBadge = document.querySelector("#verify-stage-badge");
  elements.verifyStageCopy = document.querySelector("#verify-stage-copy");
}

function bindEvents() {
  elements.tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      setActiveTab(button.dataset.tabTarget);
    });
  });

  elements.prepareButton.addEventListener("click", prepareSender);
  elements.playButton.addEventListener("click", startPlayback);
  elements.stopButton.addEventListener("click", stopPlayback);
  elements.previousFrameButton.addEventListener("click", () => stepFrame(-1));
  elements.nextFrameButton.addEventListener("click", () => stepFrame(1));
  elements.resetFrameButton.addEventListener("click", resetSenderFrame);
  elements.frameInterval.addEventListener("change", handleFrameIntervalChange);
  elements.frameInterval.addEventListener("blur", handleFrameIntervalChange);

  elements.cameraButton.addEventListener("click", startReceiverCamera);
  elements.stopCameraButton.addEventListener("click", stopReceiverCamera);
  elements.resetButton.addEventListener("click", resetReceiverState);
}

function setActiveTab(tabName) {
  elements.tabButtons.forEach((button) => {
    const isActive = button.dataset.tabTarget === tabName;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", String(isActive));
  });

  elements.tabPanels.forEach((panel) => {
    panel.classList.toggle("is-active", panel.dataset.tabPanel === tabName);
  });
}

function librariesReady() {
  return LIBRARIES.every((library) => library.check());
}

function handleFrameIntervalChange() {
  sender.intervalMs = readFrameIntervalMs();
  elements.frameInterval.value = formatFrameIntervalSeconds(sender.intervalMs);

  if (sender.frames.length) {
    updateSenderSummary();
  }

  if (sender.playbackTimer) {
    restartPlayback();
  }
}

async function prepareSender() {
  if (!librariesReady()) {
    setSenderStatus("Libraries missing");
    setSenderNote("Cannot prepare frames because QR generation libraries are not available.");
    return;
  }

  const file = elements.fileInput.files[0];
  if (!file) {
    setSenderStatus("Choose file");
    setSenderSummary("Pick a file before preparing the QR loop.");
    return;
  }

  if (file.size > MAX_FILE_BYTES) {
    setSenderStatus("Too large");
    setSenderSummary(`"${file.name}" is ${(file.size / 1024 / 1024).toFixed(2)} MB. Limit is 1.00 MB.`);
    return;
  }

  setSenderStatus("Preparing");
  setSenderSummary(`Reading "${file.name}" and building the transfer session...`);
  setSenderNote("Generating the header, content, and end frames.");
  stopPlayback();

  try {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const sha256 = await digestSha256Hex(bytes);
    const sessionId = createSessionId();
    const transfer = buildTransferPlan({
      file,
      sha256,
      sessionId,
      bytes,
    });
    const { chunkBytes: chunkSize, chunks, frames } = transfer;

    sender.file = file;
    sender.frames = frames;
    sender.frameCache = new Map();
    sender.currentFrameIndex = 0;
    sender.chunkBytes = chunkSize;
    sender.chunkCount = chunks.length;
    sender.intervalMs = readFrameIntervalMs();

    await renderFrame(0);
    setSenderStatus("Ready");
    updateSenderSummary();
    setSenderNote(
      `Session ${sessionId}. Start the loop on this device, then open Receiver on the other device and scan until it reaches 100%.`
    );
    updateSenderPlaybackControls();
  } catch (error) {
    setSenderStatus("Error");
    setSenderSummary(`Could not prepare the transfer. ${error instanceof Error ? error.message : String(error)}`);
  }
}

function buildTransferPlan({ file, sha256, sessionId, bytes }) {
  const candidateChunkSizes = [700, 560, 420, 320, 240];

  for (const chunkSize of candidateChunkSizes) {
    const chunks = chunkBytes(bytes, chunkSize);
    const frames = buildFrames({
      file,
      sha256,
      sessionId,
      chunks,
      chunkBytes: chunkSize,
    });

    const largestFrame = frames.reduce((currentLargest, frame) =>
      frame.text.length > currentLargest.text.length ? frame : currentLargest
    );

    if (
      canEncodeFrame(frames[0].text) &&
      canEncodeFrame(largestFrame.text) &&
      canEncodeFrame(frames[frames.length - 1].text)
    ) {
      return {
        chunkBytes: chunkSize,
        chunks,
        frames,
      };
    }
  }

  throw new Error("The file could not fit into a QR sequence with the current payload strategy.");
}

function buildFrames({ file, sha256, sessionId, chunks, chunkBytes }) {
  const headerPayload = base64UrlEncodeText(
    JSON.stringify({
      n: trimFileName(file.name),
      m: file.type || "application/octet-stream",
      s: file.size,
      t: chunks.length,
      h: sha256,
      c: chunkBytes,
    })
  );

  const headerFrame = {
    kind: "Header",
    text: `BT1|H|${sessionId}|${headerPayload}`,
  };

  const contentFrames = chunks.map((chunk, index) => ({
    kind: "Chunk",
    text: `BT1|C|${sessionId}|${index.toString(36)}|${chunks.length.toString(36)}|${adler32(chunk)
      .toString(16)
      .padStart(8, "0")}|${base64UrlEncodeBytes(chunk)}`,
  }));

  const endFrame = {
    kind: "End",
    text: `BT1|E|${sessionId}|${sha256}`,
  };

  return [headerFrame, ...contentFrames, endFrame];
}

function canEncodeFrame(frameText) {
  try {
    const qr = qrcode(0, "M");
    qr.addData(frameText, "Byte");
    qr.make();
    return true;
  } catch (error) {
    return false;
  }
}

async function renderFrame(index) {
  if (!sender.frames.length || sender.renderPending) {
    return;
  }

  const frame = sender.frames[index];
  sender.renderPending = true;

  try {
    let dataUrl = sender.frameCache.get(index);
    if (!dataUrl) {
      const qr = qrcode(0, "M");
      qr.addData(frame.text, "Byte");
      qr.make();
      dataUrl = qr.createDataURL(10, 2);
      sender.frameCache.set(index, dataUrl);
    }

    elements.qrImage.src = dataUrl;
    elements.frameKind.textContent = frame.kind;
    elements.frameProgress.textContent = `${index + 1} / ${sender.frames.length}`;
  } catch (error) {
    stopPlayback();
    setSenderStatus("Frame error");
    setSenderSummary(
      `Frame ${index + 1} could not be encoded as a QR code. ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  } finally {
    sender.renderPending = false;
  }
}

function startPlayback() {
  if (!sender.frames.length) {
    return;
  }

  sender.intervalMs = readFrameIntervalMs();
  elements.frameInterval.value = formatFrameIntervalSeconds(sender.intervalMs);
  updateSenderSummary();
  stopPlayback();
  void renderFrame(sender.currentFrameIndex);
  sender.playbackTimer = window.setInterval(() => {
    sender.currentFrameIndex = (sender.currentFrameIndex + 1) % sender.frames.length;
    void renderFrame(sender.currentFrameIndex);
  }, sender.intervalMs);

  setSenderStatus("Broadcasting");
  updateSenderPlaybackControls();
}

function stopPlayback() {
  if (sender.playbackTimer) {
    clearInterval(sender.playbackTimer);
    sender.playbackTimer = null;
  }

  if (sender.frames.length) {
    setSenderStatus("Ready");
  }

  updateSenderPlaybackControls();
}

function restartPlayback() {
  if (!sender.playbackTimer) {
    return;
  }

  startPlayback();
}

function resetSenderFrame() {
  showFrame(0, { stopLoop: true });
}

function stepFrame(step) {
  showFrame(sender.currentFrameIndex + step, { stopLoop: true });
}

function showFrame(index, { stopLoop = false } = {}) {
  if (!sender.frames.length) {
    return;
  }

  if (stopLoop) {
    stopPlayback();
  }

  sender.currentFrameIndex = normalizeFrameIndex(index);
  void renderFrame(sender.currentFrameIndex);
}

function normalizeFrameIndex(index) {
  const total = sender.frames.length;
  return ((index % total) + total) % total;
}

function updateSenderPlaybackControls() {
  const hasFrames = sender.frames.length > 0;
  const isBroadcasting = Boolean(sender.playbackTimer);

  elements.playButton.disabled = !hasFrames || isBroadcasting;
  elements.stopButton.disabled = !isBroadcasting;
  elements.previousFrameButton.disabled = !hasFrames;
  elements.nextFrameButton.disabled = !hasFrames;
  elements.resetFrameButton.disabled = !hasFrames;
}

function updateSenderSummary() {
  if (!sender.file || !sender.frames.length) {
    return;
  }

  setSenderSummary(
    buildSenderSummary(sender.file, sender.frames.length, sender.chunkCount, sender.intervalMs, sender.chunkBytes)
  );
}

function readFrameIntervalMs() {
  const seconds = Number(elements.frameInterval.value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_FRAME_INTERVAL_MS;
  }

  return Math.round(seconds * 1000);
}

function formatFrameIntervalSeconds(intervalMs) {
  const seconds = intervalMs / 1000;
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

async function startReceiverCamera() {
  if (!librariesReady()) {
    setReceiverStatus("Libraries missing");
    setReceiverSummary("Cannot start scanning because QR decoding libraries are not available.");
    updateReceiverDiagnostics(true);
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    setReceiverStatus("Unsupported");
    setReceiverSummary(getUnsupportedCameraSummary());
    setReceiverNote(getReceiverIdleNote());
    updateReceiverDiagnostics(true);
    return;
  }

  try {
    receiver.lastDecoder = "Starting camera";
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    receiver.stream = stream;
    elements.video.srcObject = stream;
    await elements.video.play();

    elements.cameraButton.disabled = true;
    elements.stopCameraButton.disabled = false;
    setReceiverStatus("Scanning");
    receiver.lastDecoder = "Scanning live video";
    receiver.lastUiRefreshAt = 0;
    if (receiver.activeSessionId || receiver.chunks.size || receiver.header) {
      updateReceiverSummary();
    } else {
      setReceiverSummary("Camera live. Point it at the sender screen and hold both devices steady.");
      setReceiverNote("The receiver locks onto the first valid session it sees and ignores other QR streams.");
    }
    updateReceiverDiagnostics(true);
    scheduleScan();
  } catch (error) {
    setReceiverStatus("Camera blocked");
    const message = error instanceof Error ? error.message : String(error);
    setReceiverSummary(`The camera could not be started. ${message} ${getCameraFailureHelp()}`.trim());
    setReceiverNote(getReceiverIdleNote());
    receiver.lastDecoder = "Camera unavailable";
    updateReceiverDiagnostics(true);
  }
}

function stopReceiverCamera() {
  if (receiver.scanFrameId) {
    cancelAnimationFrame(receiver.scanFrameId);
    receiver.scanFrameId = 0;
  }

  if (receiver.stream) {
    receiver.stream.getTracks().forEach((track) => track.stop());
    receiver.stream = null;
  }

  elements.video.srcObject = null;
  elements.cameraButton.disabled = false;
  elements.stopCameraButton.disabled = true;
  if (!receiver.header && receiver.chunks.size === 0) {
    setReceiverStatus("Waiting");
  } else if (!elements.downloadLink.classList.contains("hidden")) {
    setReceiverStatus("Ready");
  } else {
    setReceiverStatus("Paused");
  }

  if (!receiver.stream && receiver.finalizeState !== "verified") {
    receiver.lastDecoder = receiver.chunks.size ? "Camera paused" : "Camera offline";
  }

  updateReceiverDiagnostics(true);
}

function scheduleScan() {
  receiver.scanFrameId = requestAnimationFrame(scanLoop);
}

async function scanLoop() {
  if (receiver.scanBusy) {
    scheduleScan();
    return;
  }

  if (!receiver.stream || elements.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    scheduleScan();
    return;
  }

  receiver.scanBusy = true;

  try {
    const decodedText = await decodeQrFrame();
    if (decodedText) {
      handleDecodedFrame(decodedText);
    } else {
      maybeRefreshReceiverDiagnostics();
    }
  } finally {
    receiver.scanBusy = false;
    if (receiver.stream) {
      scheduleScan();
    }
  }
}

async function decodeQrFrame() {
  const video = elements.video;
  const canvas = elements.canvas;
  const width = video.videoWidth;
  const height = video.videoHeight;

  if (!width || !height) {
    return null;
  }

  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(video, 0, 0, width, height);
  receiver.scanAttempts += 1;
  receiver.lastDecoder = "Sampling live frames";

  if ("BarcodeDetector" in window) {
    try {
      if (!decodeQrFrame.detector) {
        decodeQrFrame.detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      }
      const barcodes = await decodeQrFrame.detector.detect(canvas);
      if (barcodes[0]?.rawValue) {
        receiver.decodedFrameCount += 1;
        receiver.lastDecoder = "BarcodeDetector matched";
        maybeRefreshReceiverDiagnostics(true);
        return barcodes[0].rawValue;
      }
    } catch (error) {
      // Ignore and fall through to jsQR.
    }
  }

  const image = context.getImageData(0, 0, width, height);
  const code = jsQR(image.data, image.width, image.height, {
    inversionAttempts: "dontInvert",
  });

  if (code?.data) {
    receiver.decodedFrameCount += 1;
    receiver.lastDecoder = "jsQR matched";
    maybeRefreshReceiverDiagnostics(true);
    return code.data;
  }

  return null;
}

function handleDecodedFrame(decodedText) {
  const parsed = parseFrame(decodedText);
  if (!parsed) {
    receiver.ignoredFrameCount += 1;
    receiver.lastDecoder = "Non-Beam QR ignored";
    updateReceiverDiagnostics(true);
    return;
  }

  if (!receiver.activeSessionId) {
    receiver.activeSessionId = parsed.sessionId;
  }

  if (receiver.activeSessionId !== parsed.sessionId) {
    receiver.rejectedCount += 1;
    receiver.lastDecoder = "Foreign session ignored";
    updateReceiverSummary();
    return;
  }

  receiver.acceptedFrameCount += 1;

  if (parsed.type === "header") {
    receiver.header = parsed.header;
    receiver.expectedChunks = parsed.header.totalChunks;
    receiver.lastDecoder = "Header accepted";
    updateReceiverSummary();
    void maybeFinalizeTransfer();
    return;
  }

  if (parsed.type === "content") {
    if (receiver.expectedChunks !== null && parsed.totalChunks !== receiver.expectedChunks) {
      receiver.rejectedCount += 1;
      receiver.lastDecoder = "Inconsistent chunk count ignored";
      updateReceiverSummary();
      return;
    }

    receiver.expectedChunks = parsed.totalChunks;

    const existingChecksum = receiver.chunkChecksums.get(parsed.index);
    if (existingChecksum === parsed.checksum) {
      receiver.duplicateCount += 1;
      receiver.lastDecoder = "Duplicate chunk ignored";
      updateReceiverSummary();
      return;
    }

    receiver.chunkChecksums.set(parsed.index, parsed.checksum);
    receiver.chunks.set(parsed.index, parsed.bytes);
    receiver.lastDecoder = `Stored chunk ${parsed.index + 1}`;
    updateReceiverSummary();
    void maybeFinalizeTransfer();
    return;
  }

  if (parsed.type === "end") {
    receiver.lastDecoder = "End frame seen";
    updateReceiverSummary();
  }
}

function parseFrame(text) {
  if (!text.startsWith("BT1|")) {
    return null;
  }

  const parts = text.split("|");
  if (parts.length < 4) {
    return null;
  }

  const frameType = parts[1];
  const sessionId = parts[2];

  if (frameType === "H" && parts[3]) {
    try {
      const header = JSON.parse(base64UrlDecodeText(parts[3]));
      return {
        type: "header",
        sessionId,
        header: {
          fileName: header.n || "beam-this.bin",
          mimeType: header.m || "application/octet-stream",
          size: Number(header.s) || 0,
          totalChunks: Number(header.t) || 0,
          sha256: String(header.h || ""),
          chunkBytes: Number(header.c) || DEFAULT_CHUNK_BYTES,
        },
      };
    } catch (error) {
      return null;
    }
  }

  if (frameType === "C" && parts.length >= 7) {
    try {
      const index = parseInt(parts[3], 36);
      const totalChunks = parseInt(parts[4], 36);
      const checksum = parts[5];
      const bytes = base64UrlDecodeBytes(parts[6]);

      if (!Number.isInteger(index) || !Number.isInteger(totalChunks)) {
        return null;
      }

      const verifiedChecksum = adler32(bytes).toString(16).padStart(8, "0");
      if (verifiedChecksum !== checksum) {
        return null;
      }

      return {
        type: "content",
        sessionId,
        index,
        totalChunks,
        checksum,
        bytes,
      };
    } catch (error) {
      return null;
    }
  }

  if (frameType === "E" && parts[3]) {
    return {
      type: "end",
      sessionId,
      sha256: parts[3],
    };
  }

  return null;
}

async function maybeFinalizeTransfer() {
  if (!receiver.header || receiver.expectedChunks === null) {
    return;
  }

  if (receiver.finalizeBusy || receiver.finalizeState === "verified" || receiver.finalizeState === "failed") {
    return;
  }

  if (receiver.chunks.size !== receiver.expectedChunks) {
    return;
  }

  const orderedChunks = [];
  for (let index = 0; index < receiver.expectedChunks; index += 1) {
    const chunk = receiver.chunks.get(index);
    if (!chunk) {
      return;
    }
    orderedChunks.push(chunk);
  }

  receiver.finalizeBusy = true;

  try {
    receiver.finalizeState = "assembling";
    receiver.finalizeDetail = `All ${receiver.expectedChunks} chunks captured. Rebuilding "${receiver.header.fileName}".`;
    updateReceiverSummary();

    const bytes = mergeChunks(orderedChunks, receiver.header.size);
    receiver.finalizeState = "hashing";
    receiver.finalizeDetail = `Byte stream rebuilt. Calculating SHA-256 for "${receiver.header.fileName}".`;
    updateReceiverSummary();
    const sha256 = await digestSha256Hex(bytes);

    if (sha256 !== receiver.header.sha256) {
      receiver.finalizeState = "failed";
      receiver.finalizeDetail = "The rebuilt file hash did not match the sender hash.";
      setReceiverStatus("Checksum failed");
      setReceiverSummary("All chunks were seen, but the rebuilt file hash did not match the sender hash. Reset and rescan.");
      setReceiverNote("A frame was likely misread in motion or glare. Reset the receiver and scan the loop again.");
      receiver.lastSummary = elements.receiverSummary.textContent || "";
      updateReceiverDiagnostics(true);
      return;
    }

    if (receiver.objectUrl) {
      URL.revokeObjectURL(receiver.objectUrl);
    }

    const blob = new Blob([bytes], { type: receiver.header.mimeType });
    receiver.objectUrl = URL.createObjectURL(blob);
    elements.downloadLink.href = receiver.objectUrl;
    elements.downloadLink.download = receiver.header.fileName;
    elements.downloadLink.classList.remove("hidden");
    receiver.finalizeState = "verified";
    receiver.finalizeDetail = `SHA-256 matched. "${receiver.header.fileName}" is ready to download.`;
    setReceiverStatus("Ready");
    setReceiverSummary(
      `Transfer complete. Rebuilt "${receiver.header.fileName}" (${formatBytes(receiver.header.size)}) with a verified SHA-256 hash.`
    );
    receiver.lastSummary = elements.receiverSummary.textContent || "";
    setReceiverNote("Download is ready. The receiver can be reset to scan another transfer.");
    setReceiverProgress(100, receiver.expectedChunks, receiver.expectedChunks);
    updateReceiverDiagnostics(true);
    stopReceiverCamera();
  } finally {
    receiver.finalizeBusy = false;
  }
}

function resetReceiverState() {
  stopReceiverCamera();

  receiver.activeSessionId = null;
  receiver.expectedChunks = null;
  receiver.header = null;
  receiver.chunks.clear();
  receiver.chunkChecksums.clear();
  receiver.duplicateCount = 0;
  receiver.rejectedCount = 0;
  receiver.ignoredFrameCount = 0;
  receiver.lastSummary = "";
  receiver.scanAttempts = 0;
  receiver.decodedFrameCount = 0;
  receiver.acceptedFrameCount = 0;
  receiver.lastDecoder = "Camera offline";
  receiver.finalizeState = "idle";
  receiver.finalizeDetail = "Waiting for enough chunks to rebuild the file.";
  receiver.finalizeBusy = false;
  receiver.lastUiRefreshAt = 0;

  if (receiver.objectUrl) {
    URL.revokeObjectURL(receiver.objectUrl);
    receiver.objectUrl = null;
  }

  elements.downloadLink.removeAttribute("href");
  elements.downloadLink.classList.add("hidden");
  setReceiverStatus("Waiting");
  setReceiverSummary(getReceiverIdleSummary());
  setReceiverNote(getReceiverIdleNote());
  setReceiverProgress(0, 0, null);
  updateReceiverDiagnostics(true);
}

function updateReceiverSummary() {
  const captured = receiver.chunks.size;
  const expected = receiver.expectedChunks;
  const percentage = expected ? (captured / expected) * 100 : 0;

  setReceiverProgress(percentage, captured, expected);

  let summary = "";
  if (!receiver.activeSessionId) {
    receiver.finalizeDetail = "Waiting for the first valid Beam This frame.";
    summary = "Camera live. Waiting for the first valid Beam This frame.";
    setReceiverNote("The receiver is sampling the camera feed and will lock onto the first valid session it sees.");
  } else if (!receiver.header) {
    receiver.finalizeDetail = "Session locked. Waiting for the header frame before verification can be prepared.";
    summary = `Locked to session ${receiver.activeSessionId}. Captured ${captured}${expected ? ` / ${expected}` : ""} content chunks and waiting for the header frame.`;
    setReceiverNote("Keep scanning. The header frame carries the file name, size, and hash needed to finish the transfer.");
  } else if (receiver.finalizeState === "assembling" || receiver.finalizeState === "hashing") {
    summary = receiver.finalizeDetail;
    setReceiverNote("All unique chunks are present. Hold steady while the receiver rebuilds and verifies the file.");
  } else {
    summary = `Receiving "${receiver.header.fileName}". Captured ${captured} of ${receiver.header.totalChunks} chunks. Duplicates ignored: ${receiver.duplicateCount}.`;
    const remaining = Math.max(receiver.header.totalChunks - captured, 0);
    receiver.finalizeDetail = remaining
      ? `${remaining} more unique chunk${remaining === 1 ? "" : "s"} required before rebuild and hash verification can begin.`
      : "All chunks captured. Verification is starting.";
    setReceiverNote(
      remaining
        ? `${remaining} unique chunk${remaining === 1 ? "" : "s"} remaining before verification can begin.`
        : "All chunks captured. Verification is starting."
    );
  }

  if (receiver.rejectedCount > 0) {
    summary += ` Rejected ${receiver.rejectedCount} frame${receiver.rejectedCount === 1 ? "" : "s"} from other sessions or inconsistent totals.`;
  }

  if (summary !== receiver.lastSummary) {
    receiver.lastSummary = summary;
    setReceiverSummary(summary);
  }

  updateReceiverDiagnostics(true);
}

function maybeRefreshReceiverDiagnostics(force = false) {
  const now = performance.now();
  if (!force && now - receiver.lastUiRefreshAt < SCAN_UI_REFRESH_MS) {
    return;
  }

  receiver.lastUiRefreshAt = now;
  updateReceiverDiagnostics();
}

function updateReceiverDiagnostics() {
  const captured = receiver.chunks.size;
  const expected = receiver.expectedChunks;
  const scanPassLabel = `${receiver.scanAttempts} scan pass${receiver.scanAttempts === 1 ? "" : "es"}`;
  const decodedLabel = `${receiver.decodedFrameCount} decoded QR frame${receiver.decodedFrameCount === 1 ? "" : "s"}`;
  const acceptedLabel = `${receiver.acceptedFrameCount} accepted Beam This frame${receiver.acceptedFrameCount === 1 ? "" : "s"}`;

  let scanValue = "Camera offline";
  let scanCopy = "No scan passes yet.";
  if (receiver.stream) {
    scanValue = "Camera live";
    scanCopy = `${scanPassLabel}. ${decodedLabel}. ${acceptedLabel}. Latest activity: ${receiver.lastDecoder}.`;
  } else if (receiver.scanAttempts) {
    scanValue = "Camera paused";
    scanCopy = `${scanPassLabel} completed before pause. ${decodedLabel}. ${acceptedLabel}. Latest activity: ${receiver.lastDecoder}.`;
  }

  let sessionValue = "Waiting for session";
  let sessionCopy = "The receiver will lock onto the first valid stream it sees.";
  if (receiver.activeSessionId && !receiver.header) {
    sessionValue = `Session ${receiver.activeSessionId}`;
    sessionCopy = "Session locked. Waiting for the header frame with file metadata and final hash.";
  } else if (receiver.header) {
    sessionValue = `Session ${receiver.activeSessionId}`;
    sessionCopy = `${receiver.header.fileName} • ${formatBytes(receiver.header.size)} • ${receiver.header.totalChunks} chunks expected.`;
  }

  let chunkValue = `${captured} unique chunks`;
  if (expected) {
    chunkValue = `${captured} / ${expected} stored`;
  }
  const chunkCopy = [
    `${receiver.duplicateCount} duplicate${receiver.duplicateCount === 1 ? "" : "s"} ignored`,
    `${receiver.rejectedCount} foreign/inconsistent frame${receiver.rejectedCount === 1 ? "" : "s"}`,
    `${receiver.ignoredFrameCount} non-Beam QR code${receiver.ignoredFrameCount === 1 ? "" : "s"}`,
  ].join(" • ");

  const verificationDetail = getReceiverVerificationDetail();

  elements.scanDetailValue.textContent = scanValue;
  elements.scanDetailCopy.textContent = scanCopy;
  elements.sessionDetailValue.textContent = sessionValue;
  elements.sessionDetailCopy.textContent = sessionCopy;
  elements.chunkDetailValue.textContent = chunkValue;
  elements.chunkDetailCopy.textContent = chunkCopy;
  elements.verificationDetailValue.textContent = verificationDetail.value;
  elements.verificationDetailCopy.textContent = verificationDetail.copy;

  if (!receiver.stream && !receiver.scanAttempts) {
    setReceiverStage(elements.scanStageBadge, elements.scanStageCopy, "Idle", "idle", "Start the camera to begin sampling live frames.");
  } else if (receiver.stream) {
    setReceiverStage(
      elements.scanStageBadge,
      elements.scanStageCopy,
      "Scanning",
      "active",
      `${scanPassLabel} completed so far. ${decodedLabel}. ${acceptedLabel}. Latest activity: ${receiver.lastDecoder}.`
    );
  } else {
    setReceiverStage(
      elements.scanStageBadge,
      elements.scanStageCopy,
      "Paused",
      "active",
      `${scanPassLabel} completed before the camera stopped. ${acceptedLabel}. Latest activity: ${receiver.lastDecoder}.`
    );
  }

  if (!receiver.activeSessionId) {
    setReceiverStage(
      elements.headerStageBadge,
      elements.headerStageCopy,
      "Waiting",
      "idle",
      "No valid Beam This frame has been accepted yet."
    );
  } else if (!receiver.header) {
    setReceiverStage(
      elements.headerStageBadge,
      elements.headerStageCopy,
      "Locked",
      "active",
      `Locked to session ${receiver.activeSessionId}. Waiting for the header frame to reveal file metadata.`
    );
  } else {
    setReceiverStage(
      elements.headerStageBadge,
      elements.headerStageCopy,
      "Ready",
      "done",
      `Header accepted for "${receiver.header.fileName}" with ${receiver.header.totalChunks} expected chunk${receiver.header.totalChunks === 1 ? "" : "s"}.`
    );
  }

  if (!expected) {
    setReceiverStage(
      elements.chunkStageBadge,
      elements.chunkStageCopy,
      "Waiting",
      "idle",
      "Chunk storage begins as soon as content frames appear and the total can be trusted."
    );
  } else if (captured < expected) {
    setReceiverStage(
      elements.chunkStageBadge,
      elements.chunkStageCopy,
      "Collecting",
      "active",
      `${captured} of ${expected} unique chunks stored. ${receiver.duplicateCount} duplicates ignored so far.`
    );
  } else {
    setReceiverStage(
      elements.chunkStageBadge,
      elements.chunkStageCopy,
      "Complete",
      "done",
      `All ${expected} unique chunks are stored and ready for rebuild.`
    );
  }

  if (verificationDetail.stageState === "done") {
    setReceiverStage(elements.verifyStageBadge, elements.verifyStageCopy, verificationDetail.badge, "done", verificationDetail.copy);
  } else if (verificationDetail.stageState === "error") {
    setReceiverStage(elements.verifyStageBadge, elements.verifyStageCopy, verificationDetail.badge, "error", verificationDetail.copy);
  } else if (verificationDetail.stageState === "active") {
    setReceiverStage(elements.verifyStageBadge, elements.verifyStageCopy, verificationDetail.badge, "active", verificationDetail.copy);
  } else {
    setReceiverStage(elements.verifyStageBadge, elements.verifyStageCopy, verificationDetail.badge, "idle", verificationDetail.copy);
  }
}

function getReceiverVerificationDetail() {
  switch (receiver.finalizeState) {
    case "assembling":
      return {
        value: "Rebuilding file",
        copy: receiver.finalizeDetail,
        badge: "Rebuilding",
        stageState: "active",
      };
    case "hashing":
      return {
        value: "Checking SHA-256",
        copy: receiver.finalizeDetail,
        badge: "Hashing",
        stageState: "active",
      };
    case "verified":
      return {
        value: "Verification passed",
        copy: receiver.finalizeDetail,
        badge: "Verified",
        stageState: "done",
      };
    case "failed":
      return {
        value: "Verification failed",
        copy: receiver.finalizeDetail,
        badge: "Failed",
        stageState: "error",
      };
    default:
      if (!receiver.header) {
        return {
          value: "Waiting to rebuild",
          copy: "The receiver needs the header and every unique chunk before integrity checks can begin.",
          badge: "Pending",
          stageState: "idle",
        };
      }

      return {
        value: "Waiting for final chunk",
        copy: receiver.finalizeDetail,
        badge: "Pending",
        stageState: "idle",
      };
  }
}

function setReceiverStage(badgeElement, copyElement, badgeText, state, copyText) {
  badgeElement.textContent = badgeText;
  if (state === "idle") {
    badgeElement.removeAttribute("data-stage-state");
  } else {
    badgeElement.dataset.stageState = state;
  }
  copyElement.textContent = copyText;
}

function setReceiverProgress(percentage, captured, expected) {
  elements.progressBar.style.width = `${Math.max(0, Math.min(100, percentage))}%`;
  if (expected === null) {
    if (receiver.activeSessionId) {
      elements.progressLabel.textContent = `${captured} unique chunks`;
      elements.progressCount.textContent = "Header pending";
      return;
    }

    elements.progressLabel.textContent = "No active session";
    elements.progressCount.textContent = "0%";
    return;
  }

  elements.progressLabel.textContent = expected
    ? `${captured} / ${expected} unique chunks`
    : `${captured} unique chunks`;
  elements.progressCount.textContent = `${Math.round(percentage)}%`;
}

function setSenderSummary(text) {
  elements.senderSummary.innerHTML = `<p>${escapeHtml(text)}</p>`;
}

function setReceiverSummary(text) {
  elements.receiverSummary.innerHTML = `<p>${escapeHtml(text)}</p>`;
}

function setSenderStatus(text) {
  elements.senderStatusPill.textContent = text;
}

function setReceiverStatus(text) {
  elements.receiverStatusPill.textContent = text;
}

function setSenderNote(text) {
  elements.senderNote.textContent = text;
}

function setReceiverNote(text) {
  elements.receiverNote.textContent = text;
}

function isIosChrome() {
  const userAgent = navigator.userAgent || "";
  return /CriOS/i.test(userAgent) && /iPad|iPhone|iPod/i.test(userAgent);
}

function getReceiverIdleSummary() {
  if (isIosChrome()) {
    return "Chrome on iPhone and iPad does not reliably allow camera access for this receiver. Open this page in Safari to scan the sender screen.";
  }

  if (!window.isSecureContext) {
    return "Camera access requires HTTPS or localhost. Open Beam This from a secure origin, then grant camera access.";
  }

  return "Grant camera access and point the device at the sender’s screen.";
}

function getReceiverIdleNote() {
  if (isIosChrome()) {
    return "Safari is the supported receiver browser on iPhone and iPad for live scanning.";
  }

  return "For the most reliable scan, keep both screens bright and steady.";
}

function getUnsupportedCameraSummary() {
  if (isIosChrome()) {
    return "Chrome on iPhone and iPad does not expose a usable live camera stream here. Open Beam This in Safari instead.";
  }

  if (!window.isSecureContext) {
    return "This page is not running in a secure context, so the browser will not expose camera access. Use HTTPS or localhost.";
  }

  return "This browser does not expose camera access via getUserMedia.";
}

function getCameraFailureHelp() {
  if (isIosChrome()) {
    return "Open Beam This in Safari on the same device and try again.";
  }

  if (!window.isSecureContext) {
    return "Use HTTPS or localhost, then try again.";
  }

  return "";
}

function buildSenderSummary(file, totalFrames, chunkCount, intervalMs, chunkBytes) {
  const loopSeconds = ((totalFrames * intervalMs) / 1000).toFixed(1);
  return [
    `${file.name}`,
    `${formatBytes(file.size)} split into ${chunkCount} content chunks`,
    `${chunkBytes} raw bytes per QR payload`,
    `${totalFrames} total frames per loop`,
    `about ${loopSeconds}s for one full pass`,
  ].join(" • ");
}

function chunkBytes(bytes, chunkSize) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.slice(offset, offset + chunkSize));
  }
  return chunks;
}

function mergeChunks(chunks, expectedSize) {
  const merged = new Uint8Array(expectedSize);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function createSessionId() {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return random[0].toString(36).slice(0, 8);
}

async function digestSha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function base64UrlEncodeText(text) {
  return base64UrlEncodeBytes(textEncoder.encode(text));
}

function base64UrlDecodeText(encoded) {
  return textDecoder.decode(base64UrlDecodeBytes(encoded));
}

function base64UrlEncodeBytes(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return base64UrlFromBinary(binary);
}

function base64UrlDecodeBytes(encoded) {
  const binary = binaryFromBase64Url(encoded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function base64UrlFromBinary(binary) {
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function binaryFromBase64Url(encoded) {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  return atob(padded);
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    a = (a + bytes[index]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function trimFileName(fileName) {
  return fileName.length > 120 ? `${fileName.slice(0, 117)}...` : fileName;
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}
