/**
 * Resolution-independent Canvas Rendering Engine for Sunpo
 * Renders the photo, crisp architectural dimension lines, interactive handles,
 * precision magnifier loupe, and full-resolution image export.
 */

export const DIMENSION_COLORS = [
  { id: 'amber', name: 'アンバー', hex: '#F59E0B', pillBg: 'rgba(17, 19, 24, 0.90)', text: '#FFFFFF', border: '#F59E0B' },
  { id: 'white', name: 'ホワイト', hex: '#FFFFFF', pillBg: 'rgba(17, 19, 24, 0.88)', text: '#FFFFFF', border: 'rgba(255, 255, 255, 0.75)' },
  { id: 'cyan', name: 'シアン', hex: '#38BDF8', pillBg: 'rgba(14, 21, 30, 0.90)', text: '#FFFFFF', border: '#38BDF8' },
  { id: 'coral', name: 'コーラル', hex: '#F43F5E', pillBg: 'rgba(26, 14, 18, 0.90)', text: '#FFFFFF', border: '#F43F5E' },
  { id: 'emerald', name: 'エメラルド', hex: '#10B981', pillBg: 'rgba(12, 24, 20, 0.90)', text: '#FFFFFF', border: '#10B981' },
  { id: 'ink', name: 'ダークインク', hex: '#18181B', pillBg: 'rgba(255, 255, 255, 0.94)', text: '#18181B', border: 'rgba(24, 24, 27, 0.35)' }
];

export function getColorSpec(colorId) {
  return DIMENSION_COLORS.find((c) => c.id === colorId) || DIMENSION_COLORS[0];
}

export function formatDimensionText(dim, isExport = false) {
  const val = (dim.value || '').trim();
  const unit = (dim.unit || '').trim();
  const note = (dim.note || '').trim();

  if (!val && !note) {
    return isExport ? '' : '寸法を入力';
  }
  const valuePart = val ? (unit ? `${val} ${unit}` : val) : '';
  if (note && valuePart) return `${note} ${valuePart}`;
  return note || valuePart;
}

function normalizeScales(scaleOrOpts) {
  if (typeof scaleOrOpts === 'number') {
    return { fontScale: scaleOrOpts, lineScale: scaleOrOpts };
  }
  const fallback = typeof scaleOrOpts?.labelScale === 'number' ? scaleOrOpts.labelScale : 1.0;
  return {
    fontScale: typeof scaleOrOpts?.fontScale === 'number' ? scaleOrOpts.fontScale : fallback,
    lineScale: typeof scaleOrOpts?.lineScale === 'number' ? scaleOrOpts.lineScale : fallback
  };
}

/**
 * Compute normalized visual scale relative to image dimensions so lines/labels
 * look balanced on any photo resolution (from 800px to 12MP+).
 */
export function getBaseMetric(img, scaleOrOpts = 1.0, dimFontScale = 1.0) {
  const { fontScale, lineScale } = normalizeScales(scaleOrOpts);
  const longest = Math.max(img.naturalWidth, img.naturalHeight);
  const base = Math.max(0.75, longest / 1000);
  const lineUnit = base * lineScale;
  const fontUnit = base * fontScale * (typeof dimFontScale === 'number' ? dimFontScale : 1.0);
  return {
    lineWidth: 2.8 * lineUnit,
    haloWidth: 6.2 * lineUnit,
    arrowLen: 15 * lineUnit,
    arrowHalfW: 6.2 * lineUnit,
    tickLen: 12 * lineUnit,
    dotRadius: 5.5 * lineUnit,
    fontSize: Math.max(8, Math.round(16 * fontUnit)),
    pillPadX: 11 * fontUnit,
    pillPadY: 5.5 * fontUnit,
    pillRadius: 999,
    unit: lineUnit,
    fontUnit
  };
}

/**
 * Compute label pill center and bounding box in image pixel coordinates.
 */
