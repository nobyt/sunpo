import {
  DIMENSION_COLORS,
  computeLabelGeometry,
  exportAnnotatedBlob,
  formatDimensionText,
  getColorSpec,
  hitTestDimensions,
  renderScene
} from './renderer.js';
import {
  createThumbnailDataUrl,
  deleteProject,
  getProject,
  listProjects,
  saveProject
} from './storage.js';

// ============================================================================
// Application State
// ============================================================================
const state = {
  view: 'welcome', // 'welcome' | 'editor'
  projectId: null,
  projectTitle: '新しい写真メモ',
  imageBlob: null,
  img: null,

  camera: { x: 0, y: 0, scale: 1, fitScale: 1 },

  mode: 'select', // 'select' (default move/select) | 'draw' (one-shot add dimension)
  snapEnabled: false,
  loupeEnabled: true,
  defaultColor: 'amber',
  defaultCap: 'arrow',
  defaultUnit: 'cm',
  fontScale: 1.0,
  lineScale: 1.0,

  dimensions: [],
  selectedId: null,
  draftDim: null,
  pendingStart: null, // { x, y } in image coordinates for click-click workflow

  loupe: { active: false, screenX: 0, screenY: 0, imgX: 0, imgY: 0, snapLabel: '' },

  history: [],
  historyIndex: -1,
  saveTimer: null,
  deferredInstallPrompt: null,
  cameraStream: null
};

// Interaction state
const interaction = {
  pointers: new Map(),
  isPinching: false,
  pinchStartDist: 0,
  pinchStartScale: 1,
  pinchStartMid: { x: 0, y: 0 },
  pinchStartCam: { x: 0, y: 0 },

  activeAction: null, // 'draw' | 'pan' | 'drag-start' | 'drag-end' | 'drag-label' | 'place-second'
  targetDimId: null,
  pointerId: null,
  downScreen: { x: 0, y: 0 },
  downImg: { x: 0, y: 0 },
  downCam: { x: 0, y: 0 },
  hasMoved: false,
  spacePressed: false,
  shiftPressed: false,
  didMutateHandle: false
};

// ============================================================================
// DOM References
// ============================================================================
const $ = (id) => document.getElementById(id);

const els = {
  cameraInput: $('cameraInput'),
  galleryInput: $('galleryInput'),
  homeBtn: $('homeBtn'),
  projectTitleWrap: $('projectTitleWrap'),
  projectTitleInput: $('projectTitleInput'),
  saveStatus: $('saveStatus'),
  installPwaBtn: $('installPwaBtn'),
  editorTopActions: $('editorTopActions'),
  undoBtn: $('undoBtn'),
  redoBtn: $('redoBtn'),
  newPhotoBtn: $('newPhotoBtn'),
  exportBtn: $('exportBtn'),

  welcomeScreen: $('welcomeScreen'),
  welcomeCameraBtn: $('welcomeCameraBtn'),
  welcomeGalleryBtn: $('welcomeGalleryBtn'),
  welcomeSampleBtn: $('welcomeSampleBtn'),
  recentProjectsSection: $('recentProjectsSection'),
  recentCount: $('recentCount'),
  recentProjectsGrid: $('recentProjectsGrid'),

  editorWorkspace: $('editorWorkspace'),
  canvas: $('mainCanvas'),
  canvasHint: $('canvasHint'),
  canvasHintText: $('canvasHintText'),
  cancelPendingBtn: $('cancelPendingBtn'),

  zoomOutBtn: $('zoomOutBtn'),
  zoomResetBtn: $('zoomResetBtn'),
  zoomInBtn: $('zoomInBtn'),

  modeDrawBtn: $('modeDrawBtn'),
  snapToggleBtn: $('snapToggleBtn'),
  loupeToggleBtn: $('loupeToggleBtn'),
  styleBtn: $('styleBtn'),
  activeColorDot: $('activeColorDot'),
  listToggleBtn: $('listToggleBtn'),
  dimCountBadge: $('dimCountBadge'),

  stylePopover: $('stylePopover'),
  defaultColorSwatches: $('defaultColorSwatches'),
  defaultCapButtons: $('defaultCapButtons'),
  fontScaleRange: $('fontScaleRange'),
  fontScaleValue: $('fontScaleValue'),
  fontScalePresets: $('fontScalePresets'),
  lineScaleRange: $('lineScaleRange'),
  lineScaleValue: $('lineScaleValue'),

  dimEditorPopover: $('dimEditorPopover'),
  closeDimEditorBtn: $('closeDimEditorBtn'),
  dimValueInput: $('dimValueInput'),
  unitChips: $('unitChips'),
  dimNoteInput: $('dimNoteInput'),
  quickNoteChips: $('quickNoteChips'),
  itemColorSwatches: $('itemColorSwatches'),
  itemCapButtons: $('itemCapButtons'),
  itemFontScaleRange: $('itemFontScaleRange'),
  itemFontScaleValue: $('itemFontScaleValue'),
  itemFontDecBtn: $('itemFontDecBtn'),
  itemFontIncBtn: $('itemFontIncBtn'),
  deleteDimBtn: $('deleteDimBtn'),
  confirmDimBtn: $('confirmDimBtn'),

  dimListDrawer: $('dimListDrawer'),
  clearAllDimsBtn: $('clearAllDimsBtn'),
  closeListDrawerBtn: $('closeListDrawerBtn'),
  dimListBody: $('dimListBody'),

  photoSourceModal: $('photoSourceModal'),
  closePhotoSourceModal: $('closePhotoSourceModal'),
  modalCameraBtn: $('modalCameraBtn'),
  modalGalleryBtn: $('modalGalleryBtn'),
  modalSampleBtn: $('modalSampleBtn'),

  liveCameraModal: $('liveCameraModal'),
  cameraVideo: $('cameraVideo'),
  cameraCancelBtn: $('cameraCancelBtn'),
  cameraShutterBtn: $('cameraShutterBtn'),
  cameraNativeFallbackBtn: $('cameraNativeFallbackBtn'),

  dropOverlay: $('dropOverlay'),
  toast: $('toast')
};

// ============================================================================
// Utilities
// ============================================================================
function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

let toastTimeout = null;
function showToast(msg, duration = 2400) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, duration);
}

function cloneDimensions(dims) {
  return dims.map((d) => ({ ...d }));
}

function screenToImage(sx, sy) {
  return {
    x: (sx - state.camera.x) / state.camera.scale,
    y: (sy - state.camera.y) / state.camera.scale
  };
}

function imageToScreen(ix, iy) {
  return {
    x: ix * state.camera.scale + state.camera.x,
    y: iy * state.camera.scale + state.camera.y
  };
}

function clampToImage(pt) {
  if (!state.img) return pt;
  return {
    x: Math.max(0, Math.min(state.img.naturalWidth, pt.x)),
    y: Math.max(0, Math.min(state.img.naturalHeight, pt.y))
  };
}

