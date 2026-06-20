// ===================== Drawer Organizer Designer =====================
// Single-file app logic. No frameworks - direct SVG DOM manipulation.

// ---------- Geometry / mesh helpers (mirrors geometry.js, adapted standalone) ----------

function addBoxTris(tris, x, y, z, w, l, h) {
  if (w <= 0 || l <= 0 || h <= 0) return;
  const x0=x, x1=x+w, y0=y, y1=y+l, z0=z, z1=z+h;
  const v = {
    a:[x0,y0,z0], b:[x1,y0,z0], c:[x1,y1,z0], d:[x0,y1,z0],
    e:[x0,y0,z1], f:[x1,y0,z1], g:[x1,y1,z1], h:[x0,y1,z1],
  };
  const quad = (p1,p2,p3,p4) => { tris.push([p1,p2,p3]); tris.push([p1,p3,p4]); };
  quad(v.a, v.d, v.c, v.b); // bottom
  quad(v.e, v.f, v.g, v.h); // top
  quad(v.a, v.b, v.f, v.e); // front
  quad(v.d, v.h, v.g, v.c); // back
  quad(v.a, v.e, v.h, v.d); // left
  quad(v.b, v.c, v.g, v.f); // right
}

function makeBoxShell(x, y, w, l, h, wallT, hasFloor, floorT) {
  const tris = [];
  const fz = hasFloor ? floorT : 0;
  const effWallT = Math.min(wallT, w/2, l/2);
  addBoxTris(tris, x, y, fz, w, effWallT, h - fz);                       // front
  addBoxTris(tris, x, y + l - effWallT, fz, w, effWallT, h - fz);        // back
  addBoxTris(tris, x, y, fz, effWallT, l, h - fz);                       // left
  addBoxTris(tris, x + w - effWallT, y, fz, effWallT, l, h - fz);        // right
  if (hasFloor) addBoxTris(tris, x, y, 0, w, l, floorT);
  return tris;
}

// axis: 'x' = strip runs along X (thin in Y). 'y' = strip runs along Y (thin in X).
function makeStripWithSlits(axis, originLong, originShort, length, thickness, height, slits) {
  const tris = [];
  const slitDepth = height / 2;
  const sorted = slits
    .map(s => ({ start: Math.max(0, s.pos - s.width/2), end: Math.min(length, s.pos + s.width/2) }))
    .filter(s => s.end > s.start)
    .sort((a,b) => a.start - b.start);

  // merge overlapping slit ranges
  const merged = [];
  for (const s of sorted) {
    if (merged.length && s.start <= merged[merged.length-1].end + 1e-6) {
      merged[merged.length-1].end = Math.max(merged[merged.length-1].end, s.end);
    } else {
      merged.push({...s});
    }
  }

  const bounds = [0];
  for (const s of merged) { bounds.push(s.start); bounds.push(s.end); }
  bounds.push(length);

  for (let i = 0; i < bounds.length - 1; i++) {
    const segStart = bounds[i];
    const segEnd = bounds[i+1];
    const segLen = segEnd - segStart;
    if (segLen <= 1e-6) continue;
    const isSlitSeg = (i % 2) === 1;
    const segHeight = isSlitSeg ? slitDepth : height;
    if (axis === 'x') {
      addBoxTris(tris, originLong + segStart, originShort, 0, segLen, thickness, segHeight);
    } else {
      addBoxTris(tris, originShort, originLong + segStart, 0, thickness, segLen, segHeight);
    }
  }
  return tris;
}

function trisToSTL(tris) {
  const triCount = tris.length;
  const bufferSize = 80 + 4 + triCount * 50;
  const buffer = new ArrayBuffer(bufferSize);
  const view = new DataView(buffer);
  let offset = 80;
  view.setUint32(offset, triCount, true); offset += 4;
  for (const tri of tris) {
    const [p1,p2,p3] = tri;
    const ux = p2[0]-p1[0], uy = p2[1]-p1[1], uz = p2[2]-p1[2];
    const vx = p3[0]-p1[0], vy = p3[1]-p1[1], vz = p3[2]-p1[2];
    let nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
    const len = Math.sqrt(nx*nx+ny*ny+nz*nz) || 1;
    nx/=len; ny/=len; nz/=len;
    view.setFloat32(offset, nx, true); offset += 4;
    view.setFloat32(offset, ny, true); offset += 4;
    view.setFloat32(offset, nz, true); offset += 4;
    for (const p of tri) {
      view.setFloat32(offset, p[0], true); offset += 4;
      view.setFloat32(offset, p[1], true); offset += 4;
      view.setFloat32(offset, p[2], true); offset += 4;
    }
    view.setUint16(offset, 0, true); offset += 2;
  }
  return buffer;
}

function meshBoundsSize(tris) {
  let min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
  for (const tri of tris) for (const p of tri) for (let i=0;i<3;i++){
    if (p[i]<min[i]) min[i]=p[i];
    if (p[i]>max[i]) max[i]=p[i];
  }
  return [max[0]-min[0], max[1]-min[1], max[2]-min[2]];
}

// ---------- App state ----------

const MODES = {
  grid: { label: 'Grid (slit-together)', color: '#cfe0e8', stroke: '#2d5d7b' },
  'box-floored': { label: 'Box, floored', color: '#dde8dd', stroke: '#5c7a5e' },
  'box-open': { label: 'Box, open-bottom', color: '#f0ddc2', stroke: '#c47a2c' },
};

let state = {
  settings: {
    drawerW: 425, drawerL: 325, drawerH: 70,
    bedX: 320, bedY: 320, bedZ: 320,
    wallT: 2, floorT: 1.6, tol: 0.2, dividerH: 70,
    units: 'mm',
  },
  defaultMode: 'grid',
  tree: null, // root node
  selectedLeafId: null,
  selectedSplitId: null,
};

let idCounter = 1;
function nextId() { return 'n' + (idCounter++); }

function makeLeaf(x, y, w, l, mode) {
  return { id: nextId(), x, y, w, l, splitAxis: null, splitPos: null, children: null, mode: mode || state.defaultMode };
}

function resetTree() {
  state.tree = makeLeaf(0, 0, state.settings.drawerW, state.settings.drawerL, state.defaultMode);
  state.selectedLeafId = null;
  state.selectedSplitId = null;
}