export function computeLabelGeometry(ctx, dim, img, scaleOrOpts, isExport = false) {
  const text = formatDimensionText(dim, isExport);
  const m = getBaseMetric(img, scaleOrOpts, dim.fontScale ?? 1.0);
  const dx = dim.x2 - dim.x1;
  const dy = dim.y2 - dim.y1;
  const len = Math.hypot(dx, dy);

  const mx = (dim.x1 + dim.x2) / 2;
  const my = (dim.y1 + dim.y2) / 2;

  ctx.save();
  ctx.font = `600 ${m.fontSize}px "JetBrains Mono", "Noto Sans JP", sans-serif`;
  const textW = text ? ctx.measureText(text).width : 0;
  ctx.restore();

  const pillW = text ? textW + m.pillPadX * 2 : 0;
  const pillH = text ? m.fontSize + m.pillPadY * 2 : 0;

  // Unit normal vector perpendicular to the line (preferring upward direction)
  let nx = 0;
  let ny = -1;
  if (len > 0.001) {
    nx = -dy / len;
    ny = dx / len;
    if (ny > 0.2) {
      nx = -nx;
      ny = -ny;
    }
  }

  let offset = typeof dim.labelOffset === 'number' ? dim.labelOffset : 0;
  // Auto-lift label slightly off very short lines so arrowheads remain unobstructed
  if (offset === 0 && text && len < pillW + m.arrowLen * 2.6) {
    offset = pillH * 0.88 + 8 * m.unit;
  }

  const cx = mx + nx * offset;
  const cy = my + ny * offset;

  return {
    text,
    mx,
    my,
    cx,
    cy,
    pillW,
    pillH,
    nx,
    ny,
    len,
    offset,
    metric: m
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Draw a single dimension line (and its label) in image coordinates.
 */
export function drawDimension(ctx, dim, img, options = {}) {
  const {
    labelScale = 1.0,
    fontScale,
    lineScale,
    isSelected = false,
    isDraft = false,
    isExport = false,
    cameraScale = 1
  } = options;

  const scales = normalizeScales({ labelScale, fontScale, lineScale });
  const color = getColorSpec(dim.color);
  const geom = computeLabelGeometry(ctx, dim, img, scales, isExport);
  const m = geom.metric;
  const { x1, y1, x2, y2 } = dim;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = geom.len;
  const angle = Math.atan2(dy, dx);
  const cap = dim.cap || 'arrow';

  // Contrast halo so lines stay sharp over bright walls and dark shadows alike
  const haloColor = color.id === 'ink' ? 'rgba(255, 255, 255, 0.72)' : 'rgba(10, 12, 16, 0.62)';

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Subtle leader connector if label is offset from midpoint
  if (geom.text && Math.abs(geom.offset) > m.unit * 4) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(geom.mx, geom.my);
    ctx.lineTo(geom.cx, geom.cy);
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = m.lineWidth * 1.3;
    ctx.stroke();

    ctx.strokeStyle = color.hex;
    ctx.lineWidth = m.lineWidth * 0.55;
    ctx.setLineDash([4 * m.unit, 4 * m.unit]);
    ctx.stroke();
    ctx.restore();
  }

  // Selection glow under-stroke
  if (isSelected && !isExport) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
    ctx.lineWidth = m.haloWidth * 2.0;
    ctx.stroke();
  }

  // Compute shortened shaft for filled arrows so tips sit precisely at (x1, y1) and (x2, y2)
  const ux = len > 0.001 ? dx / len : 1;
  const uy = len > 0.001 ? dy / len : 0;
  const inset = cap === 'arrow' ? Math.min(m.arrowLen * 0.72, len * 0.35) : 0;
  const sx1 = x1 + ux * inset;
  const sy1 = y1 + uy * inset;
  const sx2 = x2 - ux * inset;
  const sy2 = y2 - uy * inset;

  // Main shaft halo + stroke
  if (len > 1) {
    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = m.haloWidth;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(sx1, sy1);
    ctx.lineTo(sx2, sy2);
    ctx.strokeStyle = color.hex;
    ctx.lineWidth = m.lineWidth;
    if (isDraft) {
      ctx.setLineDash([8 * m.unit, 5 * m.unit]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Draw endpoint caps at exact (x1, y1) and (x2, y2)
  const drawCap = (px, py, dirAngle) => {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(dirAngle);

    if (cap === 'arrow') {
      // Crisp perpendicular architectural witness tick right at endpoint tip
      const halfTick = m.tickLen * 0.82;
      ctx.beginPath();
      ctx.moveTo(0, -halfTick);
      ctx.lineTo(0, halfTick);
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = m.haloWidth * 0.78;
      ctx.stroke();
      ctx.strokeStyle = color.hex;
      ctx.lineWidth = m.lineWidth * 0.85;
      ctx.stroke();

      // Solid arrowhead pointing toward (0, 0) from +x side
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(m.arrowLen, -m.arrowHalfW);
      ctx.lineTo(m.arrowLen * 0.82, 0);
      ctx.lineTo(m.arrowLen, m.arrowHalfW);
      ctx.closePath();
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = m.lineWidth * 0.9;
      ctx.stroke();
      ctx.fillStyle = color.hex;
      ctx.fill();
    } else if (cap === 'tick') {
      // Architectural drafting tick: perpendicular bar + 45-deg slash
      const halfTick = m.tickLen * 1.1;
      const slash = m.tickLen * 0.65;
      ctx.beginPath();
      ctx.moveTo(0, -halfTick);
      ctx.lineTo(0, halfTick);
      ctx.moveTo(-slash, slash);
      ctx.lineTo(slash, -slash);
      ctx.strokeStyle = haloColor;
      ctx.lineWidth = m.haloWidth * 0.9;
      ctx.stroke();
      ctx.strokeStyle = color.hex;
      ctx.lineWidth = m.lineWidth * 1.05;
      ctx.stroke();
    } else if (cap === 'dot') {
      ctx.beginPath();
      ctx.arc(0, 0, m.dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = haloColor;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, m.dotRadius * 0.78, 0, Math.PI * 2);
      ctx.fillStyle = color.hex;
      ctx.fill();
    }

    ctx.restore();
  };

  if (len > 1) {
    drawCap(x1, y1, angle);
    drawCap(x2, y2, angle + Math.PI);
  } else {
    // Single pending start point marker
    ctx.beginPath();
    ctx.arc(x1, y1, m.dotRadius * 1.15, 0, Math.PI * 2);
    ctx.fillStyle = color.hex;
    ctx.fill();
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = m.lineWidth * 0.8;
    ctx.stroke();
  }

  // Draw dimension label pill
  if (geom.text && !isDraft) {
    const px = geom.cx - geom.pillW / 2;
    const py = geom.cy - geom.pillH / 2;
    const fUnit = m.fontUnit;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 10 * fUnit;
    ctx.shadowOffsetY = 2 * fUnit;

    drawRoundedRect(ctx, px, py, geom.pillW, geom.pillH, m.pillRadius);
    ctx.fillStyle = color.pillBg;
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.lineWidth = (isSelected && !isExport ? 2.6 : 1.5) * Math.max(m.unit, fUnit * 0.85);
    ctx.strokeStyle = isSelected && !isExport ? '#F59E0B' : color.border;
    ctx.stroke();

    ctx.font = `600 ${m.fontSize}px "JetBrains Mono", "Noto Sans JP", sans-serif`;
    ctx.fillStyle = !dim.value && !dim.note && !isExport ? '#A1A8B3' : color.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(geom.text, geom.cx, geom.cy + fUnit * 0.6);
    ctx.restore();
  }

  // Interactive endpoint handles when selected (constant screen-space radius)
  if (isSelected && !isExport && !isDraft) {
    const inv = 1 / Math.max(cameraScale, 0.05);
    const handleR = 9.5 * inv;
    const ringW = 2.4 * inv;

    const drawHandle = (hx, hy) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, handleR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(20, 22, 25, 0.82)';
      ctx.fill();
      ctx.lineWidth = ringW;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(hx, hy, 3.2 * inv, 0, Math.PI * 2);
      ctx.fillStyle = '#F59E0B';
      ctx.fill();
      ctx.restore();
    };

    drawHandle(x1, y1);
    drawHandle(x2, y2);
  }

  ctx.restore();
}

/**
 * Draw the circular Precision Magnifier Loupe in screen coordinates.
 * Automatically dodges the pointer so it never obscures the target.
 */
export function drawMagnifierLoupe(ctx, canvasWidth, canvasHeight, state) {
  const { img, dimensions, draftDim, camera, loupe } = state;
  const scales = normalizeScales(state);
  if (!loupe || !loupe.active || !img) return;

  const isCompact = canvasWidth < 600;
  const radius = isCompact ? 62 : 78;
  const margin = isCompact ? 16 : 24;
  const topOffset = isCompact ? 56 : 24;

  // Pick top-left or top-right corner opposite the pointer
  const placeRight = loupe.screenX < canvasWidth * 0.45 && loupe.screenY < canvasHeight * 0.55;
  const cx = placeRight ? canvasWidth - radius - margin : radius + margin;
  const cy = radius + topOffset;

  // Loupe magnification: at least 2.8x image pixels or 2.2x current view scale
  const loupeScale = Math.min(18, Math.max(camera.scale * 2.2, 2.8));

  ctx.save();

  // Outer drop shadow
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#141619';
  ctx.fill();
  ctx.shadowColor = 'transparent';

  // Clip circle and render magnified photo + dimensions
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 2, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = '#141619';
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

  ctx.translate(cx, cy);
  ctx.scale(loupeScale, loupeScale);
  ctx.translate(-loupe.imgX, -loupe.imgY);

  ctx.drawImage(img, 0, 0);

  for (const dim of dimensions) {
    drawDimension(ctx, dim, img, {
      ...scales,
      isSelected: false,
      isDraft: false,
      isExport: false,
      cameraScale: loupeScale
    });
  }

  if (draftDim) {
    drawDimension(ctx, draftDim, img, {
      ...scales,
      isSelected: false,
      isDraft: true,
      isExport: false,
      cameraScale: loupeScale
    });
  }

  ctx.restore();

  // Precision crosshair inside loupe (open center aperture to see exact pixel)
  const gap = 8;
  const arm = 22;
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy); ctx.lineTo(cx - gap, cy);
  ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + arm, cy);
  ctx.moveTo(cx, cy - arm); ctx.lineTo(cx, cy - gap);
  ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + arm);
  ctx.stroke();

  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy); ctx.lineTo(cx - gap, cy);
  ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + arm, cy);
  ctx.moveTo(cx, cy - arm); ctx.lineTo(cx, cy - gap);
  ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + arm);
  ctx.stroke();

  // Center pinpoint dot
  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Crisp metallic bezel ring
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#F59E0B';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, radius - 2.5, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(20, 22, 25, 0.85)';
  ctx.stroke();

  // Badge beneath loupe (snap angle or magnification)
  const badgeText = loupe.snapLabel || `${(loupeScale / Math.max(camera.scale, 0.1)).toFixed(1)}x 精密ルーペ`;
  ctx.font = '600 11px "JetBrains Mono", "Noto Sans JP", sans-serif';
  const bw = ctx.measureText(badgeText).width + 16;
  const bh = 22;
  const bx = cx - bw / 2;
  const by = cy + radius + 8;

  drawRoundedRect(ctx, bx, by, bw, bh, 999);
  ctx.fillStyle = loupe.snapLabel ? 'rgba(245, 158, 11, 0.95)' : 'rgba(20, 22, 25, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = loupe.snapLabel ? '#141619' : '#F4F5F7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, cx, by + bh / 2 + 0.5);

  ctx.restore();
}

