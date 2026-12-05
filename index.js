/**
 * Extension & Regex Arranger
 * - Extensions 패널의 확장 칸을 드래그해 왼쪽/오른쪽 컬럼 어디로든 배치
 * - 확장들을 접을 수 있는 그룹(최대 2단계)으로 묶기
 * - 자주 쓰는 확장 이름 왼쪽에 Font Awesome 즐겨찾기 아이콘 / 별칭 표시
 * - Regex 확장의 스크립트(Global / Preset / Scoped)도 그룹으로 묶고 일괄 켜기/끄기
 */
import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const MODULE = 'ext_favorites_sorter'; // 기존 저장 데이터 호환을 위해 키 유지
const COL_IDS = ['extensions_settings', 'extensions_settings2'];
const COL_SEL = COL_IDS.map(id => `#${id}`).join(', ');
const R_TYPES = [
    ['global', '#saved_regex_scripts'],
    ['preset', '#saved_preset_scripts'],
    ['scoped', '#saved_scoped_scripts'],
];
const R_SEL = R_TYPES.map(t => t[1]).join(', ');

const DEFAULTS = {
    layout: { left: [], right: [] },              // 컬럼별 배치 (확장 key 또는 "g:<id>")
    groups: {},                                    // { id: { name, items: [...] } }
    items: {},                                     // { key: { fav, icon, color, alias } }
    rgroups: {},                                   // { id: { name, type, items: [...], off, saved } }
    rlayout: { global: [], preset: [], scoped: [] },
    defaultIcon: 'fa-solid fa-star',
    defaultColor: '#ffc107',
    iconSize: 0.95,
    newPlacement: 'keep',                          // keep | left | right | balance
};

const PRESET_ICONS = [
    'fa-solid fa-star', 'fa-solid fa-heart', 'fa-solid fa-bolt', 'fa-solid fa-fire',
    'fa-solid fa-bookmark', 'fa-solid fa-crown', 'fa-solid fa-gem', 'fa-solid fa-thumbtack',
    'fa-solid fa-flag', 'fa-solid fa-circle-check', 'fa-solid fa-wand-magic-sparkles', 'fa-solid fa-diamond',
];

const TOUCH_HOLD_MS = 250;
const MOUSE_THRESHOLD = 4;
const TOUCH_CANCEL_DIST = 8;
const CLICK_GUARD_MS = 300;
const DROP_BEFORE_RATIO = 0.22;
const DROP_AFTER_RATIO = 0.78;
const EDGE_SCROLL_ZONE = 40;
const EDGE_SCROLL_STEP = 12;
const REFRESH_DELAY_MS = 120;
const POLL_MS = 500;
const POLL_MAX_TRIES = 30;

let editMode = false;
let rEdit = false;
let observer = null;
let rObserver = null;
let refreshTimer = null;
const openGroups = new Set(); // 세션 한정 펼침 상태 (새로고침 시 전부 닫힘)

/* ------------------------------------------------------------------ */
/* 설정                                                                */
/* ------------------------------------------------------------------ */
function getSettings() {
    if (!extension_settings[MODULE]) {
        extension_settings[MODULE] = structuredClone(DEFAULTS);
    }
    const s = extension_settings[MODULE];
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (!(k in s)) s[k] = structuredClone(v);
    }
    return s;
}

const getItemData = key => getSettings().items[key] || {};

function setItemData(key, patch) {
    const s = getSettings();
    s.items[key] = { ...(s.items[key] || {}), ...patch };
    saveSettingsDebounced();
}

/** "fa-heart", "heart", '<i class="fa-solid fa-heart"></i>' 등을 클래스 문자열로 정리 */
function parseIcon(raw) {
    if (!raw) return '';
    let s = String(raw).trim();
    const m = s.match(/class\s*=\s*["']([^"']+)["']/i);
    if (m) s = m[1];
    s = s.replace(/[^\w\s-]/g, '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const parts = s.split(' ');
    const hasStyle = parts.some(p => /^(fa|fas|far|fab|fa-solid|fa-regular|fa-brands)$/.test(p));
    if (!hasStyle) {
        return parts.length === 1 && !parts[0].startsWith('fa-') ? `fa-solid fa-${parts[0]}` : `fa-solid ${s}`;
    }
    return s;
}

function applyCssVars() {
    const s = getSettings();
    const size = Math.min(2, Math.max(0.3, Number(s.iconSize) || DEFAULTS.iconSize));
    const root = document.documentElement.style;
    root.setProperty('--stfav-size', `${size}em`);
    root.setProperty('--stfav-color', s.defaultColor);
}

/* ------------------------------------------------------------------ */
/* 공용 헬퍼                                                           */
/* ------------------------------------------------------------------ */
const makeId = prefix => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const toggleOpen = id => { if (!openGroups.delete(id)) openGroups.add(id); };
const groupBody = gel => gel.querySelector(':scope > .stfav-group-body');

function pollUntil(check, intervalMs, maxTries, onEnd) {
    if (check()) { onEnd?.(true); return; }
    let tries = 0;
    const timer = setInterval(() => {
        const ok = check();
        if (ok || ++tries >= maxTries) {
            clearInterval(timer);
            onEnd?.(ok);
        }
    }, intervalMs);
}

function autoScrollPanel(y) {
    const panel = document.getElementById('rm_extensions_block');
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    if (y < rect.top + EDGE_SCROLL_ZONE) panel.scrollTop -= EDGE_SCROLL_STEP;
    else if (y > rect.bottom - EDGE_SCROLL_ZONE) panel.scrollTop += EDGE_SCROLL_STEP;
}

function placeAt(drag, target, before) {
    if (before ? target.previousElementSibling === drag : target.nextElementSibling === drag) return;
    target.parentNode.insertBefore(drag, before ? target : target.nextSibling);
}

function placeByMid(drag, target, y) {
    const r = target.getBoundingClientRect();
    placeAt(drag, target, y < r.top + r.height / 2);
}

function placeAtEnds(container, slots, drag, y) {
    const first = slots[0];
    const last = slots[slots.length - 1];
    if (!last) container.appendChild(drag);
    else if (first !== drag && y < first.getBoundingClientRect().top) container.insertBefore(drag, first);
    else if (last !== drag && y > last.getBoundingClientRect().bottom) container.appendChild(drag);
}

/** 이미 제자리인 요소는 건드리지 않고 어긋난 요소만 이동 */
function reorder(container, arr) {
    let ref = null;
    for (let i = arr.length - 1; i >= 0; i--) {
        const el = arr[i];
        if (el.parentNode !== container || el.nextElementSibling !== ref) container.insertBefore(el, ref);
        ref = el;
    }
}

function childOf(container, el) {
    let n = el;
    while (n && n.parentElement !== container) n = n.parentElement;
    return n || null;
}

function makeMenuButton({ id, icon, label, title, labelTag = 'span' }) {
    const btn = document.createElement('div');
    if (id) btn.id = id;
    btn.className = 'menu_button menu_button_icon interactable';
    btn.tabIndex = 0;
    btn.title = title;
    btn.innerHTML = `<i class="${icon}"></i><${labelTag}>${label}</${labelTag}>`;
    return btn;
}

/* ------------------------------------------------------------------ */
/* 팝업 (오버레이 / 다이얼로그)                                         */
/* ------------------------------------------------------------------ */
const canAutoFocus = () => !window.matchMedia?.('(pointer: coarse)').matches;

function openOverlay(html, { className = '', onKey } = {}) {
    const overlay = document.createElement('div');
    overlay.className = `stfav-overlay ${className}`.trim();
    overlay.innerHTML = html;
    document.body.append(overlay);

    // 팝업 클릭이 SillyTavern의 '패널 바깥 클릭 시 닫기'로 전파되지 않게 차단
    for (const evName of ['mousedown', 'pointerdown', 'click']) {
        overlay.addEventListener(evName, ev => ev.stopPropagation());
    }

    const handleKey = ev => {
        if (ev.key === 'Escape') close();
        else onKey?.(ev);
    };
    const close = () => {
        document.removeEventListener('keydown', handleKey);
        overlay.remove();
    };
    document.addEventListener('keydown', handleKey);
    overlay.addEventListener('mousedown', ev => { if (ev.target === overlay) close(); });
    return { overlay, close };
}

function openDialog({ title, message, value, placeholder, okLabel = 'OK', onOk }) {
    const hasInput = value !== undefined;
    const { overlay, close } = openOverlay(`
        <div class="stfav-modal">
            <h3></h3>
            <div class="stfav-hint stfav-dlg-msg"></div>
            ${hasInput ? '<input type="text" class="text_pole stfav-dlg-input">' : ''}
            <div class="stfav-actions">
                <div class="menu_button stfav-cancel">Cancel</div>
                <div class="menu_button stfav-save"></div>
            </div>
        </div>`, {
        onKey: ev => { if (ev.key === 'Enter' && hasInput && !ev.isComposing) ok(); },
    });

    overlay.querySelector('h3').textContent = title;
    overlay.querySelector('.stfav-dlg-msg').textContent = message || '';
    overlay.querySelector('.stfav-save').textContent = okLabel;
    const input = overlay.querySelector('.stfav-dlg-input');
    if (input) {
        input.value = value;
        input.placeholder = placeholder || '';
        setTimeout(() => input.focus(), 0);
    }

    const ok = () => { close(); onOk?.(input ? input.value : undefined); };
    overlay.querySelector('.stfav-cancel').addEventListener('click', close);
    overlay.querySelector('.stfav-save').addEventListener('click', ok);
}

/* ------------------------------------------------------------------ */
/* 공용 드래그 엔진 (확장 / 정규식 공유)                                */
/* ------------------------------------------------------------------ */
let dragState = null;   // { ctrl, item, ctx }
let pendingDrag = null; // { ctrl, item, x, y, touch, timer }
let dropTarget = null;
let lastDragEnd = 0;
let moveRaf = 0;
let lastMoveEv = null;
const dragControllers = [];

const blockTouch = e => { if (dragState && e.cancelable) e.preventDefault(); };
function setTouchGuard(on) {
    document[on ? 'addEventListener' : 'removeEventListener']('touchmove', blockTouch, { passive: false });
}

function setDropTarget(gel) {
    if (dropTarget === gel) return;
    dropTarget?.classList.remove('stfav-drop-target');
    dropTarget = gel;
    gel?.classList.add('stfav-drop-target');
}

function removePointerListeners() {
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerEnd, true);
    window.removeEventListener('pointercancel', onPointerEnd, true);
}