// split a leaf node in place. axis: 'v' (vertical line, splits width/x) or 'h' (splits length/y)
// posFraction: 0..1 position of split within this node's rect along the relevant axis
function splitLeaf(node, axis, posFraction) {
  posFraction = Math.min(0.95, Math.max(0.05, posFraction));
  if (axis === 'v') {
    const splitX = node.x + node.w * posFraction;
    const child1 = makeLeaf(node.x, node.y, splitX - node.x, node.l, node.mode);
    const child2 = makeLeaf(splitX, node.y, node.x + node.w - splitX, node.l, node.mode);
    node.splitAxis = 'v';
    node.splitPos = splitX;
    node.children = [child1, child2];
  } else {
    const splitY = node.y + node.l * posFraction;
    const child1 = makeLeaf(node.x, node.y, node.w, splitY - node.y, node.mode);
    const child2 = makeLeaf(node.x, splitY, node.w, node.y + node.l - splitY, node.mode);
    node.splitAxis = 'h';
    node.splitPos = splitY;
    node.children = [child1, child2];
  }
  node.mode = null;
}

function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  if (node.children) {
    return findNode(node.children[0], id) || findNode(node.children[1], id);
  }
  return null;
}

// find parent of node with given id (for merge/delete-split operation)
function findParent(node, id, parent) {
  if (!node) return null;
  if (node.id === id) return parent;
  if (node.children) {
    return findParent(node.children[0], id, node) || findParent(node.children[1], id, node);
  }
  return null;
}

function mergeSplit(node) {
  // collapse node back to a leaf, discarding children (and their nested splits, with warning handled by caller)
  node.splitAxis = null;
  node.splitPos = null;
  node.children = null;
  node.mode = state.defaultMode;
}

function countDescendantSplits(node) {
  if (!node || !node.children) return 0;
  return 1 + countDescendantSplits(node.children[0]) + countDescendantSplits(node.children[1]);
}

// Resize a leaf to an exact width and/or length (mm) by moving its parent's split line.
function resizeLeafTo(node, targetW, targetL) {
  let clamped = false;
  const parent = findParent(state.tree, node.id, null);
  if (!parent) return { clamped: false }; // root leaf, nothing to resize against

  if (targetW != null && parent.splitAxis === 'v') {
    const [c1] = parent.children;
    const isC1 = c1.id === node.id;
    const totalW = parent.w;
    let w = Math.max(5, Math.min(totalW - 5, targetW));
    if (Math.abs(w - targetW) > 1e-6) clamped = true;
    const newSplitPos = isC1 ? (parent.x + w) : (parent.x + totalW - w);
    parent.splitPos = newSplitPos;
    resizeChildrenForSplit(parent);
  }
  if (targetL != null && parent.splitAxis === 'h') {
    const [c1] = parent.children;
    const isC1 = c1.id === node.id;
    const totalL = parent.l;
    let l = Math.max(5, Math.min(totalL - 5, targetL));
    if (Math.abs(l - targetL) > 1e-6) clamped = true;
    const newSplitPos = isC1 ? (parent.y + l) : (parent.y + totalL - l);
    parent.splitPos = newSplitPos;
    resizeChildrenForSplit(parent);
  }
  return { clamped };
}

// Remove a leaf entirely, giving its space to its sibling (collapses the shared parent split).
function removeLeafIntoSibling(node) {
  const parent = findParent(state.tree, node.id, null);
  if (!parent) return; // can't remove the only/root compartment
  const [c1, c2] = parent.children;
  const sibling = (c1.id === node.id) ? c2 : c1;

  const oldSibX = sibling.x, oldSibY = sibling.y, oldSibW = sibling.w, oldSibL = sibling.l;
  parent.splitAxis = sibling.splitAxis;
  parent.splitPos = sibling.splitPos;
  parent.children = sibling.children;
  parent.mode = sibling.mode;

  if (parent.children) {
    rescaleSubtreeRect(parent.children[0], oldSibX, oldSibY, oldSibW, oldSibL, parent.x, parent.y, parent.w, parent.l);
    rescaleSubtreeRect(parent.children[1], oldSibX, oldSibY, oldSibW, oldSibL, parent.x, parent.y, parent.w, parent.l);
    propagateRect(parent); // fixes splitPos values throughout to be consistent with new rect
  }
}

function rescaleSubtreeRect(node, oldX, oldY, oldW, oldL, newX, newY, newW, newL) {
  const fx = oldW > 0 ? (node.x - oldX) / oldW : 0;
  const fy = oldL > 0 ? (node.y - oldY) / oldL : 0;
  const fw = oldW > 0 ? node.w / oldW : 1;
  const fl = oldL > 0 ? node.l / oldL : 1;
  node.x = newX + fx * newW;
  node.y = newY + fy * newL;
  node.w = fw * newW;
  node.l = fl * newL;
  if (node.children) {
    rescaleSubtreeRect(node.children[0], oldX, oldY, oldW, oldL, newX, newY, newW, newL);
    rescaleSubtreeRect(node.children[1], oldX, oldY, oldW, oldL, newX, newY, newW, newL);
  }
}

function walkLeaves(node, fn) {
  if (!node) return;
  if (node.children) {
    walkLeaves(node.children[0], fn);
    walkLeaves(node.children[1], fn);
  } else {
    fn(node);
  }
}

function walkAll(node, fn) {
  if (!node) return;
  fn(node);
  if (node.children) {
    walkAll(node.children[0], fn);
    walkAll(node.children[1], fn);
  }
}

// ---------- Grid line collection for slit-together export ----------

function subtreeAllMode(node, mode) {
  let all = true;
  walkLeaves(node, leaf => { if (leaf.mode !== mode) all = false; });
  return all;
}

function collectGridLineSegments(node, segments) {
  if (!node || !node.children) return;
  if (subtreeAllMode(node, 'grid')) {
    if (node.splitAxis === 'v') {
      segments.push({ axis: 'v', pos: node.splitPos, rangeStart: node.y, rangeEnd: node.y + node.l, sourceNodeId: node.id });
    } else {
      segments.push({ axis: 'h', pos: node.splitPos, rangeStart: node.x, rangeEnd: node.x + node.w, sourceNodeId: node.id });
    }
  }
  collectGridLineSegments(node.children[0], segments);
  collectGridLineSegments(node.children[1], segments);
}

