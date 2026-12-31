(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = $('board');
  const ctx = canvas.getContext('2d');
  const hint = $('boardHint');
  const laserDot = $('laserDot');
  const STORAGE_KEY = 'sboorti_beautiful_stage1_v1';

  const clone = (value) => JSON.parse(JSON.stringify(value));
  const makePage = () => ({ id: Date.now() + Math.random(), background: 'white', strokes: [], objects: [] });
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

  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (stored && Array.isArray(stored.pages) && stored.pages.length) {
      pages = stored.pages;
      pageIndex = Math.min(Math.max(0, stored.pageIndex || 0), pages.length - 1);
    }
  } catch (_) {}
  if (!pages.length) pages = [makePage()];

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
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ pages, pageIndex }));
      hint.classList.toggle('hidden', page().strokes.length + page().objects.length > 0);
    } catch (error) {
      notify('تعذّر الحفظ: مساحة التخزين ممتلئة');
    }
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
    const type = page().background;
    let color = '#ffffff';
    if (type === 'black') color = '#16191b';
    if (type === 'lesson') color = '#fffdf5';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, size.width, size.height);
    if (type === 'lined' || type === 'grid' || type === 'dots' || type === 'lesson') {
      ctx.save();
      ctx.strokeStyle = type === 'lesson' ? '#e9e1cc' : '#dce5e5';
      ctx.fillStyle = type === 'lesson' ? '#e5d9bd' : '#d9e2e3';
      ctx.lineWidth = 1;
      if (type === 'lined') {
        for (let y = 38; y < size.height; y += 32) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size.width, y); ctx.stroke();
        }
      } else if (type === 'dots') {
        for (let y = 18; y < size.height; y += 24) {
          for (let x = 18; x < size.width; x += 24) {
            ctx.beginPath(); ctx.arc(x, y, 1.15, 0, Math.PI * 2); ctx.fill();
          }
        }
      } else {
        const step = type === 'lesson' ? 28 : 30;
        for (let x = 0; x < size.width; x += step) {
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size.height); ctx.stroke();
        }
        for (let y = 0; y < size.height; y += step) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size.width, y); ctx.stroke();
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
      ctx.fillStyle = obj.color || '#183b56';
      ctx.globalAlpha = obj.opacity == null ? 1 : obj.opacity;
      ctx.font = (obj.weight || '500') + ' ' + (obj.size || 30) + 'px Tahoma, Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.direction = 'rtl';
      const lines = String(obj.text || '').split('\n');
      lines.forEach((line, index) => ctx.fillText(line, obj.x + obj.w, obj.y + index * ((obj.size || 30) * 1.42)));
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
      let image = imageCache.get(obj.id);
      if (!image) {
        image = new Image();
        imageCache.set(obj.id, image);
        image.onload = () => draw();
        image.src = obj.src;
      }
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
    drawBackground();
    page().strokes.forEach(drawStroke);
    page().objects.forEach(drawObject);
    if (currentStroke) drawStroke(currentStroke);
    if (previewShape) drawObject(previewShape);
    drawSelection();
    hint.classList.toggle('hidden', page().strokes.length + page().objects.length > 0);
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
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
    const point = pointFromEvent(event);
    canvas.setPointerCapture(event.pointerId);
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

  function canvasPointerUp() {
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
    canvas.style.cursor = tool === 'select' ? 'move' : tool === 'text' ? 'text' : tool === 'laser' ? 'none' : 'crosshair';
    if (tool === 'text') openTextDialog(false);
    if (tool === 'image') $('imageInput').click();
    if (tool === 'sticky') addSticky();
    if (tool === 'laser') notify('مؤشر الليزر جاهز');
  }

  function addText(text, color, size) {
    if (!text.trim()) return;
    snapshot();
    const lines = text.split('\n');
    const maxChars = Math.max(8, ...lines.map((line) => line.length));
    const width = Math.min(getSize().width - 30, Math.max(130, maxChars * size * .75));
    const obj = {
      id: 'obj-' + Date.now() + '-' + Math.random(),
      type: 'text', text, x: Math.max(10, (getSize().width - width) / 2), y: Math.max(18, getSize().height / 2 - size),
      w: width, h: Math.max(size * 1.5, lines.length * size * 1.45), size, color
    };
    page().objects.push(obj);
    selectedId = obj.id;
    activeTool = 'select';
    document.querySelectorAll('.tool-button').forEach((button) => button.classList.toggle('active', button.dataset.tool === 'select'));
    persist(); draw();
  }

  function openTextDialog(isSticky) {
    $('dialogTitle').textContent = isSticky ? 'كتابة ملاحظة لاصقة' : 'إضافة نص إلى السبورة';
    $('textInput').value = '';
    $('textInput').placeholder = isSticky ? 'اكتب ملاحظتك هنا...' : 'اكتب النص هنا...';
    $('textDialog').dataset.sticky = isSticky ? 'yes' : 'no';
    $('textDialog').showModal();
    setTimeout(() => $('textInput').focus(), 80);
  }

  function addSticky() {
    $('textDialog').dataset.sticky = 'yes';
    $('dialogTitle').textContent = 'كتابة ملاحظة لاصقة';
    $('textInput').value = '';
    $('textInput').placeholder = 'اكتب ملاحظتك هنا...';
    $('textDialog').showModal();
    setTimeout(() => $('textInput').focus(), 80);
  }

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
    $('backgroundType').value = page().background;
    updatePageLabel(); persist(); draw();
  }

  function undo() {
    if (!history.length) { notify('لا توجد خطوة للتراجع'); return; }
    redoHistory.push(clone(page()));
    pages[pageIndex] = history.pop();
    selectedId = null; persist(); draw();
  }

  function redo() {
    if (!redoHistory.length) { notify('لا توجد خطوة للإعادة'); return; }
    history.push(clone(page()));
    pages[pageIndex] = redoHistory.pop();
    selectedId = null; persist(); draw();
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
        page().objects.push(obj); selectedId = obj.id; persist(); draw();
      } else addText(text, $('textColor').value, Number($('textSize').value));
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
  $('fullscreenBtn').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (_) { notify('ملء الشاشة غير متاح على هذا الجهاز'); }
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
  resizeCanvas();
  updatePageLabel();
  $('backgroundType').value = page().background;
  persist();
})();