function cancelPending() {
    if (pendingDrag) clearTimeout(pendingDrag.timer);
    pendingDrag = null;
    removePointerListeners();
}

function beginDrag() {
    if (!pendingDrag) return;
    clearTimeout(pendingDrag.timer);
    const { ctrl, item } = pendingDrag;
    pendingDrag = null;
    const ctx = ctrl.onStart(item) || {};
    dragState = { ctrl, item, ctx };
    item.classList.add('stfav-dragging');
    document.body.classList.add('stfav-noselect');
    navigator.vibrate?.(15);
}

function runDragMove(e) {
    if (!dragState) return;
    autoScrollPanel(e.clientY);
    const candidate = dragState.ctrl.onMove(dragState.item, e, dragState.ctx) || null;
    setDropTarget(candidate);
}

function onPointerMove(e) {
    if ((pendingDrag || dragState) && e.pointerType === 'mouse' && e.buttons === 0) {
        onPointerEnd();
        return;
    }
    if (pendingDrag && !dragState) {
        const dist = Math.hypot(e.clientX - pendingDrag.x, e.clientY - pendingDrag.y);
        if (pendingDrag.touch) {
            if (dist > TOUCH_CANCEL_DIST) cancelPending();
            return;
        }
        if (dist > MOUSE_THRESHOLD) beginDrag();
        else return;
    }
    if (dragState) {
        lastMoveEv = e;
        if (!moveRaf) {
            moveRaf = requestAnimationFrame(() => {
                moveRaf = 0;
                if (dragState && lastMoveEv) runDragMove(lastMoveEv);
            });
        }
    }
}

function onPointerEnd() {
    if (pendingDrag && !dragState) { cancelPending(); return; }
    if (!dragState) return;

    if (moveRaf) {
        cancelAnimationFrame(moveRaf);
        moveRaf = 0;
        if (lastMoveEv) runDragMove(lastMoveEv);
    }
    removePointerListeners();
    lastDragEnd = Date.now();

    const { ctrl, item, ctx } = dragState;
    const into = dropTarget;
    setDropTarget(null);
    if (into && into !== item && !item.contains(into)) {
        const body = groupBody(into);
        if (into.classList.contains('stfav-collapsed')) body.appendChild(item);
        else body.insertBefore(item, body.firstChild);
    }
    item.classList.remove('stfav-dragging');
    document.body.classList.remove('stfav-noselect');
    dragState = null;

    ctrl.onEnd(item, ctx);
}

function initDragEvents() {
    document.addEventListener('pointerdown', e => {
        if (pendingDrag || dragState) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        for (const ctrl of dragControllers) {
            if (!ctrl.isEnabled()) continue;
            const item = ctrl.pickTarget(e);
            if (!item) continue;
            // 정규식 손잡이는 터치에서도 길게 누를 필요 없이 바로 끌기
            const touch = e.pointerType !== 'mouse' && !e.target.closest('.stfav-rlocked .drag-handle');
            pendingDrag = { ctrl, item, x: e.clientX, y: e.clientY, touch, timer: null };
            if (touch) pendingDrag.timer = setTimeout(beginDrag, TOUCH_HOLD_MS);
            window.addEventListener('pointermove', onPointerMove, true);
            window.addEventListener('pointerup', onPointerEnd, true);
            window.addEventListener('pointercancel', onPointerEnd, true);
            return;
        }
    });

    // 그룹이 있는 정규식 목록에서는 SillyTavern 기본 정렬이 같이 시작되지 않게 차단
    for (const evName of ['mousedown', 'touchstart']) {
        window.addEventListener(evName, e => {
            if (e.target.closest?.('.stfav-rlocked .regex-script-label .drag-handle')) e.stopPropagation();
        }, { capture: true, passive: true });
    }

    document.addEventListener('contextmenu', e => {
        if (pendingDrag || dragState) e.preventDefault();
    });
}

/* ================================================================== */
/* 1. 확장 배치 · 그룹 · 즐겨찾기                                       */
/* ================================================================== */
const getColumns = () => COL_IDS.map(id => document.getElementById(id)).filter(Boolean);
const isGroupEl = el => !!el?.classList?.contains('stfav-group') && !el.classList.contains('stfav-rgroup');
const isItem = el => el?.nodeType === 1 && !isGroupEl(el) && !!el.querySelector?.('.inline-drawer-toggle');
const slotsOf = col => [...col.children].filter(c => isItem(c) || isGroupEl(c));
const groupSlots = gel => [...groupBody(gel).children].filter(c => isItem(c) || isGroupEl(c));
const collectItems = container => [...container.children].flatMap(ch =>
    isGroupEl(ch) ? collectItems(groupBody(ch)) : isItem(ch) ? [ch] : []);
const groupItems = gel => collectItems(groupBody(gel));
const isNestedGroup = gel => !!gel.parentElement?.closest('.stfav-group:not(.stfav-rgroup)');
const getItems = () => getColumns().flatMap(collectItems);

function nestedGroupMap(groups) {
    const map = new Map();
    for (const [pid, g] of Object.entries(groups)) {
        for (const t of g.items || []) {
            if (!t.startsWith('g:')) continue;
            const cid = t.slice(2);
            if (groups[cid] && cid !== pid && !map.has(cid)) map.set(cid, pid);
        }
    }
    // 최대 2단계까지만 허용
    for (const [cid, pid] of [...map]) if (map.has(pid)) map.delete(cid);
    return map;
}