function mergeSegments(segments) {
  const byKey = {};
  for (const s of segments) {
    const key = s.axis + '|' + s.pos.toFixed(4);
    if (!byKey[key]) byKey[key] = [];
    byKey[key].push(s);
  }
  const merged = [];
  for (const key in byKey) {
    const list = byKey[key].sort((a,b) => a.rangeStart - b.rangeStart);
    let cur = { ...list[0] };
    for (let i = 1; i < list.length; i++) {
      const s = list[i];
      if (s.rangeStart <= cur.rangeEnd + 1e-6) {
        cur.rangeEnd = Math.max(cur.rangeEnd, s.rangeEnd);
      } else {
        merged.push(cur);
        cur = { ...s };
      }
    }
    merged.push(cur);
  }
  return merged;
}

function computeStripsWithSlits(segments, wallT, tol, height) {
  const vSegs = segments.filter(s => s.axis === 'v');
  const hSegs = segments.filter(s => s.axis === 'h');
  const strips = [];

  for (const v of vSegs) {
    const slits = [];
    for (const h of hSegs) {
      if (h.pos > v.rangeStart - 1e-6 && h.pos < v.rangeEnd + 1e-6 &&
          v.pos > h.rangeStart - 1e-6 && v.pos < h.rangeEnd + 1e-6) {
        slits.push({ pos: h.pos - v.rangeStart, width: wallT + tol });
      }
    }
    strips.push({
      axis: 'y', originLong: v.rangeStart, originShort: v.pos - wallT/2,
      length: v.rangeEnd - v.rangeStart, thickness: wallT, height, slits,
      label: `V@x${v.pos.toFixed(1)}`,
    });
  }
  for (const h of hSegs) {
    const slits = [];
    for (const v of vSegs) {
      if (v.pos > h.rangeStart - 1e-6 && v.pos < h.rangeEnd + 1e-6 &&
          h.pos > v.rangeStart - 1e-6 && h.pos < v.rangeEnd + 1e-6) {
        slits.push({ pos: v.pos - h.rangeStart, width: wallT + tol });
      }
    }
    strips.push({
      axis: 'x', originLong: h.rangeStart, originShort: h.pos - wallT/2,
      length: h.rangeEnd - h.rangeStart, thickness: wallT, height, slits,
      label: `H@y${h.pos.toFixed(1)}`,
    });
  }
  return strips;
}

function makeStripMeshFromSpec(spec, cutFromBottom) {
  let tris = makeStripWithSlits(spec.axis, spec.originLong, spec.originShort, spec.length, spec.thickness, spec.height, spec.slits);
  if (cutFromBottom) {
    tris = tris.map(tri => tri.map(p => [p[0], p[1], spec.height - p[2]]));
    tris = tris.map(tri => [tri[0], tri[2], tri[1]]);
  }
  return tris;
}

// ---------- Build full export plan ----------
function buildExportPlan() {
  const s = state.settings;
  const segments = [];
  collectGridLineSegments(state.tree, segments);
  const merged = mergeSegments(segments);
  const strips = computeStripsWithSlits(merged, s.wallT, s.tol, s.dividerH);

  const boxes = [];
  walkLeaves(state.tree, leaf => {
    if (leaf.mode === 'box-floored' || leaf.mode === 'box-open') {
      boxes.push(leaf);
    }
  });

  return { strips, boxes };
}

function planToFiles() {
  const s = state.settings;
  const plan = buildExportPlan();
  const files = [];

  plan.strips.forEach((spec, i) => {
    const cutFromBottom = spec.axis === 'x';
    const tris = makeStripMeshFromSpec(spec, cutFromBottom);
    const size = meshBoundsSize(tris);
    files.push({
      name: `divider_${spec.axis === 'y' ? 'vertical' : 'horizontal'}_${i+1}.stl`,
      tris, size,
      kind: 'grid strip',
    });
  });

  plan.boxes.forEach((leaf, i) => {
    const hasFloor = leaf.mode === 'box-floored';
    const tris = makeBoxShell(leaf.x, leaf.y, leaf.w, leaf.l, s.dividerH, s.wallT, hasFloor, s.floorT);
    const size = meshBoundsSize(tris);
    files.push({
      name: `box_${i+1}_${leaf.w.toFixed(0)}x${leaf.l.toFixed(0)}.stl`,
      tris, size,
      kind: hasFloor ? 'floored box' : 'open box',
    });
  });

  return files;
}

// ===================== In-app confirm modal =====================

function showConfirm(message, onConfirm, confirmLabel) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed; inset:0; background:rgba(31,42,55,0.45); z-index:100; display:flex; align-items:center; justify-content:center;';
  const box = document.createElement('div');
  box.style.cssText = 'background:var(--white); border:2px solid var(--ink); border-radius:6px; padding:20px 22px; max-width:360px; box-shadow:0 8px 24px rgba(0,0,0,0.3); font-family:var(--sans);';
  const msg = document.createElement('div');
  msg.textContent = message;
  msg.style.cssText = 'font-size:13.5px; line-height:1.5; color:var(--ink); margin-bottom:16px;';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex; gap:8px; justify-content:flex-end;';

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.className = 'btn small';
  cancelBtn.onclick = () => overlay.remove();

  const okBtn = document.createElement('button');
  okBtn.textContent = confirmLabel || 'Confirm';
  okBtn.className = 'btn small primary';
  okBtn.onclick = () => { overlay.remove(); onConfirm(); };

  row.appendChild(cancelBtn);
  row.appendChild(okBtn);
  box.appendChild(msg);
  box.appendChild(row);
  overlay.appendChild(box);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
  okBtn.focus();
}

// ===================== UI / Rendering =====================

const SVG_NS = 'http://www.w3.org/2000/svg';
const MARGIN = 40;
let CANVAS_MAX_W = 760;
let CANVAS_MAX_H = 560;

function el(tag, attrs, parent) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

function getScale() {
  const s = state.settings;
  const availW = CANVAS_MAX_W - MARGIN * 2;
  const availH = CANVAS_MAX_H - MARGIN * 2;
  const scale = Math.min(availW / s.drawerW, availH / s.drawerL);
  return scale;
}

function mm(px) { return px; }