/**
 * Render the complete interactive canvas scene.
 */
export function renderScene(canvas, state) {
  const { img, camera, dimensions, selectedId, draftDim, loupe } = state;
  const scales = normalizeScales(state);
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  // Studio dark background
  ctx.fillStyle = '#141619';
  ctx.fillRect(0, 0, width, height);

  if (img) {
    ctx.save();
    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.scale, camera.scale);

    // Subtle photo frame shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 32 / Math.max(camera.scale, 0.2);
    ctx.fillStyle = '#0d0f12';
    ctx.fillRect(0, 0, img.naturalWidth, img.naturalHeight);
    ctx.restore();

    // Draw photo
    ctx.drawImage(img, 0, 0);

    // Draw saved dimension lines
    for (const dim of dimensions) {
      drawDimension(ctx, dim, img, {
        ...scales,
        isSelected: dim.id === selectedId,
        isDraft: false,
        isExport: false,
        cameraScale: camera.scale
      });
    }

    // Draw live draft line (while dragging or click-click placing)
    if (draftDim) {
      drawDimension(ctx, draftDim, img, {
        ...scales,
        isSelected: false,
        isDraft: true,
        isExport: false,
        cameraScale: camera.scale
      });
    }

    ctx.restore();

    // Draw Precision Magnifier Loupe in screen space
    if (loupe && loupe.active) {
      drawMagnifierLoupe(ctx, width, height, state);
    }
  }

  ctx.restore();
}