function applyAngleSnap(anchor, target) {
  const shouldSnap = state.snapEnabled || interaction.shiftPressed;
  if (!shouldSnap) return { x: target.x, y: target.y, snapLabel: '' };

  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: target.x, y: target.y, snapLabel: '' };

  const rawAngle = Math.atan2(dy, dx);
  const step = Math.PI / 4; // 45-deg increments (0, 45, 90, 135, 180...)
  const snappedAngle = Math.round(rawAngle / step) * step;
  const deg = ((Math.round((snappedAngle * 180) / Math.PI) % 180) + 180) % 180;

  let snapLabel = `${deg}°`;
  if (deg === 0) snapLabel = '0° 水平';
  else if (deg === 90) snapLabel = '90° 垂直';
  else if (deg === 45 || deg === 135) snapLabel = `${deg}° 斜め`;

  const snapped = clampToImage({
    x: anchor.x + Math.cos(snappedAngle) * dist,
    y: anchor.y + Math.sin(snappedAngle) * dist
  });

  return { x: snapped.x, y: snapped.y, snapLabel };
}

// ============================================================================
// Rendering & Camera
// ============================================================================
let rafScheduled = false;
function requestRender() {
  if (rafScheduled) return;
  rafScheduled = true;
  requestAnimationFrame(() => {
    rafScheduled = false;
    if (state.view === 'editor') {
      renderScene(els.canvas, state);
      updateZoomReadout();
    }
  });
}

function fitImageToView() {
  if (!state.img) return;
  const w = els.canvas.clientWidth;
  const h = els.canvas.clientHeight;
  if (!w || !h) return;

  const padX = w < 600 ? 24 : 56;
  const padTop = 34;
  const padBottom = w < 600 ? 116 : 96;
  const availW = Math.max(100, w - padX * 2);
  const availH = Math.max(100, h - padTop - padBottom);

  const scale = Math.min(availW / state.img.naturalWidth, availH / state.img.naturalHeight);
  state.camera.fitScale = scale;
  state.camera.scale = scale;
  state.camera.x = (w - state.img.naturalWidth * scale) / 2;
  state.camera.y = padTop + (availH - state.img.naturalHeight * scale) / 2;
  requestRender();
}

function setZoomAroundPoint(newScale, screenX, screenY) {
  if (!state.img) return;
  const minScale = Math.max(0.08, state.camera.fitScale * 0.5);
  const maxScale = Math.max(10, state.camera.fitScale * 10);
  const clamped = Math.max(minScale, Math.min(maxScale, newScale));

  const imgPt = screenToImage(screenX, screenY);
  state.camera.scale = clamped;
  state.camera.x = screenX - imgPt.x * clamped;
  state.camera.y = screenY - imgPt.y * clamped;
  requestRender();
}

function updateZoomReadout() {
  const pct = Math.round((state.camera.scale / Math.max(state.camera.fitScale, 0.001)) * 100);
  els.zoomResetBtn.textContent = `${pct}%`;
}

// ============================================================================
// History (Undo / Redo) & Persistence
// ============================================================================
function pushHistory(skipSave = false) {
  const snapshot = cloneDimensions(state.dimensions);
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(snapshot);
  if (state.history.length > 60) {
    state.history.shift();
  }
  state.historyIndex = state.history.length - 1;
  updateHistoryButtons();
  updateDimListUI();
  if (!skipSave) {
    scheduleAutoSave();
  }
}

function updateHistoryButtons() {
  els.undoBtn.disabled = state.historyIndex <= 0;
  els.redoBtn.disabled = state.historyIndex >= state.history.length - 1;
}

function undo() {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  state.dimensions = cloneDimensions(state.history[state.historyIndex]);
  if (state.selectedId && !state.dimensions.some((d) => d.id === state.selectedId)) {
    closeDimEditor();
    state.selectedId = null;
  }
  updateHistoryButtons();
  updateDimListUI();
  scheduleAutoSave();
  requestRender();
}

function redo() {
  if (state.historyIndex >= state.history.length - 1) return;
  state.historyIndex += 1;
  state.dimensions = cloneDimensions(state.history[state.historyIndex]);
  updateHistoryButtons();
  updateDimListUI();
  scheduleAutoSave();
  requestRender();
}

function scheduleAutoSave() {
  if (!state.projectId || !state.imageBlob || !state.img) return;
  els.saveStatus.textContent = '保存中…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    try {
      const thumbnail = createThumbnailDataUrl(state.img);
      await saveProject({
        id: state.projectId,
        title: state.projectTitle.trim() || '写真メモ',
        imageBlob: state.imageBlob,
        thumbnail,
        dimensions: cloneDimensions(state.dimensions),
        fontScale: state.fontScale,
        lineScale: state.lineScale
      });
      els.saveStatus.textContent = '保存済み';
    } catch (err) {
      console.error('Auto-save failed:', err);
      els.saveStatus.textContent = 'ローカル保存エラー';
    }
  }, 400);
}