function fmtLen(v) {
  const s = state.settings;
  if (s.units === 'in') return (v / 25.4).toFixed(2) + '"';
  return v.toFixed(1) + 'mm';
}

let svgRoot = null;
let activeFloatingToolbar = null;
let activeSplitPopover = null;

function closePopovers() {
  if (activeFloatingToolbar) { activeFloatingToolbar.remove(); activeFloatingToolbar = null; }
  if (activeSplitPopover) { activeSplitPopover.remove(); activeSplitPopover = null; }
}

function renderApp() {
  renderEditor();
  renderLegend();
  renderSummary();
  updateHeaderSummary();
  scheduleAutosave();
}

function updateHeaderSummary() {
  const s = state.settings;
  document.getElementById('headerSummary').textContent =
    `${fmtLen(s.drawerW)} × ${fmtLen(s.drawerL)} × ${fmtLen(s.drawerH)}`;
}

function renderLegend() {
  const target = document.getElementById('legendDisplay');
  target.innerHTML = '';
  for (const key in MODES) {
    const m = MODES[key];
    const row = document.createElement('div');
    row.className = 'legend-item';
    row.innerHTML = `<span class="mode-swatch" style="background:${m.color}; border-color:${m.stroke}"></span>${m.label}`;
    target.appendChild(row);
  }
}

function renderModeButtons() {
  const target = document.getElementById('modeLegendButtons');
  target.innerHTML = '';
  for (const key in MODES) {
    const m = MODES[key];
    const row = document.createElement('div');
    row.className = 'legend-item';
    row.style.cursor = 'pointer';
    row.style.padding = '4px 6px';
    row.style.borderRadius = '3px';
    row.style.border = '1.5px solid ' + (state.defaultMode === key ? 'var(--ink)' : 'transparent');
    row.innerHTML = `<span class="mode-swatch" style="background:${m.color}; border-color:${m.stroke}"></span>${m.label}`;
    row.onclick = () => { state.defaultMode = key; renderModeButtons(); };
    target.appendChild(row);
  }
  const applyAllBtn = document.createElement('button');
  applyAllBtn.className = 'btn small full';
  applyAllBtn.style.marginTop = '6px';
  applyAllBtn.textContent = 'Apply to all existing compartments';
  applyAllBtn.onclick = () => {
    walkLeaves(state.tree, leaf => { leaf.mode = state.defaultMode; });
    renderApp();
  };
  target.appendChild(applyAllBtn);
}

function renderSummary() {
  const target = document.getElementById('summaryBox');
  let leafCount = 0;
  const counts = { grid: 0, 'box-floored': 0, 'box-open': 0 };
  walkLeaves(state.tree, l => { leafCount++; counts[l.mode]++; });
  const plan = buildExportPlan();
  target.innerHTML = `
    Compartments: ${leafCount}<br>
    Grid-mode cells: ${counts.grid}<br>
    Floored boxes: ${counts['box-floored']}<br>
    Open boxes: ${counts['box-open']}<br>
    <br>
    Strips to print: ${plan.strips.length}<br>
    Boxes to print: ${plan.boxes.length}
  `;
}

function renderEditor() {
  const host = document.getElementById('svgHost');
  host.innerHTML = '';
  closePopovers();

  const s = state.settings;
  const scale = getScale();
  const drawW = s.drawerW * scale;
  const drawL = s.drawerL * scale;
  const svgW = drawW + MARGIN * 2;
  const svgH = drawL + MARGIN * 2;

  const svg = el('svg', {
    class: 'editor', width: svgW, height: svgH,
    viewBox: `0 0 ${svgW} ${svgH}`,
  }, host);
  svgRoot = svg;

  const g = el('g', { transform: `translate(${MARGIN},${MARGIN})` }, svg);

  el('rect', { x: 0, y: 0, width: drawW, height: drawL, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 }, g);

  drawDimensionLine(svg, MARGIN, MARGIN - 18, MARGIN + drawW, MARGIN - 18, fmtLen(s.drawerW), 'h');
  drawDimensionLine(svg, MARGIN - 18, MARGIN, MARGIN - 18, MARGIN + drawL, fmtLen(s.drawerL), 'v');

  renderNode(state.tree, g, scale);

  document.getElementById('svgHost').style.position = 'relative';
}

function drawDimensionLine(svg, x1, y1, x2, y2, label, orientation) {
  const g = el('g', {}, svg);
  el('line', { x1, y1, x2, y2, class: 'dim-line' }, g);
  const tickLen = 5;
  if (orientation === 'h') {
    el('line', { x1, y1: y1 - tickLen, x2: x1, y2: y1 + tickLen, class: 'dim-line' }, g);
    el('line', { x1: x2, y1: y2 - tickLen, x2, y2: y2 + tickLen, class: 'dim-line' }, g);
    const t = el('text', { x: (x1+x2)/2, y: y1 - 6, class: 'dim-text', 'text-anchor': 'middle' }, g);
    t.textContent = label;
  } else {
    el('line', { x1: x1 - tickLen, y1, x2: x1 + tickLen, y2: y1, class: 'dim-line' }, g);
    el('line', { x1: x2 - tickLen, y1: y2, x2: x2 + tickLen, y2, class: 'dim-line' }, g);
    const t = el('text', { x: x1 - 8, y: (y1+y2)/2, class: 'dim-text', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, g);
    t.textContent = label;
  }
}

function renderNode(node, g, scale) {
  if (node.children) {
    renderNode(node.children[0], g, scale);
    renderNode(node.children[1], g, scale);
    renderSplitLine(node, g, scale);
  } else {
    renderLeaf(node, g, scale);
  }
}

function renderLeaf(node, g, scale) {
  const m = MODES[node.mode];
  const x = node.x * scale, y = node.y * scale, w = node.w * scale, l = node.l * scale;
  const rect = el('rect', {
    x, y, width: w, height: l,
    fill: m.color, stroke: m.stroke, 'stroke-width': 1.5,
    class: 'leaf-rect' + (state.selectedLeafId === node.id ? ' selected' : ''),
    'data-id': node.id,
  }, g);
  rect.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onLeafClick(node, ev);
  });

  if (w > 50 && l > 26) {
    const label = el('text', { x: x + w/2, y: y + l/2 - 4, class: 'leaf-label', 'text-anchor': 'middle' }, g);
    label.textContent = `${node.w.toFixed(0)}×${node.l.toFixed(0)} slot`;
    label.style.pointerEvents = 'none';
    if (w > 75) {
      const sub = el('text', { x: x + w/2, y: y + l/2 + 10, class: 'leaf-dims', 'text-anchor': 'middle' }, g);
      if (node.mode === 'box-floored' || node.mode === 'box-open') {
        const s = state.settings;
        const innerW = Math.max(0, node.w - 2 * s.wallT);
        const innerL = Math.max(0, node.l - 2 * s.wallT);
        sub.textContent = `${innerW.toFixed(0)}×${innerL.toFixed(0)} inside`;
      } else {
        sub.textContent = m.label;
      }
    }
  }
}

