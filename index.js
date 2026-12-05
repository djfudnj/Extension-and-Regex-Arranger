/**
 * Extension & Regex Arranger
 * - Extensions 패널의 확장 칸을 드래그해 왼쪽/오른쪽 컬럼 어디로든 배치
 * - 확장들을 접을 수 있는 그룹(최대 2단계)으로 묶기
 * - 자주 쓰는 확장 이름 왼쪽에 Font Awesome 즐겨찾기 아이콘 / 별칭 표시
 * - Regex 확장의 스크립트(Global / Preset / Scoped)도 그룹으로 묶고 일괄 켜기/끄기
 */
import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const MODULE = 'ext_favorites_sorter'; // 개인용 migration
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
    rpresetGroups: {},                             // { [regexPresetId]: { [gid]: { off, saved } } }
    defaultIcon: 'fa-solid fa-star',
    defaultColor: '#ffc107',
    iconSize: 0.95,
    newPlacement: 'keep',                          // keep | left | right | balance
};

const PRESET_ICONS = [
    'fa-solid fa-star', 'fa-solid fa-heart', 'fa-solid fa-heartbeat', 'fa-solid fa-bolt', 'fa-solid fa-fire',
    'fa-solid fa-bookmark', 'fa-solid fa-crown', 'fa-solid fa-gem', 'fa-solid fa-thumbtack',
    'fa-solid fa-flag', 'fa-solid fa-circle-check', 'fa-solid fa-cloud', 'fa-solid fa-gift',
    'fa-solid fa-leaf', 'fa-solid fa-paw',
];

const CLICK_GUARD_MS = 300;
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

/** 이미 제자리인 요소는 건드리지 않고 어긋난 요소만 이동 */
function reorder(container, arr) {
    let ref = null;
    for (let i = arr.length - 1; i >= 0; i--) {
        const el = arr[i];
        if (el.parentNode !== container || el.nextElementSibling !== ref) container.insertBefore(el, ref);
        ref = el;
    }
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
/* 공용 드래그 상태 (jQuery UI sortable 기반)                          */
/* ------------------------------------------------------------------ */
let isDragging = false;
let dropTarget = null;
let lastDragEnd = 0;
let helperGrab = null;
let dragScrollHandler = null;
let dragScrollRaf = 0;

function pinHelperStart(ev, ui) {
    const { x, y } = pointerPos(ev);
    const r = ui.placeholder[0].getBoundingClientRect();
    const grabX = (r.width && x >= r.left && x <= r.right) ? x - r.left : r.width / 2;
    const grabY = (r.height && y >= r.top && y <= r.bottom) ? y - r.top : r.height / 2;
    helperGrab = { x: grabX, y: grabY };
    const h = ui.helper[0];
    if (r.width) h.style.setProperty('width', `${r.width}px`, 'important');
    h.style.setProperty('left', `${x - grabX}px`, 'important');
    h.style.setProperty('top', `${y - grabY}px`, 'important');
}

function pinHelperMove(ev, ui) {
    if (!helperGrab) return;
    const { x, y } = pointerPos(ev);
    const h = ui.helper[0];
    h.style.setProperty('left', `${x - helperGrab.x}px`, 'important');
    h.style.setProperty('top', `${y - helperGrab.y}px`, 'important');
}

function setDropTarget(gel) {
    if (dropTarget === gel) return;
    dropTarget?.classList.remove('stfav-drop-target');
    dropTarget = gel;
    gel?.classList.add('stfav-drop-target');
}

function pointerPos(ev) {
    const src = ev.originalEvent || ev;
    const t = src.touches?.[0] || src.changedTouches?.[0] || src;
    return { x: t.clientX ?? ev.clientX ?? 0, y: t.clientY ?? ev.clientY ?? 0 };
}

const headerEdge = h => Math.min(Math.max(h * 0.22, 6), 9);

function hitGroupHeader(x, y, headers, drag, canDrop) {
    for (const hdr of headers) {
        const gel = hdr.parentElement;
        if (!gel || gel === drag || drag.contains(gel) || !canDrop(drag, gel)) continue;
        const r = hdr.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const edge = headerEdge(r.height);
        if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top + edge && y <= r.bottom - edge) {
            return gel;
        }
    }
    return null;
}