/**
 * Hit test in screen coordinates against endpoint handles, label pills, and line shafts.
 * Returns { type: 'start' | 'end' | 'label' | 'line', dim } or null.
 */
export function hitTestDimensions(canvas, state, screenX, screenY) {
  const { img, camera, dimensions, selectedId } = state;
  const scales = normalizeScales(state);
  if (!img || !dimensions.length) return null;

  const imgX = (screenX - camera.x) / camera.scale;
  const imgY = (screenY - camera.y) / camera.scale;
  const handleHitR = 20 / camera.scale; // generous 20px screen-space touch target
  const lineHitDist = 14 / camera.scale;

  const ctx = canvas.getContext('2d');

  // 1. Prioritize endpoint handles of currently selected dimension
  if (selectedId) {
    const sel = dimensions.find((d) => d.id === selectedId);
    if (sel) {
      if (Math.hypot(imgX - sel.x1, imgY - sel.y1) <= handleHitR) {
        return { type: 'start', dim: sel };
      }
      if (Math.hypot(imgX - sel.x2, imgY - sel.y2) <= handleHitR) {
        return { type: 'end', dim: sel };
      }
    }
  }

  // 2. Check label pills & handles top-to-bottom (last drawn on top)
  for (let i = dimensions.length - 1; i >= 0; i--) {
    const dim = dimensions[i];
    const geom = computeLabelGeometry(ctx, dim, img, scales, false);
    const pad = 6 / camera.scale;
    if (
      geom.text &&
      imgX >= geom.cx - geom.pillW / 2 - pad &&
      imgX <= geom.cx + geom.pillW / 2 + pad &&
      imgY >= geom.cy - geom.pillH / 2 - pad &&
      imgY <= geom.cy + geom.pillH / 2 + pad
    ) {
      return { type: 'label', dim };
    }
  }

  // 3. Check endpoints of any dimension
  for (let i = dimensions.length - 1; i >= 0; i--) {
    const dim = dimensions[i];
    if (Math.hypot(imgX - dim.x1, imgY - dim.y1) <= handleHitR * 0.85) {
      return { type: 'start', dim };
    }
    if (Math.hypot(imgX - dim.x2, imgY - dim.y2) <= handleHitR * 0.85) {
      return { type: 'end', dim };
    }
  }

  // 4. Check line segment shafts
  for (let i = dimensions.length - 1; i >= 0; i--) {
    const dim = dimensions[i];
    const d = pointToSegmentDistance(imgX, imgY, dim.x1, dim.y1, dim.x2, dim.y2);
    if (d <= lineHitDist) {
      return { type: 'line', dim };
    }
  }

  return null;
}

function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Render full-resolution annotated image to a Blob for download or Web Share API.
 */
export function exportAnnotatedBlob(img, dimensions, scaleOrOpts = 1.0, mimeType = 'image/png') {
  const scales = normalizeScales(scaleOrOpts);
  return new Promise((resolve, reject) => {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = img.naturalWidth;
    outCanvas.height = img.naturalHeight;
    const ctx = outCanvas.getContext('2d');

    ctx.drawImage(img, 0, 0);
    for (const dim of dimensions) {
      drawDimension(ctx, dim, img, {
        ...scales,
        isSelected: false,
        isDraft: false,
        isExport: true,
        cameraScale: 1
      });
    }

    outCanvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('画像の書き出しに失敗しました'));
      },
      mimeType,
      0.94
    );
  });
}