function renderSplitLine(node, g, scale) {
  const isSelected = state.selectedSplitId === node.id;
  let x1,y1,x2,y2;
  if (node.splitAxis === 'v') {
    x1 = x2 = node.splitPos * scale;
    y1 = node.y * scale;
    y2 = (node.y + node.l) * scale;
  } else {
    y1 = y2 = node.splitPos * scale;
    x1 = node.x * scale;
    x2 = (node.x + node.w) * scale;
  }
  const hit = el('line', {
    x1, y1, x2, y2, stroke: 'transparent', 'stroke-width': 12, class: 'split-line-hit',
  }, g);
  const visible = el('line', {
    x1, y1, x2, y2, stroke: isSelected ? 'var(--amber)' : 'var(--ink)', 'stroke-width': isSelected ? 3 : 2,
    class: 'split-line', 'pointer-events': 'none',
  }, g);

  let didDrag = false;
  hit.addEventListener('mousedown', (ev) => {
    ev.stopPropagation();
    didDrag = false;
    state.selectedSplitId = node.id;
    closePopovers();
    document.body.style.cursor = 'grabbing';
    dragState = { node, didDragRef: (v) => { didDrag = v; } };
  });
  hit.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (didDrag) return;
    onSplitLineClick(node, ev);
  });
}

let dragState = null;

function installGlobalDragHandlers() {
  window.addEventListener('mousemove', (ev) => {
    if (!dragState) return;
    const node = dragState.node;
    dragState.didDragRef(true);
    const ptBox = svgRoot.getBoundingClientRect();
    const scaleNow = getScale();
    if (node.splitAxis === 'v') {
      let xpx = ev.clientX - ptBox.left - MARGIN;
      let xmm = xpx / scaleNow;
      const min = node.x + 5, max = node.x + node.w - 5;
      xmm = Math.min(max, Math.max(min, xmm));
      node.splitPos = xmm;
      resizeChildrenForSplit(node);
    } else {
      let ypx = ev.clientY - ptBox.top - MARGIN;
      let ymm = ypx / scaleNow;
      const min = node.y + 5, max = node.y + node.l - 5;
      ymm = Math.min(max, Math.max(min, ymm));
      node.splitPos = ymm;
      resizeChildrenForSplit(node);
    }
    renderEditor();
  });
  window.addEventListener('mouseup', () => {
    if (dragState) {
      dragState = null;
      document.body.style.cursor = '';
      renderApp();
    }
  });
}

function resizeChildrenForSplit(node) {
  const [c1, c2] = node.children;
  if (node.splitAxis === 'v') {
    c1.x = node.x; c1.w = node.splitPos - node.x;
    c2.x = node.splitPos; c2.w = node.x + node.w - node.splitPos;
    propagateRect(c1); propagateRect(c2);
  } else {
    c1.y = node.y; c1.l = node.splitPos - node.y;
    c2.y = node.splitPos; c2.l = node.y + node.l - node.splitPos;
    propagateRect(c1); propagateRect(c2);
  }
}

function propagateRect(node) {
  if (!node.children) return;
  const [c1, c2] = node.children;
  if (node.splitAxis === 'v') {
    const oldTotal = c1.w + c2.w;
    const frac = oldTotal > 0 ? c1.w / oldTotal : 0.5;
    node.splitPos = node.x + node.w * frac;
    c1.x = node.x; c1.y = node.y; c1.l = node.l; c1.w = node.splitPos - node.x;
    c2.x = node.splitPos; c2.y = node.y; c2.l = node.l; c2.w = node.x + node.w - node.splitPos;
  } else {
    const oldTotal = c1.l + c2.l;
    const frac = oldTotal > 0 ? c1.l / oldTotal : 0.5;
    node.splitPos = node.y + node.l * frac;
    c1.x = node.x; c1.w = node.w; c1.y = node.y; c1.l = node.splitPos - node.y;
    c2.x = node.x; c2.w = node.w; c2.y = node.splitPos; c2.l = node.y + node.l - node.splitPos;
  }
  propagateRect(c1);
  propagateRect(c2);
}

// ---------- Interaction: leaf click -> floating toolbar ----------