/**
 * 1) 그룹 헤더 중앙 영역에 드래그 중일 때 jQuery UI sortable이 그룹을 위/아래로
 *    밀어내지(도망가지) 않도록 _intersectsWithPointer를 보정한다.
 *    - 상단 가장자리(edge)에 닿으면 그룹 위로(1), 하단 가장자리에 닿으면 그룹 아래로(2)
 * 2) 일반 항목(패널/스크립트)은 이동 방향 대신 항목 상반부(1=위) / 하반부(2=아래)로
 *    판정해, 그룹을 지나 아래 첫 번째 패널 위로 내려갈 때 그 사이 자리가 건너뛰어지지 않게 한다.
 * 3) _rearrange에서 바깥 컨테이너로 빠져나왔는데 jQuery UI의 $.contains가
 *    그룹 내부 자식을 가장 가까운 항목으로 잡아 다시 그룹 안으로 빨아들이는 문제를 방지한다.
 */
function patchSortableForGroups(els, { isGroup, canDropInto }) {
    const $ = window.jQuery;
    if (!$) return;
    for (const el of els) {
        const inst = $(el).sortable('instance');
        if (!inst) continue;
        if (!inst._stfavOrigIntersects) {
            inst._stfavOrigIntersects = inst._intersectsWithPointer;
        }
        const orig = inst._stfavOrigIntersects;
        inst._intersectsWithPointer = function (item) {
            const res = orig.call(this, item);
            if (!res) return false;
            const targetEl = item?.item?.[0];
            const dragEl = this.currentItem?.[0];
            if (!targetEl || !dragEl) return res;
            const y = this.positionAbs.top + this.offset.click.top - window.scrollY;

            if (isGroup(targetEl)) {
                if (!canDropInto(dragEl, targetEl)) return res;
                const hdr = targetEl.querySelector(':scope > .stfav-group-header');
                if (!hdr) return res;
                const hr = hdr.getBoundingClientRect();
                const gr = targetEl.getBoundingClientRect();
                if (!hr.height) return res;
                const edge = headerEdge(hr.height);
                if (y < hr.top + edge) return 1;
                if (y > gr.bottom - edge) return 2;
                return false;
            }

            const ir = targetEl.getBoundingClientRect();
            if (!ir.height) return res;
            return y < ir.top + ir.height / 2 ? 1 : 2;
        };

        if (!inst._stfavOrigRearrange) {
            inst._stfavOrigRearrange = inst._rearrange;
        }
        const origRearrange = inst._stfavOrigRearrange;
        inst._rearrange = function (event, i, a, hardRefresh) {
            if (i?.instance && this.currentContainer && i.instance !== this.currentContainer) {
                const containerEl = this.currentContainer.element[0];
                let node = i.item?.[0];
                while (node && node.parentElement !== containerEl) node = node.parentElement;
                if (node) {
                    const direct = this.items.find(it => it.item[0] === node);
                    if (direct) i = direct;
                }
            }
            return origRearrange.call(this, event, i, a, hardRefresh);
        };
    }
}

function unpatchSortableForGroups(el) {
    const $ = window.jQuery;
    if (!$) return;
    const inst = $(el).sortable('instance');
    if (inst?._stfavOrigIntersects) {
        inst._intersectsWithPointer = inst._stfavOrigIntersects;
        delete inst._stfavOrigIntersects;
    }
    if (inst?._stfavOrigRearrange) {
        inst._rearrange = inst._stfavOrigRearrange;
        delete inst._stfavOrigRearrange;
    }
}

function bindDragScroll(els) {
    unbindDragScroll();
    const $ = window.jQuery;
    if (!$) return;
    dragScrollHandler = () => {
        if (dragScrollRaf) return;
        dragScrollRaf = requestAnimationFrame(() => {
            dragScrollRaf = 0;
            for (const el of els) {
                const inst = $(el).sortable('instance');
                if (inst) {
                    try { inst.refreshPositions(true); } catch { /* ignore */ }
                }
            }
        });
    };
    document.addEventListener('scroll', dragScrollHandler, { capture: true, passive: true });
}

function unbindDragScroll() {
    if (dragScrollRaf) {
        cancelAnimationFrame(dragScrollRaf);
        dragScrollRaf = 0;
    }
    if (!dragScrollHandler) return;
    document.removeEventListener('scroll', dragScrollHandler, { capture: true });
    dragScrollHandler = null;
}