function findItem(el) {
    let n = el;
    while (n && n.parentElement) {
        const p = n.parentElement;
        if (COL_IDS.includes(p.id) || p.classList.contains('stfav-group-body')) return n;
        n = p;
    }
    return null;
}

function getKey(item) {
    if (item.id) return `id:${item.id}`;
    const toggle = item.querySelector('.inline-drawer-toggle');
    if (toggle?.dataset.stfavKeyName !== undefined) return `t:${toggle.dataset.stfavKeyName}`;
    const b = toggle?.querySelector('b');
    let name = '';
    if (b) {
        for (const n of b.childNodes) {
            if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) {
                name = n.textContent.trim();
                break;
            }
        }
    }
    if (!name) name = (toggle?.textContent || '').replace(/\s+/g, ' ').trim();
    return `t:${name}`;
}

const getDisplayName = item => getKey(item).replace(/^(id|t):/, '');

function findNameNode(toggle) {
    const root = toggle.querySelector('b') || toggle;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.textContent.trim() && !n.parentElement.closest('.stfav-badge, .stfav-ctrls'))
            ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    return walker.nextNode();
}

function applyAlias(item, toggle, alias) {
    alias = (alias || '').trim();
    const node = findNameNode(toggle);
    if (!node) return;
    if (toggle.dataset.stfavKeyName === undefined) {
        if (!alias) return;
        toggle.dataset.stfavKeyName = getDisplayName(item);
        toggle.dataset.stfavOrigText = node.textContent;
    }
    const next = alias || toggle.dataset.stfavOrigText;
    if (node.textContent !== next) node.textContent = next;
    if (alias) toggle.title = `Original name: ${toggle.dataset.stfavKeyName}`;
    else if (toggle.title.startsWith('Original name: ')) toggle.removeAttribute('title');
}

/* ---------- 확장 그룹 DOM ---------- */
function ensureGroupEl(id) {
    let gel = document.querySelector(`.stfav-group:not(.stfav-rgroup)[data-gid="${id}"]`);
    if (!gel) {
        gel = document.createElement('div');
        gel.className = 'stfav-group';
        gel.dataset.gid = id;
        gel.innerHTML =
            '<div class="stfav-group-header">' +
            '<i class="stfav-group-chevron fa-solid fa-chevron-right"></i>' +
            '<b class="stfav-group-name"></b>' +
            '<span class="stfav-group-count"></span>' +
            '<span class="stfav-gctrls">' +
            '<span class="stfav-gbtn fa-solid fa-folder-plus" data-act="addsub" title="Add subgroup"></span>' +
            '<span class="stfav-gbtn fa-solid fa-pen" data-act="rename" title="Rename group"></span>' +
            '<span class="stfav-gbtn fa-solid fa-trash" data-act="delete" title="Delete group (items will be moved out)"></span>' +
            '</span>' +
            '</div>' +
            '<div class="stfav-group-body"></div>';
        renderGroup(gel);
    }
    return gel;
}

function renderGroup(gel) {
    const g = getSettings().groups[gel.dataset.gid];
    if (!g) return;
    gel.querySelector('.stfav-group-name').textContent = g.name;
    gel.querySelector('.stfav-group-count').textContent = `(${groupItems(gel).length})`;
    gel.classList.toggle('stfav-collapsed', !openGroups.has(gel.dataset.gid));
    const sub = gel.querySelector(':scope > .stfav-group-header [data-act="addsub"]');
    if (sub) sub.style.display = isNestedGroup(gel) ? 'none' : '';
}

function renderAllGroups() {
    getColumns().forEach(c => c.querySelectorAll('.stfav-group:not(.stfav-rgroup)').forEach(renderGroup));
}

/* ---------- 확장 배치 적용 / 저장 ---------- */
function applyLayout() {
    const s = getSettings();
    const cols = getColumns();
    if (cols.length < 2) return;
    const groupIds = Object.keys(s.groups);
    if (!s.layout.left.length && !s.layout.right.length && !groupIds.length) return;

    const map = new Map();
    getItems().forEach(el => { const k = getKey(el); if (!map.has(k)) map.set(k, el); });

    const gEls = new Map(groupIds.map(id => [id, ensureGroupEl(id)]));
    const placed = new Set();
    const want = new Map([[cols[0], []], [cols[1], []]]);
    const add = (container, el) => { want.get(container).push(el); placed.add(el); };

    const parentOf = nestedGroupMap(s.groups);
    for (const [id, g] of Object.entries(s.groups)) {
        const body = groupBody(gEls.get(id));
        want.set(body, []);
        for (const k of g.items) {
            if (k.startsWith('g:')) {
                const cid = k.slice(2);
                const cel = gEls.get(cid);
                if (cel && parentOf.get(cid) === id && !placed.has(cel)) add(body, cel);
            } else {
                const el = map.get(k);
                if (el && !placed.has(el)) add(body, el);
            }
        }
    }

    [s.layout.left, s.layout.right].forEach((tokens, ci) => {
        for (const t of tokens) {
            const el = t.startsWith('g:') ? gEls.get(t.slice(2)) : map.get(t);
            if (el && !placed.has(el)) add(cols[ci], el);
        }
    });

    for (const gel of gEls.values()) {
        if (placed.has(gel)) continue;
        add(want.get(cols[0]).length <= want.get(cols[1]).length ? cols[0] : cols[1], gel);
    }

    let addedNew = false;
    cols.forEach((col, ci) => {
        [...col.children].filter(isItem).forEach(el => {
            if (placed.has(el)) return;
            let target = ci;
            if (s.newPlacement === 'left') target = 0;
            else if (s.newPlacement === 'right') target = 1;
            else if (s.newPlacement === 'balance') target = want.get(cols[0]).length <= want.get(cols[1]).length ? 0 : 1;
            if (s.newPlacement !== 'keep') addedNew = true;
            add(cols[target], el);
        });
    });

    const differs = [...want].filter(([container, arr]) => {
        const cur = [...container.children].filter(c => isItem(c) || isGroupEl(c));
        return cur.length !== arr.length || arr.some((el, i) => el !== cur[i]);
    });
    if (differs.length) {
        observer?.disconnect();
        for (const [container, arr] of differs) reorder(container, arr);
        startObserver();
    }
    if (addedNew) saveLayout();
}

function saveGroup(gel, present) {
    const g = getSettings().groups[gel.dataset.gid];
    if (!g) return;
    const here = [];
    for (const ch of groupSlots(gel)) {
        if (isGroupEl(ch)) {
            here.push(`g:${ch.dataset.gid}`);
            saveGroup(ch, present);
        } else {
            here.push(getKey(ch));
        }
    }
    const hereSet = new Set(here);
    g.items = [...here, ...g.items.filter(k => !k.startsWith('g:') && !hereSet.has(k) && !present.has(k))];
}

function saveLayout() {
    const s = getSettings();
    const cols = getColumns();
    const present = new Set(getItems().map(getKey));
    const lists = [[], []];

    cols.forEach((col, ci) => {
        for (const ch of col.children) {
            if (isGroupEl(ch)) {
                lists[ci].push(`g:${ch.dataset.gid}`);
                saveGroup(ch, present);
            } else if (isItem(ch)) {
                lists[ci].push(getKey(ch));
            }
        }
    });

    const inLists = new Set(lists.flat());
    const grouped = new Set(Object.values(s.groups).flatMap(g => g.items));
    const remember = side => s.layout[side].filter(
        k => !k.startsWith('g:') && !inLists.has(k) && !present.has(k) && !grouped.has(k));

    s.layout = {
        left: [...lists[0], ...remember('left')],
        right: [...lists[1], ...remember('right')],
    };
    saveSettingsDebounced();
}