function onLeafClick(node, ev) {
  closePopovers();
  state.selectedLeafId = node.id;
  state.selectedSplitId = null;
  renderEditor();

  const host = document.getElementById('svgHost');
  const hostBox = host.getBoundingClientRect();
  const toolbar = document.createElement('div');
  toolbar.className = 'floating-toolbar';
  toolbar.style.flexDirection = 'column';
  toolbar.style.alignItems = 'stretch';
  toolbar.style.minWidth = '220px';
  let left = ev.clientX - hostBox.left + 10;
  let top = ev.clientY - hostBox.top - 10;
  left = Math.min(left, hostBox.width - 230);
  toolbar.style.left = Math.max(4, left) + 'px';
  toolbar.style.top = Math.max(4, top) + 'px';

  const s = state.settings;
  const unitLabel = s.units;
  const toDisplay = (v) => (s.units === 'in' ? v / 25.4 : v);
  const toMm = (v) => (s.units === 'in' ? v * 25.4 : v);

  const sizeRow = document.createElement('div');
  sizeRow.style.cssText = 'display:flex; gap:6px; padding:4px 4px 8px; align-items:center;';
  const wWrap = document.createElement('div');
  wWrap.style.cssText = 'flex:1;';
  wWrap.innerHTML = `<div style="font-size:10px;color:#cfd8e0;margin-bottom:2px;">Width (${unitLabel})</div>`;
  const wInput = document.createElement('input');
  wInput.type = 'number'; wInput.step = '0.1';
  wInput.value = toDisplay(node.w).toFixed(2);
  wInput.style.cssText = 'width:100%; font-family:var(--mono); font-size:12px; padding:5px 6px; border:1px solid #555; border-radius:3px;';
  wWrap.appendChild(wInput);

  const lWrap = document.createElement('div');
  lWrap.style.cssText = 'flex:1;';
  lWrap.innerHTML = `<div style="font-size:10px;color:#cfd8e0;margin-bottom:2px;">Length (${unitLabel})</div>`;
  const lInput = document.createElement('input');
  lInput.type = 'number'; lInput.step = '0.1';
  lInput.value = toDisplay(node.l).toFixed(2);
  lInput.style.cssText = 'width:100%; font-family:var(--mono); font-size:12px; padding:5px 6px; border:1px solid #555; border-radius:3px;';
  lWrap.appendChild(lInput);

  sizeRow.appendChild(wWrap);
  sizeRow.appendChild(lWrap);

  const applySizeBtn = document.createElement('button');
  applySizeBtn.textContent = 'Apply size';
  applySizeBtn.style.cssText = 'background:var(--blueprint); color:white; margin:0 4px 8px;';
  applySizeBtn.onclick = (e) => {
    e.stopPropagation();
    const newW = toMm(parseFloat(wInput.value));
    const newL = toMm(parseFloat(lInput.value));
    const result = resizeLeafTo(node, isNaN(newW) ? null : newW, isNaN(newL) ? null : newL);
    closePopovers();
    renderApp();
    if (result && result.clamped) {
      flashNote('Clamped to fit available space (siblings need at least 5mm).');
    }
  };

  const splitRow = document.createElement('div');
  splitRow.style.cssText = 'display:flex; gap:4px; padding:0 4px 8px;';
  const btnSplitV = document.createElement('button');
  btnSplitV.textContent = '| Split vertical';
  btnSplitV.style.flex = '1';
  btnSplitV.onclick = (e) => { e.stopPropagation(); splitLeaf(node, 'v', 0.5); closePopovers(); renderApp(); };

  const btnSplitH = document.createElement('button');
  btnSplitH.textContent = '— Split horizontal';
  btnSplitH.style.flex = '1';
  btnSplitH.onclick = (e) => { e.stopPropagation(); splitLeaf(node, 'h', 0.5); closePopovers(); renderApp(); };
  splitRow.appendChild(btnSplitV);
  splitRow.appendChild(btnSplitH);

  const modeRow = document.createElement('div');
  modeRow.style.cssText = 'display:flex; flex-direction:column; gap:4px; padding:0 4px 8px;';
  for (const key in MODES) {
    const b = document.createElement('button');
    b.textContent = MODES[key].label;
    if (node.mode === key) b.classList.add('active');
    b.onclick = (e) => { e.stopPropagation(); node.mode = key; closePopovers(); renderApp(); };
    modeRow.appendChild(b);
  }

  const parent = findParent(state.tree, node.id, null);
  if (parent) {
    const deleteRow = document.createElement('div');
    deleteRow.style.cssText = 'padding:0 4px;';
    const delBtn = document.createElement('button');
    delBtn.textContent = '✕ Remove this section';
    delBtn.style.cssText = 'width:100%; background:var(--clay); color:white;';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      closePopovers();
      showConfirm('Remove this section? It will be absorbed into its neighbor (any splits inside it are deleted too).', () => {
        removeLeafIntoSibling(node);
        renderApp();
      }, 'Remove section');
    };
    deleteRow.appendChild(delBtn);
    modeRow.appendChild(deleteRow);
  }

  toolbar.appendChild(sizeRow);
  toolbar.appendChild(applySizeBtn);
  toolbar.appendChild(splitRow);
  toolbar.appendChild(modeRow);

  host.appendChild(toolbar);
  activeFloatingToolbar = toolbar;
}

function flashNote(text) {
  const statusEl = document.getElementById('defaultsStatus');
  if (!statusEl) return;
  statusEl.textContent = text;
  setTimeout(() => { if (statusEl.textContent === text) statusEl.textContent = ''; }, 3000);
}