async function refreshRecentProjects() {
  try {
    const projects = await listProjects();
    if (!projects.length) {
      els.recentProjectsSection.classList.add('hidden');
      return;
    }

    els.recentProjectsSection.classList.remove('hidden');
    els.recentCount.textContent = `${projects.length} 件`;
    els.recentProjectsGrid.innerHTML = '';

    for (const proj of projects) {
      const card = document.createElement('div');
      card.className = 'recent-item';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;

      const date = new Date(proj.updatedAt || Date.now());
      const dateStr = `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      const count = (proj.dimensions || []).length;

      card.innerHTML = `
        <img class="recent-thumb" src="${proj.thumbnail || ''}" alt="" loading="lazy" />
        <div class="recent-meta">
          <div class="recent-name"></div>
          <div class="recent-sub">${count} 箇所 ・ ${dateStr}</div>
        </div>
        <button class="recent-delete-btn" title="このプロジェクトを削除" aria-label="削除">✕</button>
      `;
      card.querySelector('.recent-name').textContent = proj.title || '写真メモ';

      card.addEventListener('click', (e) => {
        if (e.target.closest('.recent-delete-btn')) return;
        openSavedProject(proj.id);
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openSavedProject(proj.id);
        }
      });

      card.querySelector('.recent-delete-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteProject(proj.id);
        showToast('プロジェクトを削除しました');
        refreshRecentProjects();
      });

      els.recentProjectsGrid.appendChild(card);
    }
  } catch (err) {
    console.error('Failed to list projects:', err);
  }
}

// ============================================================================
// Loading Photos & Switching Views
// ============================================================================
function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

async function openEditorWithBlob(blob, options = {}) {
  try {
    const img = await loadImageFromBlob(blob);
    const legacyScale = typeof options.labelScale === 'number' ? options.labelScale : 1.0;
    state.projectId = options.id || uid();
    state.projectTitle = options.title || generateDefaultTitle();
    state.imageBlob = blob;
    state.img = img;
    state.dimensions = cloneDimensions(options.dimensions || []);
    state.fontScale = typeof options.fontScale === 'number' ? options.fontScale : legacyScale;
    state.lineScale = typeof options.lineScale === 'number' ? options.lineScale : legacyScale;
    state.selectedId = null;
    state.draftDim = null;
    state.pendingStart = null;
    state.history = [];
    state.historyIndex = -1;

    els.projectTitleInput.value = state.projectTitle;
    syncGlobalScaleUI();
    els.saveStatus.textContent = '保存済み';

    switchView('editor');
    closeDimEditor();
    closeStylePopover();
    setMode('select');
    updateCanvasHint();

    // Wait a frame so canvas has layout dimensions before fitting
    requestAnimationFrame(() => {
      fitImageToView();
      pushHistory(Boolean(options.skipInitialSave));
      if (!options.skipInitialSave) {
        scheduleAutoSave();
      }
    });
  } catch (err) {
    console.error(err);
    showToast('写真の読み込みに失敗しました');
  }
}

function generateDefaultTitle() {
  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  return `家具メモ ${m}/${d}`;
}

async function openSavedProject(id) {
  const proj = await getProject(id);
  if (!proj || !proj.imageBlob) {
    showToast('プロジェクトデータが見つかりませんでした');
    return;
  }
  await openEditorWithBlob(proj.imageBlob, {
    id: proj.id,
    title: proj.title,
    dimensions: proj.dimensions || [],
    fontScale: proj.fontScale,
    lineScale: proj.lineScale,
    labelScale: proj.labelScale,
    skipInitialSave: true
  });
}

async function loadSamplePhoto() {
  try {
    const res = await fetch('./assets/sample-room.jpg');
    const blob = await res.blob();
    const img = await loadImageFromBlob(blob);
    const w = img.naturalWidth;
    const h = img.naturalHeight;

    // Pre-place two realistic example furniture dimensions on the sample room
    const sampleDims = [
      {
        id: uid(),
        x1: Math.round(w * 0.312),
        y1: Math.round(h * 0.578),
        x2: Math.round(w * 0.688),
        y2: Math.round(h * 0.578),
        value: '180',
        unit: 'cm',
        note: 'サイドボード幅',
        color: 'amber',
        cap: 'arrow',
        labelOffset: 0
      },
      {
        id: uid(),
        x1: Math.round(w * 0.772),
        y1: Math.round(h * 0.275),
        x2: Math.round(w * 0.772),
        y2: Math.round(h * 0.858),
        value: '195',
        unit: 'cm',
        note: '本棚高さ',
        color: 'cyan',
        cap: 'arrow',
        labelOffset: 0
      }
    ];

    await openEditorWithBlob(blob, {
      title: 'リビング家具サンプル',
      dimensions: sampleDims
    });
    showToast('サンプル写真を読み込みました。「寸法を追加」ボタンから寸法線を引けます');
  } catch (err) {
    console.error(err);
    showToast('サンプル写真の読み込みに失敗しました');
  }
}

function switchView(view) {
  state.view = view;
  const isEditor = view === 'editor';
  els.welcomeScreen.classList.toggle('hidden', isEditor);
  els.editorWorkspace.classList.toggle('hidden', !isEditor);
  els.projectTitleWrap.classList.toggle('hidden', !isEditor);
  els.editorTopActions.classList.toggle('hidden', !isEditor);

  if (!isEditor) {
    closeDimEditor();
    closeStylePopover();
    els.dimListDrawer.classList.add('hidden');
    els.listToggleBtn.classList.remove('active');
    refreshRecentProjects();
  }
}

// ============================================================================
// Camera Capture (Native Mobile + Live WebRTC Fallback on Desktop)
// ============================================================================
function isTouchMobile() {
  return window.matchMedia('(pointer: coarse)').matches && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

async function triggerCameraCapture() {
  els.photoSourceModal.classList.add('hidden');

  if (isTouchMobile()) {
    els.cameraInput.value = '';
    els.cameraInput.click();
    return;
  }

  // On desktop browsers, offer live WebRTC camera modal if available
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false
      });
      state.cameraStream = stream;
      els.cameraVideo.srcObject = stream;
      els.liveCameraModal.classList.remove('hidden');
      return;
    } catch {
      // Permission denied or no webcam available: fall back smoothly to file input
      showToast('カメラを起動できないためファイル選択を開きます');
    }
  }

  els.cameraInput.value = '';
  els.cameraInput.click();
}

function stopLiveCamera() {
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
  els.cameraVideo.srcObject = null;
  els.liveCameraModal.classList.add('hidden');
}

function captureFromLiveCamera() {
  const video = els.cameraVideo;
  if (!video.videoWidth || !video.videoHeight) return;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = video.videoWidth;
  tempCanvas.height = video.videoHeight;
  tempCanvas.getContext('2d').drawImage(video, 0, 0);

  tempCanvas.toBlob(
    (blob) => {
      stopLiveCamera();
      if (blob) {
        openEditorWithBlob(blob);
      }
    },
    'image/jpeg',
    0.92
  );
}

// ============================================================================
// Tool Mode & Hints
// ============================================================================
function setMode(mode) {
  state.mode = mode;
  els.modeDrawBtn.classList.toggle('active', mode === 'draw');
  els.modeDrawBtn.setAttribute('aria-pressed', String(mode === 'draw'));
  els.canvas.classList.toggle('mode-select', mode === 'select');

  if (mode === 'draw') {
    closeStylePopover();
    closeDimEditor();
    state.selectedId = null;
    els.canvas.classList.remove('hover-handle', 'hover-line');
    updateDimListUI();
    requestRender();
  } else {
    cancelPendingPoint();
  }
  updateCanvasHint();
}

function cancelPendingPoint() {
  state.pendingStart = null;
  state.draftDim = null;
  state.loupe.active = false;
  updateCanvasHint();
  requestRender();
}

function updateCanvasHint() {
  if (state.pendingStart) {
    els.canvasHintText.textContent = '2点目をクリック / タップして寸法線を確定（拡大・移動もできます）';
    els.cancelPendingBtn.classList.remove('hidden');
    els.canvasHint.classList.remove('hidden');
  } else if (state.mode === 'draw') {
    els.canvasHintText.textContent = 'ドラッグまたは2点タップで寸法線を追加';
    els.cancelPendingBtn.classList.remove('hidden');
    els.canvasHint.classList.remove('hidden');
  } else {
    els.canvasHint.classList.add('hidden');
    els.cancelPendingBtn.classList.add('hidden');
  }
}

// ============================================================================
// Inline Dimension Editor Popover
// ============================================================================
function syncItemFontScaleUI(scale) {
  const val = typeof scale === 'number' ? scale : 1.0;
  els.itemFontScaleRange.value = String(val);
  els.itemFontScaleValue.textContent = `${Math.round(val * 100)}%`;
}

function openDimEditor(dim, focusInput = true) {
  state.selectedId = dim.id;
  closeStylePopover();

  els.dimValueInput.value = dim.value || '';
  els.dimNoteInput.value = dim.note || '';

  // Sync unit chips
  els.unitChips.querySelectorAll('.unit-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.unit === (dim.unit ?? ''));
  });

  // Sync item color swatches
  els.itemColorSwatches.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color === (dim.color || 'amber'));
  });

  // Sync item cap style
  els.itemCapButtons.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cap === (dim.cap || 'arrow'));
  });

  // Sync per-dimension font size
  syncItemFontScaleUI(dim.fontScale ?? 1.0);

  els.dimEditorPopover.classList.remove('hidden');
  positionDimEditor(dim);
  updateDimListUI();
  requestRender();

  if (focusInput) {
    requestAnimationFrame(() => {
      els.dimValueInput.focus();
      els.dimValueInput.select();
    });
  }
}

function positionDimEditor(dim) {
  const stageW = els.editorWorkspace.clientWidth;
  const stageH = els.editorWorkspace.clientHeight;
  const popW = els.dimEditorPopover.offsetWidth || 332;
  const popH = els.dimEditorPopover.offsetHeight || 295;

  // On narrow screens, pin neatly above the bottom dock
  if (stageW < 620) {
    els.dimEditorPopover.style.left = `${Math.max(12, (stageW - popW) / 2)}px`;
    els.dimEditorPopover.style.top = `${Math.max(12, stageH - popH - 84)}px`;
    return;
  }

  const ctx = els.canvas.getContext('2d');
  const geom = computeLabelGeometry(ctx, dim, state.img, { fontScale: state.fontScale, lineScale: state.lineScale }, false);
  const labelScreen = imageToScreen(geom.cx, geom.cy);

  // Try placing below the label pill; if too low, place above it
  let left = labelScreen.x - popW / 2;
  let top = labelScreen.y + 28;
  if (top + popH > stageH - 86) {
    top = labelScreen.y - popH - 28;
  }

  left = Math.max(14, Math.min(stageW - popW - 14, left));
  top = Math.max(14, Math.min(stageH - popH - 86, top));

  els.dimEditorPopover.style.left = `${Math.round(left)}px`;
  els.dimEditorPopover.style.top = `${Math.round(top)}px`;
}

function closeDimEditor() {
  els.dimEditorPopover.classList.add('hidden');
}

function getSelectedDim() {
  return state.dimensions.find((d) => d.id === state.selectedId) || null;
}

function updateSelectedDimField(patch, recordHistory = false) {
  const dim = getSelectedDim();
  if (!dim) return;
  Object.assign(dim, patch);
  requestRender();
  updateDimListUI();
  if (recordHistory) {
    pushHistory();
  } else {
    scheduleAutoSave();
  }
}

function deleteSelectedDim() {
  if (!state.selectedId) return;
  state.dimensions = state.dimensions.filter((d) => d.id !== state.selectedId);
  state.selectedId = null;
  closeDimEditor();
  pushHistory();
  requestRender();
  showToast('寸法線を削除しました');
}

// ============================================================================
// Style Popover & Dimension List Drawer
// ============================================================================
function closeStylePopover() {
  els.stylePopover.classList.add('hidden');
  els.styleBtn.setAttribute('aria-expanded', 'false');
}

function buildSwatches(container, onSelect) {
  container.innerHTML = '';
  for (const color of DIMENSION_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch-btn';
    btn.dataset.color = color.id;
    btn.title = color.name;
    btn.setAttribute('aria-label', color.name);
    btn.style.backgroundColor = color.hex;
    btn.addEventListener('click', () => onSelect(color.id));
    container.appendChild(btn);
  }
}

function syncGlobalScaleUI() {
  els.fontScaleRange.value = String(state.fontScale);
  els.fontScaleValue.textContent = `${Math.round(state.fontScale * 100)}%`;
  els.fontScalePresets.querySelectorAll('.mini-chip').forEach((btn) => {
    const preset = parseFloat(btn.dataset.scale);
    btn.classList.toggle('active', Math.abs(preset - state.fontScale) < 0.03);
  });

  els.lineScaleRange.value = String(state.lineScale);
  els.lineScaleValue.textContent = `${Math.round(state.lineScale * 100)}%`;
}

function syncDefaultStyleUI() {
  const spec = getColorSpec(state.defaultColor);
  els.activeColorDot.style.backgroundColor = spec.hex;

  els.defaultColorSwatches.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color === state.defaultColor);
  });
  els.defaultCapButtons.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cap === state.defaultCap);
  });
  syncGlobalScaleUI();
}

function updateDimListUI() {
  els.dimCountBadge.textContent = String(state.dimensions.length);

  if (!state.dimensions.length) {
    els.dimListBody.innerHTML = `
      <div class="drawer-empty">
        まだ寸法線がありません。<br/>
        下の「寸法を追加」ボタンから寸法線を作成してください。
      </div>
    `;
    return;
  }

  els.dimListBody.innerHTML = '';
  state.dimensions.forEach((dim, idx) => {
    const spec = getColorSpec(dim.color);
    const label = formatDimensionText(dim, false);
    const btn = document.createElement('div');
    btn.className = `dim-list-item ${dim.id === state.selectedId ? 'selected' : ''}`;
    btn.setAttribute('role', 'button');
    btn.tabIndex = 0;

    btn.innerHTML = `
      <span class="dim-list-swatch" style="background:${spec.hex}"></span>
      <div class="dim-list-info">
        <span class="dim-list-val"></span>
        <span class="dim-list-note">寸法 #${idx + 1}</span>
      </div>
      <span class="dim-list-edit">編集</span>
    `;
    btn.querySelector('.dim-list-val').textContent = label;
    if (dim.note) {
      btn.querySelector('.dim-list-note').textContent = dim.note;
    }

    btn.addEventListener('click', () => {
      focusDimension(dim);
      openDimEditor(dim, true);
    });

    els.dimListBody.appendChild(btn);
  });
}

function focusDimension(dim) {
  if (!state.img) return;
  const w = els.canvas.clientWidth;
  const h = els.canvas.clientHeight;
  const mx = (dim.x1 + dim.x2) / 2;
  const my = (dim.y1 + dim.y2) / 2;
  state.camera.x = w / 2 - mx * state.camera.scale;
  state.camera.y = h / 2 - my * state.camera.scale;
  state.selectedId = dim.id;
  requestRender();
}

// ============================================================================
// Canvas Pointer, Touch Pinch-Zoom & Wheel Interactions
// ============================================================================
function getCanvasLocalPoint(e) {
  const rect = els.canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function finalizeNewDimension(p1, p2) {
  const distScreen = Math.hypot(
    (p2.x - p1.x) * state.camera.scale,
    (p2.y - p1.y) * state.camera.scale
  );
  if (distScreen < 8) {
    return null;
  }

  const newDim = {
    id: uid(),
    x1: Math.round(p1.x * 10) / 10,
    y1: Math.round(p1.y * 10) / 10,
    x2: Math.round(p2.x * 10) / 10,
    y2: Math.round(p2.y * 10) / 10,
    value: '',
    unit: state.defaultUnit,
    note: '',
    color: state.defaultColor,
    cap: state.defaultCap,
    fontScale: 1.0,
    labelOffset: 0
  };

  state.dimensions.push(newDim);
  state.pendingStart = null;
  state.draftDim = null;
  state.loupe.active = false;
  setMode('select');
  pushHistory();
  openDimEditor(newDim, true);
  return newDim;
}

function handlePointerDown(e) {
  if (!state.img) return;
  if (e.button === 2) return; // Ignore right-click context

  try {
    els.canvas.setPointerCapture(e.pointerId);
  } catch {
    // Ignore if pointer cannot be captured
  }
  const pt = getCanvasLocalPoint(e);
  interaction.pointers.set(e.pointerId, pt);

  closeStylePopover();

  // Two-finger pinch zoom & pan takes priority immediately
  if (interaction.pointers.size === 2) {
    const pts = Array.from(interaction.pointers.values());
    interaction.isPinching = true;
    interaction.activeAction = null;
    els.canvas.classList.remove('panning');
    interaction.pinchStartDist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    interaction.pinchStartScale = state.camera.scale;
    interaction.pinchStartMid = {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2
    };
    interaction.pinchStartCam = { x: state.camera.x, y: state.camera.y };
    state.loupe.active = false;
    // Preserve pendingStart if user is zooming in between point 1 and point 2,
    // but clear a drag-in-progress draft
    if (!state.pendingStart) {
      state.draftDim = null;
    }
    requestRender();
    return;
  }

  if (interaction.pointers.size > 2) return;

  interaction.pointerId = e.pointerId;
  interaction.downScreen = pt;
  interaction.downImg = clampToImage(screenToImage(pt.x, pt.y));
  interaction.downCam = { x: state.camera.x, y: state.camera.y };
  interaction.hasMoved = false;
  interaction.didMutateHandle = false;

  // Middle click or Spacebar pans in any mode
  if (e.button === 1 || interaction.spacePressed) {
    interaction.activeAction = 'pan';
    els.canvas.classList.add('panning');
    return;
  }

  // If waiting for click-click 2nd point, allow precision placement (tap or slide-and-release with loupe)
  if (state.mode === 'draw' && state.pendingStart) {
    interaction.activeAction = 'place-second';
    const snapped = applyAngleSnap(state.pendingStart, interaction.downImg);
    state.draftDim = {
      x1: state.pendingStart.x,
      y1: state.pendingStart.y,
      x2: snapped.x,
      y2: snapped.y,
      color: state.defaultColor,
      cap: state.defaultCap
    };
    if (state.loupeEnabled) {
      state.loupe = {
        active: true,
        screenX: pt.x,
        screenY: pt.y,
        imgX: snapped.x,
        imgY: snapped.y,
        snapLabel: snapped.snapLabel
      };
    }
    requestRender();
    return;
  }

  // Check hit on existing dimension handles, labels, or lines (only in move/select mode)
  if (state.mode === 'select') {
    const hit = hitTestDimensions(els.canvas, state, pt.x, pt.y);

    if (hit && (hit.type === 'start' || hit.type === 'end')) {
      state.selectedId = hit.dim.id;
      closeDimEditor();
      interaction.activeAction = hit.type === 'start' ? 'drag-start' : 'drag-end';
      interaction.targetDimId = hit.dim.id;
      if (state.loupeEnabled) {
        const targetX = hit.type === 'start' ? hit.dim.x1 : hit.dim.x2;
        const targetY = hit.type === 'start' ? hit.dim.y1 : hit.dim.y2;
        state.loupe = {
          active: true,
          screenX: pt.x,
          screenY: pt.y,
          imgX: targetX,
          imgY: targetY,
          snapLabel: ''
        };
      }
      updateDimListUI();
      requestRender();
      return;
    }

    if (hit && hit.type === 'label') {
      state.selectedId = hit.dim.id;
      interaction.activeAction = 'drag-label';
      interaction.targetDimId = hit.dim.id;
      updateDimListUI();
      requestRender();
      return;
    }

    if (hit && hit.type === 'line') {
      const alreadySelected = state.selectedId === hit.dim.id;
      state.selectedId = hit.dim.id;
      updateDimListUI();
      requestRender();
      if (alreadySelected) {
        openDimEditor(hit.dim, true);
      } else {
        openDimEditor(hit.dim, false);
      }
      interaction.activeAction = null;
      return;
    }
  }

  // Empty canvas area clicked
  closeDimEditor();
  state.selectedId = null;
  updateDimListUI();

  if (state.mode === 'select') {
    interaction.activeAction = 'pan';
    els.canvas.classList.add('panning');
    requestRender();
    return;
  }

  // Start drawing a new dimension line (supports both drag and click-click!)
  interaction.activeAction = 'draw';
  const startPt = interaction.downImg;
  state.draftDim = {
    x1: startPt.x,
    y1: startPt.y,
    x2: startPt.x,
    y2: startPt.y,
    color: state.defaultColor,
    cap: state.defaultCap
  };
  if (state.loupeEnabled) {
    state.loupe = {
      active: true,
      screenX: pt.x,
      screenY: pt.y,
      imgX: startPt.x,
      imgY: startPt.y,
      snapLabel: ''
    };
  }
  requestRender();
}

function handlePointerMove(e) {
  if (!state.img) return;
  const pt = getCanvasLocalPoint(e);

  if (interaction.pointers.has(e.pointerId)) {
    interaction.pointers.set(e.pointerId, pt);
  }

  // Handle two-finger pinch zoom & pan
  if (interaction.isPinching && interaction.pointers.size >= 2) {
    const pts = Array.from(interaction.pointers.values());
    const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
    const mid = {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2
    };

    const minScale = Math.max(0.08, state.camera.fitScale * 0.5);
    const maxScale = Math.max(10, state.camera.fitScale * 10);
    const newScale = Math.max(
      minScale,
      Math.min(maxScale, interaction.pinchStartScale * (dist / interaction.pinchStartDist))
    );

    const imgMidX = (interaction.pinchStartMid.x - interaction.pinchStartCam.x) / interaction.pinchStartScale;
    const imgMidY = (interaction.pinchStartMid.y - interaction.pinchStartCam.y) / interaction.pinchStartScale;

    state.camera.scale = newScale;
    state.camera.x = mid.x - imgMidX * newScale;
    state.camera.y = mid.y - imgMidY * newScale;
    requestRender();
    return;
  }

  // Hover feedback & click-click live preview when no button is held
  if (!interaction.activeAction) {
    if (state.mode === 'draw' && state.pendingStart) {
      const imgPt = clampToImage(screenToImage(pt.x, pt.y));
      const snapped = applyAngleSnap(state.pendingStart, imgPt);
      state.draftDim = {
        x1: state.pendingStart.x,
        y1: state.pendingStart.y,
        x2: snapped.x,
        y2: snapped.y,
        color: state.defaultColor,
        cap: state.defaultCap
      };
      if (state.loupeEnabled && e.pointerType === 'mouse') {
        state.loupe = {
          active: true,
          screenX: pt.x,
          screenY: pt.y,
          imgX: snapped.x,
          imgY: snapped.y,
          snapLabel: snapped.snapLabel
        };
      }
      requestRender();
      return;
    }

    // Update hover cursor for handles/lines in move/select mode
    if (e.pointerType === 'mouse' && state.mode === 'select') {
      const hit = hitTestDimensions(els.canvas, state, pt.x, pt.y);
      els.canvas.classList.toggle('hover-handle', Boolean(hit && (hit.type === 'start' || hit.type === 'end')));
      els.canvas.classList.toggle('hover-line', Boolean(hit && (hit.type === 'line' || hit.type === 'label')));
    } else {
      els.canvas.classList.remove('hover-handle', 'hover-line');
    }
    return;
  }

  if (e.pointerId !== interaction.pointerId) return;

  const moveDist = Math.hypot(pt.x - interaction.downScreen.x, pt.y - interaction.downScreen.y);
  if (moveDist > 8) {
    interaction.hasMoved = true;
  }

  if (interaction.activeAction === 'pan') {
    state.camera.x = interaction.downCam.x + (pt.x - interaction.downScreen.x);
    state.camera.y = interaction.downCam.y + (pt.y - interaction.downScreen.y);
    requestRender();
    return;
  }

  const curImg = clampToImage(screenToImage(pt.x, pt.y));

  if (interaction.activeAction === 'draw') {
    const anchor = interaction.downImg;
    const snapped = applyAngleSnap(anchor, curImg);
    state.draftDim = {
      x1: anchor.x,
      y1: anchor.y,
      x2: snapped.x,
      y2: snapped.y,
      color: state.defaultColor,
      cap: state.defaultCap
    };
    if (state.loupeEnabled) {
      state.loupe = {
        active: true,
        screenX: pt.x,
        screenY: pt.y,
        imgX: snapped.x,
        imgY: snapped.y,
        snapLabel: snapped.snapLabel
      };
    }
    requestRender();
    return;
  }

  if (interaction.activeAction === 'place-second' && state.pendingStart) {
    const snapped = applyAngleSnap(state.pendingStart, curImg);
    state.draftDim = {
      x1: state.pendingStart.x,
      y1: state.pendingStart.y,
      x2: snapped.x,
      y2: snapped.y,
      color: state.defaultColor,
      cap: state.defaultCap
    };
    if (state.loupeEnabled) {
      state.loupe = {
        active: true,
        screenX: pt.x,
        screenY: pt.y,
        imgX: snapped.x,
        imgY: snapped.y,
        snapLabel: snapped.snapLabel
      };
    }
    requestRender();
    return;
  }

  if (interaction.activeAction === 'drag-start' || interaction.activeAction === 'drag-end') {
    const dim = state.dimensions.find((d) => d.id === interaction.targetDimId);
    if (!dim) return;
    const anchor = interaction.activeAction === 'drag-start'
      ? { x: dim.x2, y: dim.y2 }
      : { x: dim.x1, y: dim.y1 };
    const snapped = applyAngleSnap(anchor, curImg);

    if (interaction.activeAction === 'drag-start') {
      dim.x1 = Math.round(snapped.x * 10) / 10;
      dim.y1 = Math.round(snapped.y * 10) / 10;
    } else {
      dim.x2 = Math.round(snapped.x * 10) / 10;
      dim.y2 = Math.round(snapped.y * 10) / 10;
    }
    interaction.didMutateHandle = true;

    if (state.loupeEnabled) {
      state.loupe = {
        active: true,
        screenX: pt.x,
        screenY: pt.y,
        imgX: snapped.x,
        imgY: snapped.y,
        snapLabel: snapped.snapLabel
      };
    }
    requestRender();
    return;
  }

  if (interaction.activeAction === 'drag-label' && interaction.hasMoved) {
    const dim = state.dimensions.find((d) => d.id === interaction.targetDimId);
    if (!dim) return;
    const ctx = els.canvas.getContext('2d');
    const geom = computeLabelGeometry(ctx, dim, state.img, { fontScale: state.fontScale, lineScale: state.lineScale }, false);
    const vx = curImg.x - geom.mx;
    const vy = curImg.y - geom.my;
    // Project pointer offset onto the line's normal vector
    const proj = vx * geom.nx + vy * geom.ny;
    dim.labelOffset = Math.abs(proj) < 10 / state.camera.scale ? 0 : Math.round(proj);
    interaction.didMutateHandle = true;
    requestRender();
  }
}

function handlePointerUp(e) {
  interaction.pointers.delete(e.pointerId);

  if (interaction.isPinching) {
    if (interaction.pointers.size === 0) {
      interaction.isPinching = false;
    }
    return;
  }

  if (e.pointerId !== interaction.pointerId) return;

  const action = interaction.activeAction;
  const pt = getCanvasLocalPoint(e);
  interaction.activeAction = null;
  interaction.pointerId = null;
  els.canvas.classList.remove('panning');

  if (action === 'draw') {
    const curImg = clampToImage(screenToImage(pt.x, pt.y));
    if (interaction.hasMoved && state.draftDim) {
      // Completed via Drag!
      const created = finalizeNewDimension(
        { x: state.draftDim.x1, y: state.draftDim.y1 },
        { x: state.draftDim.x2, y: state.draftDim.y2 }
      );
      if (!created) {
        state.draftDim = null;
        state.loupe.active = false;
      }
    } else {
      // Single click / tap -> Enter Click-Click 2nd point mode!
      state.pendingStart = { x: interaction.downImg.x, y: interaction.downImg.y };
      state.draftDim = {
        x1: state.pendingStart.x,
        y1: state.pendingStart.y,
        x2: curImg.x,
        y2: curImg.y,
        color: state.defaultColor,
        cap: state.defaultCap
      };
      state.loupe.active = false;
      updateCanvasHint();
    }
    requestRender();
    return;
  }

  if (action === 'place-second' && state.pendingStart) {
    const endPt = state.draftDim
      ? { x: state.draftDim.x2, y: state.draftDim.y2 }
      : clampToImage(screenToImage(pt.x, pt.y));
    const created = finalizeNewDimension(state.pendingStart, endPt);
    if (!created) {
      showToast('もう少し離れた2点目を指定してください');
    }
    requestRender();
    return;
  }

  if (action === 'drag-start' || action === 'drag-end') {
    state.loupe.active = false;
    if (interaction.didMutateHandle) {
      pushHistory();
    }
    requestRender();
    return;
  }

  if (action === 'drag-label') {
    const dim = state.dimensions.find((d) => d.id === interaction.targetDimId);
    if (interaction.didMutateHandle) {
      pushHistory();
    } else if (dim) {
      openDimEditor(dim, true);
    }
    requestRender();
  }
}

function handleWheel(e) {
  if (e.ctrlKey) return; // Handled globally to prevent page zoom and scale image only
  if (!state.img || state.view !== 'editor') return;
  e.preventDefault();
  const pt = getCanvasLocalPoint(e);
  const factor = Math.exp(-e.deltaY * 0.0018);
  setZoomAroundPoint(state.camera.scale * factor, pt.x, pt.y);
}

// ============================================================================
// Export Annotated Photo
// ============================================================================
async function handleExport() {
  if (!state.img) return;
  els.exportBtn.disabled = true;
  try {
    const blob = await exportAnnotatedBlob(
      state.img,
      state.dimensions,
      { fontScale: state.fontScale, lineScale: state.lineScale },
      'image/png'
    );
    const safeName = (state.projectTitle.trim() || 'sunpo')
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 40);
    const filename = `${safeName}_sunpo.png`;
    const file = new File([blob], filename, { type: 'image/png' });

    // Prefer native share sheet on mobile touch devices when supported
    if (isTouchMobile() && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: state.projectTitle || 'Sunpo 寸法写真'
        });
        showToast('共有シートを開きました');
        return;
      } catch (shareErr) {
        if (shareErr && shareErr.name === 'AbortError') return;
      }
    }

    // Standard high-resolution PNG download
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`高解像度PNGを保存しました (${state.img.naturalWidth}×${state.img.naturalHeight})`);
  } catch (err) {
    console.error(err);
    showToast('画像の保存に失敗しました');
  } finally {
    els.exportBtn.disabled = false;
  }
}

// ============================================================================
// Event Binding & Initialization
// ============================================================================
function bindEvents() {
  // Swatch pickers
  buildSwatches(els.defaultColorSwatches, (colorId) => {
    state.defaultColor = colorId;
    syncDefaultStyleUI();
  });

  buildSwatches(els.itemColorSwatches, (colorId) => {
    els.itemColorSwatches.querySelectorAll('.swatch-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.color === colorId);
    });
    updateSelectedDimField({ color: colorId }, true);
  });

  syncDefaultStyleUI();

  // Welcome actions
  els.welcomeCameraBtn.addEventListener('click', triggerCameraCapture);
  els.welcomeGalleryBtn.addEventListener('click', () => {
    els.galleryInput.value = '';
    els.galleryInput.click();
  });
  els.welcomeSampleBtn.addEventListener('click', loadSamplePhoto);

  // Photo source modal
  els.newPhotoBtn.addEventListener('click', () => els.photoSourceModal.classList.remove('hidden'));
  els.closePhotoSourceModal.addEventListener('click', () => els.photoSourceModal.classList.add('hidden'));
  els.photoSourceModal.addEventListener('click', (e) => {
    if (e.target === els.photoSourceModal) els.photoSourceModal.classList.add('hidden');
  });
  els.modalCameraBtn.addEventListener('click', triggerCameraCapture);
  els.modalGalleryBtn.addEventListener('click', () => {
    els.photoSourceModal.classList.add('hidden');
    els.galleryInput.value = '';
    els.galleryInput.click();
  });
  els.modalSampleBtn.addEventListener('click', () => {
    els.photoSourceModal.classList.add('hidden');
    loadSamplePhoto();
  });

  // Live camera modal
  els.cameraCancelBtn.addEventListener('click', stopLiveCamera);
  els.cameraShutterBtn.addEventListener('click', captureFromLiveCamera);
  els.cameraNativeFallbackBtn.addEventListener('click', () => {
    stopLiveCamera();
    els.galleryInput.value = '';
    els.galleryInput.click();
  });

  // Hidden file inputs
  const handleFilePicked = (e) => {
    const file = e.target.files && e.target.files[0];
    if (file && file.type.startsWith('image/')) {
      openEditorWithBlob(file);
    }
  };
  els.cameraInput.addEventListener('change', handleFilePicked);
  els.galleryInput.addEventListener('change', handleFilePicked);

  // Top bar
  els.homeBtn.addEventListener('click', () => {
    if (state.view === 'editor') {
      switchView('welcome');
    }
  });
  els.projectTitleInput.addEventListener('input', () => {
    state.projectTitle = els.projectTitleInput.value;
    scheduleAutoSave();
  });
  els.undoBtn.addEventListener('click', undo);
  els.redoBtn.addEventListener('click', redo);
  els.exportBtn.addEventListener('click', handleExport);

  // Zoom controls
  els.zoomInBtn.addEventListener('click', () => {
    const w = els.canvas.clientWidth;
    const h = els.canvas.clientHeight;
    setZoomAroundPoint(state.camera.scale * 1.35, w / 2, h / 2);
  });
  els.zoomOutBtn.addEventListener('click', () => {
    const w = els.canvas.clientWidth;
    const h = els.canvas.clientHeight;
    setZoomAroundPoint(state.camera.scale / 1.35, w / 2, h / 2);
  });
  els.zoomResetBtn.addEventListener('click', fitImageToView);

  // Tool dock (one-shot add dimension button toggles draw mode; returns to move mode after adding)
  els.modeDrawBtn.addEventListener('click', () => {
    setMode(state.mode === 'draw' ? 'select' : 'draw');
  });

  els.snapToggleBtn.addEventListener('click', () => {
    state.snapEnabled = !state.snapEnabled;
    els.snapToggleBtn.classList.toggle('active', state.snapEnabled);
    els.snapToggleBtn.setAttribute('aria-pressed', String(state.snapEnabled));
    showToast(state.snapEnabled ? '水平・垂直・45°スナップ ON' : '自由角度モード');
  });

  els.loupeToggleBtn.addEventListener('click', () => {
    state.loupeEnabled = !state.loupeEnabled;
    els.loupeToggleBtn.classList.toggle('active', state.loupeEnabled);
    els.loupeToggleBtn.setAttribute('aria-pressed', String(state.loupeEnabled));
    if (!state.loupeEnabled) {
      state.loupe.active = false;
      requestRender();
    }
  });

  els.styleBtn.addEventListener('click', () => {
    const isOpen = !els.stylePopover.classList.contains('hidden');
    if (isOpen) {
      closeStylePopover();
    } else {
      closeDimEditor();
      els.stylePopover.classList.remove('hidden');
      els.styleBtn.setAttribute('aria-expanded', 'true');
    }
  });

  els.defaultCapButtons.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.defaultCap = btn.dataset.cap;
    syncDefaultStyleUI();
  });

  els.fontScaleRange.addEventListener('input', () => {
    state.fontScale = parseFloat(els.fontScaleRange.value) || 1.0;
    syncGlobalScaleUI();
    scheduleAutoSave();
    requestRender();
  });

  els.fontScalePresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-chip');
    if (!btn) return;
    const scale = parseFloat(btn.dataset.scale);
    if (!Number.isFinite(scale)) return;
    state.fontScale = scale;
    syncGlobalScaleUI();
    scheduleAutoSave();
    requestRender();
  });

  els.lineScaleRange.addEventListener('input', () => {
    state.lineScale = parseFloat(els.lineScaleRange.value) || 1.0;
    syncGlobalScaleUI();
    scheduleAutoSave();
    requestRender();
  });

  els.listToggleBtn.addEventListener('click', () => {
    const opening = els.dimListDrawer.classList.contains('hidden');
    els.dimListDrawer.classList.toggle('hidden', !opening);
    els.listToggleBtn.classList.toggle('active', opening);
    els.listToggleBtn.setAttribute('aria-expanded', String(opening));
    if (opening) updateDimListUI();
  });

  els.closeListDrawerBtn.addEventListener('click', () => {
    els.dimListDrawer.classList.add('hidden');
    els.listToggleBtn.classList.remove('active');
    els.listToggleBtn.setAttribute('aria-expanded', 'false');
  });

  els.clearAllDimsBtn.addEventListener('click', () => {
    if (!state.dimensions.length) return;
    state.dimensions = [];
    state.selectedId = null;
    closeDimEditor();
    pushHistory();
    requestRender();
    showToast('すべての寸法線を削除しました');
  });

  els.cancelPendingBtn.addEventListener('click', () => setMode('select'));

  // Dimension value inline editor
  els.dimValueInput.addEventListener('input', () => {
    updateSelectedDimField({ value: els.dimValueInput.value }, false);
  });
  els.dimNoteInput.addEventListener('input', () => {
    updateSelectedDimField({ note: els.dimNoteInput.value }, false);
  });

  const commitEditorAndClose = () => {
    const dim = getSelectedDim();
    if (dim) {
      pushHistory();
    }
    closeDimEditor();
  };

  els.dimValueInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEditorAndClose();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeDimEditor();
    }
  });

  els.dimNoteInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEditorAndClose();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeDimEditor();
    }
  });

  els.unitChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.unit-chip');
    if (!btn) return;
    const unit = btn.dataset.unit;
    state.defaultUnit = unit;
    els.unitChips.querySelectorAll('.unit-chip').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    updateSelectedDimField({ unit }, true);
  });

  els.quickNoteChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-chip');
    if (!btn) return;
    const note = btn.dataset.note;
    els.dimNoteInput.value = els.dimNoteInput.value === note ? '' : note;
    updateSelectedDimField({ note: els.dimNoteInput.value }, true);
  });

  els.itemCapButtons.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    els.itemCapButtons.querySelectorAll('.seg-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    updateSelectedDimField({ cap: btn.dataset.cap }, true);
  });

  const setSelectedItemFontScale = (scale, recordHistory) => {
    const clamped = Math.round(Math.max(0.4, Math.min(3.0, scale)) * 100) / 100;
    syncItemFontScaleUI(clamped);
    updateSelectedDimField({ fontScale: clamped }, recordHistory);
  };

  els.itemFontScaleRange.addEventListener('input', () => {
    setSelectedItemFontScale(parseFloat(els.itemFontScaleRange.value) || 1.0, false);
  });
  els.itemFontScaleRange.addEventListener('change', () => {
    setSelectedItemFontScale(parseFloat(els.itemFontScaleRange.value) || 1.0, true);
  });
  els.itemFontDecBtn.addEventListener('click', () => {
    const dim = getSelectedDim();
    if (!dim) return;
    setSelectedItemFontScale((dim.fontScale ?? 1.0) - 0.15, true);
  });
  els.itemFontIncBtn.addEventListener('click', () => {
    const dim = getSelectedDim();
    if (!dim) return;
    setSelectedItemFontScale((dim.fontScale ?? 1.0) + 0.15, true);
  });

  els.deleteDimBtn.addEventListener('click', deleteSelectedDim);
  els.confirmDimBtn.addEventListener('click', commitEditorAndClose);
  els.closeDimEditorBtn.addEventListener('click', commitEditorAndClose);

  // Canvas interactions
  els.canvas.addEventListener('pointerdown', handlePointerDown);
  els.canvas.addEventListener('pointermove', handlePointerMove);
  els.canvas.addEventListener('pointerup', handlePointerUp);
  els.canvas.addEventListener('pointercancel', handlePointerUp);
  els.canvas.addEventListener('lostpointercapture', (e) => {
    if (interaction.pointers.has(e.pointerId)) {
      interaction.pointers.delete(e.pointerId);
      if (interaction.pointers.size === 0) {
        interaction.isPinching = false;
      }
    }
  });
  els.canvas.addEventListener('wheel', handleWheel, { passive: false });
  els.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // Prevent browser/viewport pinch-zoom globally; zoom only the image in editor mode
  let activeTouchCount = 0;
  let safariGestureStartScale = null;

  document.addEventListener(
    'touchstart',
    (e) => {
      activeTouchCount = e.touches.length;
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      activeTouchCount = e.touches.length;
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  document.addEventListener(
    'touchend',
    (e) => {
      activeTouchCount = e.touches.length;
    },
    { passive: true }
  );

  document.addEventListener(
    'touchcancel',
    (e) => {
      activeTouchCount = e.touches.length;
    },
    { passive: true }
  );

  document.addEventListener(
    'gesturestart',
    (e) => {
      e.preventDefault();
      if (
        state.view === 'editor' &&
        state.img &&
        activeTouchCount === 0 &&
        !interaction.isPinching &&
        interaction.pointers.size < 2
      ) {
        safariGestureStartScale = state.camera.scale;
      } else {
        safariGestureStartScale = null;
      }
    },
    { passive: false }
  );

  document.addEventListener(
    'gesturechange',
    (e) => {
      e.preventDefault();
      if (
        safariGestureStartScale !== null &&
        state.view === 'editor' &&
        state.img &&
        activeTouchCount === 0 &&
        !interaction.isPinching &&
        interaction.pointers.size < 2 &&
        typeof e.scale === 'number'
      ) {
        const rect = els.canvas.getBoundingClientRect();
        const sx = typeof e.clientX === 'number' ? e.clientX - rect.left : rect.width / 2;
        const sy = typeof e.clientY === 'number' ? e.clientY - rect.top : rect.height / 2;
        setZoomAroundPoint(safariGestureStartScale * e.scale, sx, sy);
      }
    },
    { passive: false }
  );

  document.addEventListener(
    'gestureend',
    (e) => {
      e.preventDefault();
      safariGestureStartScale = null;
    },
    { passive: false }
  );

  // Prevent trackpad pinch / Ctrl+wheel from zooming the entire page; zoom image instead
  window.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (state.view === 'editor' && state.img) {
        const pt = getCanvasLocalPoint(e);
        const factor = Math.exp(-e.deltaY * 0.01);
        setZoomAroundPoint(state.camera.scale * factor, pt.x, pt.y);
      }
    },
    { passive: false }
  );

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift') {
      interaction.shiftPressed = true;
    }

    const isTyping =
      document.activeElement &&
      (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA');

    if (e.key === ' ' && !isTyping && state.view === 'editor') {
      e.preventDefault();
      interaction.spacePressed = true;
      els.canvas.classList.add('mode-select');
    }

    if (isTyping) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }

    if (state.view !== 'editor') return;

    if (e.key === 'Escape') {
      if (state.mode === 'draw') setMode('select');
      else {
        closeDimEditor();
        closeStylePopover();
        state.selectedId = null;
        requestRender();
      }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selectedId) {
        e.preventDefault();
        deleteSelectedDim();
      }
    } else if (e.key.toLowerCase() === 'd') {
      setMode('draw');
    } else if (e.key.toLowerCase() === 'v') {
      setMode('select');
    } else if (e.key === '=' || e.key === '+') {
      els.zoomInBtn.click();
    } else if (e.key === '-') {
      els.zoomOutBtn.click();
    } else if (e.key === '0') {
      fitImageToView();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') interaction.shiftPressed = false;
    if (e.key === ' ') {
      interaction.spacePressed = false;
      if (state.mode !== 'select') {
        els.canvas.classList.remove('mode-select');
      }
    }
  });

  // Drag & drop photo anywhere on window
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepth += 1;
    els.dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.add('hidden');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      openEditorWithBlob(file);
    }
  });

  // Paste photo from clipboard
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          openEditorWithBlob(blob);
          showToast('クリップボードから写真を読み込みました');
          break;
        }
      }
    }
  });

  // Resize observer to keep canvas crisp
  const resizeObserver = new ResizeObserver(() => {
    if (state.view === 'editor' && state.img) {
      requestRender();
    }
  });
  resizeObserver.observe(els.editorWorkspace);

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    els.installPwaBtn.classList.remove('hidden');
  });

  els.installPwaBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      els.installPwaBtn.classList.add('hidden');
      showToast('ホーム画面に追加しました');
    }
    state.deferredInstallPrompt = null;
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('ServiceWorker registration failed:', err);
      });
    });
  }
}

// ============================================================================
// Boot
// ============================================================================
bindEvents();
registerServiceWorker();
refreshRecentProjects();
