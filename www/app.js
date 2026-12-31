(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = $('board');
  const ctx = canvas.getContext('2d');
  const hint = $('boardHint');
  const laserDot = $('laserDot');
  const STORAGE_KEY = 'sboorti_beautiful_stage1_v1';

  const clone = (value) => JSON.parse(JSON.stringify(value));
  const makePage = () => ({ id: Date.now() + Math.random(), background: 'white', strokes: [], objects: [], pdfImage: null, template: null });
  let pages = [];
  let pageIndex = 0;
  let activeTool = 'pen';
  let selectedId = null;
  let currentStroke = null;
  let previewShape = null;
  let pointerStart = null;
  let dragState = null;
  let history = [];
  let redoHistory = [];
  let toastTimer = null;
  let laserTimer = null;
  const imageCache = new Map();
  let view = { scale: 1, x: 0, y: 0 };
  const activePointers = new Map();
  let gesture = null;
  let clipboardObject = null;
  let mediaRecorder = null;
  let recordingStream = null;
  let recordingChunks = [];
  let recordingStartedAt = 0;
  let dbPromise = null;

  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (stored && Array.isArray(stored.pages) && stored.pages.length) {
      pages = stored.pages;
      pageIndex = Math.min(Math.max(0, stored.pageIndex || 0), pages.length - 1);
    }
  } catch (_) {}
  if (!pages.length) pages = [makePage()];


  function openAppDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('SboortiBeautifulDB', 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('documents')) database.createObjectStore('documents');
        if (!database.objectStoreNames.contains('recordings')) database.createObjectStore('recordings');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB unavailable'));
    });
    return dbPromise;
  }

  async function restoreIndexedDocument() {
    try {
      const database = await openAppDatabase();
      const stored = await new Promise((resolve, reject) => {
        const request = database.transaction('documents', 'readonly').objectStore('documents').get('main');
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      if (stored && Array.isArray(stored.pages) && stored.pages.length) {
        pages = stored.pages;
        pageIndex = Math.min(Math.max(0, stored.pageIndex || 0), pages.length - 1);
      }
    } catch (error) {
      console.warn('IndexedDB restore failed; local backup will be used.', error);
    }
  }

  async function writeIndexedDocument(state) {
    const database = await openAppDatabase();
    await new Promise((resolve, reject) => {
      const request = database.transaction('documents', 'readwrite').objectStore('documents').put(state, 'main');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  async function saveRecordingBlob(blob) {
    const database = await openAppDatabase();
    const item = {
      id: 'recording-' + Date.now(),
      createdAt: new Date().toISOString(),
      mimeType: blob.type || 'video/webm',
      blob
    };
    await new Promise((resolve, reject) => {
      const request = database.transaction('recordings', 'readwrite').objectStore('recordings').put(item, item.id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    return item;
  }

  function getCachedImage(key, src) {
    let image = imageCache.get(key);
    if (!image) {
      image = new Image();
      imageCache.set(key, image);
      image.onload = () => draw();
      image.onerror = () => notify('تعذّر تحميل صورة الصفحة');
      image.src = src;
    }
    return image;
  }

  async function waitForPageAssets(pageData) {
    const jobs = [];
    if (pageData.pdfImage) {
      const image = getCachedImage('pdf-' + pageData.id, pageData.pdfImage);
      if (!image.complete) jobs.push(new Promise((resolve) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
      }));
    }
    (pageData.objects || []).filter((obj) => obj.type === 'image').forEach((obj) => {
      const image = getCachedImage(obj.id, obj.src);
      if (!image.complete) jobs.push(new Promise((resolve) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
      }));
    });
    await Promise.all(jobs);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function updateViewport() {
    canvas.style.cursor = activeTool === 'select' ? 'move' : activeTool === 'text' ? 'text' : activeTool === 'laser' ? 'none' : activeTool === 'pan' ? 'grab' : 'crosshair';
    draw();
  }

  const page = () => pages[pageIndex];
  const settings = () => ({
    color: $('inkColor').value,
    width: Number($('inkWidth').value),
    opacity: Number($('inkOpacity').value) / 100,
    penType: $('penType').value,
    shape: $('shapeType').value
  });
  const arabicNumber = (n) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

  function notify(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1900);
  }

  function persist() {
    const state = { pages, pageIndex, savedAt: Date.now() };
    try {
      const compact = JSON.stringify({ pages, pageIndex });
      if (compact.length < 2500000) localStorage.setItem(STORAGE_KEY, compact);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify({ pageIndex, indexedDbBackup: true }));
    } catch (_) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ pageIndex, indexedDbBackup: true })); } catch (_) {}
    }
    writeIndexedDocument(state).catch((error) => {
      console.warn('Automatic IndexedDB save failed.', error);
      notify('تعذّر إكمال الحفظ التلقائي؛ تحقق من مساحة الجهاز');
    });
    hint.classList.toggle('hidden', page().strokes.length + page().objects.length > 0 || !!page().pdfImage);
  }

  function snapshot() {
    history.push(clone(page()));
    if (history.length > 60) history.shift();
    redoHistory = [];
  }

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function getSize() {
    const rect = canvas.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  function drawBackground() {
    const size = getSize();
    const visibleLeft = -view.x / view.scale;
    const visibleTop = -view.y / view.scale;
    const visibleWidth = size.width / view.scale;
    const visibleHeight = size.height / view.scale;
    const type = page().background;
    const color = type === 'black' ? '#16191b' : type === 'lesson' ? '#fffdf5' : '#ffffff';
    ctx.fillStyle = color;
    ctx.fillRect(visibleLeft, visibleTop, visibleWidth, visibleHeight);

    if (page().pdfImage) {
      const image = getCachedImage('pdf-' + page().id, page().pdfImage);
      if (image.complete && image.naturalWidth) {
        const fit = Math.min(size.width / image.naturalWidth, size.height / image.naturalHeight);
        const w = image.naturalWidth * fit;
        const h = image.naturalHeight * fit;
        ctx.drawImage(image, (size.width - w) / 2, (size.height - h) / 2, w, h);
      }
      return;
    }

    if (['lined','grid','dots','lesson','math','science','arabic'].includes(type)) {
      ctx.save();
      ctx.lineWidth = 1 / view.scale;
      ctx.strokeStyle = type === 'lesson' ? '#e9e1cc' : type === 'arabic' ? '#d8e5e2' : '#dce5e5';
      ctx.fillStyle = type === 'lesson' ? '#e5d9bd' : '#d9e2e3';
      if (type === 'lined' || type === 'arabic') {
        const step = type === 'arabic' ? 42 : 32;
        const firstLine = Math.floor(visibleTop / step) * step;
        for (let y = firstLine; y < visibleTop + visibleHeight + step; y += step) {
          ctx.beginPath(); ctx.moveTo(visibleLeft, y); ctx.lineTo(visibleLeft + visibleWidth, y); ctx.stroke();
          if (type === 'arabic') {
            ctx.strokeStyle = '#e6cfc9';
            ctx.beginPath(); ctx.moveTo(visibleLeft, y + 9); ctx.lineTo(visibleLeft + visibleWidth, y + 9); ctx.stroke();
            ctx.strokeStyle = '#d8e5e2';
          }
        }
      } else if (type === 'dots' || type === 'science') {
        const step = 24;
        const firstY = Math.floor(visibleTop / step) * step;
        const firstX = Math.floor(visibleLeft / step) * step;
        for (let y = firstY; y < visibleTop + visibleHeight + step; y += step) {
          for (let x = firstX; x < visibleLeft + visibleWidth + step; x += step) {
            ctx.beginPath(); ctx.arc(x, y, 1.1 / view.scale, 0, Math.PI * 2); ctx.fill();
          }
        }
      } else {
        const step = type === 'lesson' ? 28 : 30;
        const firstX = Math.floor(visibleLeft / step) * step;
        const firstY = Math.floor(visibleTop / step) * step;
        for (let x = firstX; x < visibleLeft + visibleWidth + step; x += step) {
          ctx.beginPath(); ctx.moveTo(x, visibleTop); ctx.lineTo(x, visibleTop + visibleHeight); ctx.stroke();
        }
        for (let y = firstY; y < visibleTop + visibleHeight + step; y += step) {
          ctx.beginPath(); ctx.moveTo(visibleLeft, y); ctx.lineTo(visibleLeft + visibleWidth, y); ctx.stroke();
        }
      }
      ctx.restore();
    }
  }
  function drawStroke(stroke) {
    if (!stroke.points || stroke.points.length < 1) return;
    ctx.save();
    ctx.globalAlpha = stroke.opacity == null ? 1 : stroke.opacity;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (stroke.kind === 'pencil') ctx.setLineDash([1.2, 1.1]);
    if (stroke.kind === 'glow') {
      ctx.shadowColor = stroke.color;
      ctx.shadowBlur = 12;
    }
    if (stroke.kind === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.lineCap = 'square';
    }
    const pts = stroke.points;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (stroke.kind === 'smooth' && pts.length > 2) {
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i].x + pts[i + 1].x) / 2;
        const midY = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
    } else {
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    }
    if (pts.length === 1) {
      ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, Math.max(1, stroke.width / 2), 0, Math.PI * 2); ctx.fill();
    } else ctx.stroke();
    ctx.restore();
  }

  function drawObject(obj) {
    ctx.save();
    if (obj.type === 'text') {
      const size = Number(obj.size) || 30;
      const lines = String(obj.text || '').split('\n');
      const lineHeight = size * 1.48;
      const align = obj.align || 'right';
      const anchorX = align === 'left' ? obj.x : align === 'center' ? obj.x + obj.w / 2 : obj.x + obj.w;
      const centerX = obj.x + obj.w / 2;
      const centerY = obj.y + Math.max(size, (obj.h || lineHeight) / 2);
      ctx.translate(centerX, centerY);
      ctx.rotate((Number(obj.rotation) || 0) * Math.PI / 180);
      ctx.translate(-centerX, -centerY);
      ctx.fillStyle = obj.color || '#183b56';
      ctx.globalAlpha = obj.opacity == null ? 1 : obj.opacity;
      ctx.font = (obj.weight || 400) + ' ' + size + 'px "' + (obj.fontFamily || 'Amiri') + '", Tahoma, Arial, sans-serif';
      ctx.textAlign = align;
      ctx.textBaseline = 'top';
      ctx.direction = 'rtl';
      lines.forEach((line, index) => ctx.fillText(line, anchorX, obj.y + index * lineHeight, obj.w));
      if (obj.traceEnabled) {
        ctx.save();
        ctx.globalAlpha = Math.max(.02, Math.min(.8, Number(obj.traceOpacity) || .18));
        ctx.strokeStyle = obj.traceColor || '#7d9aa0';
        ctx.lineWidth = Math.max(.8, size * .035);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([.1, Math.max(2, Number(obj.traceSpacing) || 5)]);
        const blockStep = Math.max(lineHeight, lines.length * lineHeight);
        const firstTraceY = obj.y + lines.length * lineHeight + Math.max(10, size * .35);
        const boardBottom = getSize().height;
        for (let y = firstTraceY; y + lines.length * lineHeight <= boardBottom + blockStep; y += blockStep) {
          lines.forEach((line, index) => ctx.strokeText(line, anchorX, y + index * lineHeight, obj.w));
        }
        ctx.restore();
      }
    } else if (obj.type === 'sticky') {
      ctx.fillStyle = obj.noteColor || '#fff0ad';
      ctx.shadowColor = '#182c2c22'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3;
      ctx.fillRect(obj.x, obj.y, obj.w, obj.h);
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = '#594d2e';
      ctx.font = '17px Tahoma, Arial, sans-serif';
      ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.direction = 'rtl';
      String(obj.text || 'ملاحظة جديدة').split('\n').forEach((line, index) => ctx.fillText(line, obj.x + obj.w - 12, obj.y + 12 + index * 25, obj.w - 24));
    } else if (obj.type === 'shape') {
      ctx.strokeStyle = obj.color || '#183b56';
      ctx.fillStyle = obj.fill || 'transparent';
      ctx.lineWidth = obj.lineWidth || 3;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const x = obj.x, y = obj.y, w = obj.w, h = obj.h;
      if (obj.shape === 'ellipse') {
        ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2); ctx.stroke();
      } else if (obj.shape === 'triangle') {
        ctx.beginPath(); ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath(); ctx.stroke();
      } else if (obj.shape === 'arrow') {
        ctx.beginPath(); ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2); ctx.moveTo(x + w - 15, y + h / 2 - 12); ctx.lineTo(x + w, y + h / 2); ctx.lineTo(x + w - 15, y + h / 2 + 12); ctx.stroke();
      } else if (obj.shape === 'line') {
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); ctx.stroke();
      } else {
        ctx.strokeRect(x, y, w, h);
      }
    } else if (obj.type === 'image') {
      const image = getCachedImage(obj.id, obj.src);
      try { if (image.complete && image.naturalWidth) ctx.drawImage(image, obj.x, obj.y, obj.w, obj.h); } catch (_) {}
    }
    ctx.restore();
  }

  function objectBounds(obj) {
    return { x: obj.x, y: obj.y, w: Math.max(32, obj.w || 32), h: Math.max(30, obj.h || 30) };
  }

  function drawSelection() {
    const obj = page().objects.find((item) => item.id === selectedId);
    if (!obj) return;
    const b = objectBounds(obj);
    ctx.save();
    ctx.strokeStyle = '#267dbe';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
    ctx.setLineDash([]);
    ctx.fillStyle = '#267dbe';
    ctx.fillRect(b.x + b.w - 6, b.y + b.h - 6, 12, 12);
    ctx.restore();
  }

  function draw() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.translate(view.x, view.y);
    ctx.scale(view.scale, view.scale);
    drawBackground();
    page().strokes.forEach(drawStroke);
    page().objects.forEach(drawObject);
    if (currentStroke) drawStroke(currentStroke);
    if (previewShape) drawObject(previewShape);
    drawSelection();
    hint.classList.toggle('hidden', page().strokes.length + page().objects.length > 0 || !!page().pdfImage);
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left - view.x) / view.scale, y: (event.clientY - rect.top - view.y) / view.scale };
  }

  function distanceToSegment(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (!dx && !dy) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  function eraseAt(point) {
    const beforeStrokes = page().strokes.length;
    page().strokes = page().strokes.filter((stroke) => {
      const points = stroke.points || [];
      if (points.length === 1) return Math.hypot(point.x - points[0].x, point.y - points[0].y) > 15 + stroke.width;
      for (let i = 1; i < points.length; i++) {
        if (distanceToSegment(point, points[i - 1], points[i]) < 13 + stroke.width / 2) return false;
      }
      return true;
    });
    const beforeObjects = page().objects.length;
    page().objects = page().objects.filter((obj) => {
      const b = objectBounds(obj);
      return !(point.x >= b.x - 8 && point.x <= b.x + b.w + 8 && point.y >= b.y - 8 && point.y <= b.y + b.h + 8);
    });
    if (beforeStrokes !== page().strokes.length || beforeObjects !== page().objects.length) {
      selectedId = null;
      draw();
    }
  }

  function findObject(point) {
    for (let i = page().objects.length - 1; i >= 0; i--) {
      const obj = page().objects[i], b = objectBounds(obj);
      if (point.x >= b.x - 5 && point.x <= b.x + b.w + 5 && point.y >= b.y - 5 && point.y <= b.y + b.h + 5) return obj;
    }
    return null;
  }

  function perpendicularDistance(point, a, b) {
    return distanceToSegment(point, a, b);
  }

  function simplifyPath(points, tolerance) {
    if (points.length <= 3) return points.slice();
    let maxDistance = 0, index = 0;
    const first = points[0], last = points[points.length - 1];
    for (let i = 1; i < points.length - 1; i++) {
      const distance = perpendicularDistance(points[i], first, last);
      if (distance > maxDistance) { maxDistance = distance; index = i; }
    }
    if (maxDistance <= tolerance) return [first, last];
    const left = simplifyPath(points.slice(0, index + 1), tolerance);
    const right = simplifyPath(points.slice(index), tolerance);
    return left.slice(0, -1).concat(right);
  }

  function recognizeShape(stroke) {
    const points = stroke.points || [];
    if (points.length < 7 || !$('autoShape').checked) return null;
    const first = points[0], last = points[points.length - 1];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, pathLength = 0;
    points.forEach((point, index) => {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
      if (index) pathLength += Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y);
    });
    const width = maxX - minX, height = maxY - minY;
    if (Math.max(width, height) < 28) return null;
    const direct = Math.hypot(last.x - first.x, last.y - first.y);
    const common = {
      id: 'smart-' + Date.now() + '-' + Math.random(),
      type: 'shape', x: minX, y: minY, w: Math.max(24, width), h: Math.max(24, height),
      color: stroke.color, lineWidth: Math.max(2, stroke.width), fill: 'transparent'
    };
    if (direct > 32 && pathLength / direct < 1.13) {
      common.shape = 'line';
      common.x = Math.min(first.x, last.x);
      common.y = Math.min(first.y, last.y);
      common.w = Math.max(24, Math.abs(last.x - first.x));
      common.h = Math.max(24, Math.abs(last.y - first.y));
      return common;
    }
    const closed = Math.hypot(first.x - last.x, first.y - last.y) < Math.max(18, Math.min(width, height) * .24);
    if (!closed || width < 24 || height < 24) return null;
    const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
    const normalizedRadii = points.map((point) => Math.hypot(
      (point.x - centerX) / Math.max(1, width / 2),
      (point.y - centerY) / Math.max(1, height / 2)
    ));
    const average = normalizedRadii.reduce((sum, value) => sum + value, 0) / normalizedRadii.length;
    const variance = normalizedRadii.reduce((sum, value) => sum + Math.pow(value - average, 2), 0) / normalizedRadii.length;
    if (Math.sqrt(variance) / Math.max(.001, average) < .19) {
      common.shape = 'ellipse';
    } else {
      const simplified = simplifyPath(points, Math.max(5, Math.min(width, height) * .055));
      const corners = simplified.length > 2 && Math.hypot(
        simplified[0].x - simplified[simplified.length - 1].x,
        simplified[0].y - simplified[simplified.length - 1].y
      ) < Math.max(18, Math.min(width, height) * .24) ? simplified.length - 1 : simplified.length;
      if (corners <= 3) common.shape = 'triangle';
      else if (corners <= 5) common.shape = 'rect';
      else common.shape = 'ellipse';
    }
    return common;
  }

  function canvasPointerDown(event) {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    activePointers.set(event.pointerId, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    try { canvas.setPointerCapture(event.pointerId); } catch (_) {}

    if (activePointers.size >= 2) {
      const pair = Array.from(activePointers.values()).slice(0, 2);
      const center = { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 };
      const distance = Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y));
      gesture = {
        type: 'pinch',
        startDistance: distance,
        startScale: view.scale,
        worldX: (center.x - view.x) / view.scale,
        worldY: (center.y - view.y) / view.scale
      };
      currentStroke = null;
      previewShape = null;
      pointerStart = null;
      dragState = null;
      return;
    }

    const point = pointFromEvent(event);
    if (activeTool === 'pan') {
      gesture = { type: 'pan', startX: event.clientX, startY: event.clientY, viewX: view.x, viewY: view.y };
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      snapshot();
      const s = settings();
      currentStroke = {
        color: s.color,
        width: activeTool === 'highlighter' ? Math.max(12, s.width * 3) : s.width,
        opacity: activeTool === 'highlighter' ? Math.min(.28, s.opacity * .32) : s.opacity,
        kind: activeTool === 'highlighter' ? 'highlighter' : s.penType,
        points: [point]
      };
      draw();
    } else if (activeTool === 'eraser') {
      snapshot();
      eraseAt(point);
    } else if (activeTool === 'shape') {
      pointerStart = point;
      previewShape = { type: 'shape', shape: settings().shape, x: point.x, y: point.y, w: 1, h: 1, color: settings().color, lineWidth: settings().width, fill: 'transparent' };
    } else if (activeTool === 'select') {
      const obj = findObject(point);
      selectedId = obj ? obj.id : null;
      updateTextControls();
      if (obj) {
        snapshot();
        const b = objectBounds(obj);
        const onHandle = Math.abs(point.x - (b.x + b.w)) < 18 && Math.abs(point.y - (b.y + b.h)) < 18;
        dragState = { id: obj.id, start: point, origin: { x: obj.x, y: obj.y, w: obj.w, h: obj.h }, mode: onHandle ? 'resize' : 'move' };
      }
      draw();
    } else if (activeTool === 'laser') {
      showLaser(point);
    }
  }

  function canvasPointerMove(event) {
    const rect = canvas.getBoundingClientRect();
    if (activePointers.has(event.pointerId)) activePointers.set(event.pointerId, { x: event.clientX - rect.left, y: event.clientY - rect.top });

    if (gesture && gesture.type === 'pinch' && activePointers.size >= 2) {
      const pair = Array.from(activePointers.values()).slice(0, 2);
      const center = { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 };
      const distance = Math.max(1, Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y));
      view.scale = Math.max(.45, Math.min(3.5, gesture.startScale * distance / gesture.startDistance));
      view.x = center.x - gesture.worldX * view.scale;
      view.y = center.y - gesture.worldY * view.scale;
      draw();
      return;
    }
    if (gesture && gesture.type === 'pan') {
      view.x = gesture.viewX + event.clientX - gesture.startX;
      view.y = gesture.viewY + event.clientY - gesture.startY;
      draw();
      return;
    }
    if (activePointers.size > 1) return;

    const point = pointFromEvent(event);
    if (currentStroke) {
      currentStroke.points.push(point);
      draw();
    } else if (activeTool === 'eraser' && event.buttons) {
      eraseAt(point);
    } else if (previewShape && pointerStart) {
      previewShape.w = point.x - pointerStart.x;
      previewShape.h = point.y - pointerStart.y;
      draw();
    } else if (dragState) {
      const obj = page().objects.find((item) => item.id === dragState.id);
      if (!obj) return;
      const dx = point.x - dragState.start.x, dy = point.y - dragState.start.y;
      if (dragState.mode === 'resize') {
        obj.w = Math.max(32, dragState.origin.w + dx);
        obj.h = Math.max(28, dragState.origin.h + dy);
      } else {
        obj.x = dragState.origin.x + dx;
        obj.y = dragState.origin.y + dy;
      }
      draw();
    } else if (activeTool === 'laser' && event.buttons) {
      showLaser(point);
    }
  }

  function canvasPointerUp(event) {
    if (event && activePointers.has(event.pointerId)) activePointers.delete(event.pointerId);
    if (gesture) {
      if (gesture.type === 'pinch' && activePointers.size < 2) {
        gesture = null;
        persist();
        draw();
        return;
      }
      if (gesture.type === 'pan') {
        gesture = null;
        canvas.style.cursor = 'grab';
        persist();
        return;
      }
    }
    if (activePointers.size > 0) return;
    if (activeTool === 'eraser') persist();
    if (currentStroke) {
      const regularShape = recognizeShape(currentStroke);
      if (regularShape) {
        page().objects.push(regularShape);
        selectedId = regularShape.id;
      } else {
        page().strokes.push(currentStroke);
      }
      currentStroke = null;
      persist();
    }
    if (previewShape && pointerStart) {
      const obj = previewShape;
      const x2 = obj.x + obj.w, y2 = obj.y + obj.h;
      obj.x = Math.min(obj.x, x2); obj.y = Math.min(obj.y, y2);
      obj.w = Math.max(24, Math.abs(obj.w)); obj.h = Math.max(24, Math.abs(obj.h));
      snapshot();
      obj.id = 'obj-' + Date.now() + '-' + Math.random();
      page().objects.push(obj);
      previewShape = null; pointerStart = null;
      persist();
    }
    if (dragState) {
      dragState = null;
      persist();
    }
    if (activeTool === 'eraser') persist();
    draw();
  }

  function showLaser(point) {
    laserDot.style.display = 'block';
    laserDot.style.left = point.x + 'px';
    laserDot.style.top = point.y + 'px';
    clearTimeout(laserTimer);
    laserTimer = setTimeout(() => { laserDot.style.display = 'none'; }, 1100);
  }

  function selectTool(tool) {
    activeTool = tool;
    document.querySelectorAll('.tool-button').forEach((button) => button.classList.toggle('active', button.dataset.tool === tool));
    canvas.style.cursor = tool === 'select' ? 'move' : tool === 'pan' ? 'grab' : tool === 'text' ? 'text' : tool === 'laser' ? 'none' : 'crosshair';
    if (tool === 'text') openTextDialog(false);
    if (tool === 'image') $('imageInput').click();
    if (tool === 'sticky') addSticky();
    if (tool === 'laser') notify('مؤشر الليزر جاهز');
  }

  function addText(text, options = {}) {
    if (!text.trim()) return;
    snapshot();
    const size = Number(options.size) || 32;
    const lines = text.split('\n');
    const width = Math.max(130, getSize().width - 32);
    const lineHeight = size * 1.48;
    const traced = !!options.traceEnabled;
    const obj = {
      id: 'obj-' + Date.now() + '-' + Math.random(),
      type: 'text', text, x: 16, y: traced ? 22 : Math.max(18, getSize().height / 2 - size),
      w: width, h: Math.max(size * 1.5, lines.length * lineHeight), size,
      color: options.color || '#183b56',
      weight: Number(options.weight) || 400,
      fontFamily: options.fontFamily || 'Amiri',
      align: options.align || 'right',
      opacity: 1, rotation: 0,
      traceEnabled: traced,
      traceSpacing: Number(options.traceSpacing) || 5,
      traceColor: options.traceColor || '#7d9aa0',
      traceOpacity: (Number(options.traceOpacity) || 18) / 100
    };
    page().objects.push(obj);
    selectedId = obj.id;
    activeTool = 'select';
    document.querySelectorAll('.tool-button').forEach((button) => button.classList.toggle('active', button.dataset.tool === 'select'));
    updateTextControls();
    persist(); draw();
  }

  function resetTextDialogOptions() {
    $('textFont').value = 'Amiri';
    $('textSize').value = '32';
    $('textColor').value = '#183b56';
    $('textWeight').value = '400';
    $('textAlign').value = 'right';
    $('traceEnabled').checked = false;
    $('traceSpacing').value = '5';
    $('traceColor').value = '#7d9aa0';
    $('traceOpacity').value = '18';
  }

  function openTextDialog(isSticky) {
    $('dialogTitle').textContent = isSticky ? 'كتابة ملاحظة لاصقة' : 'إضافة نص إلى السبورة';
    $('textInput').value = '';
    $('textInput').placeholder = isSticky ? 'اكتب ملاحظتك هنا...' : 'اكتب النص العربي هنا...';
    $('textStyleOptions').hidden = !!isSticky;
    $('textDialog').dataset.sticky = isSticky ? 'yes' : 'no';
    if (!isSticky) resetTextDialogOptions();
    $('textDialog').showModal();
    setTimeout(() => $('textInput').focus(), 80);
  }

  function addSticky() {
    $('textDialog').dataset.sticky = 'yes';
    $('dialogTitle').textContent = 'كتابة ملاحظة لاصقة';
    $('textInput').value = '';
    $('textInput').placeholder = 'اكتب ملاحظتك هنا...';
    $('textStyleOptions').hidden = true;
    $('textDialog').showModal();
    setTimeout(() => $('textInput').focus(), 80);
  }

  function updateTextControls() {
    const bar = $('textControlbar');
    const obj = page().objects.find((item) => item.id === selectedId && item.type === 'text');
    bar.hidden = !obj;
    if (!obj) return;
    $('selectedTextSize').value = String(obj.size || 32);
    $('selectedTextWeight').value = String(obj.weight || 400);
    $('selectedTextColor').value = obj.color || '#183b56';
    $('selectedTextRotation').value = String(obj.rotation || 0);
    $('selectedRotationValue').textContent = arabicNumber(Math.round(obj.rotation || 0)) + '°';
    $('selectedTextOpacity').value = String(Math.round((obj.opacity == null ? 1 : obj.opacity) * 100));
    $('selectedTextAlign').value = obj.align || 'right';
    $('selectedTraceEnabled').checked = !!obj.traceEnabled;
    $('selectedTraceSpacing').value = String(obj.traceSpacing || 5);
    $('selectedTraceColor').value = obj.traceColor || '#7d9aa0';
    $('selectedTraceOpacity').value = String(Math.round((obj.traceOpacity == null ? .18 : obj.traceOpacity) * 100));
  }

  let textControlEditActive = false;
  function bindTextControl(id, applyValue) {
    const control = $(id);
    const apply = () => {
      const obj = page().objects.find((item) => item.id === selectedId && item.type === 'text');
      if (!obj) return;
      if (!textControlEditActive) {
        snapshot();
        textControlEditActive = true;
      }
      applyValue(obj, control);
      $('selectedRotationValue').textContent = arabicNumber(Math.round(Number(obj.rotation) || 0)) + '°';
      persist();
      draw();
    };
    control.addEventListener('input', apply);
    control.addEventListener('change', () => {
      apply();
      textControlEditActive = false;
    });
  }

  bindTextControl('selectedTextSize', (obj, el) => { obj.size = Number(el.value); obj.h = Math.max(obj.h || 0, obj.size * 1.5); });
  bindTextControl('selectedTextWeight', (obj, el) => { obj.weight = Number(el.value); });
  bindTextControl('selectedTextColor', (obj, el) => { obj.color = el.value; });
  bindTextControl('selectedTextRotation', (obj, el) => { obj.rotation = Number(el.value); });
  bindTextControl('selectedTextOpacity', (obj, el) => { obj.opacity = Number(el.value) / 100; });
  bindTextControl('selectedTextAlign', (obj, el) => { obj.align = el.value; });
  bindTextControl('selectedTraceEnabled', (obj, el) => { obj.traceEnabled = el.checked; });
  bindTextControl('selectedTraceSpacing', (obj, el) => { obj.traceSpacing = Number(el.value); });
  bindTextControl('selectedTraceColor', (obj, el) => { obj.traceColor = el.value; });
  bindTextControl('selectedTraceOpacity', (obj, el) => { obj.traceOpacity = Number(el.value) / 100; });

  function insertImage(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        snapshot();
        const maxW = Math.min(getSize().width * .58, 360);
        const scale = Math.min(1, maxW / image.width, 260 / image.height);
        const w = Math.max(60, image.width * scale), h = Math.max(45, image.height * scale);
        const obj = { id: 'obj-' + Date.now(), type: 'image', src: reader.result, x: (getSize().width - w) / 2, y: (getSize().height - h) / 2, w, h };
        page().objects.push(obj); selectedId = obj.id; activeTool = 'select';
        document.querySelectorAll('.tool-button').forEach((button) => button.classList.toggle('active', button.dataset.tool === 'select'));
        persist(); draw();
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function updatePageLabel() {
    $('pageLabel').textContent = 'الصفحة ' + arabicNumber(pageIndex + 1) + ' من ' + arabicNumber(pages.length);
  }

  function switchPage(index) {
    pageIndex = Math.max(0, Math.min(pages.length - 1, index));
    selectedId = null; currentStroke = null; previewShape = null; dragState = null;
    history = []; redoHistory = [];
    textControlEditActive = false;
    updateTextControls();
    $('backgroundType').value = page().background;
    updatePageLabel(); persist(); draw();
  }

  function undo() {
    if (!history.length) { notify('لا توجد خطوة للتراجع'); return; }
    redoHistory.push(clone(page()));
    pages[pageIndex] = history.pop();
    selectedId = null; textControlEditActive = false; updateTextControls(); persist(); draw();
  }

  function redo() {
    if (!redoHistory.length) { notify('لا توجد خطوة للإعادة'); return; }
    history.push(clone(page()));
    pages[pageIndex] = redoHistory.pop();
    selectedId = null; textControlEditActive = false; updateTextControls(); persist(); draw();
  }


  function copySelectedObject() {
    const object = page().objects.find((item) => item.id === selectedId);
    if (!object) { notify('حدد عنصراً أولاً لنسخه'); return; }
    clipboardObject = clone(object);
    notify('تم نسخ العنصر');
  }

  function pasteCopiedObject() {
    if (!clipboardObject) { notify('لا يوجد عنصر منسوخ'); return; }
    snapshot();
    const pasted = clone(clipboardObject);
    pasted.id = 'copy-' + Date.now() + '-' + Math.random();
    pasted.x = (pasted.x || 20) + 24;
    pasted.y = (pasted.y || 20) + 24;
    page().objects.push(pasted);
    selectedId = pasted.id;
    updateTextControls();
    persist(); draw();
    notify('تم لصق العنصر');
  }

  function setZoom(nextScale) {
    const rect = canvas.getBoundingClientRect();
    const centerX = rect.width / 2, centerY = rect.height / 2;
    const worldX = (centerX - view.x) / view.scale;
    const worldY = (centerY - view.y) / view.scale;
    view.scale = Math.max(.45, Math.min(3.5, nextScale));
    view.x = centerX - worldX * view.scale;
    view.y = centerY - worldY * view.scale;
    draw();
  }

  function resetView() {
    view = { scale: 1, x: 0, y: 0 };
    draw();
  }

  async function importPdfFile(file) {
    if (!file || (!file.type.includes('pdf') && !file.name.toLowerCase().endsWith('.pdf'))) return;
    if (!window.PDFTools || !window.PDFTools.pdfjsLib) {
      notify('مكتبة PDF غير جاهزة؛ أغلق التطبيق وافتحه مجدداً');
      return;
    }
    try {
      notify('جارٍ قراءة ملف PDF...');
      const pdfjs = window.PDFTools.pdfjsLib;
      pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
      const data = new Uint8Array(await file.arrayBuffer());
      const pdf = await pdfjs.getDocument({ data, useWorkerFetch: false, isEvalSupported: false }).promise;
      const imported = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const pdfPage = await pdf.getPage(pageNumber);
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const scale = Math.min(1.7, 1900 / Math.max(baseViewport.width, baseViewport.height));
        const viewport = pdfPage.getViewport({ scale });
        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = Math.max(1, Math.ceil(viewport.width));
        pageCanvas.height = Math.max(1, Math.ceil(viewport.height));
        const pageContext = pageCanvas.getContext('2d', { alpha: false });
        pageContext.fillStyle = '#ffffff';
        pageContext.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
        await pdfPage.render({ canvasContext: pageContext, viewport }).promise;
        imported.push({
          id: 'pdf-' + Date.now() + '-' + pageNumber + '-' + Math.random(),
          background: 'white',
          strokes: [],
          objects: [],
          pdfImage: pageCanvas.toDataURL('image/png'),
          pdfName: file.name,
          pdfPage: pageNumber,
          template: 'pdf'
        });
        pageCanvas.width = 1;
        pageCanvas.height = 1;
      }
      pages.splice(pageIndex + 1, 0, ...imported);
      switchPage(pageIndex + 1);
      persist();
      notify('تم استيراد ' + arabicNumber(imported.length) + ' صفحة PDF');
    } catch (error) {
      console.error(error);
      notify('تعذّر استيراد PDF. تحقق من سلامة الملف');
    }
  }

  async function capturePageImage(index) {
    const oldIndex = pageIndex;
    const oldView = { ...view };
    const oldSelection = selectedId;
    pageIndex = index;
    selectedId = null;
    view = { scale: 1, x: 0, y: 0 };
    await waitForPageAssets(page());
    draw();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const dataUrl = canvas.toDataURL('image/png');
    pageIndex = oldIndex;
    selectedId = oldSelection;
    view = oldView;
    draw();
    return dataUrl;
  }

  async function exportCurrentImage() {
    try {
      const dataUrl = await capturePageImage(pageIndex);
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      downloadBlob(blob, 'سبورتي-الصفحة-' + arabicNumber(pageIndex + 1) + '.png');
      notify('تم تصدير الصفحة كصورة');
    } catch (error) {
      console.error(error);
      notify('تعذّر تصدير الصورة');
    }
  }

  async function exportDocumentPdf() {
    if (!window.PDFTools || !window.PDFTools.jsPDF) {
      notify('أداة تصدير PDF غير جاهزة');
      return;
    }
    try {
      notify('جارٍ تجهيز ملف PDF...');
      const PDF = window.PDFTools.jsPDF;
      const firstImage = await capturePageImage(0);
      const firstCanvas = await createImageBitmap(await (await fetch(firstImage)).blob());
      const pageWidth = firstCanvas.width, pageHeight = firstCanvas.height;
      firstCanvas.close();
      const pdf = new PDF({ unit: 'pt', format: [pageWidth, pageHeight], orientation: pageWidth > pageHeight ? 'landscape' : 'portrait', compress: true });
      for (let i = 0; i < pages.length; i++) {
        const dataUrl = i === 0 ? firstImage : await capturePageImage(i);
        if (i > 0) {
          const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
          pdf.addPage([bitmap.width, bitmap.height], bitmap.width > bitmap.height ? 'landscape' : 'portrait');
          bitmap.close();
        }
        pdf.addImage(dataUrl, 'PNG', 0, 0, pageWidth, pageHeight, undefined, 'FAST');
      }
      pdf.save('سبورتي-السبورة.pdf');
      notify('تم تصدير السبورة إلى PDF');
    } catch (error) {
      console.error(error);
      notify('تعذّر تصدير ملف PDF');
    }
  }

  function applyTemplate() {
    const selected = $('templateSelect').value;
    if (!selected) { notify('اختر قالباً أولاً'); return; }
    snapshot();
    page().template = selected;
    page().background = selected === 'math' ? 'math' : selected === 'science' ? 'science' : 'arabic';
    const titles = { math: 'قالب الرياضيات', science: 'قالب العلوم', arabic: 'قالب اللغة العربية' };
    const titleObject = page().objects.find((item) => item.templateTitle);
    if (titleObject) titleObject.text = titles[selected];
    else {
      page().objects.push({
        id: 'template-' + Date.now(),
        type: 'text',
        text: titles[selected],
        x: 16, y: 14, w: Math.max(130, getSize().width - 32), h: 44,
        size: 22, color: '#57746f', templateTitle: true
      });
    }
    $('backgroundType').value = page().background;
    persist(); draw();
    notify('تم تطبيق القالب');
  }

  async function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !canvas.captureStream || !window.MediaRecorder) {
      notify('تسجيل الشرح غير مدعوم على هذا الجهاز');
      return;
    }
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const screen = canvas.captureStream(15);
      recordingStream = new MediaStream([...screen.getVideoTracks(), ...microphone.getAudioTracks()]);
      const mimeTypes = ['video/webm;codecs=vp8,opus', 'video/webm'];
      const mimeType = mimeTypes.find((type) => MediaRecorder.isTypeSupported(type));
      mediaRecorder = new MediaRecorder(recordingStream, mimeType ? { mimeType } : undefined);
      recordingChunks = [];
      mediaRecorder.ondataavailable = (event) => { if (event.data && event.data.size) recordingChunks.push(event.data); };
      mediaRecorder.onstop = async () => {
        const blob = new Blob(recordingChunks, { type: mediaRecorder.mimeType || 'video/webm' });
        try { await saveRecordingBlob(blob); } catch (error) { console.warn('Recording local storage failed', error); }
        downloadBlob(blob, 'شرح-سبورتي-' + new Date().toISOString().replace(/[:.]/g, '-') + '.webm');
        if (recordingStream) recordingStream.getTracks().forEach((track) => track.stop());
        recordingStream = null;
        mediaRecorder = null;
        recordingChunks = [];
        $('recordBtn').disabled = false;
        $('stopRecordBtn').disabled = true;
        $('recordStatus').textContent = 'تم الحفظ';
        notify('تم حفظ تسجيل الشرح بالصوت والكتابة');
      };
      mediaRecorder.start(1000);
      recordingStartedAt = Date.now();
      $('recordBtn').disabled = true;
      $('stopRecordBtn').disabled = false;
      $('recordStatus').textContent = 'جارٍ التسجيل';
      notify('بدأ تسجيل الشرح');
    } catch (error) {
      console.error(error);
      if (recordingStream) recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      notify('لم يتم منح إذن الميكروفون أو تعذّر تشغيله');
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  }

  function togglePresentation() {
    const shell = document.querySelector('.app-shell');
    if (!shell) return;
    const entering = !shell.classList.contains('presentation');
    shell.classList.toggle('presentation', entering);
    if (entering && !document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else if (!entering && document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    setTimeout(resizeCanvas, 80);
  }


  $('copyBtn').addEventListener('click', copySelectedObject);
  $('pasteBtn').addEventListener('click', pasteCopiedObject);
  $('zoomOutBtn').addEventListener('click', () => setZoom(view.scale / 1.2));
  $('zoomInBtn').addEventListener('click', () => setZoom(view.scale * 1.2));
  $('resetViewBtn').addEventListener('click', resetView);
  $('importPdfBtn').addEventListener('click', () => $('pdfInput').click());
  $('pdfInput').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    importPdfFile(file);
    event.target.value = '';
  });
  $('exportImageBtn').addEventListener('click', exportCurrentImage);
  $('exportPdfBtn').addEventListener('click', exportDocumentPdf);
  $('applyTemplateBtn').addEventListener('click', applyTemplate);
  $('recordBtn').addEventListener('click', startRecording);
  $('stopRecordBtn').addEventListener('click', stopRecording);

  document.addEventListener('keydown', (event) => {
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault(); copySelectedObject();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      event.preventDefault(); pasteCopiedObject();
    } else if (event.key === 'Escape') {
      const shell = document.querySelector('.app-shell');
      if (shell?.classList.contains('presentation')) {
        shell.classList.remove('presentation');
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        setTimeout(resizeCanvas, 80);
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persist();
  });
  window.addEventListener('beforeunload', persist);

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Offline cache registration failed', error));
  }

  document.querySelectorAll('.tool-button').forEach((button) => {
    button.addEventListener('click', () => selectTool(button.dataset.tool));
  });
  canvas.addEventListener('pointerdown', canvasPointerDown);
  canvas.addEventListener('pointermove', canvasPointerMove);
  canvas.addEventListener('pointerup', canvasPointerUp);
  canvas.addEventListener('pointercancel', canvasPointerUp);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  $('textForm').addEventListener('submit', (event) => {
    if (event.submitter && event.submitter.value === 'cancel') return;
    event.preventDefault();
    const text = $('textInput').value;
    const isSticky = $('textDialog').dataset.sticky === 'yes';
    if (text.trim()) {
      if (isSticky) {
        snapshot();
        const obj = { id: 'note-' + Date.now(), type: 'sticky', text, x: Math.max(10, (getSize().width - 210) / 2), y: Math.max(10, (getSize().height - 150) / 2), w: 210, h: 150, noteColor: '#fff0ad' };
        page().objects.push(obj); selectedId = obj.id; updateTextControls(); persist(); draw();
      } else {
        addText(text, {
          fontFamily: $('textFont').value, size: Number($('textSize').value),
          color: $('textColor').value, weight: Number($('textWeight').value),
          align: $('textAlign').value, traceEnabled: $('traceEnabled').checked,
          traceSpacing: Number($('traceSpacing').value), traceColor: $('traceColor').value,
          traceOpacity: Number($('traceOpacity').value)
        });
      }
    }
    $('textDialog').close();
  });

  $('imageInput').addEventListener('change', (event) => {
    insertImage(event.target.files && event.target.files[0]);
    event.target.value = '';
    activeTool = 'select';
    document.querySelectorAll('.tool-button').forEach((button) => button.classList.toggle('active', button.dataset.tool === 'select'));
  });

  $('inkWidth').addEventListener('input', () => { $('widthValue').value = arabicNumber($('inkWidth').value); });
  $('inkOpacity').addEventListener('input', () => { $('opacityValue').value = arabicNumber($('inkOpacity').value) + '٪'; });
  $('backgroundType').addEventListener('change', () => {
    snapshot(); page().background = $('backgroundType').value; persist(); draw();
  });
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);
  $('saveBtn').addEventListener('click', () => { persist(); notify('تم حفظ السبورة على هذا الجهاز'); });
  $('fullscreenBtn').addEventListener('click', togglePresentation);
  document.addEventListener('fullscreenchange', () => {
    const shell = document.querySelector('.app-shell');
    if (shell && !document.fullscreenElement && shell.classList.contains('presentation')) {
      shell.classList.remove('presentation');
      setTimeout(resizeCanvas, 80);
    }
  });
  $('prevPage').addEventListener('click', () => switchPage(pageIndex - 1));
  $('nextPage').addEventListener('click', () => switchPage(pageIndex + 1));
  $('addPage').addEventListener('click', () => {
    pages.splice(pageIndex + 1, 0, makePage()); switchPage(pageIndex + 1); notify('أُضيفت صفحة جديدة');
  });
  $('duplicatePage').addEventListener('click', () => {
    const copied = clone(page()); copied.id = Date.now() + Math.random();
    pages.splice(pageIndex + 1, 0, copied); switchPage(pageIndex + 1); notify('تم نسخ الصفحة');
  });
  $('deletePage').addEventListener('click', () => {
    if (pages.length === 1) {
      if (!confirm('هل تريد مسح محتوى الصفحة الحالية؟')) return;
      snapshot(); page().strokes = []; page().objects = []; selectedId = null; persist(); draw(); return;
    }
    if (!confirm('حذف الصفحة الحالية؟')) return;
    pages.splice(pageIndex, 1); switchPage(Math.max(0, pageIndex - 1)); notify('تم حذف الصفحة');
  });
  $('movePageUp').addEventListener('click', () => {
    if (pageIndex <= 0) return;
    const item = pages.splice(pageIndex, 1)[0]; pages.splice(pageIndex - 1, 0, item); switchPage(pageIndex - 1);
  });
  $('movePageDown').addEventListener('click', () => {
    if (pageIndex >= pages.length - 1) return;
    const item = pages.splice(pageIndex, 1)[0]; pages.splice(pageIndex + 1, 0, item); switchPage(pageIndex + 1);
  });

  window.addEventListener('resize', resizeCanvas);
  if ('ResizeObserver' in window) new ResizeObserver(resizeCanvas).observe(canvas.parentElement);
  (async () => {
    await restoreIndexedDocument();
    resizeCanvas();
    updatePageLabel();
    $('backgroundType').value = page().background;
    persist();
  })();
})();