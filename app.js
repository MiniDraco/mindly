// Mindly — a simple, friendly mind map tool.
//
// Phase 1: collapse/expand, search, context menu, theme, multi-line text,
//          subtree drag.

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const body        = document.body;
  const canvas      = $('canvas');
  const world       = $('world');
  const links       = $('links');
  const status      = $('status');
  const mapStats    = $('map-stats');
  const zoomLabel   = $('zoom-label');
  const fileInput   = $('file-input');
  const helpModal   = $('help-modal');
  const hoverHint   = $('hover-hint');
  const ctxMenu     = $('context-menu');
  const searchInput = $('search-input');
  const searchCount = $('search-count');
  const notesPanel  = $('notes-panel');
  const notesTitle  = $('notes-title');
  const notesIcon   = $('notes-icon');
  const notesUrl    = $('notes-url');
  const notesSize   = $('notes-size');
  const notesText   = $('notes-text');
  const notesLink   = $('notes-open-link');
  const mapsPanel   = $('maps-panel');
  const mapsList    = $('maps-list');
  const templatesList = $('templates-list');
  const mapNameSpan = $('map-name');

  const STORAGE_KEY   = 'mindly.map.v2';          // legacy single-map key (migration only)
  const LIBRARY_KEY   = 'mindly.library.v1';      // current library of maps
  const THEME_KEY     = 'mindly.theme';
  const HISTORY_MAX   = 100;
  const ZOOM_MIN      = 0.15;
  const ZOOM_MAX      = 4;
  const DRAG_THRESHOLD = 3;
  const COLOR_KEYS = { '1': 'blue', '2': 'green', '3': 'amber', '4': 'pink', '5': 'purple' };
  const COLORS = ['', 'blue', 'green', 'amber', 'pink', 'purple'];

  const state = {
    nodes: new Map(),                  // id -> { id, text, x, y, parentId, color, collapsed, icon, url, notes, size }
    selectedId: null,
    view: { x: 0, y: 0, scale: 1 },
    nextId: 1,
    spaceDown: false,
    panning: false,
    panStart: null,
    dropTargetId: null,
    search: { query: '', matches: [], index: 0 },
    activeMapId: null,
    mapName: 'Untitled',
  };

  const history = { past: [], future: [] };
  let library = { activeId: null, maps: {} };

  // ============================================================
  //  Library + persistence
  // ============================================================
  function saveLibrary() {
    try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(library)); } catch {}
  }

  function loadLibrary() {
    try {
      const raw = localStorage.getItem(LIBRARY_KEY);
      if (!raw) return false;
      library = JSON.parse(raw);
      if (!library.maps) library.maps = {};
      return true;
    } catch { return false; }
  }

  function migrateFromV2() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data.nodes) || data.nodes.length === 0) return false;
      const id = newMapId();
      library = {
        activeId: id,
        maps: {
          [id]: {
            id, name: 'My map',
            nodes: data.nodes,
            view: data.view || { x: 0, y: 0, scale: 1 },
            nextId: data.nextId || 1,
            createdAt: Date.now(),
            lastModified: Date.now(),
          },
        },
      };
      saveLibrary();
      localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch { return false; }
  }

  function newMapId() {
    return 'map_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function save() {
    if (!state.activeMapId) return;
    const prev = library.maps[state.activeMapId];
    library.maps[state.activeMapId] = {
      id: state.activeMapId,
      name: state.mapName,
      nodes: [...state.nodes.values()],
      view: state.view,
      nextId: state.nextId,
      createdAt: prev ? prev.createdAt : Date.now(),
      lastModified: Date.now(),
    };
    library.activeId = state.activeMapId;
    saveLibrary();
  }

  function loadActiveMap() {
    const m = library.maps[library.activeId];
    if (!m) return false;
    state.activeMapId = m.id;
    state.mapName = m.name || 'Untitled';
    state.nodes.clear();
    (m.nodes || []).forEach(n => state.nodes.set(n.id, {
      collapsed: false, icon: '', url: '', notes: '', size: 'md', color: null,
      ...n,
    }));
    state.view = m.view || { x: 0, y: 0, scale: 1 };
    state.nextId = m.nextId || 1;
    state.selectedId = null;
    state.search = { query: '', matches: [], index: 0 };
    if (searchInput) searchInput.value = '';
    updateMapName();
    return true;
  }

  function updateMapName() {
    if (mapNameSpan) mapNameSpan.textContent = state.mapName;
    document.title = (state.mapName || 'Untitled') + ' — Mindly';
  }

  function newBlankMap(name) {
    save();
    const id = newMapId();
    state.activeMapId = id;
    state.mapName = name || 'Untitled';
    state.nodes.clear();
    state.selectedId = null;
    state.nextId = 1;
    state.view = { x: 0, y: 0, scale: 1 };
    history.past.length = 0;
    history.future.length = 0;
    updateMapName();
    applyView();
    render();
    renderMapsList();
    return state.activeMapId;
  }

  function switchMap(id) {
    if (id === state.activeMapId) return;
    save();
    library.activeId = id;
    if (!loadActiveMap()) return;
    history.past.length = 0;
    history.future.length = 0;
    applyView();
    render();
    renderMapsList();
    setStatus(`Switched to "${state.mapName}"`);
  }

  function renameActiveMap(newName) {
    state.mapName = (newName || '').trim() || 'Untitled';
    updateMapName();
    save();
    renderMapsList();
  }

  function duplicateMap(id) {
    save();
    const src = library.maps[id];
    if (!src) return;
    const nid = newMapId();
    library.maps[nid] = {
      ...JSON.parse(JSON.stringify(src)),
      id: nid,
      name: src.name + ' (copy)',
      createdAt: Date.now(),
      lastModified: Date.now(),
    };
    saveLibrary();
    renderMapsList();
    setStatus('Duplicated map');
  }

  function deleteMap(id) {
    if (!library.maps[id]) return;
    delete library.maps[id];
    if (state.activeMapId === id) {
      const remaining = Object.keys(library.maps);
      if (remaining.length > 0) {
        library.activeId = remaining[0];
        loadActiveMap();
        applyView();
        render();
      } else {
        newBlankMap('Untitled');
      }
    }
    saveLibrary();
    renderMapsList();
    setStatus('Map deleted');
  }

  function loadTheme() {
    const t = localStorage.getItem(THEME_KEY) || 'dark';
    setTheme(t);
  }

  function setTheme(t) {
    body.classList.toggle('theme-dark', t === 'dark');
    body.classList.toggle('theme-light', t === 'light');
    localStorage.setItem(THEME_KEY, t);
    const btn = $('btn-theme');
    if (btn) btn.innerHTML = t === 'dark' ? '&#x263C;' : '&#x263D;'; // sun / moon
  }

  // ============================================================
  //  Undo / redo
  // ============================================================
  function snapshot() {
    return JSON.stringify({
      nextId: state.nextId,
      selectedId: state.selectedId,
      nodes: [...state.nodes.values()],
    });
  }

  function applySnapshot(snap) {
    const data = JSON.parse(snap);
    state.nextId = data.nextId;
    state.selectedId = data.selectedId;
    state.nodes.clear();
    data.nodes.forEach(n => state.nodes.set(n.id, n));
    render();
  }

  function pushHistory() {
    history.past.push(snapshot());
    if (history.past.length > HISTORY_MAX) history.past.shift();
    history.future.length = 0;
  }

  function undo() {
    if (history.past.length === 0) return setStatus('Nothing to undo');
    history.future.push(snapshot());
    applySnapshot(history.past.pop());
    setStatus('Undo');
  }

  function redo() {
    if (history.future.length === 0) return setStatus('Nothing to redo');
    history.past.push(snapshot());
    applySnapshot(history.future.pop());
    setStatus('Redo');
  }

  // ============================================================
  //  Coordinates
  // ============================================================
  function screenToWorld(sx, sy) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (sx - rect.left - state.view.x) / state.view.scale,
      y: (sy - rect.top - state.view.y) / state.view.scale,
    };
  }

  function applyView() {
    world.style.transform =
      `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
    const cell = 24 * state.view.scale;
    canvas.style.backgroundSize = `${cell}px ${cell}px`;
    canvas.style.backgroundPosition = `${state.view.x}px ${state.view.y}px`;
    if (zoomLabel) zoomLabel.textContent = Math.round(state.view.scale * 100) + '%';
  }

  // ============================================================
  //  Node ops
  // ============================================================
  function createNode(x, y, text = 'New idea', parentId = null, color = null) {
    const id = state.nextId++;
    const node = {
      id, text, x, y, parentId, color,
      collapsed: false,
      icon: '',
      url: '',
      notes: '',
      size: 'md',
    };
    state.nodes.set(id, node);
    return node;
  }

  function getChildren(id) {
    const out = [];
    for (const n of state.nodes.values()) if (n.parentId === id) out.push(n);
    return out;
  }

  function getDescendantIds(id) {
    const result = new Set([id]);
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      for (const n of state.nodes.values()) {
        if (n.parentId === cur && !result.has(n.id)) {
          result.add(n.id);
          stack.push(n.id);
        }
      }
    }
    return result;
  }

  function descendantCount(id) {
    return getDescendantIds(id).size - 1;
  }

  function isVisible(node) {
    let cur = node;
    let safety = state.nodes.size + 1;
    while (cur && cur.parentId != null && safety-- > 0) {
      const parent = state.nodes.get(cur.parentId);
      if (!parent) break;
      if (parent.collapsed) return false;
      cur = parent;
    }
    return true;
  }

  function deleteNodeTree(id) {
    const ids = getDescendantIds(id);
    ids.forEach(i => state.nodes.delete(i));
    if (state.selectedId && ids.has(state.selectedId)) state.selectedId = null;
  }

  function addChildOf(parent) {
    // Expand parent if collapsed so the new child is visible
    if (parent.collapsed) parent.collapsed = false;
    const siblings = getChildren(parent.id);
    const x = parent.x + 220;
    let y;
    if (siblings.length === 0) {
      y = parent.y;
    } else {
      y = Math.max(...siblings.map(s => s.y)) + 80;
    }
    return createNode(x, y, 'New idea', parent.id, parent.color);
  }

  function addSiblingOf(node) {
    if (node.parentId == null) {
      return createNode(node.x, node.y + 100, 'New idea', null, node.color);
    }
    return addChildOf(state.nodes.get(node.parentId));
  }

  function toggleCollapse(node) {
    const children = getChildren(node.id);
    if (children.length === 0) return;
    pushHistory();
    node.collapsed = !node.collapsed;
    render();
    setStatus(node.collapsed ? `Collapsed (${descendantCount(node.id)} hidden)` : 'Expanded');
  }

  // ============================================================
  //  Rendering
  // ============================================================
  function bezier(x1, y1, x2, y2) {
    const dx = (x2 - x1) * 0.5;
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }

  function buildNodeElement(node) {
    const el = document.createElement('div');
    el.className = 'node';
    el.dataset.id = node.id;

    const icon = document.createElement('span');
    icon.className = 'node-icon';
    el.appendChild(icon);

    const text = document.createElement('span');
    text.className = 'node-text';
    el.appendChild(text);

    const link = document.createElement('a');
    link.className = 'node-link';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '↗';
    link.addEventListener('mousedown', e => e.stopPropagation());
    link.addEventListener('click', e => e.stopPropagation());
    el.appendChild(link);

    const toggle = document.createElement('span');
    toggle.className = 'node-toggle';
    el.appendChild(toggle);

    attachNodeHandlers(el);
    return el;
  }

  function render() {
    const existing = new Map();
    world.querySelectorAll('.node').forEach(el => existing.set(+el.dataset.id, el));

    const visibleSet = new Set();
    for (const node of state.nodes.values()) if (isVisible(node)) visibleSet.add(node.id);

    const matchSet = new Set(state.search.matches.map(n => n.id));
    const activeMatchId = state.search.matches[state.search.index]?.id;

    for (const node of state.nodes.values()) {
      if (!visibleSet.has(node.id)) {
        // remove DOM if present
        const dead = existing.get(node.id);
        if (dead) dead.remove();
        existing.delete(node.id);
        continue;
      }

      let el = existing.get(node.id);
      if (!el) {
        el = buildNodeElement(node);
        world.appendChild(el);
      } else {
        existing.delete(node.id);
      }

      const textEl = el.querySelector('.node-text');
      if (!el.classList.contains('editing')) {
        textEl.textContent = node.text;
      }

      el.style.left = node.x + 'px';
      el.style.top = node.y + 'px';
      el.classList.toggle('selected', node.id === state.selectedId);
      el.classList.toggle('root', node.parentId === null);
      el.classList.toggle('drop-target', node.id === state.dropTargetId);
      el.classList.toggle('match', matchSet.has(node.id));
      el.classList.toggle('match-active', node.id === activeMatchId);

      if (node.color) el.dataset.color = node.color;
      else delete el.dataset.color;

      if (node.size && node.size !== 'md') el.dataset.size = node.size;
      else delete el.dataset.size;

      const iconEl = el.querySelector('.node-icon');
      const linkEl = el.querySelector('.node-link');
      const hasIcon = !!(node.icon && node.icon.trim());
      const hasLink = !!(node.url && node.url.trim());
      el.classList.toggle('has-icon', hasIcon);
      el.classList.toggle('has-link', hasLink);
      if (hasIcon) iconEl.textContent = node.icon;
      if (hasLink) {
        linkEl.href = node.url;
        linkEl.title = node.url;
      }

      const children = getChildren(node.id);
      const hasChildren = children.length > 0;
      el.classList.toggle('has-children', hasChildren);
      el.classList.toggle('collapsed', !!node.collapsed && hasChildren);

      const toggleEl = el.querySelector('.node-toggle');
      if (hasChildren) {
        toggleEl.textContent = node.collapsed
          ? '+' + descendantCount(node.id)
          : '−';   // minus
        toggleEl.title = node.collapsed ? 'Expand subtree (C)' : 'Collapse subtree (C)';
      }
    }
    for (const el of existing.values()) el.remove();

    // Links — only between visible nodes
    links.innerHTML = '';
    for (const node of state.nodes.values()) {
      if (node.parentId == null) continue;
      if (!visibleSet.has(node.id)) continue;
      const parent = state.nodes.get(node.parentId);
      if (!parent || !visibleSet.has(parent.id)) continue;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'link-path');
      path.setAttribute('d', bezier(parent.x, parent.y, node.x, node.y));
      links.appendChild(path);
    }

    canvas.classList.toggle('empty', state.nodes.size === 0);
    updateStats();
    syncNotesPanel();
    save();
  }

  function updateStats() {
    if (!mapStats) return;
    const total = state.nodes.size;
    const hidden = [...state.nodes.values()].filter(n => !isVisible(n)).length;
    mapStats.textContent = total === 0
      ? ''
      : `${total} node${total === 1 ? '' : 's'}${hidden ? ` · ${hidden} hidden` : ''}`;
  }

  function updateLiveLinks() {
    const paths = links.querySelectorAll('.link-path');
    const visibleSet = new Set();
    for (const node of state.nodes.values()) if (isVisible(node)) visibleSet.add(node.id);
    let i = 0;
    for (const n of state.nodes.values()) {
      if (n.parentId == null) continue;
      if (!visibleSet.has(n.id)) continue;
      const parent = state.nodes.get(n.parentId);
      if (!parent || !visibleSet.has(parent.id)) continue;
      if (paths[i]) paths[i].setAttribute('d', bezier(parent.x, parent.y, n.x, n.y));
      i++;
    }
  }

  function setStatus(msg) {
    if (status) status.textContent = msg;
  }

  // ============================================================
  //  Inline editing
  // ============================================================
  function startEditing(node) {
    const el = world.querySelector(`.node[data-id="${node.id}"]`);
    if (!el) return;
    const textEl = el.querySelector('.node-text');
    el.classList.add('editing');
    textEl.contentEditable = 'true';
    textEl.textContent = node.text;
    textEl.focus();

    const range = document.createRange();
    range.selectNodeContents(textEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    const finish = (commit, opts = {}) => {
      textEl.contentEditable = 'false';
      el.classList.remove('editing');
      if (commit) {
        const next = (textEl.innerText || textEl.textContent || '').replace(/ /g, ' ').trim() || 'Untitled';
        if (next !== node.text) {
          pushHistory();
          node.text = next;
        }
      }
      textEl.textContent = node.text;
      textEl.removeEventListener('blur', onBlur);
      textEl.removeEventListener('keydown', onKey);
      render();
      if (opts.then) opts.then();
    };

    const onBlur = () => finish(true);
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        finish(true, {
          then: () => {
            const current = state.nodes.get(node.id);
            if (!current) return;
            pushHistory();
            const child = addChildOf(current);
            state.selectedId = child.id;
            render();
            startEditing(child);
          },
        });
      }
      // Shift+Enter falls through, browser inserts <br> — innerText preserves \n.
    };

    textEl.addEventListener('blur', onBlur);
    textEl.addEventListener('keydown', onKey);
  }

  // ============================================================
  //  Drop-target detection
  // ============================================================
  function nodeAt(screenX, screenY, excludeIds) {
    const els = document.elementsFromPoint(screenX, screenY);
    for (const el of els) {
      const nodeEl = el.closest && el.closest('.node');
      if (nodeEl) {
        const id = +nodeEl.dataset.id;
        if (!excludeIds.has(id)) return state.nodes.get(id);
      }
    }
    return null;
  }

  function clearDropTarget() {
    if (state.dropTargetId) {
      const oldEl = world.querySelector(`.node[data-id="${state.dropTargetId}"]`);
      if (oldEl) oldEl.classList.remove('drop-target');
      state.dropTargetId = null;
    }
  }

  // ============================================================
  //  Node interaction
  // ============================================================
  function attachNodeHandlers(el) {
    // Toggle button (collapse / expand)
    const toggleEl = el.querySelector('.node-toggle');
    toggleEl.addEventListener('mousedown', (e) => e.stopPropagation());
    toggleEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const node = state.nodes.get(+el.dataset.id);
      toggleCollapse(node);
    });

    el.addEventListener('mousedown', (e) => {
      if (state.spaceDown || e.button !== 0) return;
      if (el.classList.contains('editing')) return;
      e.stopPropagation();

      const id = +el.dataset.id;
      const node = state.nodes.get(id);

      // Capture pre-action snapshot
      const preDragSnapshot = snapshot();

      state.selectedId = id;
      render();

      const startX = e.clientX;
      const startY = e.clientY;
      const alt = e.altKey;                // alt = move just this node

      // Decide which nodes follow this drag:
      //   default → entire subtree;  alt → just the node.
      const followers = alt ? new Set([id]) : getDescendantIds(id);
      const origPositions = new Map();
      followers.forEach(fid => {
        const fn = state.nodes.get(fid);
        if (fn) origPositions.set(fid, { x: fn.x, y: fn.y });
      });

      let moved = false;
      let snapshotted = false;

      const onMove = (ev) => {
        const screenDX = ev.clientX - startX;
        const screenDY = ev.clientY - startY;
        if (!moved && Math.hypot(screenDX, screenDY) > DRAG_THRESHOLD) moved = true;
        if (!moved) return;

        if (!snapshotted) {
          history.past.push(preDragSnapshot);
          if (history.past.length > HISTORY_MAX) history.past.shift();
          history.future.length = 0;
          snapshotted = true;
        }

        const dx = screenDX / state.view.scale;
        const dy = screenDY / state.view.scale;
        followers.forEach(fid => {
          const fn = state.nodes.get(fid);
          if (!fn) return;
          const orig = origPositions.get(fid);
          fn.x = orig.x + dx;
          fn.y = orig.y + dy;
          const fnEl = world.querySelector(`.node[data-id="${fid}"]`);
          if (fnEl) {
            fnEl.style.left = fn.x + 'px';
            fnEl.style.top = fn.y + 'px';
            if (fid === id) fnEl.classList.add('dragging');
          }
        });

        // Re-parent preview (Shift only)
        if (ev.shiftKey) {
          const exclude = getDescendantIds(id);
          const target = nodeAt(ev.clientX, ev.clientY, exclude);
          const targetId = target ? target.id : null;
          if (targetId !== state.dropTargetId) {
            clearDropTarget();
            state.dropTargetId = targetId;
            if (targetId) {
              const newEl = world.querySelector(`.node[data-id="${targetId}"]`);
              if (newEl) newEl.classList.add('drop-target');
            }
          }
        } else {
          clearDropTarget();
        }

        updateLiveLinks();
      };

      const onUp = (ev) => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        const dragEl = world.querySelector(`.node[data-id="${id}"]`);
        if (dragEl) dragEl.classList.remove('dragging');

        if (moved && state.dropTargetId && ev.shiftKey) {
          if (state.dropTargetId !== node.parentId) {
            node.parentId = state.dropTargetId;
            setStatus('Re-parented');
          }
        }
        clearDropTarget();
        if (moved) render();
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    el.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const node = state.nodes.get(+el.dataset.id);
      startEditing(node);
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const node = state.nodes.get(+el.dataset.id);
      state.selectedId = node.id;
      render();
      showNodeContextMenu(node, e.clientX, e.clientY);
    });
  }

  // ============================================================
  //  Context menu
  // ============================================================
  function showNodeContextMenu(node, sx, sy) {
    const hasChildren = getChildren(node.id).length > 0;
    const items = [
      { label: 'Rename',         shortcut: 'F2',     action: () => startEditing(node) },
      { label: 'Add child',      shortcut: 'Tab',    action: () => actionAddChild(node) },
      { label: 'Add sibling',    shortcut: 'Enter',  action: () => actionAddSibling(node) },
      { separator: true },
      { label: node.collapsed ? 'Expand subtree' : 'Collapse subtree',
        shortcut: 'C', disabled: !hasChildren,
        action: () => toggleCollapse(node) },
      { label: 'Tidy from here', action: () => { pushHistory(); tidyFrom(node.id); render(); fitToView(); } },
      { separator: true },
      { type: 'colors', node },
      { separator: true },
      { label: 'Delete', shortcut: 'Del', danger: true, action: () => {
        pushHistory();
        deleteNodeTree(node.id);
        render();
        setStatus('Deleted');
      }},
    ];
    showContextMenu(items, sx, sy);
  }

  function showCanvasContextMenu(screenX, screenY) {
    const { x, y } = screenToWorld(screenX, screenY);
    const items = [
      { label: 'Add node here', action: () => {
        pushHistory();
        const n = createNode(x, y, 'New idea', null);
        state.selectedId = n.id;
        render();
        startEditing(n);
      }},
      { separator: true },
      { label: 'Fit to view',  shortcut: 'F', action: fitToView },
      { label: 'Tidy layout',  shortcut: 'L', action: tidy },
      { separator: true },
      { label: 'Reset zoom',   shortcut: 'Ctrl+0', action: resetZoom },
    ];
    showContextMenu(items, screenX, screenY);
  }

  function showContextMenu(items, sx, sy) {
    ctxMenu.innerHTML = '';
    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'menu-separator';
        ctxMenu.appendChild(sep);
        continue;
      }
      if (item.type === 'colors') {
        const row = document.createElement('div');
        row.className = 'menu-color-row';
        for (const c of COLORS) {
          const sw = document.createElement('div');
          sw.className = 'color-swatch';
          sw.dataset.color = c;
          sw.title = c || 'Clear color';
          if ((item.node.color || '') === c) sw.classList.add('active');
          sw.addEventListener('click', () => {
            pushHistory();
            item.node.color = c || null;
            hideContextMenu();
            render();
          });
          row.appendChild(sw);
        }
        ctxMenu.appendChild(row);
        continue;
      }
      const li = document.createElement('div');
      li.className = 'menu-item' + (item.danger ? ' danger' : '') + (item.disabled ? ' disabled' : '');
      const label = document.createElement('span');
      label.className = 'menu-label';
      label.textContent = item.label;
      li.appendChild(label);
      if (item.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'menu-shortcut';
        sc.textContent = item.shortcut;
        li.appendChild(sc);
      }
      if (!item.disabled) {
        li.addEventListener('click', () => {
          hideContextMenu();
          item.action();
        });
      }
      ctxMenu.appendChild(li);
    }
    ctxMenu.style.left = sx + 'px';
    ctxMenu.style.top = sy + 'px';
    ctxMenu.classList.add('show');
    // Clamp to viewport
    const rect = ctxMenu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 8) {
      ctxMenu.style.left = (window.innerWidth - rect.width - 8) + 'px';
    }
    if (rect.bottom > window.innerHeight - 8) {
      ctxMenu.style.top = (window.innerHeight - rect.height - 8) + 'px';
    }
  }

  function hideContextMenu() {
    ctxMenu.classList.remove('show');
  }

  // Close menu on outside click / Esc
  document.addEventListener('mousedown', (e) => {
    if (!ctxMenu.classList.contains('show')) return;
    if (!ctxMenu.contains(e.target)) hideContextMenu();
  });

  // ============================================================
  //  Action helpers (used by context menu)
  // ============================================================
  function actionAddChild(node) {
    pushHistory();
    const child = addChildOf(node);
    state.selectedId = child.id;
    render();
    startEditing(child);
  }
  function actionAddSibling(node) {
    pushHistory();
    const sib = addSiblingOf(node);
    state.selectedId = sib.id;
    render();
    startEditing(sib);
  }

  // ============================================================
  //  Canvas: pan + create
  // ============================================================
  function isCanvasBackground(target) {
    return target === canvas
        || target === world
        || target === links
        || target === hoverHint
        || (target && target.tagName === 'svg')
        || (target && target.tagName === 'path');
  }

  canvas.addEventListener('mousedown', (e) => {
    if (state.spaceDown || e.button === 1) {
      e.preventDefault();
      state.panning = true;
      state.panStart = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y };
      canvas.classList.add('panning');
      return;
    }
    if (e.button === 0 && isCanvasBackground(e.target)) {
      state.selectedId = null;
      render();
    }
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (isCanvasBackground(e.target)) {
      showCanvasContextMenu(e.clientX, e.clientY);
    }
  });

  document.addEventListener('mousemove', (e) => {
    if (!state.panning || !state.panStart) return;
    state.view.x = state.panStart.vx + (e.clientX - state.panStart.x);
    state.view.y = state.panStart.vy + (e.clientY - state.panStart.y);
    applyView();
  });

  document.addEventListener('mouseup', () => {
    if (state.panning) {
      state.panning = false;
      canvas.classList.remove('panning');
      save();
    }
  });

  canvas.addEventListener('dblclick', (e) => {
    if (!isCanvasBackground(e.target)) return;
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    pushHistory();
    const node = createNode(x, y, 'New idea', null);
    state.selectedId = node.id;
    render();
    startEditing(node);
  });

  // ============================================================
  //  Zoom
  // ============================================================
  function zoomBy(factor, anchorScreenX, anchorScreenY) {
    const rect = canvas.getBoundingClientRect();
    const ax = anchorScreenX - rect.left;
    const ay = anchorScreenY - rect.top;
    const newScale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.view.scale * factor));
    if (newScale === state.view.scale) return;
    const wx = (ax - state.view.x) / state.view.scale;
    const wy = (ay - state.view.y) / state.view.scale;
    state.view.scale = newScale;
    state.view.x = ax - wx * newScale;
    state.view.y = ay - wy * newScale;
    applyView();
    save();
  }

  function zoomCenter(factor) {
    const rect = canvas.getBoundingClientRect();
    zoomBy(factor, rect.left + canvas.clientWidth / 2, rect.top + canvas.clientHeight / 2);
  }

  function resetZoom() {
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + canvas.clientWidth / 2;
    const cy = rect.top + canvas.clientHeight / 2;
    const wx = (cx - rect.left - state.view.x) / state.view.scale;
    const wy = (cy - rect.top - state.view.y) / state.view.scale;
    state.view.scale = 1;
    state.view.x = (cx - rect.left) - wx;
    state.view.y = (cy - rect.top) - wy;
    applyView();
    save();
  }

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const speed = e.ctrlKey ? 0.015 : 0.0015;
    const factor = Math.exp(-e.deltaY * speed);
    zoomBy(factor, e.clientX, e.clientY);
  }, { passive: false });

  // Drag-and-drop file import
  canvas.addEventListener('dragover', (e) => {
    if (e.dataTransfer && e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  canvas.addEventListener('drop', async (e) => {
    if (!e.dataTransfer || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    await handleImportFile(e.dataTransfer.files[0]);
  });

  // ============================================================
  //  Search
  // ============================================================
  function performSearch(query) {
    state.search.query = query;
    if (!query.trim()) {
      state.search.matches = [];
      state.search.index = 0;
      updateSearchCount();
      render();
      return;
    }
    const q = query.toLowerCase();
    const matches = [];
    for (const node of state.nodes.values()) {
      if (node.text.toLowerCase().includes(q)) matches.push(node);
    }
    matches.sort((a, b) => a.id - b.id);
    state.search.matches = matches;
    state.search.index = 0;
    updateSearchCount();
    render();
    if (matches.length > 0) focusMatch(0);
  }

  function updateSearchCount() {
    if (!searchCount) return;
    const m = state.search.matches.length;
    searchCount.textContent = m === 0
      ? (state.search.query ? 'no matches' : '')
      : `${state.search.index + 1}/${m}`;
  }

  function focusMatch(idx) {
    const matches = state.search.matches;
    if (matches.length === 0) return;
    state.search.index = ((idx % matches.length) + matches.length) % matches.length;
    const node = matches[state.search.index];
    // Expand ancestors so the match is visible
    let cur = node;
    let changed = false;
    while (cur && cur.parentId != null) {
      const parent = state.nodes.get(cur.parentId);
      if (!parent) break;
      if (parent.collapsed) { parent.collapsed = false; changed = true; }
      cur = parent;
    }
    state.selectedId = node.id;
    centerOnWorldPoint(node.x, node.y);
    updateSearchCount();
    render();
  }

  function centerOnWorldPoint(wx, wy) {
    state.view.x = canvas.clientWidth / 2 - wx * state.view.scale;
    state.view.y = canvas.clientHeight / 2 - wy * state.view.scale;
    applyView();
  }

  searchInput.addEventListener('input', () => performSearch(searchInput.value));
  searchInput.addEventListener('keydown', (e) => {
    e.stopPropagation();   // prevent global shortcuts firing
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) focusMatch(state.search.index - 1);
      else            focusMatch(state.search.index + 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      searchInput.value = '';
      performSearch('');
      searchInput.blur();
    }
  });

  // ============================================================
  //  Keyboard (global)
  // ============================================================
  function isEditingText() {
    const a = document.activeElement;
    if (!a) return false;
    if (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
    return a.isContentEditable;
  }
  function modalOpen() {
    return helpModal.classList.contains('show');
  }

  document.addEventListener('keydown', (e) => {
    // When typing in any editable / search, skip global shortcuts (except a few)
    if (isEditingText()) {
      if (e.key === 'Escape' && modalOpen()) hideHelp();
      return;
    }

    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (ctrl && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault(); redo(); return;
    }
    if (ctrl && e.key === '0') { e.preventDefault(); resetZoom(); return; }
    if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomCenter(1.2); return; }
    if (ctrl && (e.key === '-' || e.key === '_')) { e.preventDefault(); zoomCenter(1 / 1.2); return; }

    if (e.code === 'Space') {
      state.spaceDown = true;
      canvas.classList.add('pan-ready');
      e.preventDefault();
      return;
    }

    if (e.key === '?' || (e.shiftKey && e.key === '/')) { e.preventDefault(); toggleHelp(); return; }
    if (e.key === 'Escape') {
      if (modalOpen()) { hideHelp(); return; }
      if (ctxMenu.classList.contains('show')) { hideContextMenu(); return; }
      state.selectedId = null;
      render();
      return;
    }

    const sel = state.selectedId ? state.nodes.get(state.selectedId) : null;

    if (e.key === 'Tab' && sel) { e.preventDefault(); actionAddChild(sel); return; }
    if (e.key === 'Enter' && sel) { e.preventDefault(); actionAddSibling(sel); return; }
    if (e.key === 'F2' && sel) { e.preventDefault(); startEditing(sel); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
      e.preventDefault();
      pushHistory();
      deleteNodeTree(sel.id);
      render();
      setStatus('Deleted');
      return;
    }
    if (e.key.toLowerCase() === 'c' && sel && !ctrl) { e.preventDefault(); toggleCollapse(sel); return; }
    if (e.key.toLowerCase() === 'f' && !ctrl) { e.preventDefault(); fitToView(); return; }
    if (e.key.toLowerCase() === 'l' && !ctrl) { e.preventDefault(); tidy(); return; }
    if (e.key.toLowerCase() === 'n' && !ctrl) { e.preventDefault(); toggleNotes(); return; }

    if (sel && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const dirMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
      selectNeighbor(dirMap[e.key]);
      return;
    }

    if (sel && !ctrl && !e.altKey && COLOR_KEYS[e.key]) {
      e.preventDefault();
      pushHistory();
      const c = COLOR_KEYS[e.key];
      sel.color = (sel.color === c) ? null : c;
      render();
      return;
    }
    if (sel && !ctrl && !e.altKey && e.key === '0') {
      e.preventDefault();
      pushHistory();
      sel.color = null;
      render();
      return;
    }
  });

  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      state.spaceDown = false;
      canvas.classList.remove('pan-ready');
    }
  });

  function selectNeighbor(direction) {
    const cur = state.nodes.get(state.selectedId);
    if (!cur) return;
    let best = null, bestScore = Infinity;
    for (const n of state.nodes.values()) {
      if (n.id === cur.id) continue;
      if (!isVisible(n)) continue;
      const dx = n.x - cur.x;
      const dy = n.y - cur.y;
      let valid = false, primary = 0, perpend = 0;
      const aDx = Math.abs(dx), aDy = Math.abs(dy);
      if (direction === 'right') { valid = dx > 0; primary = aDx; perpend = aDy; }
      else if (direction === 'left') { valid = dx < 0; primary = aDx; perpend = aDy; }
      else if (direction === 'up')   { valid = dy < 0; primary = aDy; perpend = aDx; }
      else if (direction === 'down') { valid = dy > 0; primary = aDy; perpend = aDx; }
      if (!valid) continue;
      const score = primary + perpend * 2;
      if (score < bestScore) { bestScore = score; best = n; }
    }
    if (best) {
      state.selectedId = best.id;
      render();
    }
  }

  // ============================================================
  //  Tidy / auto-layout
  // ============================================================
  function tidyLayoutFromRoots(rootIds) {
    const HSPACE = 240, VGAP = 70, ROOT_GAP = 50;
    const heights = new Map();
    const seen = new Set();

    function subtreeHeight(id) {
      if (heights.has(id)) return heights.get(id);
      if (seen.has(id)) return VGAP;
      seen.add(id);
      const node = state.nodes.get(id);
      const children = (node && node.collapsed) ? [] : getChildren(id);
      const h = children.length === 0
        ? VGAP
        : children.reduce((s, c) => s + subtreeHeight(c.id), 0);
      heights.set(id, h);
      seen.delete(id);
      return h;
    }
    function place(node, x, centerY) {
      node.x = x;
      node.y = centerY;
      const children = node.collapsed ? [] : getChildren(node.id);
      if (children.length === 0) return;
      const totalH = children.reduce((s, c) => s + subtreeHeight(c.id), 0);
      let cursor = centerY - totalH / 2;
      for (const child of children) {
        const ch = subtreeHeight(child.id);
        place(child, x + HSPACE, cursor + ch / 2);
        cursor += ch;
      }
    }

    let rootCursor = 0;
    for (const rid of rootIds) {
      const r = state.nodes.get(rid);
      if (!r) continue;
      const h = subtreeHeight(rid);
      place(r, r.x, rootCursor + h / 2);   // keep each root's original X
      rootCursor += h + ROOT_GAP;
    }
  }

  function tidy() {
    if (state.nodes.size === 0) return;
    pushHistory();
    const roots = [...state.nodes.values()]
      .filter(n => n.parentId == null)
      .map(n => n.id);
    // Re-layout from origin instead of preserving X (for the global tidy)
    const HSPACE = 240, VGAP = 70, ROOT_GAP = 50;
    const heights = new Map();
    function H(id) {
      if (heights.has(id)) return heights.get(id);
      const node = state.nodes.get(id);
      const ch = (node && node.collapsed) ? [] : getChildren(id);
      const h = ch.length === 0 ? VGAP : ch.reduce((s, c) => s + H(c.id), 0);
      heights.set(id, h);
      return h;
    }
    function place(node, x, centerY) {
      node.x = x; node.y = centerY;
      const ch = node.collapsed ? [] : getChildren(node.id);
      if (ch.length === 0) return;
      const total = ch.reduce((s, c) => s + H(c.id), 0);
      let cur = centerY - total / 2;
      for (const c of ch) {
        const cH = H(c.id);
        place(c, x + HSPACE, cur + cH / 2);
        cur += cH;
      }
    }
    let cursorY = 0;
    for (const rid of roots) {
      const h = H(rid);
      place(state.nodes.get(rid), 0, cursorY + h / 2);
      cursorY += h + ROOT_GAP;
    }
    render();
    fitToView();
    setStatus('Tidied');
  }

  function tidyFrom(rootId) {
    // Reposition a single subtree, preserving its current root position.
    tidyLayoutFromRoots([rootId]);
  }

  // ============================================================
  //  Fit-to-view
  // ============================================================
  function fitToView() {
    const visible = [...state.nodes.values()].filter(isVisible);
    if (visible.length === 0) {
      state.view = { x: 0, y: 0, scale: 1 };
      applyView();
      save();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of visible) {
      minX = Math.min(minX, n.x - 140);
      minY = Math.min(minY, n.y - 40);
      maxX = Math.max(maxX, n.x + 140);
      maxY = Math.max(maxY, n.y + 40);
    }
    const w = maxX - minX;
    const h = maxY - minY;
    const cw = canvas.clientWidth - 80;
    const ch = canvas.clientHeight - 80;
    const scale = Math.min(cw / w, ch / h, 1.5);
    state.view.scale = Math.max(ZOOM_MIN, scale);
    state.view.x = -minX * state.view.scale + (canvas.clientWidth - w * state.view.scale) / 2;
    state.view.y = -minY * state.view.scale + (canvas.clientHeight - h * state.view.scale) / 2;
    applyView();
    save();
  }

  // ============================================================
  //  Notes panel
  // ============================================================
  function notesOpen() { return notesPanel.classList.contains('open'); }

  function setNotesOpen(open) {
    notesPanel.classList.toggle('open', open);
    body.classList.toggle('notes-open', open);
    notesPanel.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (open) syncNotesPanel();
    // After the panel slides, re-apply the view (canvas dims changed)
    setTimeout(applyView, 200);
  }

  function toggleNotes() { setNotesOpen(!notesOpen()); }

  function syncNotesPanel() {
    if (!notesOpen()) return;
    const sel = state.selectedId ? state.nodes.get(state.selectedId) : null;
    const enabled = !!sel;
    [notesIcon, notesUrl, notesSize, notesText].forEach(el => el.disabled = !enabled);
    if (sel) {
      notesTitle.textContent = (sel.icon ? sel.icon + ' ' : '') + sel.text;
      notesIcon.value = sel.icon || '';
      notesUrl.value  = sel.url  || '';
      notesSize.value = sel.size || 'md';
      notesText.value = sel.notes || '';
      if (sel.url) {
        notesLink.href = sel.url;
        notesLink.hidden = false;
      } else {
        notesLink.hidden = true;
      }
    } else {
      notesTitle.textContent = 'Select a node';
      notesIcon.value = notesUrl.value = notesText.value = '';
      notesSize.value = 'md';
      notesLink.hidden = true;
    }
  }

  function makeFieldHistory(input, onCommit) {
    let openSnap = null;
    input.addEventListener('focus', () => { openSnap = snapshot(); });
    input.addEventListener('blur', () => {
      if (openSnap && openSnap !== snapshot()) {
        history.past.push(openSnap);
        if (history.past.length > HISTORY_MAX) history.past.shift();
        history.future.length = 0;
      }
      openSnap = null;
      if (onCommit) onCommit();
    });
  }

  notesIcon.addEventListener('input', () => {
    const sel = state.nodes.get(state.selectedId);
    if (!sel) return;
    sel.icon = notesIcon.value.trim();
    render();
  });
  notesUrl.addEventListener('input', () => {
    const sel = state.nodes.get(state.selectedId);
    if (!sel) return;
    sel.url = notesUrl.value.trim();
    if (sel.url) { notesLink.href = sel.url; notesLink.hidden = false; }
    else notesLink.hidden = true;
    render();
  });
  notesSize.addEventListener('change', () => {
    const sel = state.nodes.get(state.selectedId);
    if (!sel) return;
    pushHistory();
    sel.size = notesSize.value;
    render();
  });
  notesText.addEventListener('input', () => {
    const sel = state.nodes.get(state.selectedId);
    if (!sel) return;
    sel.notes = notesText.value;
    save();
  });
  makeFieldHistory(notesIcon);
  makeFieldHistory(notesUrl);
  makeFieldHistory(notesText);

  $('btn-notes').addEventListener('click', toggleNotes);
  $('btn-notes-close').addEventListener('click', () => setNotesOpen(false));

  // ============================================================
  //  Help modal
  // ============================================================
  function showHelp() { helpModal.classList.add('show'); helpModal.setAttribute('aria-hidden', 'false'); }
  function hideHelp() { helpModal.classList.remove('show'); helpModal.setAttribute('aria-hidden', 'true'); }
  function toggleHelp() { modalOpen() ? hideHelp() : showHelp(); }

  helpModal.addEventListener('click', (e) => {
    if (e.target === helpModal) hideHelp();
  });
  $('btn-help-close').addEventListener('click', hideHelp);

  // ============================================================
  //  Toolbar wiring
  // ============================================================
  $('btn-new').addEventListener('click', () => {
    if (state.nodes.size > 0 && !confirm('Clear the current mind map?')) return;
    pushHistory();
    state.nodes.clear();
    state.selectedId = null;
    state.nextId = 1;
    state.view = { x: 0, y: 0, scale: 1 };
    state.search = { query: '', matches: [], index: 0 };
    searchInput.value = '';
    updateSearchCount();
    applyView();
    render();
    setStatus('New map');
  });

  $('btn-add').addEventListener('click', () => {
    const rect = canvas.getBoundingClientRect();
    const { x, y } = screenToWorld(
      rect.left + canvas.clientWidth / 2,
      rect.top + canvas.clientHeight / 2,
    );
    pushHistory();
    const node = createNode(x, y, 'New idea', null);
    state.selectedId = node.id;
    render();
    startEditing(node);
  });

  $('btn-fit').addEventListener('click', fitToView);
  $('btn-tidy').addEventListener('click', tidy);
  $('btn-zoom-in').addEventListener('click', () => zoomCenter(1.2));
  $('btn-zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
  $('btn-zoom-reset').addEventListener('click', resetZoom);
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('btn-help').addEventListener('click', toggleHelp);
  $('btn-theme').addEventListener('click', () => {
    const next = body.classList.contains('theme-dark') ? 'light' : 'dark';
    setTheme(next);
  });

  // ============================================================
  //  Export / import helpers
  // ============================================================
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function escapeXml(s) {
    return String(s).replace(/[<>&"']/g, c => ({
      '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
    })[c]);
  }

  function exportJSON() {
    const payload = { version: 3, nextId: state.nextId, nodes: [...state.nodes.values()] };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), 'mindly-map.json');
    setStatus('Exported JSON');
  }

  function exportMarkdown() {
    const roots = [...state.nodes.values()].filter(n => n.parentId == null);
    let out = '';
    function walk(node, depth) {
      const ind = '  '.repeat(depth);
      const icon = node.icon ? node.icon + ' ' : '';
      const label = node.url ? `[${node.text}](${node.url})` : node.text;
      out += `${ind}- ${icon}${label}\n`;
      if (node.notes && node.notes.trim()) {
        const noteInd = ind + '  ';
        out += noteInd + node.notes.trim().split(/\n/).join('\n' + noteInd) + '\n';
      }
      const children = getChildren(node.id);
      for (const c of children) walk(c, depth + 1);
    }
    for (const r of roots) walk(r, 0);
    downloadBlob(new Blob([out], { type: 'text/markdown' }), 'mindly-map.md');
    setStatus('Exported Markdown');
  }

  function exportOPML() {
    let out = '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n';
    out += '  <head><title>Mindly Map</title></head>\n  <body>\n';
    function walk(node, indent) {
      const ind = '    '.repeat(indent);
      const text = (node.icon ? node.icon + ' ' : '') + node.text;
      let attrs = `text="${escapeXml(text)}"`;
      if (node.url)   attrs += ` _link="${escapeXml(node.url)}"`;
      if (node.notes) attrs += ` _note="${escapeXml(node.notes)}"`;
      const children = getChildren(node.id);
      if (children.length === 0) {
        out += `${ind}<outline ${attrs}/>\n`;
      } else {
        out += `${ind}<outline ${attrs}>\n`;
        for (const c of children) walk(c, indent + 1);
        out += `${ind}</outline>\n`;
      }
    }
    for (const r of state.nodes.values()) if (r.parentId == null) walk(r, 2);
    out += '  </body>\n</opml>\n';
    downloadBlob(new Blob([out], { type: 'text/xml' }), 'mindly-map.opml');
    setStatus('Exported OPML');
  }

  // ---------- Image export (SVG / PNG) ----------
  // Estimate node size from text content so SVG export can lay things out.
  function estimateNodeSize(node) {
    const sizeFont = { sm: 12, md: 14, lg: 17, xl: 22 }[node.size || 'md'];
    const prefix = node.icon ? node.icon + ' ' : '';
    const lines = (prefix + node.text).split('\n');
    const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
    const w = Math.max(90, longest * (sizeFont * 0.62) + 28);
    const h = lines.length * sizeFont * 1.4 + 18;
    return { w, h, fontSize: sizeFont };
  }

  function buildSVGExport() {
    const visible = [...state.nodes.values()].filter(isVisible);
    if (visible.length === 0) return null;

    const PAD = 50;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const sizes = new Map();
    for (const n of visible) {
      const s = estimateNodeSize(n);
      sizes.set(n.id, s);
      minX = Math.min(minX, n.x - s.w / 2);
      minY = Math.min(minY, n.y - s.h / 2);
      maxX = Math.max(maxX, n.x + s.w / 2);
      maxY = Math.max(maxY, n.y + s.h / 2);
    }
    minX -= PAD; minY -= PAD; maxX += PAD; maxY += PAD;
    const width  = maxX - minX;
    const height = maxY - minY;

    const isDark = body.classList.contains('theme-dark');
    const bg = isDark ? '#0f1115' : '#f5f6f9';
    const linkStroke = isDark ? '#4a5468' : '#99a4b7';
    const text = isDark ? '#e7ecf3' : '#1a1f2a';

    // Color palette mirrors the CSS
    const palette = {
      '':       isDark ? { bg: '#1f2632', border: '#3a4254', text } : { bg: '#ffffff', border: '#c9d0dc', text },
      blue:     isDark ? { bg: '#2a3a5e', border: '#6aa6ff', text } : { bg: '#e2efff', border: '#2978ff', text },
      green:    isDark ? { bg: '#2a4a3a', border: '#6acf9e', text } : { bg: '#dff4e8', border: '#2a9b6a', text },
      amber:    isDark ? { bg: '#4a3d22', border: '#e3b760', text } : { bg: '#fdf2d1', border: '#b9892e', text },
      pink:     isDark ? { bg: '#4a2a3e', border: '#e36aa8', text } : { bg: '#fbe1ee', border: '#c84d8f', text },
      purple:   isDark ? { bg: '#3a2a5e', border: '#a48eff', text } : { bg: '#ece4ff', border: '#6c4cff', text },
    };
    const rootStyle = isDark
      ? { bg: '#2a3550', border: '#6aa6ff', text: '#e7ecf3' }
      : { bg: '#2978ff', border: '#2978ff', text: '#ffffff' };

    const visibleIds = new Set(visible.map(n => n.id));

    let svg = '';
    svg += `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(0)}" height="${height.toFixed(0)}" viewBox="${minX} ${minY} ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif">`;
    svg += `<rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="${bg}"/>`;

    // Links
    for (const n of visible) {
      if (n.parentId == null) continue;
      if (!visibleIds.has(n.parentId)) continue;
      const p = state.nodes.get(n.parentId);
      const dx = (n.x - p.x) * 0.5;
      svg += `<path d="M ${p.x} ${p.y} C ${p.x + dx} ${p.y}, ${n.x - dx} ${n.y}, ${n.x} ${n.y}" stroke="${linkStroke}" stroke-width="2" fill="none" stroke-linecap="round" opacity="0.9"/>`;
    }

    // Nodes
    for (const n of visible) {
      const s = sizes.get(n.id);
      const x = n.x - s.w / 2;
      const y = n.y - s.h / 2;
      const style = n.parentId == null ? rootStyle : (palette[n.color || ''] || palette['']);
      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${s.w.toFixed(1)}" height="${s.h.toFixed(1)}" rx="10" fill="${style.bg}" stroke="${style.border}" stroke-width="1.5"/>`;
      const display = (n.icon ? n.icon + ' ' : '') + n.text;
      const lines = display.split('\n');
      const lh = s.fontSize * 1.4;
      const blockY = n.y - ((lines.length - 1) / 2) * lh + s.fontSize * 0.36;
      const weight = (n.parentId == null || n.size === 'xl') ? '700' : '400';
      lines.forEach((line, i) => {
        svg += `<text x="${n.x}" y="${(blockY + i * lh).toFixed(1)}" text-anchor="middle" fill="${style.text}" font-size="${s.fontSize}" font-weight="${weight}">${escapeXml(line)}</text>`;
      });
    }

    svg += '</svg>';
    return svg;
  }

  function exportSVG() {
    const svg = buildSVGExport();
    if (!svg) return setStatus('Nothing to export');
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'mindly-map.svg');
    setStatus('Exported SVG');
  }

  function exportPNG(scale = 2) {
    const svg = buildSVGExport();
    if (!svg) return setStatus('Nothing to export');
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width  = Math.max(1, Math.floor(img.naturalWidth  * scale));
      c.height = Math.max(1, Math.floor(img.naturalHeight * scale));
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      c.toBlob(b => {
        if (!b) return setStatus('PNG export failed');
        downloadBlob(b, 'mindly-map.png');
        setStatus('Exported PNG');
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus('PNG export failed (image load error)');
    };
    img.src = url;
  }

  // ---------- Import ----------
  function importJSON(data) {
    if (!Array.isArray(data.nodes)) throw new Error('Missing nodes array');
    state.nodes.clear();
    state.selectedId = null;
    data.nodes.forEach(n => state.nodes.set(n.id, {
      collapsed: false, icon: '', url: '', notes: '', size: 'md', color: null,
      ...n,
    }));
    const maxId = state.nodes.size ? Math.max(...state.nodes.keys()) : 0;
    state.nextId = data.nextId || (maxId + 1);
  }

  function importOPML(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const err = doc.querySelector('parsererror');
    if (err) throw new Error('Invalid OPML');
    state.nodes.clear();
    state.selectedId = null;
    state.nextId = 1;
    const rootOutlines = doc.querySelectorAll('body > outline');
    let rootY = 0;
    function walk(el, parentId, x, y) {
      const text = el.getAttribute('text') || el.getAttribute('title') || 'Untitled';
      const url  = el.getAttribute('_link') || el.getAttribute('url') || '';
      const note = el.getAttribute('_note') || '';
      const node = createNode(x, y, text, parentId);
      node.url = url;
      node.notes = note;
      const childEls = [...el.children].filter(c => c.tagName.toLowerCase() === 'outline');
      let cy = y - (childEls.length - 1) * 40;
      for (const c of childEls) {
        walk(c, node.id, x + 240, cy);
        cy += 80;
      }
      return node;
    }
    for (const ol of rootOutlines) {
      walk(ol, null, 0, rootY);
      rootY += 160;
    }
  }

  function importMarkdown(text) {
    // Very forgiving: any line starting with whitespace + (- | * | +) is a node;
    // indentation depth (2-space) determines nesting.
    state.nodes.clear();
    state.selectedId = null;
    state.nextId = 1;

    const lines = text.split(/\r?\n/);
    const stack = [];  // { node, indent }
    let rootX = 0, rootY = 0;

    const linkRe = /\[([^\]]+)\]\(([^)]+)\)/;

    for (const raw of lines) {
      const m = raw.match(/^(\s*)[-*+]\s+(.*)$/);
      if (!m) continue;
      const indent = Math.floor(m[1].replace(/\t/g, '  ').length / 2);
      let label = m[2].trim();
      let url = '';
      const lm = label.match(linkRe);
      if (lm) { label = lm[1]; url = lm[2]; }

      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      const parent = stack.length ? stack[stack.length - 1].node : null;
      const x = parent ? parent.x + 240 : rootX;
      const y = parent ? parent.y + getChildren(parent.id).length * 80 : rootY;
      const node = createNode(x, y, label, parent ? parent.id : null);
      node.url = url;
      stack.push({ node, indent });
      if (!parent) rootY += 200;
    }
  }

  async function handleImportFile(file) {
    try {
      const text = await file.text();
      pushHistory();
      const name = file.name.toLowerCase();
      if (name.endsWith('.opml') || name.endsWith('.xml')) {
        importOPML(text);
        setStatus('Imported OPML (' + state.nodes.size + ' nodes)');
      } else if (name.endsWith('.md') || name.endsWith('.markdown') || name.endsWith('.txt')) {
        importMarkdown(text);
        setStatus('Imported Markdown (' + state.nodes.size + ' nodes)');
      } else {
        // default: JSON
        importJSON(JSON.parse(text));
        setStatus('Imported JSON (' + state.nodes.size + ' nodes)');
      }
      render();
      fitToView();
    } catch (err) {
      setStatus('Import failed: ' + err.message);
    }
  }

  // ---------- Toolbar wiring ----------
  $('btn-export').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu([
      { label: 'JSON  (.json)',     shortcut: '',     action: exportJSON },
      { label: 'Markdown  (.md)',   shortcut: '',     action: exportMarkdown },
      { label: 'OPML  (.opml)',     shortcut: '',     action: exportOPML },
      { separator: true },
      { label: 'SVG image  (.svg)', shortcut: '',     action: exportSVG },
      { label: 'PNG image  (.png)', shortcut: '',     action: () => exportPNG(2) },
      { label: 'PNG @ 1×',          shortcut: '',     action: () => exportPNG(1) },
      { label: 'PNG @ 4×',          shortcut: '',     action: () => exportPNG(4) },
    ], r.left, r.bottom + 4);
  });

  $('btn-import').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    showContextMenu([
      { label: 'Pick file…  (JSON / OPML / Markdown)', action: () => {
        fileInput.accept = '.json,.opml,.xml,.md,.markdown,.txt,application/json,text/xml,application/xml,text/markdown,text/plain';
        fileInput.click();
      }},
    ], r.left, r.bottom + 4);
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    await handleImportFile(file);
  });

  // ============================================================
  //  Init
  // ============================================================
  function seedDemo() {
    const cx = canvas.clientWidth / 2;
    const cy = canvas.clientHeight / 2;
    const root = createNode(cx, cy, 'Mindly', null, 'blue');
    const a = createNode(cx + 240, cy - 110, 'Ideas', root.id, 'green');
    const b = createNode(cx + 240, cy + 10,  'Plans', root.id, 'amber');
    const c = createNode(cx + 240, cy + 130, 'Notes', root.id, 'pink');
    createNode(cx + 480, cy - 150, 'Spark', a.id);
    createNode(cx + 480, cy - 80,  'Theme', a.id);
    createNode(cx + 480, cy + 20,  'Next step', b.id);
    createNode(cx + 480, cy + 140, 'Reference', c.id);
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(applyView, 80);
  });

  loadTheme();
  if (!load()) {
    state.view = { x: 0, y: 0, scale: 1 };
    seedDemo();
  }
  applyView();
  render();
  updateSearchCount();
  setStatus('Ready  ·  double-click empty space to add a node  ·  press ? for help');
})();