function dropIntoGroup(into, item) {
    const body = groupBody(into);
    if (into.classList.contains('stfav-collapsed')) body.appendChild(item);
    else body.insertBefore(item, body.firstChild);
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
    // 최대 2단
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
let renamingState = null; // { item, toggle, key, node, input, prevText, origText }

function decorateItem(item) {
    const toggle = item.querySelector('.inline-drawer-toggle');
    if (!toggle) return;
    const s = getSettings();
    const key = getKey(item);
    const d = getItemData(key);
    const isRenaming = renamingState?.item === item;

    item.classList.add('stfav-item');
    toggle.classList.add('stfav-toggle');
    if (!isRenaming) applyAlias(item, toggle, d.alias);

    let badge = toggle.querySelector(':scope > .stfav-badge');
    if (!badge) {
        badge = document.createElement('span');
        badge.className = 'stfav-badge';
        toggle.prepend(badge);
    }
    badge.replaceChildren();
    if (d.fav || editMode) {
        const i = document.createElement('i');
        if (d.fav) {
            i.className = `stfav-star ${d.icon || s.defaultIcon}`;
            i.style.color = d.color || 'var(--stfav-color)';
        } else {
            i.className = `stfav-star stfav-star-off ${s.defaultIcon}`;
        }
        i.style.fontSize = 'var(--stfav-size)';
        badge.append(i);
    }
    badge.title = editMode ? (d.fav ? 'Remove from favorites' : 'Add to favorites') : '';
    badge.classList.toggle('stfav-empty', !d.fav && !editMode);

    toggle.querySelector(':scope > .stfav-ctrls')?.remove();
    if (editMode) {
        const c = document.createElement('span');
        c.className = 'stfav-ctrls';
        c.innerHTML = isRenaming
            ? '<span class="stfav-btn fa-solid fa-check" data-act="confirm-rename" title="Apply display name"></span>' +
              '<span class="stfav-btn fa-solid fa-xmark" data-act="cancel-rename" title="Cancel"></span>'
            : '<span class="stfav-btn fa-solid fa-pen" data-act="rename" title="Rename display name"></span>';
        const chevron = toggle.querySelector(':scope > .inline-drawer-icon');
        chevron ? toggle.insertBefore(c, chevron) : toggle.append(c);
    }
}

function startInlineRename(item) {
    if (renamingState?.item === item) return;
    if (renamingState) cancelInlineRename();

    const toggle = item.querySelector('.inline-drawer-toggle');
    if (!toggle) return;
    const node = findNameNode(toggle);
    if (!node) return;

    const key = getKey(item);
    if (toggle.dataset.stfavKeyName === undefined) {
        toggle.dataset.stfavKeyName = getDisplayName(item);
        toggle.dataset.stfavOrigText = node.textContent;
    }

    const d = getItemData(key);
    const prevText = node.textContent;
    const origText = (toggle.dataset.stfavOrigText ?? prevText).trim();

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'text_pole stfav-inline-input';
    input.value = d.alias || origText;
    input.placeholder = origText;
    input.title = 'Enter a display name (leave blank to restore original name)';

    input.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' && !ev.isComposing) {
            ev.preventDefault();
            ev.stopPropagation();
            confirmInlineRename();
        } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            cancelInlineRename();
        }
    });

    node.textContent = '';
    node.parentNode.insertBefore(input, node.nextSibling);
    toggle.classList.add('stfav-renaming');

    renamingState = { item, toggle, key, node, input, prevText, origText };
    decorateItem(item);
    setTimeout(() => {
        input.focus();
        input.select();
    }, 0);
}

function confirmInlineRename() {
    if (!renamingState) return;
    const { item, toggle, key, node, input, prevText, origText } = renamingState;
    const val = input.value.trim();
    const alias = !val || val === origText ? '' : val;

    input.remove();
    node.textContent = prevText;
    toggle.classList.remove('stfav-renaming');
    renamingState = null;

    setItemData(key, { alias });
    decorateItem(item);
}

function cancelInlineRename() {
    if (!renamingState) return;
    const { item, toggle, node, input, prevText } = renamingState;

    input.remove();
    node.textContent = prevText;
    toggle.classList.remove('stfav-renaming');
    renamingState = null;

    decorateItem(item);
}

const decorateItems = () => getItems().forEach(decorateItem);
const decorateAll = () => { decorateItems(); renderAllGroups(); };
const refresh = () => { applyLayout(); decorateAll(); };