/* ---------- 헤더 꾸미기 ---------- */
function decorateItem(item) {
    const toggle = item.querySelector('.inline-drawer-toggle');
    if (!toggle) return;
    const s = getSettings();
    const d = getItemData(getKey(item));

    toggle.classList.add('stfav-toggle');
    applyAlias(item, toggle, d.alias);

    let badge = toggle.querySelector(':scope > .stfav-badge');
    if (!badge) {
        badge = document.createElement('span');
        badge.className = 'stfav-badge';
        toggle.prepend(badge);
    }
    badge.replaceChildren();
    if (d.fav) {
        const i = document.createElement('i');
        i.className = `stfav-star ${d.icon || s.defaultIcon}`;
        i.style.color = d.color || 'var(--stfav-color)';
        i.style.fontSize = 'var(--stfav-size)';
        badge.append(i);
    }
    badge.classList.toggle('stfav-empty', !d.fav);

    toggle.querySelector(':scope > .stfav-ctrls')?.remove();
    if (editMode) {
        const c = document.createElement('span');
        c.className = 'stfav-ctrls';
        c.innerHTML =
            `<span class="stfav-btn fa-${d.fav ? 'solid' : 'regular'} fa-star" data-act="fav" title="Toggle favorite"></span>` +
            `<span class="stfav-btn fa-solid fa-pen" data-act="edit" title="Edit display name / icon / color"></span>`;
        const chevron = toggle.querySelector(':scope > .inline-drawer-icon');
        chevron ? toggle.insertBefore(c, chevron) : toggle.append(c);
    }
}

const decorateItems = () => getItems().forEach(decorateItem);
const decorateAll = () => { decorateItems(); renderAllGroups(); };
const refresh = () => { applyLayout(); decorateAll(); };

function scheduleRefresh() {
    if (dragState || pendingDrag) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, REFRESH_DELAY_MS);
}

function startObserver() {
    if (!observer) observer = new MutationObserver(scheduleRefresh);
    getColumns().forEach(c => observer.observe(c, { childList: true }));
}

/* ---------- 확장 그룹 동작 ---------- */
function addGroup(parentGel = null) {
    openDialog({
        title: parentGel ? 'New Subgroup' : 'New Group',
        message: 'Please drag less-used extensions into this group.',
        value: '',
        placeholder: 'e.g. Rarely used',
        okLabel: 'Create',
        onOk: name => {
            name = (name || '').trim();
            if (!name) return;
            const id = makeId('g');
            getSettings().groups[id] = { name, items: [] };
            openGroups.add(id);
            const gel = ensureGroupEl(id);

            if (parentGel) {
                groupBody(parentGel).prepend(gel);
            } else {
                const cols = getColumns();
                const col = slotsOf(cols[0]).length <= (cols[1] ? slotsOf(cols[1]).length : Infinity) ? cols[0] : cols[1];
                col.prepend(gel);
            }
            saveLayout();
            renderAllGroups();
            gel.scrollIntoView({ block: 'nearest' });
        },
    });
}

function renameGroup(gel) {
    const g = getSettings().groups[gel.dataset.gid];
    if (!g) return;
    openDialog({
        title: 'Rename Group',
        value: g.name,
        okLabel: 'Save',
        onOk: name => {
            name = (name || '').trim();
            if (!name) return;
            g.name = name;
            saveSettingsDebounced();
            renderGroup(gel);
        },
    });
}

function deleteGroup(gel) {
    const s = getSettings();
    const id = gel.dataset.gid;
    const g = s.groups[id];
    if (!g) return;
    openDialog({
        title: 'Delete Group',
        message: `Delete the group "${g.name}"? Its extensions and subgroups will be moved out in place.`,
        okLabel: 'Delete',
        onOk: () => {
            const frag = document.createDocumentFragment();
            groupSlots(gel).forEach(el => frag.append(el));
            gel.before(frag);
            gel.remove();
            delete s.groups[id];
            openGroups.delete(id);
            saveLayout();
            renderAllGroups();
        },
    });
}

/* ---------- 확장 편집 모드 / 버튼 ---------- */
function updateButton() {
    const btn = document.getElementById('stfav_toggle_btn');
    if (btn) {
        btn.classList.toggle('stfav-active', editMode);
        btn.querySelector('span').textContent = editMode ? 'Done Editing' : 'Edit Order & Favorites';
        btn.querySelector('i').className = editMode ? 'fa-solid fa-check' : 'fa-solid fa-sort';
    }
    const gbtn = document.getElementById('stfav_group_btn');
    if (gbtn) gbtn.style.display = editMode ? '' : 'none';
    const sbtn = document.getElementById('stfav_settings_btn');
    if (sbtn) sbtn.style.display = editMode ? '' : 'none';
}

function toggleEdit() {
    editMode = !editMode;
    if (editMode && rEdit) toggleREdit();
    document.body.classList.toggle('stfav-editing', editMode);
    updateButton();
    decorateItems();
    setTouchGuard(editMode || rEdit);
    if (editMode) {
        window.toastr?.info('Drag a row to move it (on touch, press and hold first). Drop it on the middle of a group header to add it to that group.', '', { timeOut: 4000 });
    }
}

function mountButton() {
    if (document.getElementById('stfav_toggle_btn')) return true;
    const anchor = document.getElementById('third_party_extension_button');
    if (!anchor) return false;

    const editBtn = makeMenuButton({
        id: 'stfav_toggle_btn',
        icon: 'fa-solid fa-sort',
        label: 'Edit Order & Favorites',
        title: 'Reorder extensions / manage groups and favorites',
    });
    editBtn.addEventListener('click', toggleEdit);

    const groupBtn = makeMenuButton({
        id: 'stfav_group_btn',
        icon: 'fa-solid fa-folder-plus',
        label: 'Add Group',
        title: 'Create a group for extensions',
    });
    groupBtn.addEventListener('click', () => addGroup());

    const settingsBtn = makeMenuButton({
        id: 'stfav_settings_btn',
        icon: 'fa-solid fa-gear',
        label: 'Settings',
        title: 'Default icon, color, size, new extension placement, and reset',
    });
    settingsBtn.addEventListener('click', openSettings);

    groupBtn.style.display = 'none';
    settingsBtn.style.display = 'none';

    anchor.after(editBtn, groupBtn, settingsBtn);
    updateButton();
    return true;
}

/* ---------- 확장 드래그 컨트롤러 ---------- */
function columnAbove(x, y) {
    let best = null;
    for (const c of getColumns()) {
        const r = c.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y < r.top && (!best || r.top < best.top)) best = { c, top: r.top };
    }
    return best?.c || null;
}

const extDragController = {
    isEnabled: () => editMode,
    pickTarget(e) {
        const gh = e.target.closest?.('.stfav-group:not(.stfav-rgroup) > .stfav-group-header');
        if (gh && gh.closest(COL_SEL)) {
            if (e.target.closest('.stfav-gbtn')) return null;
            return gh.parentElement;
        }
        const toggle = e.target.closest?.('.inline-drawer-toggle.stfav-toggle');
        if (toggle && toggle.closest(COL_SEL)) {
            if (e.target.closest('.stfav-btn, a, button, input, select, textarea, .menu_button')) return null;
            return findItem(toggle);
        }
        return null;
    },
    onStart() {
        observer?.disconnect();
    },
    onMove(drag, e) {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || drag.contains(el)) return null;
        const dragIsGroup = isGroupEl(drag);

        const hdr = el.closest('.stfav-group:not(.stfav-rgroup) > .stfav-group-header');
        if (hdr) {
            const gel = hdr.parentElement;
            const r = hdr.getBoundingClientRect();
            const ratio = (e.clientY - r.top) / Math.max(r.height, 1);
            const collapsed = gel.classList.contains('stfav-collapsed');
            const canInside = !dragIsGroup || (!drag.querySelector('.stfav-group') && !isNestedGroup(gel));
            if (canInside) {
                if (ratio < DROP_BEFORE_RATIO) placeAt(drag, gel, true);
                else if (collapsed && ratio > DROP_AFTER_RATIO) placeAt(drag, gel, false);
                else return gel;
            } else {
                placeAt(drag, gel, !(collapsed && ratio >= 0.5));
            }
            return null;
        }

        let body = el.closest('.stfav-group:not(.stfav-rgroup) > .stfav-group-body');
        if (body && dragIsGroup) {
            const owner = body.parentElement;
            if (drag.querySelector('.stfav-group')) body = null;
            else if (isNestedGroup(owner)) body = owner.parentElement;
        }
        if (body) {
            const target = childOf(body, el);
            if (target) {
                if (target !== drag && (isItem(target) || isGroupEl(target))) placeByMid(drag, target, e.clientY);
            } else {
                placeAtEnds(body, groupSlots(body.parentElement), drag, e.clientY);
            }
            return null;
        }

        const col = el.closest(COL_SEL) || columnAbove(e.clientX, e.clientY);
        if (!col) return null;
        const slot = childOf(col, el);
        if (slot && (isGroupEl(slot) || isItem(slot))) {
            if (slot !== drag) placeByMid(drag, slot, e.clientY);
        } else {
            placeAtEnds(col, slotsOf(col), drag, e.clientY);
        }
        return null;
    },
    onEnd() {
        saveLayout();
        startObserver();
        renderAllGroups();
    },
};