function onSplitLineClick(node, ev) {
  closePopovers();
  state.selectedSplitId = node.id;
  state.selectedLeafId = null;
  renderEditor();

  const host = document.getElementById('svgHost');
  const hostBox = host.getBoundingClientRect();
  const popover = document.createElement('div');
  popover.className = 'split-input-popover';
  popover.style.left = (ev.clientX - hostBox.left + 10) + 'px';
  popover.style.top = (ev.clientY - hostBox.top - 10) + 'px';

  const s = state.settings;
  const isV = node.splitAxis === 'v';
  const rangeMin = isV ? node.x : node.y;
  const rangeSize = isV ? node.w : node.l;
  const currentMm = node.splitPos;
  const currentPct = ((currentMm - rangeMin) / rangeSize) * 100;

  const mmInput = document.createElement('input');
  mmInput.type = 'number';
  mmInput.step = '0.1';
  mmInput.value = (s.units === 'in' ? (currentMm/25.4) : currentMm).toFixed(2);
  const mmLabel = document.createElement('span');
  mmLabel.textContent = s.units;

  const pctInput = document.createElement('input');
  pctInput.type = 'number';
  pctInput.step = '0.1';
  pctInput.value = currentPct.toFixed(1);
  const pctLabel = document.createElement('span');
  pctLabel.textContent = '%';

  const applyBtn = document.createElement('button');
  applyBtn.textContent = 'Set';
  applyBtn.onclick = (e) => {
    e.stopPropagation();
    let newMm = parseFloat(mmInput.value);
    if (s.units === 'in') newMm = newMm * 25.4;
    if (!isNaN(newMm)) {
      newMm = Math.min(rangeMin + rangeSize - 5, Math.max(rangeMin + 5, newMm));
      node.splitPos = newMm;
      resizeChildrenForSplit(node);
      closePopovers();
      renderApp();
    }
  };

  pctInput.addEventListener('input', () => {
    const pct = parseFloat(pctInput.value);
    if (!isNaN(pct)) {
      const newMm = rangeMin + rangeSize * (pct / 100);
      mmInput.value = (s.units === 'in' ? (newMm/25.4) : newMm).toFixed(2);
    }
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.textContent = 'Remove split';
  deleteBtn.style.background = 'var(--clay)';
  deleteBtn.onclick = (e) => {
    e.stopPropagation();
    const nestedCount = countDescendantSplits(node) - 1;
    const doMerge = () => { mergeSplit(node); closePopovers(); renderApp(); };
    if (nestedCount > 0) {
      showConfirm(`This split has ${nestedCount} nested split(s) inside it. Removing it will delete all of them. Continue?`, doMerge, 'Remove split');
    } else {
      doMerge();
    }
  };

  popover.appendChild(mmInput);
  popover.appendChild(mmLabel);
  popover.appendChild(pctInput);
  popover.appendChild(pctLabel);
  popover.appendChild(applyBtn);
  popover.appendChild(deleteBtn);

  host.appendChild(popover);
  activeSplitPopover = popover;
}

// ---------- Wire up settings inputs ----------

function readSettingsFromUI() {
  const s = state.settings;
  s.drawerW = parseFloat(document.getElementById('drawerW').value) || s.drawerW;
  s.drawerL = parseFloat(document.getElementById('drawerL').value) || s.drawerL;
  s.drawerH = parseFloat(document.getElementById('drawerH').value) || s.drawerH;
  s.bedX = parseFloat(document.getElementById('bedX').value) || s.bedX;
  s.bedY = parseFloat(document.getElementById('bedY').value) || s.bedY;
  s.bedZ = parseFloat(document.getElementById('bedZ').value) || s.bedZ;
  s.wallT = parseFloat(document.getElementById('wallT').value) || s.wallT;
  s.floorT = parseFloat(document.getElementById('floorT').value) || s.floorT;
  s.tol = parseFloat(document.getElementById('tol').value);
  if (isNaN(s.tol)) s.tol = 0.2;
  s.dividerH = parseFloat(document.getElementById('dividerH').value) || s.dividerH;
}

let lastDrawerW = state.settings.drawerW;
let lastDrawerL = state.settings.drawerL;

function onDrawerDimsChanged() {
  readSettingsFromUI();
  const s = state.settings;
  if (s.drawerW !== lastDrawerW || s.drawerL !== lastDrawerL) {
    rescaleTree(state.tree, lastDrawerW, lastDrawerL, s.drawerW, s.drawerL);
    lastDrawerW = s.drawerW;
    lastDrawerL = s.drawerL;
  }
  renderApp();
}

function rescaleTree(node, oldW, oldL, newW, newL) {
  const sx = newW / oldW, sy = newL / oldL;
  node.x *= sx; node.w *= sx; node.y *= sy; node.l *= sy;
  if (node.splitAxis === 'v') node.splitPos *= sx;
  if (node.splitAxis === 'h') node.splitPos *= sy;
  if (node.children) {
    rescaleTree(node.children[0], oldW, oldL, newW, newL);
    rescaleTree(node.children[1], oldW, oldL, newW, newL);
  }
}

function onOtherSettingChanged() {
  readSettingsFromUI();
  renderApp();
}

['drawerW','drawerL'].forEach(id => {
  document.getElementById(id).addEventListener('change', onDrawerDimsChanged);
});
['drawerH','bedX','bedY','bedZ','wallT','floorT','tol','dividerH'].forEach(id => {
  document.getElementById(id).addEventListener('change', onOtherSettingChanged);
});

document.getElementById('unitsToggle').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button');
  if (!btn) return;
  [...document.getElementById('unitsToggle').children].forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  state.settings.units = btn.dataset.val;
  renderApp();
});

document.getElementById('resetBtn').addEventListener('click', () => {
  showConfirm('Reset the entire layout to a single empty compartment? This deletes all current splits.', () => {
    resetTree();
    renderApp();
  }, 'Reset layout');
});

document.getElementById('evenSplitHelperBtn').addEventListener('click', () => {
  showConfirm('This replaces your current layout with an even 3×3 grid. Continue?', () => {
    resetTree();
    splitLeaf(state.tree, 'v', 1/3);
    splitLeaf(state.tree.children[1], 'v', 0.5);
    const cols = [state.tree.children[0], state.tree.children[1].children[0], state.tree.children[1].children[1]];
    cols.forEach(col => {
      splitLeaf(col, 'h', 1/3);
      splitLeaf(col.children[1], 'h', 0.5);
    });
    renderApp();
  }, 'Build 3×3 grid');
});

document.body.addEventListener('click', () => {
  closePopovers();
  state.selectedLeafId = null;
  state.selectedSplitId = null;
  renderEditor();
});

// ---------- Export / generate STL ----------

let generatedFiles = [];

function checkBedFit(size, bed) {
  const [w, l, h] = size;
  const fitsDirect = w <= bed.bedX && l <= bed.bedY;
  const fitsRotated = l <= bed.bedX && w <= bed.bedY;
  const zFits = h <= bed.bedZ;
  return { fits: (fitsDirect || fitsRotated) && zFits, zFits, xyFits: fitsDirect || fitsRotated };
}

document.getElementById('generateBtn').addEventListener('click', () => {
  readSettingsFromUI();
  generatedFiles = planToFiles();
  renderFileList();
});

function renderFileList() {
  const listEl = document.getElementById('fileList');
  const warnEl = document.getElementById('warningsBox');
  listEl.innerHTML = '';
  warnEl.innerHTML = '';

  if (generatedFiles.length === 0) {
    warnEl.innerHTML = '<div class="warning-box">No printable pieces yet — split the drawer and assign compartment modes first.</div>';
    document.getElementById('downloadAllBtn').style.display = 'none';
    return;
  }

  const s = state.settings;
  let anyOversize = false;
  generatedFiles.forEach((f, i) => {
    const fit = checkBedFit(f.size, { bedX: s.bedX, bedY: s.bedY, bedZ: s.bedZ });
    if (!fit.fits) anyOversize = true;

    const row = document.createElement('div');
    row.className = 'file-row';
    const blob = new Blob([trisToSTL(f.tris)], { type: 'application/sla' });
    const url = URL.createObjectURL(blob);
    row.innerHTML = `
      <div>
        <a href="${url}" download="${f.name}">${f.name}</a>
        <div class="file-meta">${f.kind} · ${f.size[0].toFixed(0)}×${f.size[1].toFixed(0)}×${f.size[2].toFixed(0)}mm ${fit.fits ? '' : '⚠ exceeds bed'}</div>
      </div>
    `;
    listEl.appendChild(row);
  });

  if (anyOversize) {
    warnEl.innerHTML = `<div class="warning-box">⚠ One or more pieces exceed your printer bed (${s.bedX}×${s.bedY}×${s.bedZ}mm). You'll need to split that compartment further, scale down, or print it in sections manually.</div>`;
  }

  document.getElementById('downloadAllBtn').style.display = 'block';
}