function scheduleRefresh() {
    if (isDragging) return;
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
            if (editMode) enableExtSortable();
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
    if (!editMode && renamingState) cancelInlineRename();
    if (editMode && rEdit) toggleREdit();
    document.body.classList.toggle('stfav-editing', editMode);
    updateButton();
    decorateItems();
    if (editMode) {
        enableExtSortable();
        window.toastr?.info('Drag a row to move it. Drop it into a group or onto a collapsed group header.', '', { timeOut: 4000 });
    } else {
        disableExtSortable();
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

/* ---------- 확장 드래그 (jQuery UI sortable) ---------- */
function extSortContainers() {
    const cols = getColumns();
    // 펼쳐진 그룹 본문만 연결해 접힌 그룹에 대한 불필요한 충돌 검사를 줄임
    const bodies = cols.flatMap(c => [...c.querySelectorAll('.stfav-group:not(.stfav-rgroup):not(.stfav-collapsed) > .stfav-group-body')]);
    return [...cols, ...bodies];
}

function disableExtSortable() {
    const $ = window.jQuery;
    if (!$?.fn?.sortable) return;
    unbindDragScroll();
    for (const el of document.querySelectorAll('.stfav-ext-sort')) {
        el.classList.remove('stfav-ext-sort');
        unpatchSortableForGroups(el);
        const $el = $(el);
        if ($el.sortable('instance')) $el.sortable('destroy');
    }
}

function enableExtSortable() {
    const $ = window.jQuery;
    if (!$?.fn?.sortable) return;
    disableExtSortable();

    const containers = extSortContainers();
    containers.forEach(el => el.classList.add('stfav-ext-sort'));
    // display: contents인 확장 래퍼는 박스 크기가 0이라 sortable 교차 판정이 안 되므로 보정 클래스 부여
    const contentsItems = getItems().filter(item => getComputedStyle(item).display === 'contents');
    contentsItems.forEach(item => item.classList.add('stfav-contents-fix'));

    const canDropIntoExtGroup = (drag, gel) => {
        if (!gel || gel === drag || drag.contains(gel)) return false;
        if (!isGroupEl(drag)) return true;
        return !drag.querySelector('.stfav-group') && !isNestedGroup(gel);
    };
    const extHeaders = () => getColumns().flatMap(c => [...c.querySelectorAll('.stfav-group:not(.stfav-rgroup) > .stfav-group-header')]);
    let cachedHeaders = [];

    $(containers).sortable({
        appendTo: document.body,
        connectWith: '.stfav-ext-sort',
        items: '> .stfav-item, > .stfav-group:not(.stfav-rgroup)',
        handle: '.stfav-group-header, .inline-drawer-toggle.stfav-toggle',
        cancel: '.stfav-btn, .stfav-gbtn, .stfav-badge, .stfav-inline-input, .stfav-renaming, a, button, input, select, textarea, .menu_button',
        placeholder: 'stfav-placeholder',
        forcePlaceholderSize: true,
        tolerance: 'pointer',
        delay: 0,
        distance: 3,
        cursor: 'grabbing',
        helper(ev, $item) {
            const w = $item.outerWidth();
            const cs = getComputedStyle($item[0]);
            if ($item.hasClass('stfav-group')) {
                const $hdr = $item.children('.stfav-group-header').clone();
                $hdr.removeAttr('id').find('[id]').removeAttr('id');
                return $('<div class="stfav-drag-helper stfav-group"></div>')
                    .css({ width: `${w}px`, fontSize: cs.fontSize, color: cs.color })
                    .append($hdr);
            }
            const $toggle = $item.find('.inline-drawer-toggle').first();
            if (!$toggle.length) return $item.clone().css('width', `${w}px`);
            const $clone = $toggle.clone();
            $clone.removeAttr('id').find('[id]').removeAttr('id');
            return $('<div class="stfav-drag-helper"></div>')
                .css({ width: `${w}px`, fontSize: cs.fontSize, color: cs.color })
                .append($clone);
        },
        start(ev, ui) {
            isDragging = true;
            setDropTarget(null);
            cachedHeaders = extHeaders();
            observer?.disconnect();
            pinHelperStart(ev, ui);
            bindDragScroll(containers);
        },
        sort(ev, ui) {
            const { x, y } = pointerPos(ev);
            const candidate = hitGroupHeader(x, y, cachedHeaders, ui.item[0], canDropIntoExtGroup);
            if (candidate !== dropTarget) {
                setDropTarget(candidate);
                ui.placeholder.toggleClass('stfav-placeholder-hidden', !!candidate);
            }
            pinHelperMove(ev, ui);
        },
        stop(ev, ui) {
            const item = ui.item[0];
            const into = dropTarget;
            cachedHeaders = [];
            unbindDragScroll();
            helperGrab = null;
            setDropTarget(null);
            ui.placeholder?.removeClass('stfav-placeholder-hidden');
            isDragging = false;
            lastDragEnd = Date.now();

            if (into && into !== item && !item.contains(into)) {
                dropIntoGroup(into, item);
            } else if (isGroupEl(item)) {
                const parentGel = item.parentElement?.closest('.stfav-group:not(.stfav-rgroup)');
                if (parentGel && (item.querySelector('.stfav-group') || isNestedGroup(parentGel))) {
                    const outer = isNestedGroup(parentGel) ? parentGel.parentElement.closest('.stfav-group:not(.stfav-rgroup)') : parentGel;
                    outer?.after(item);
                }
            }

            saveLayout();
            startObserver();
            renderAllGroups();
        },
    });

    patchSortableForGroups(containers, { isGroup: isGroupEl, canDropInto: canDropIntoExtGroup });
}

/* ---------- 설정 팝업 ---------- */
function openSettings() {
    if (document.querySelector('.stfav-overlay.stfav-settings-overlay')) return;
    const s = getSettings();

    const { overlay, close } = openOverlay(`
        <div class="stfav-modal">
            <h3>Extension & Regex Arranger Settings</h3>
            <label>Default icon</label>
            <div class="stfav-presets stfav-default-presets"></div>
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

    const presetWrap = overlay.querySelector('.stfav-default-presets');
    const colorInput = overlay.querySelector('#stfav_default_color');
    const sizeInput = overlay.querySelector('#stfav_icon_size');
    const sizeVal = overlay.querySelector('#stfav_icon_size_val');
    const placementSel = overlay.querySelector('#stfav_new_placement');

    const renderPresets = () => {
        presetWrap.replaceChildren();
        for (const cls of PRESET_ICONS) {
            const b = document.createElement('span');
            b.className = 'stfav-preset' + (s.defaultIcon === cls ? ' stfav-selected' : '');
            b.title = cls;
            b.innerHTML = `<i class="${cls}"></i>`;
            b.addEventListener('click', () => {
                s.defaultIcon = cls;
                saveSettingsDebounced();
                renderPresets();
                decorateItems();
            });
            presetWrap.append(b);
        }
    };
    renderPresets();

    colorInput.value = s.defaultColor;
    s.iconSize = Math.min(2, Math.max(0.3, Number(s.iconSize) || DEFAULTS.iconSize));
    sizeInput.value = s.iconSize;
    sizeVal.textContent = `${s.iconSize.toFixed(2)}x`;
    placementSel.value = s.newPlacement;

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
        s.rpresetGroups = {};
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
    if (isDragging) return;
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

/* ---------- Regex Presets 연동 (프리셋별 그룹 껐/켰 상태 기억) ---------- */
let rPresetHooked = false;
let rKnownPresetIds = new Set();
let rActivePresetId = null;
let rPendingPresetApply = null;
let rPendingSwitch = null;

function snapshotRGroups() {
    const s = getSettings();
    const snap = {};
    for (const [id, g] of Object.entries(s.rgroups)) {
        if (g.off) snap[id] = { off: true, saved: { ...(g.saved || {}) } };
    }
    return snap;
}

function applyRGroupSnapshot(presetId) {
    const s = getSettings();
    const hasSnap = presetId && Object.prototype.hasOwnProperty.call(s.rpresetGroups, presetId);
    const snap = hasSnap ? (s.rpresetGroups[presetId] || {}) : null;
    for (const [id, g] of Object.entries(s.rgroups)) {
        const entry = snap?.[id];
        if (entry?.off) {
            g.off = true;
            g.saved = { ...(entry.saved || {}) };
        } else {
            g.off = false;
            g.saved = {};
        }
    }
    rActivePresetId = presetId || null;
    saveSettingsDebounced();
}

function onRegexPresetListMutated() {
    const presets = extension_settings.regex_presets;
    if (!Array.isArray(presets)) return;
    const s = getSettings();
    const curIds = new Set(presets.map(p => p.id));
    let changed = false;

    // 새로 생성된 프리셋 → 현재 그룹 껐/켰 상태 저장
    for (const id of curIds) {
        if (!rKnownPresetIds.has(id)) {
            s.rpresetGroups[id] = snapshotRGroups();
            rActivePresetId = id;
            changed = true;
        }
    }
    // 삭제된 프리셋 → 저장된 스냅샷 정리
    let deletedAny = false;
    for (const id of rKnownPresetIds) {
        if (!curIds.has(id)) {
            delete s.rpresetGroups[id];
            deletedAny = true;
            changed = true;
        }
    }
    rKnownPresetIds = curIds;

    if (deletedAny) {
        const nextId = presets.find(p => p.isSelected)?.id || null;
        if (nextId) rPendingPresetApply = nextId;
        else rActivePresetId = null;
    } else if (rPendingSwitch) {
        // 전환 확인 팝업에서 "Save Changes"를 누르면 renderPresetList()가 먼저 호출됨
        const stillPrev = presets.find(p => p.isSelected)?.id === rPendingSwitch.prevId;
        if (stillPrev && rPendingSwitch.prevId) {
            s.rpresetGroups[rPendingSwitch.prevId] = rPendingSwitch.snap;
            changed = true;
        }
    }

    if (changed) saveSettingsDebounced();
}

function hookRegexPresets() {
    if (rPresetHooked) return;
    const sel = document.getElementById('regex_presets');
    if (!sel) return;
    rPresetHooked = true;

    const presets = Array.isArray(extension_settings.regex_presets) ? extension_settings.regex_presets : [];
    rKnownPresetIds = new Set(presets.map(p => p.id));
    rActivePresetId = presets.find(p => p.isSelected)?.id || sel.value || null;

    new MutationObserver(onRegexPresetListMutated).observe(sel, { childList: true });

    sel.addEventListener('change', () => {
        const nextId = sel.value;
        if (!nextId) return;
        rPendingSwitch = { prevId: rActivePresetId, nextId, snap: snapshotRGroups() };
        rPendingPresetApply = nextId;
    }, true);

    document.getElementById('regex_preset_update')?.addEventListener('click', () => {
        const id = sel.value;
        if (!id) return;
        getSettings().rpresetGroups[id] = snapshotRGroups();
        rActivePresetId = id;
        saveSettingsDebounced();
    });

    document.getElementById('regex_preset_apply')?.addEventListener('click', () => {
        const id = sel.value;
        if (!id) return;
        rPendingPresetApply = id;
    });
}

function rRefresh() {
    if (isDragging) return;
    if (rPendingPresetApply !== null) {
        const pid = rPendingPresetApply;
        rPendingPresetApply = null;
        rPendingSwitch = null;
        applyRGroupSnapshot(pid);
    }
    rApplyLayout();
    rRenderAll();
    rMarkAll();
    rMountUi();
    syncRegexSortable();
}

let rRefreshRaf = 0;

function scheduleRRefresh() {
    if (isDragging || rRefreshRaf) return;
    rRefreshRaf = requestAnimationFrame(() => {
        rRefreshRaf = 0;
        rRefresh();
    });
}

function rStartObserver() {
    if (!rObserver) rObserver = new MutationObserver(scheduleRRefresh);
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
            syncRegexSortable();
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
            for (const snap of Object.values(s.rpresetGroups)) delete snap?.[id];
            openGroups.delete(id);
            saveRLayout(g.type);
            rRenderAll();
            syncRegexSortable();
        },
    });
}

/* ---------- 정규식 편집 모드 / 버튼 ---------- */
function updateREditButton() {
    const btn = document.getElementById('stfav_regex_edit_btn');
    if (!btn) return;
    btn.classList.toggle('stfav-active', rEdit);
    btn.querySelector('small').textContent = rEdit ? 'Done' : 'Groups';
    btn.querySelector('i').className = rEdit ? 'fa-solid fa-check' : 'fa-solid fa-folder-tree';
}

function toggleREdit() {
    rEdit = !rEdit;
    if (rEdit && editMode) toggleEdit();
    document.body.classList.toggle('stfav-r-editing', rEdit);
    updateREditButton();
    rRenderAll();
    if (rEdit) {
        syncRegexSortable();
        window.toastr?.info('Drag a script or group to move it. Drop it into a group or onto a collapsed group header. Regex scripts run from top to bottom.', '', { timeOut: 5000 });
    } else {
        // commitROrder가 SillyTavern 원본 stop 콜백을 호출하므로 먼저 원본 옵션을 복원한 뒤 커밋
        disableRegexSortable();
        rFlushCommit();
        syncRegexSortable();
    }
}

function rMountUi() {
    const row = document.getElementById('open_regex_editor')?.parentElement;
    if (!row || !rConts().length) return false;

    if (!document.getElementById('stfav_regex_edit_btn')) {
        const btn = makeMenuButton({
            id: 'stfav_regex_edit_btn',
            icon: 'fa-solid fa-folder-tree',
            label: 'Groups',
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
    hookRegexPresets();
    return true;
}

/* ---------- 정규식 드래그 (SillyTavern 기본 jQuery UI sortable 활용) ---------- */
const rSavedSortableOpts = new Map();
const R_SORT_OPT_KEYS = [
    'appendTo', 'helper', 'connectWith', 'items', 'handle', 'cancel', 'placeholder',
    'forcePlaceholderSize', 'tolerance', 'delay', 'distance', 'cursor', 'scroll',
    'start', 'change', 'sort', 'stop',
];

function finishRegexDrag(item, ctx) {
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
    if (!rEdit) {
        disableRegexSortable();
        rFlushCommit();
        syncRegexSortable();
    }
}

function disableRegexSortable() {
    const $ = window.jQuery;
    if (!$?.fn?.sortable) return;
    unbindDragScroll();
    for (const el of document.querySelectorAll('.stfav-rgroup > .stfav-group-body')) {
        unpatchSortableForGroups(el);
        const $el = $(el);
        if ($el.sortable('instance')) $el.sortable('destroy');
        for (const [type] of R_TYPES) el.classList.remove(`stfav-r-sort-${type}`);
    }
    for (const [type, cont] of rConts()) {
        cont.classList.remove(`stfav-r-sort-${type}`);
        unpatchSortableForGroups(cont);
        const saved = rSavedSortableOpts.get(cont);
        if (!saved) continue;
        rSavedSortableOpts.delete(cont);
        const $cont = $(cont);
        if (saved.__created) {
            if ($cont.sortable('instance')) $cont.sortable('destroy');
        } else if ($cont.sortable('instance')) {
            $cont.sortable('option', saved);
            $cont.sortable('refresh');
        }
    }
}

function syncRegexSortable() {
    const $ = window.jQuery;
    if (!$?.fn?.sortable) return;
    disableRegexSortable();

    const s = getSettings();
    for (const [type, cont] of rConts()) {
        const hasGroups = Object.values(s.rgroups).some(g => g.type === type);
        if (!rEdit && !hasGroups) continue;

        const sortClass = `stfav-r-sort-${type}`;
        // 펼쳐진 그룹 본문만 연결해 접힌 그룹에 대한 불필요한 충돌 검사를 줄임
        const bodies = [...cont.querySelectorAll('.stfav-rgroup:not(.stfav-collapsed) > .stfav-group-body')];
        const sortEls = [cont, ...bodies];
        cont.classList.add(sortClass);
        bodies.forEach(b => b.classList.add(sortClass));

        const canDropIntoRGroup = (drag, gel) => !rIsGroup(drag) && !!gel && gel !== drag && !drag.contains(gel);
        const rHeaders = () => [...cont.querySelectorAll('.stfav-rgroup > .stfav-group-header')];

        let dragCtx = null;
        let cachedRHeaders = [];
        const sharedOpts = {
            appendTo: document.body,
            connectWith: `.${sortClass}`,
            handle: rEdit ? false : '.drag-handle',
            cancel: 'input, select, textarea, a, button, .menu_button, .regex-toggle-on, .regex-toggle-off, .stfav-gbtn, .stfav-rgtoggle',
            placeholder: 'stfav-placeholder',
            forcePlaceholderSize: true,
            tolerance: 'pointer',
            delay: 0,
            distance: 3,
            cursor: 'grabbing',
            helper(ev, $item) {
                const w = $item.outerWidth();
                const cs = getComputedStyle($item[0]);
                const $clone = $item.clone();
                $clone.removeAttr('id').find('[id]').removeAttr('id');
                return $clone.addClass('stfav-drag-helper').css({ width: `${w}px`, fontSize: cs.fontSize, color: cs.color });
            },
            start(ev, ui) {
                const item = ui.item[0];
                isDragging = true;
                setDropTarget(null);
                cachedRHeaders = rHeaders();
                if (!rBase[type]) rBase[type] = rScripts(cont).map(e => e.id);
                rObserver?.disconnect();
                dragCtx = {
                    type,
                    prevGid: item.parentElement?.closest('.stfav-rgroup')?.dataset.gid || null,
                };
                pinHelperStart(ev, ui);
                bindDragScroll(sortEls);
            },
            sort(ev, ui) {
                const item = ui.item[0];
                if (!rIsGroup(item)) {
                    const { x, y } = pointerPos(ev);
                    const candidate = hitGroupHeader(x, y, cachedRHeaders, item, canDropIntoRGroup);
                    if (candidate !== dropTarget) {
                        setDropTarget(candidate);
                        ui.placeholder.toggleClass('stfav-placeholder-hidden', !!candidate);
                    }
                }
                pinHelperMove(ev, ui);
            },
            stop(ev, ui) {
                const item = ui.item[0];
                const ctx = dragCtx || { type, prevGid: null };
                dragCtx = null;
                cachedRHeaders = [];
                const into = dropTarget;
                unbindDragScroll();
                helperGrab = null;
                setDropTarget(null);
                ui.placeholder?.removeClass('stfav-placeholder-hidden');
                isDragging = false;
                lastDragEnd = Date.now();

                if (into && into !== item && !item.contains(into)) {
                    dropIntoGroup(into, item);
                } else if (rIsGroup(item)) {
                    const parentGel = item.parentElement?.closest('.stfav-rgroup');
                    if (parentGel) parentGel.after(item);
                }

                finishRegexDrag(item, ctx);
            },
        };

        const $cont = $(cont);
        if ($cont.sortable('instance')) {
            const orig = {};
            for (const k of R_SORT_OPT_KEYS) orig[k] = $cont.sortable('option', k);
            rSavedSortableOpts.set(cont, orig);
            $cont.sortable('option', { ...sharedOpts, items: '> .regex-script-label, > .stfav-rgroup' });
            $cont.sortable('refresh');
        } else {
            rSavedSortableOpts.set(cont, { __created: true });
            $cont.sortable({ ...sharedOpts, items: '> .regex-script-label, > .stfav-rgroup' });
        }

        if (bodies.length) {
            $(bodies).sortable({ ...sharedOpts, items: '> .regex-script-label' });
        }

        patchSortableForGroups(sortEls, { isGroup: rIsGroup, canDropInto: canDropIntoRGroup });
    }
}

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
                if (isRegex) { renderRGroup(gel); syncRegexSortable(); }
                else { renderGroup(gel); enableExtSortable(); }
            }
            return;
        }
        toggleOpen(gel.dataset.gid);
        if (isRegex) { renderRGroup(gel); syncRegexSortable(); }
        else renderGroup(gel);
    }, true);

    // 2) 확장 편집 모드: 헤더 클릭 시 펼쳐지지 않게 가로채고 즐겨찾기/인라인 이름 편집 처리
    document.addEventListener('click', e => {
        if (!editMode) return;
        const toggle = e.target.closest?.('.inline-drawer-toggle.stfav-toggle');
        if (!toggle || !toggle.closest(COL_SEL)) return;

        if (e.target.closest('.stfav-inline-input')) {
            e.stopPropagation();
            return;
        }

        const badge = e.target.closest('.stfav-badge');
        const btn = e.target.closest('.stfav-btn');
        if (!badge && !btn && e.target.closest('a, button, input, select, textarea, .menu_button')) return;

        e.stopPropagation();
        e.preventDefault();
        if (!badge && !btn) return;

        const item = findItem(toggle);
        if (!item) return;

        if (badge) {
            const key = getKey(item);
            setItemData(key, { fav: !getItemData(key).fav });
            decorateItem(item);
        } else if (btn.dataset.act === 'rename') {
            startInlineRename(item);
        } else if (btn.dataset.act === 'confirm-rename') {
            confirmInlineRename();
        } else if (btn.dataset.act === 'cancel-rename') {
            cancelInlineRename();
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