/* ---------- 아이콘 / 별칭 편집 팝업 ---------- */
function openEditor(item) {
    const s = getSettings();
    const key = getKey(item);
    const d = getItemData(key);

    const { overlay, close } = openOverlay(`
        <div class="stfav-modal">
            <h3>Display Name & Favorite Icon</h3>
            <div class="stfav-name"></div>

            <label>Display name</label>
            <input type="text" class="text_pole stfav-alias-input">
            <div class="stfav-hint">Only the name shown in the list changes. Leave blank to use the original name.</div>

            <label>Font Awesome icon</label>
            <input type="text" class="text_pole stfav-icon-input" placeholder="${s.defaultIcon}">
            <div class="stfav-hint">You may paste a class (fa-solid fa-heart) or a full &lt;i class="..."&gt;&lt;/i&gt; tag. Leave blank to use the default icon.</div>
            <div class="stfav-presets"></div>

            <label>Color</label>
            <div class="stfav-color-row">
                <input type="color" class="stfav-color-input">
                <label class="checkbox_label"><input type="checkbox" class="stfav-usedefault"><span>Use default color</span></label>
            </div>

            <div class="stfav-preview"><span>Preview</span><i></i><b class="stfav-prev-name"></b></div>

            <div class="stfav-actions">
                <div class="menu_button stfav-reset">Reset</div>
                <div class="menu_button stfav-cancel">Cancel</div>
                <div class="menu_button stfav-save">Save</div>
            </div>
        </div>`);

    const $ = sel => overlay.querySelector(sel);
    const origName = getDisplayName(item);
    $('.stfav-name').textContent = `Original name: ${origName}`;
    const aliasInput = $('.stfav-alias-input');
    const iconInput = $('.stfav-icon-input');
    const colorInput = $('.stfav-color-input');
    const useDefault = $('.stfav-usedefault');
    const preview = $('.stfav-preview i');
    const prevName = $('.stfav-prev-name');

    aliasInput.value = d.alias || '';
    aliasInput.placeholder = origName;
    iconInput.value = d.icon || '';
    colorInput.value = d.color || s.defaultColor;
    useDefault.checked = !d.color;

    const updatePreview = () => {
        prevName.textContent = aliasInput.value.trim() || origName;
        preview.className = parseIcon(iconInput.value) || s.defaultIcon;
        preview.style.color = useDefault.checked ? s.defaultColor : colorInput.value;
        colorInput.disabled = useDefault.checked;
    };

    for (const cls of PRESET_ICONS) {
        const b = document.createElement('span');
        b.className = 'stfav-preset';
        b.title = cls;
        b.innerHTML = `<i class="${cls}"></i>`;
        b.addEventListener('click', () => { iconInput.value = cls; updatePreview(); });
        $('.stfav-presets').append(b);
    }

    aliasInput.addEventListener('input', updatePreview);
    iconInput.addEventListener('input', updatePreview);
    colorInput.addEventListener('input', updatePreview);
    useDefault.addEventListener('change', updatePreview);
    updatePreview();
    if (canAutoFocus()) setTimeout(() => aliasInput.focus(), 0);

    $('.stfav-cancel').addEventListener('click', close);
    $('.stfav-reset').addEventListener('click', () => {
        aliasInput.value = '';
        iconInput.value = '';
        useDefault.checked = true;
        colorInput.value = s.defaultColor;
        updatePreview();
    });
    $('.stfav-save').addEventListener('click', () => {
        const alias = aliasInput.value.trim();
        const icon = parseIcon(iconInput.value);
        const customStyle = !!icon || !useDefault.checked;
        const nameOnly = !customStyle && !d.fav && !!(alias || d.alias);
        setItemData(key, {
            fav: !nameOnly,
            icon,
            color: useDefault.checked ? '' : colorInput.value,
            alias,
        });
        decorateItem(item);
        close();
    });
}

/* ---------- 설정 팝업 ---------- */
function openSettings() {
    if (document.querySelector('.stfav-overlay.stfav-settings-overlay')) return;
    const s = getSettings();

    const { overlay, close } = openOverlay(`
        <div class="stfav-modal">
            <h3>Extension & Regex Arranger Settings</h3>
            <div class="stfav-row">
                <label for="stfav_default_icon">Default icon</label>
                <input id="stfav_default_icon" type="text" class="text_pole flex1" placeholder="fa-solid fa-star">
            </div>
            <div class="stfav-hint">Enter a Font Awesome class name to change the favorite icon. (e.g. fa-solid fa-heart)</div>
            <div class="stfav-row">
                <label for="stfav_default_color">Default color</label>
                <input id="stfav_default_color" type="color">
            </div>
            <div class="stfav-row">
                <label for="stfav_icon_size">Icon size</label>
                <input id="stfav_icon_size" type="range" class="flex1" min="0.3" max="2" step="0.05">
                <span id="stfav_icon_size_val"></span>
            </div>
            <div class="stfav-row">
                <label for="stfav_new_placement">When a new extension is added</label>
                <select id="stfav_new_placement" class="text_pole">
                    <option value="keep">Keep as is (set by the extension)</option>
                    <option value="left">Always use the left column</option>
                    <option value="right">Always use the right column</option>
                    <option value="balance">Use the column with fewer items</option>
                </select>
            </div>
            <div class="stfav-row stfav-btn-row">
                <div id="stfav_reset_order" class="menu_button">Reset Layout & Groups</div>
                <div id="stfav_reset_favs" class="menu_button">Clear All Favorites</div>
            </div>
            <div class="stfav-actions">
                <div class="menu_button stfav-close">Close</div>
            </div>
        </div>`, { className: 'stfav-settings-overlay' });

    overlay.querySelector('.stfav-close').addEventListener('click', close);

    const iconInput = overlay.querySelector('#stfav_default_icon');
    const colorInput = overlay.querySelector('#stfav_default_color');
    const sizeInput = overlay.querySelector('#stfav_icon_size');
    const sizeVal = overlay.querySelector('#stfav_icon_size_val');
    const placementSel = overlay.querySelector('#stfav_new_placement');

    iconInput.value = s.defaultIcon;
    colorInput.value = s.defaultColor;
    s.iconSize = Math.min(2, Math.max(0.3, Number(s.iconSize) || DEFAULTS.iconSize));
    sizeInput.value = s.iconSize;
    sizeVal.textContent = `${s.iconSize.toFixed(2)}x`;
    placementSel.value = s.newPlacement;

    iconInput.addEventListener('input', () => {
        s.defaultIcon = parseIcon(iconInput.value) || DEFAULTS.defaultIcon;
        saveSettingsDebounced();
        decorateItems();
    });
    colorInput.addEventListener('input', () => {
        s.defaultColor = colorInput.value;
        saveSettingsDebounced();
        applyCssVars();
    });
    sizeInput.addEventListener('input', () => {
        s.iconSize = parseFloat(sizeInput.value) || DEFAULTS.iconSize;
        sizeVal.textContent = `${s.iconSize.toFixed(2)}x`;
        saveSettingsDebounced();
        applyCssVars();
    });
    placementSel.addEventListener('change', () => {
        s.newPlacement = placementSel.value;
        if (s.newPlacement !== 'keep' && !s.layout.left.length && !s.layout.right.length) saveLayout();
        saveSettingsDebounced();
    });
    overlay.querySelector('#stfav_reset_order').addEventListener('click', () => {
        s.layout = { left: [], right: [] };
        s.groups = {};
        s.rgroups = {};
        s.rlayout = { global: [], preset: [], scoped: [] };
        saveSettingsDebounced();
        window.toastr?.info('Saved layout and groups (extensions and regex) have been cleared. Please refresh the page to restore the original view. (The current regex run order is kept.)');
    });
    overlay.querySelector('#stfav_reset_favs').addEventListener('click', () => {
        const kept = {};
        for (const [k, v] of Object.entries(s.items)) {
            if (v?.alias) kept[k] = { alias: v.alias };
        }
        s.items = kept;
        saveSettingsDebounced();
        decorateItems();
    });
}