document.getElementById('downloadAllBtn').addEventListener('click', async () => {
  if (generatedFiles.length === 0) return;
  const zip = new JSZip();
  generatedFiles.forEach(f => {
    zip.file(f.name, trisToSTL(f.tris));
  });
  const content = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(content);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'drawer_organizer_stls.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
});

// ---------- Persistence ----------

const DEFAULTS_KEY = 'drawer-organizer-defaults';

async function saveDefaults() {
  readSettingsFromUI();
  const statusEl = document.getElementById('defaultsStatus');
  try {
    const toSave = {
      bedX: state.settings.bedX, bedY: state.settings.bedY, bedZ: state.settings.bedZ,
      wallT: state.settings.wallT, floorT: state.settings.floorT, tol: state.settings.tol,
      units: state.settings.units,
    };
    if (window.storage) {
      await window.storage.set(DEFAULTS_KEY, JSON.stringify(toSave), false);
      statusEl.textContent = 'Saved ✓ (these values will load next time)';
    } else {
      statusEl.textContent = 'Storage unavailable in this context — defaults kept for this session only.';
    }
  } catch (e) {
    statusEl.textContent = 'Could not save defaults.';
  }
  setTimeout(() => { statusEl.textContent = ''; }, 3500);
}

async function loadDefaults() {
  try {
    if (!window.storage) return;
    const result = await window.storage.get(DEFAULTS_KEY, false);
    if (result && result.value) {
      const saved = JSON.parse(result.value);
      Object.assign(state.settings, saved);
      document.getElementById('bedX').value = state.settings.bedX;
      document.getElementById('bedY').value = state.settings.bedY;
      document.getElementById('bedZ').value = state.settings.bedZ;
      document.getElementById('wallT').value = state.settings.wallT;
      document.getElementById('floorT').value = state.settings.floorT;
      document.getElementById('tol').value = state.settings.tol;
      [...document.getElementById('unitsToggle').children].forEach(b => {
        b.classList.toggle('active', b.dataset.val === state.settings.units);
      });
    }
  } catch (e) {
    // no saved defaults yet, fine
  }
}

document.getElementById('saveDefaultsBtn').addEventListener('click', saveDefaults);

// ---------- Full session autosave/restore ----------

const SESSION_KEY = 'drawer-organizer-session';
let sessionSaveTimer = null;
let suppressAutosave = false;

function serializeSession() {
  return {
    settings: state.settings,
    defaultMode: state.defaultMode,
    tree: state.tree,
    idCounter,
    savedAt: new Date().toISOString(),
  };
}

async function saveSessionNow() {
  if (!window.storage) return;
  try {
    await window.storage.set(SESSION_KEY, JSON.stringify(serializeSession()), false);
    showAutosaveIndicator();
  } catch (e) {
    // non-fatal
  }
}

function scheduleAutosave() {
  if (suppressAutosave) return;
  if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(saveSessionNow, 600);
}

function showAutosaveIndicator() {
  const el = document.getElementById('autosaveIndicator');
  if (!el) return;
  el.textContent = 'Saved ✓';
  el.style.opacity = '1';
  clearTimeout(showAutosaveIndicator._t);
  showAutosaveIndicator._t = setTimeout(() => { el.style.opacity = '0'; }, 1600);
}

async function tryRestoreSession() {
  if (!window.storage) return false;
  try {
    const result = await window.storage.get(SESSION_KEY, false);
    if (!result || !result.value) return false;
    const saved = JSON.parse(result.value);
    if (!saved.tree || !saved.settings) return false;

    suppressAutosave = true;
    Object.assign(state.settings, saved.settings);
    state.defaultMode = saved.defaultMode || state.defaultMode;
    state.tree = saved.tree;
    idCounter = Math.max(idCounter, saved.idCounter || 1);

    document.getElementById('drawerW').value = state.settings.drawerW;
    document.getElementById('drawerL').value = state.settings.drawerL;
    document.getElementById('drawerH').value = state.settings.drawerH;
    document.getElementById('bedX').value = state.settings.bedX;
    document.getElementById('bedY').value = state.settings.bedY;
    document.getElementById('bedZ').value = state.settings.bedZ;
    document.getElementById('wallT').value = state.settings.wallT;
    document.getElementById('floorT').value = state.settings.floorT;
    document.getElementById('tol').value = state.settings.tol;
    document.getElementById('dividerH').value = state.settings.dividerH;
    [...document.getElementById('unitsToggle').children].forEach(b => {
      b.classList.toggle('active', b.dataset.val === state.settings.units);
    });
    lastDrawerW = state.settings.drawerW;
    lastDrawerL = state.settings.drawerL;

    suppressAutosave = false;
    return true;
  } catch (e) {
    suppressAutosave = false;
    return false;
  }
}

// ---------- Init ----------

function resizeCanvasBounds() {
  const wrap = document.getElementById('centerPanel');
  CANVAS_MAX_W = Math.max(360, wrap.clientWidth - 40);
  CANVAS_MAX_H = Math.min(560, window.innerHeight - 220);
}

window.addEventListener('resize', () => { resizeCanvasBounds(); renderEditor(); });

async function init() {
  resizeCanvasBounds();
  installGlobalDragHandlers();
  const restored = await tryRestoreSession();
  if (!restored) {
    await loadDefaults();
    resetTree();
  }
  renderModeButtons();
  renderApp();
}

document.getElementById('forgetSessionBtn').addEventListener('click', () => {
  showConfirm('Forget the saved session? This clears your autosaved layout from storage (it stays on screen until you reload or change something).', async () => {
    try {
      if (window.storage) await window.storage.delete(SESSION_KEY, false);
      flashNote('Saved session cleared.');
    } catch (e) {
      flashNote('Nothing to clear, or storage unavailable.');
    }
  }, 'Forget session');
});

init();