/* ================================================================== */
/* 2. Regex 스크립트 그룹                                              */
/* ================================================================== */
const rContOf = type => {
    const entry = R_TYPES.find(([t]) => t === type);
    return entry ? document.querySelector(entry[1]) : null;
};
const rConts = () => R_TYPES.map(([type, sel]) => [type, document.querySelector(sel)]).filter(([, el]) => el);
const rTypeOf = el => R_TYPES.find(([, sel]) => el.closest(sel))?.[0] ?? null;
const rIsGroup = el => !!el?.classList?.contains('stfav-rgroup');
const rIsScript = el => !!el?.classList?.contains('regex-script-label');
const rSlots = cont => [...cont.children].filter(c => rIsScript(c) || rIsGroup(c));
const rBodySlots = gel => [...groupBody(gel).children].filter(rIsScript);
const rScripts = cont => [...cont.querySelectorAll('.regex-script-label')];

function ensureRGroupEl(id) {
    let gel = document.querySelector(`.stfav-rgroup[data-gid="${id}"]`);
    if (!gel) {
        gel = document.createElement('div');
        gel.className = 'stfav-group stfav-rgroup';
        gel.dataset.gid = id;
        gel.innerHTML =
            '<div class="stfav-group-header">' +
            '<i class="stfav-group-chevron fa-solid fa-chevron-right"></i>' +
            '<b class="stfav-group-name"></b>' +
            '<span class="stfav-group-count"></span>' +
            '<span class="stfav-rgtoggle" title="Enable/disable all scripts in this group"></span>' +
            '<span class="stfav-gctrls">' +
            '<span class="stfav-gbtn fa-solid fa-pen" data-act="rename" title="Rename group"></span>' +
            '<span class="stfav-gbtn fa-solid fa-trash" data-act="delete" title="Delete group (scripts will be moved out)"></span>' +
            '</span>' +
            '</div>' +
            '<div class="stfav-group-body"></div>';
        renderRGroup(gel);
    }
    return gel;
}

function renderRGroup(gel) {
    const id = gel.dataset.gid;
    const g = getSettings().rgroups[id];
    if (!g) return;
    const present = rBodySlots(gel).length;
    gel.querySelector('.stfav-group-name').textContent = g.name;
    gel.querySelector('.stfav-group-count').textContent = `(${present})`;
    gel.classList.toggle('stfav-collapsed', !openGroups.has(id));
    // Preset/Scoped: 현재 프리셋·캐릭터에 속한 스크립트가 없는 그룹은 숨김
    gel.style.display = (g.type !== 'global' && present === 0 && g.items.length > 0) ? 'none' : '';

    const tg = gel.querySelector(':scope > .stfav-group-header .stfav-rgtoggle');
    const off = !!g.off;
    tg.style.display = (present || off) ? '' : 'none';
    tg.className = 'stfav-rgtoggle fa-solid ' + (off ? 'regex-toggle-off fa-toggle-off' : 'regex-toggle-on fa-toggle-on');
    tg.title = off
        ? 'Enable group (restores each script to its previous on/off state)'
        : 'Disable group (each script on/off state is remembered)';
    gel.classList.toggle('stfav-rgoff', off);
}

const rRenderAll = () => rConts().forEach(([, c]) => c.querySelectorAll('.stfav-rgroup').forEach(renderRGroup));

/* ---------- 정규식 그룹 일괄 켜기/끄기 ---------- */
function rBulkSet(rows, enable) {
    rows = rows.filter(el => el.querySelector('.disable_regex')?.checked === enable);
    if (!rows.length) return;
    const btn = document.getElementById(enable ? 'bulk_enable_regex' : 'bulk_disable_regex');
    const boxes = document.querySelectorAll('#regex_container .regex_bulk_checkbox');
    if (!btn || !boxes.length) return;
    boxes.forEach(cb => { cb.checked = false; });
    rows.forEach(el => { const cb = el.querySelector('.regex_bulk_checkbox'); if (cb) cb.checked = true; });
    btn.click();
}

function rRestoreGroup(gel) {
    const g = getSettings().rgroups[gel.dataset.gid];
    if (!g) return;
    const saved = g.saved || {};
    const rows = rBodySlots(gel).filter(el => saved[el.id] === false);
    g.off = false;
    g.saved = {};
    rBulkSet(rows, true);
}

function toggleRGroupScripts(gel) {
    const g = getSettings().rgroups[gel.dataset.gid];
    if (!g) return;
    if (g.off) {
        rRestoreGroup(gel);
    } else {
        const rows = rBodySlots(gel);
        g.saved = {};
        rows.forEach(el => { g.saved[el.id] = !!el.querySelector('.disable_regex')?.checked; });
        g.off = true;
        rBulkSet(rows, false);
    }
    saveSettingsDebounced();
    rRenderAll();
    rMarkAll();
}

function rMarkAll() {
    const s = getSettings();
    const want = new Set();
    for (const [id, g] of Object.entries(s.rgroups)) {
        if (!g.off || !g.saved) continue;
        const gel = document.querySelector(`.stfav-rgroup[data-gid="${id}"]`);
        if (!gel) continue;
        rBodySlots(gel).forEach(el => { if (g.saved[el.id] === false) want.add(el); });
    }
    for (const [, cont] of rConts()) {
        cont.querySelectorAll('.stfav-rwason').forEach(el => { if (!want.has(el)) el.classList.remove('stfav-rwason'); });
    }
    want.forEach(el => el.classList.add('stfav-rwason'));
}

/* ---------- 정규식 배치 적용 / 저장 / 실행 순서 반영 ---------- */
function rApplyLayout() {
    const s = getSettings();
    const jobs = [];

    for (const [type, cont] of rConts()) {
        const gids = Object.keys(s.rgroups).filter(id => s.rgroups[id].type === type);
        if (!gids.length) continue;

        const map = new Map(rScripts(cont).map(el => [el.id, el]));
        const gEls = new Map(gids.map(id => [id, ensureRGroupEl(id)]));
        const placed = new Set();
        const want = new Map([[cont, []]]);
        const add = (c, el) => { want.get(c).push(el); placed.add(el); };

        for (const id of gids) {
            const body = groupBody(gEls.get(id));
            want.set(body, []);
            for (const k of s.rgroups[id].items) {
                const el = map.get(k);
                if (el && !placed.has(el)) add(body, el);
            }
        }
        for (const t of s.rlayout[type] || []) {
            const el = t.startsWith('g:') ? gEls.get(t.slice(2)) : map.get(t);
            if (el && !placed.has(el)) add(cont, el);
        }
        const orphans = [...gEls.values()].filter(g => !placed.has(g));
        orphans.forEach(g => placed.add(g));
        want.get(cont).unshift(...orphans);
        for (const el of map.values()) if (!placed.has(el)) add(cont, el);

        for (const [c, arr] of want) {
            const cur = [...c.children].filter(ch => rIsScript(ch) || rIsGroup(ch));
            if (cur.length !== arr.length || arr.some((el, i) => el !== cur[i])) jobs.push([c, arr]);
        }
    }

    if (jobs.length) {
        rObserver?.disconnect();
        for (const [c, arr] of jobs) reorder(c, arr);
        rStartObserver();
    }
}

function saveRLayout(type) {
    const s = getSettings();
    const cont = rContOf(type);
    if (!cont) return;
    const present = new Set(rScripts(cont).map(e => e.id));
    const tokens = [];
    const inTokens = new Set();

    for (const ch of cont.children) {
        if (rIsGroup(ch)) {
            const id = ch.dataset.gid;
            tokens.push(`g:${id}`);
            const g = s.rgroups[id];
            if (!g) continue;
            const here = rBodySlots(ch).map(e => e.id);
            const hs = new Set(here);
            const keep = type === 'global' ? [] : g.items.filter(k => !hs.has(k) && !present.has(k));
            g.items = [...here, ...keep];
        } else if (rIsScript(ch)) {
            tokens.push(ch.id);
            inTokens.add(ch.id);
        }
    }
    const grouped = new Set(Object.values(s.rgroups).flatMap(g => g.items));
    const keepTop = type === 'global' ? [] : (s.rlayout[type] || []).filter(
        k => !k.startsWith('g:') && !inTokens.has(k) && !present.has(k) && !grouped.has(k));
    s.rlayout[type] = [...tokens, ...keepTop];
    saveSettingsDebounced();
}

const rDirty = new Set();
const rBase = {};

function rFlushCommit() {
    if (dragState || pendingDrag) return;
    const types = [...rDirty];
    rDirty.clear();
    for (const type of types) {
        const cont = rContOf(type);
        const base = rBase[type];
        delete rBase[type];
        if (!cont || !base) continue;
        const now = rScripts(cont).map(e => e.id);
        if (now.length !== base.length || now.some((id, i) => id !== base[i])) {
            commitROrder(type);
        }
    }
}

function commitROrder(type) {
    const $ = window.jQuery;
    const cont = rContOf(type);
    if (!cont || !$) return;
    let stop = null;
    try { stop = $(cont).sortable('instance')?.option('stop'); } catch { /* ignore */ }
    if (typeof stop !== 'function') {
        window.toastr?.warning('Could not apply the regex run order automatically.');
        return;
    }
    rObserver?.disconnect();
    cont.style.visibility = 'hidden';
    rScripts(cont).forEach(el => cont.appendChild(el));
    try {
        Promise.resolve(stop.call(cont)).catch(err => console.error('[Extension & Regex Arranger] Failed to apply order', err));
    } catch (err) {
        console.error('[Extension & Regex Arranger] Failed to apply order', err);
    }
    setTimeout(() => {
        rApplyLayout();
        rStartObserver();
        rRenderAll();
        cont.style.visibility = '';
    }, 0);
}

/** 그룹이 있거나 편집 중이면 SillyTavern 기본 정렬을 막아(손잡이는 확장 드래그로 처리), 그룹 안 스크립트가 목록에서 빠지는 일을 막는다 */
function rApplyLocked() {
    const s = getSettings();
    for (const [type, cont] of rConts()) {
        const lock = rEdit || Object.values(s.rgroups).some(g => g.type === type);
        cont.classList.toggle('stfav-rlocked', lock);
    }
}

function rRefresh() {
    if (dragState || pendingDrag) return;
    rApplyLayout();
    rRenderAll();
    rMarkAll();
    rApplyLocked();
    rMountUi();
}

function rStartObserver() {
    if (!rObserver) rObserver = new MutationObserver(rRefresh);
    rConts().forEach(([, c]) => rObserver.observe(c, { childList: true }));
}

/* ---------- 정규식 그룹 동작 ---------- */
function addRGroup(type) {
    openDialog({
        title: 'New Regex Group',
        message: 'Please drag scripts into this group. Regex scripts run from top to bottom, so moving them in or out of groups also changes the run order.',
        value: '',
        placeholder: 'e.g. Chat bubble styling',
        okLabel: 'Create',
        onOk: name => {
            name = (name || '').trim();
            const cont = rContOf(type);
            if (!name || !cont) return;
            const id = makeId('rg');
            getSettings().rgroups[id] = { name, type, items: [] };
            openGroups.add(id);
            const gel = ensureRGroupEl(id);
            cont.prepend(gel);
            saveRLayout(type);
            rRenderAll();
            rApplyLocked();
            gel.scrollIntoView({ block: 'nearest' });
        },
    });
}

function renameRGroup(gel) {
    const g = getSettings().rgroups[gel.dataset.gid];
    if (!g) return;
    openDialog({
        title: 'Rename Group',
        value: g.name,
        okLabel: 'Save',
        onOk: name => {
            name = (name || '').trim();
            if (!name) return;
            g.name = name;
            saveSettingsDebounced();
            renderRGroup(gel);
        },
    });
}

function deleteRGroup(gel) {
    const s = getSettings();
    const id = gel.dataset.gid;
    const g = s.rgroups[id];
    if (!g) return;
    openDialog({
        title: 'Delete Group',
        message: `Delete the group "${g.name}"? Its scripts will be moved out in place, not deleted. (Run order is unchanged.)`,
        okLabel: 'Delete',
        onOk: () => {
            if (g.off) rRestoreGroup(gel);
            const frag = document.createDocumentFragment();
            rBodySlots(gel).forEach(el => frag.append(el));
            gel.before(frag);
            gel.remove();
            delete s.rgroups[id];
            openGroups.delete(id);
            saveRLayout(g.type);
            rRenderAll();
            rApplyLocked();
        },
    });
}

/* ---------- 정규식 편집 모드 / 버튼 ---------- */
function updateREditButton() {
    const btn = document.getElementById('stfav_regex_edit_btn');
    if (!btn) return;
    btn.classList.toggle('stfav-active', rEdit);
    btn.querySelector('small').textContent = rEdit ? 'Done' : 'Organize';
    btn.querySelector('i').className = rEdit ? 'fa-solid fa-check' : 'fa-solid fa-folder-tree';
}

function toggleREdit() {
    rEdit = !rEdit;
    if (rEdit && editMode) toggleEdit();
    document.body.classList.toggle('stfav-r-editing', rEdit);
    updateREditButton();
    rApplyLocked();
    rRenderAll();
    setTouchGuard(editMode || rEdit);
    if (!rEdit) rFlushCommit();
    else window.toastr?.info('Drag a script or group to move it (on touch, press and hold first). Drop it on the middle of a group header to add it to that group. Regex scripts run from top to bottom.', '', { timeOut: 5000 });
}

function rMountUi() {
    const row = document.getElementById('open_regex_editor')?.parentElement;
    if (!row || !rConts().length) return false;

    if (!document.getElementById('stfav_regex_edit_btn')) {
        const btn = makeMenuButton({
            id: 'stfav_regex_edit_btn',
            icon: 'fa-solid fa-folder-tree',
            label: 'Organize',
            title: 'Group and reorder regex scripts',
            labelTag: 'small',
        });
        btn.addEventListener('click', toggleREdit);
        row.append(btn);
        updateREditButton();
    }
    for (const [type, cont] of rConts()) {
        if (cont.previousElementSibling?.classList.contains('stfav-rbar')) continue;
        const bar = document.createElement('div');
        bar.className = 'stfav-rbar';
        const addBtn = makeMenuButton({
            icon: 'fa-solid fa-folder-plus',
            label: 'Add Group',
            title: 'Create a group in this list',
            labelTag: 'small',
        });
        addBtn.addEventListener('click', () => addRGroup(type));
        bar.append(addBtn);
        cont.before(bar);
    }
    return true;
}

/* ---------- 정규식 드래그 컨트롤러 ---------- */
const regexDragController = {
    isEnabled: () => true,
    pickTarget(e) {
        // 편집 모드가 아닐 때는, 그룹이 있는 목록의 좌측 손잡이(☰)로만 끌 수 있음
        if (!rEdit) {
            const row = e.target.closest?.('.drag-handle')?.closest('.regex-script-label');
            return row && row.closest(R_SEL) && row.closest('.stfav-rlocked') ? row : null;
        }
        const gh = e.target.closest?.('.stfav-rgroup > .stfav-group-header');
        if (gh) {
            if (e.target.closest('.stfav-gbtn, .stfav-rgtoggle')) return null;
            return gh.parentElement;
        }
        const row = e.target.closest?.('.regex-script-label');
        if (!row || !row.closest(R_SEL)) return null;
        if (e.target.closest('input, label, select, textarea, a, button, .menu_button, .regex-toggle-on, .regex-toggle-off')) return null;
        return row;
    },
    onStart(item) {
        const type = rTypeOf(item);
        const cont = rContOf(type);
        if (cont && !rBase[type]) rBase[type] = rScripts(cont).map(e => e.id);
        rObserver?.disconnect();
        return {
            type,
            prevGid: item.parentElement?.closest('.stfav-rgroup')?.dataset.gid || null,
        };
    },
    onMove(drag, e, ctx) {
        const cont = rContOf(ctx.type);
        if (!cont) return null;
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || drag.contains(el) || !cont.contains(el)) return null;
        const isGrp = rIsGroup(drag);

        const hdr = el.closest('.stfav-rgroup > .stfav-group-header');
        if (hdr) {
            const gel = hdr.parentElement;
            const r = hdr.getBoundingClientRect();
            const ratio = (e.clientY - r.top) / Math.max(r.height, 1);
            const collapsed = gel.classList.contains('stfav-collapsed');
            if (isGrp) placeAt(drag, gel, ratio < 0.5);
            else if (ratio < DROP_BEFORE_RATIO) placeAt(drag, gel, true);
            else if (collapsed && ratio > DROP_AFTER_RATIO) placeAt(drag, gel, false);
            else return gel;
            return null;
        }

        const body = el.closest('.stfav-rgroup > .stfav-group-body');
        if (body) {
            const gel = body.parentElement;
            if (isGrp) { placeByMid(drag, gel, e.clientY); return null; }
            const target = childOf(body, el);
            if (target) {
                if (target !== drag && rIsScript(target)) placeByMid(drag, target, e.clientY);
            } else {
                placeAtEnds(body, rBodySlots(gel), drag, e.clientY);
            }
            return null;
        }

        const slot = childOf(cont, el);
        if (slot && (rIsGroup(slot) || rIsScript(slot))) {
            if (slot !== drag) placeByMid(drag, slot, e.clientY);
        } else {
            placeAtEnds(cont, rSlots(cont), drag, e.clientY);
        }
        return null;
    },
    onEnd(item, ctx) {
        const s = getSettings();
        const nextGid = item.parentElement?.closest('.stfav-rgroup')?.dataset.gid || null;
        let bulkAction = null;

        // 꺼진 그룹 안팎으로 스크립트를 옮겼을 때 상태 동기화
        if (!rIsGroup(item) && ctx.prevGid !== nextGid) {
            const prevG = ctx.prevGid ? s.rgroups[ctx.prevGid] : null;
            const nextG = nextGid ? s.rgroups[nextGid] : null;
            if (prevG?.off && nextG?.off) {
                nextG.saved = nextG.saved || {};
                nextG.saved[item.id] = prevG.saved?.[item.id] ?? true;
                if (prevG.saved) delete prevG.saved[item.id];
            } else if (prevG?.off) {
                if (prevG.saved?.[item.id] === false) bulkAction = true;
                if (prevG.saved) delete prevG.saved[item.id];
            } else if (nextG?.off) {
                nextG.saved = nextG.saved || {};
                nextG.saved[item.id] = !!item.querySelector('.disable_regex')?.checked;
                if (!nextG.saved[item.id]) bulkAction = false;
            }
        }

        saveRLayout(ctx.type);
        rStartObserver();
        rRenderAll();
        rMarkAll();
        if (bulkAction !== null) rBulkSet([item], bulkAction);
        rDirty.add(ctx.type);
        if (!rEdit) rFlushCommit();
    },
};

/* ================================================================== */
/* 전역 클릭 이벤트 & 시작                                             */
/* ================================================================== */
function bindGlobalEvents() {
    // 1) 그룹 헤더 클릭 (확장 · 정규식 공용)
    document.addEventListener('click', e => {
        const header = e.target.closest?.('.stfav-group-header');
        if (!header) return;
        const gel = header.parentElement;
        const isRegex = rIsGroup(gel);

        if (isRegex && e.target.closest('.stfav-rgtoggle')) {
            e.stopPropagation();
            toggleRGroupScripts(gel);
            return;
        }

        const btn = e.target.closest('.stfav-gbtn');
        const editing = isRegex ? rEdit : editMode;
        if (editing) {
            if (btn?.dataset.act === 'rename') isRegex ? renameRGroup(gel) : renameGroup(gel);
            else if (btn?.dataset.act === 'delete') isRegex ? deleteRGroup(gel) : deleteGroup(gel);
            else if (btn?.dataset.act === 'addsub' && !isRegex) addGroup(gel);
            else if (!btn && Date.now() - lastDragEnd > CLICK_GUARD_MS) {
                toggleOpen(gel.dataset.gid);
                isRegex ? renderRGroup(gel) : renderGroup(gel);
            }
            return;
        }
        toggleOpen(gel.dataset.gid);
        isRegex ? renderRGroup(gel) : renderGroup(gel);
    }, true);

    // 2) 확장 편집 모드: 헤더 클릭 시 펼쳐지지 않게 가로채고 즐겨찾기/편집 버튼 처리
    document.addEventListener('click', e => {
        if (!editMode) return;
        const toggle = e.target.closest?.('.inline-drawer-toggle.stfav-toggle');
        if (!toggle || !toggle.closest(COL_SEL)) return;

        const btn = e.target.closest('.stfav-btn');
        if (!btn && e.target.closest('a, button, input, select, textarea, .menu_button')) return;

        e.stopPropagation();
        e.preventDefault();
        if (!btn) return;

        const item = findItem(toggle);
        if (!item) return;
        const key = getKey(item);
        if (btn.dataset.act === 'fav') {
            setItemData(key, { fav: !getItemData(key).fav });
            decorateItem(item);
        } else if (btn.dataset.act === 'edit') {
            openEditor(item);
        }
    }, true);

    // 3) 꺼진 정규식 그룹 안의 토글 클릭: 실제 상태 대신 기억해 둔 상태(g.saved)만 변경
    document.addEventListener('click', e => {
        const t = e.target.closest?.('label, .disable_regex, .regex-toggle-on, .regex-toggle-off');
        if (!t) return;
        const isToggle = t.matches('.disable_regex, .regex-toggle-on, .regex-toggle-off') || !!t.querySelector('.disable_regex');
        if (!isToggle) return;
        const row = t.closest('.regex-script-label');
        const gel = row?.closest('.stfav-rgroup.stfav-rgoff');
        if (!gel || !groupBody(gel).contains(row)) return;
        const g = getSettings().rgroups[gel.dataset.gid];
        if (!g) return;

        e.preventDefault();
        e.stopPropagation();
        g.saved = g.saved || {};
        g.saved[row.id] = !(g.saved[row.id] === true);
        saveSettingsDebounced();
        rMarkAll();
    }, true);
}

function boot() {
    applyCssVars();
    dragControllers.push(extDragController, regexDragController);
    initDragEvents();
    bindGlobalEvents();

    startObserver();
    refresh();
    pollUntil(mountButton, POLL_MS, POLL_MAX_TRIES);
    pollUntil(rMountUi, POLL_MS, POLL_MAX_TRIES, ready => {
        if (!ready) return;
        rStartObserver();
        rRefresh();
    });
}

jQuery(() => {
    if (window.__stfavArranger) return;
    window.__stfavArranger = true;
    pollUntil(() => getColumns().length >= 1, 300, 50, boot);
});
