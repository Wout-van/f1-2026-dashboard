'use strict';
/* Page logic: filters, tiles, the docked side panel, resizing and undo.
   All state lives in memory, so a reload restores the defaults. */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const PLOT = { displayModeBar: false, locale: 'zh-CN', showSendToCloud: false, doubleClick: false };
const DEFAULT_VIEW = { race: LAST, drivers: null, a: 'max_verstappen', b: 'antonelli' };   // drivers: null = all
// The first option of every editor field is its default.
const defaultsOf = id => Object.fromEntries(Object.entries(CHARTS[id].fields).map(([key, f]) => [key, Object.keys(f.options)[0]]));

const state = { ...DEFAULT_VIEW, config: {}, sizes: {} };
for (const id in CHARTS) state.config[id] = { ...defaultsOf(id), title: '' };
const undoStack = [];
let focus = null;                                          // { id, pane, draft, scroll } while the side panel is open

const board = $('.board'), inspector = $('.inspector'), workspace = $('.workspace'), divider = $('.divider');
const slots = {}, models = {};
const esc = text => String(text).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const optionList = (options, current) => options.map(([value, text]) => `<option value="${value}"${value === current ? ' selected' : ''}>${esc(text)}</option>`).join('');

// ------------------------------------------------------------------ tiles

/** The editor preview uses the draft settings; everything else uses the applied ones. */
const configOf = id => focus?.pane === 'edit' && focus.id === id ? focus.draft : state.config[id];
const titleOf = (id, config = configOf(id)) => config.title || CHARTS[id].title;

function createTile(id) {
  const slot = document.createElement('div');
  slot.className = 'slot';
  slot.id = `tile-${id}`;
  slot.innerHTML = `
    <section class="tile" aria-labelledby="title-${id}">
      <header class="tile-header">
        <div class="tile-heading"><h2 id="title-${id}"></h2><p class="muted scope"></p></div>
        <div class="tile-tools"></div>
        <button type="button" class="menu-button" aria-haspopup="menu" aria-expanded="false"><span aria-hidden="true">⋯</span></button>
      </header>
      <div class="tile-body"><div class="scroller" tabindex="-1"><div class="plot" role="img"></div></div><div class="names" aria-hidden="true" hidden></div><p class="empty" hidden></p></div>
      <footer class="tile-footer"><p class="note"></p><div class="legend muted"></div></footer>
      <button type="button" class="handle"></button>
    </section>`;
  $('.menu-button', slot).onclick = event => toggleMenu(id, event.currentTarget);
  addResizing(id, $('.handle', slot));
  board.append(slot);
  slots[id] = slot;
}

/** In-tile controls: the quick view switch, and driver A / driver B for the lap trace. */
function renderTools(id) {
  const def = CHARTS[id], tools = $('.tile-tools', slots[id]), config = configOf(id);
  if (def.duel) {
    const [a, b] = duelists(state), list = raceDrivers(state.race).map(d => [d, lastName(d)]);
    tools.innerHTML = [['a', '车手 A', a, b], ['b', '车手 B', b, a]].map(([key, text, current, other]) =>
      `<label class="control"><span>${text}</span><select data-duel="${key}">${optionList(list.filter(([d]) => d !== other), current)}</select></label>`).join('');
    $$('select', tools).forEach(select => { select.onchange = () => { update({ [select.dataset.duel]: select.value }); $(`[data-duel=${select.dataset.duel}]`, tools).focus(); }; });
  } else if (def.quick) {
    const f = def.fields[def.quick];
    tools.innerHTML = `<label class="control"><span>${f.name}</span><select>${optionList(Object.entries(f.options), config[def.quick])}</select></label>`;
    $('select', tools).onchange = event => {
      if (focus?.pane === 'edit') { focus.draft[def.quick] = event.target.value; renderPane(); } else { remember(); state.config[id][def.quick] = event.target.value; }
      refresh();
      $('select', tools).focus();
    };
  }
}

/** Fill one tile: text first, then measure the free space, then draw the chart synchronously. */
function draw(id) {
  const slot = slots[id], def = CHARTS[id], config = configOf(id);
  if (!slot.offsetParent) return;                          // hidden while another tile is in focus
  const model = models[id] = def.model(state, config);
  const title = titleOf(id), scope = def.scope(state, config);
  $('h2', slot).textContent = title;
  $('.scope', slot).textContent = scope;
  $('.legend', slot).innerHTML = model.empty ? '' : model.legend;
  $('.note', slot).textContent = model.empty ? '' : model.note ?? '';
  $('.menu-button', slot).setAttribute('aria-label', `${title}：更多操作`);
  renderTools(id);
  place(id);

  const body = $('.tile-body', slot), plot = $('.plot', slot), names = $('.names', slot), empty = $('.empty', slot);
  empty.hidden = !model.empty;
  empty.textContent = model.empty;
  plot.hidden = !!model.empty;
  names.hidden = true;
  if (model.empty) { Plotly.purge(plot); return; }
  const width = body.clientWidth, height = body.clientHeight, full = Math.max(width, def.minWidth?.(config) ?? 0), narrow = width < 560;
  const figure = def.figure(model, full, full > width ? height - 12 : height, state, config, narrow);   // 12px: room for the scrollbar
  Plotly.react(plot, figure.data, figure.layout, PLOT);
  plot.setAttribute('aria-label', `${title}。${scope}。${model.note ?? ''}`);

  const labels = full > width && def.sticky?.(model, config, narrow);
  if (labels) {                                            // keep the driver names visible while scrolling sideways
    const { l, t, b } = figure.layout.margin, row = (figure.layout.height - t - b) / labels.length;
    names.hidden = false;
    names.style.width = `${l}px`;
    names.innerHTML = labels.map((text, i) => `<span style="top:${t + row * (i + .5)}px">${esc(text)}</span>`).join('');
  }
}

const drawAll = () => Object.keys(CHARTS).forEach(draw);

/** Grid width in 60ths of the board, minimum body height and any height set by the user. */
function place(id) {
  const slot = slots[id], def = CHARTS[id], size = state.sizes[id] ?? {}, total = board.clientWidth;
  const least = Math.ceil(336 / total * 60), wide = total >= 1100;
  const columns = focus ? 60 : Math.min(60, Math.max(least, size.columns ?? (wide ? def.cols : 60)));
  const body = size.height && !focus ? def.minBody(state, configOf(id)) : def.body(state, configOf(id));
  slot.style.gridColumn = `span ${columns}`;
  slot.style.minHeight = size.height && !focus ? `${size.height}px` : '';
  slot.style.alignSelf = size.height && !focus ? 'start' : '';
  slot.style.setProperty('--body', `${body}px`);
  $('.handle', slot).setAttribute('aria-label', `调整“${titleOf(id)}”大小：宽 ${columns}/60，高 ${Math.round(slot.offsetHeight)} 像素。方向键调整，Home 恢复默认。`);
}

// ------------------------------------------------------------------ filters

function update(patch) {
  Object.assign(state, patch);
  refresh();
}

function refresh() {
  renderFilters();
  drawAll();
  if (focus && focus.pane !== 'edit') renderPane();        // export scope and row count follow the filters
}

function renderFilters() {
  $('#race').value = state.race;
  const count = state.drivers?.length;
  $('#drivers b').textContent = state.drivers ? `已选 ${count} 位` : '全部';
  $$('#driver-list input').forEach(box => { box.checked = picked(state, box.value); });
  $('#reset').hidden = Object.keys(DEFAULT_VIEW).every(key => state[key] === DEFAULT_VIEW[key]);
  $('#undo').hidden = !undoStack.length;
  $('#restore').hidden = !Object.keys(state.sizes).length;
}

function setupFilters() {
  $('#race').innerHTML = optionList(DATA.races.map(r => [r.round, `${r.round} · ${r.short}`]), state.race);
  $('#race').onchange = event => update({ race: +event.target.value });

  const list = $('#driver-list'), button = $('#drivers');
  list.innerHTML = `<div class="popover-tools"><button type="button" class="text-button" data-all>全选</button><button type="button" class="text-button" data-none>清空</button></div>
    <div class="driver-grid">${DATA.teamOrder.map(t => `<fieldset><legend><i class="dot" style="--c:${team(t).color}"></i>${esc(team(t).name)}</legend>${DATA.driverOrder
      .filter(d => DATA.drivers[d].team === t).map(d => `<label><input type="checkbox" value="${d}">${esc(lastName(d))}</label>`).join('')}</fieldset>`).join('')}</div>`;
  const open = show => { list.hidden = !show; button.setAttribute('aria-expanded', show); };
  button.onclick = () => open(list.hidden);
  list.onchange = () => {
    const chosen = $$('input:checked', list).map(box => box.value);
    update({ drivers: chosen.length === DATA.driverOrder.length ? null : chosen });
  };
  $('[data-all]', list).onclick = () => update({ drivers: null });
  $('[data-none]', list).onclick = () => update({ drivers: [] });
  document.addEventListener('pointerdown', event => { if (!event.target.closest('.picker')) open(false); });
  $('.picker').addEventListener('keydown', event => { if (event.key === 'Escape' && !list.hidden) { event.stopPropagation(); open(false); button.focus(); } });
  $('#reset').onclick = () => { update({ ...DEFAULT_VIEW }); $('#race').focus(); };
  $('#undo').onclick = undo;
  $('#restore').onclick = () => { remember(); state.sizes = {}; refresh(); $('#race').focus(); };
}

// ------------------------------------------------------------------ undo (chart settings and tile sizes)

const remember = () => undoStack.push(JSON.stringify([state.config, state.sizes]));
function undo() {
  if (!undoStack.length) return;
  [state.config, state.sizes] = JSON.parse(undoStack.pop());
  if (focus?.pane === 'edit') { focus.draft = { ...state.config[focus.id] }; renderPane(); }
  refresh();
  if ($('#undo').hidden) $('#race').focus();
}

// ------------------------------------------------------------------ three-dot menu

const ACTIONS = [['source', '数据来源'], ['edit', '编辑图表'], ['export', '导出 CSV']];
let menu = null;

function closeMenu(restoreFocus) {
  if (!menu) return;
  menu.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) menu.trigger.focus();
  menu.element.remove();
  menu = null;
}

function toggleMenu(id, trigger) {
  const same = menu?.trigger === trigger;
  closeMenu();
  if (same) return;
  const element = document.createElement('div');
  element.className = 'menu';
  element.setAttribute('role', 'menu');
  element.innerHTML = ACTIONS.map(([pane, text]) => `<button type="button" role="menuitem" tabindex="-1" data-pane="${pane}">${text}</button>`).join('');
  document.body.append(element);                           // outside the tile, so the tile cannot clip it
  const box = trigger.getBoundingClientRect();
  element.style.top = `${box.bottom + scrollY + 4}px`;
  element.style.left = `${Math.max(8, box.right + scrollX - element.offsetWidth)}px`;
  const items = $$('button', element);
  items.forEach(item => { item.onclick = () => { closeMenu(); openPane(id, item.dataset.pane); }; });
  element.onkeydown = event => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key], at = items.indexOf(document.activeElement);
    if (move) items[(at + move + items.length) % items.length].focus();
    else if (event.key === 'Home') items[0].focus();
    else if (event.key === 'End') items.at(-1).focus();
    else if (event.key === 'Escape' || event.key === 'Tab') closeMenu(true);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  trigger.setAttribute('aria-expanded', 'true');
  menu = { element, trigger };
  items[0].focus();
}
document.addEventListener('pointerdown', event => { if (menu && !event.target.closest('.menu, .menu-button')) closeMenu(); });

// ------------------------------------------------------------------ side panel: source, editor, export

function openPane(id, pane) {
  focus = { id, pane, draft: { ...state.config[id] }, scroll: focus ? focus.scroll : scrollY };
  document.body.classList.add('inspecting');
  for (const key in slots) slots[key].hidden = key !== id;
  for (const element of [inspector, divider, $('#back')]) element.hidden = false;
  renderPane();
  fitWorkspace();
  drawAll();
  scrollTo(0, 0);
  $('h2', inspector).focus();
}

function closePane() {
  if (!focus) return;
  const { id, scroll } = focus;
  focus = null;
  document.body.classList.remove('inspecting');
  for (const key in slots) slots[key].hidden = false;
  for (const element of [inspector, divider, $('#back')]) element.hidden = true;
  refresh();                                               // every chart is drawn again right away
  scrollTo(0, scroll);
  $('.menu-button', slots[id]).focus({ preventScroll: true });
}

/** Side by side when there is room for a 420px chart; otherwise the panel goes below the chart. */
function fitWorkspace() {
  const bar = $('.bar').offsetHeight;
  document.documentElement.style.setProperty('--bar', `${bar}px`);
  workspace.classList.toggle('stacked', workspace.clientWidth < 1100 || innerHeight < 520);
}

const beijing = utc => new Date(Date.parse(utc) + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

function renderPane() {
  const { id, pane, draft } = focus, def = CHARTS[id];
  const shell = (title, body, actions) => `<header><h2 id="inspector-title" tabindex="-1">${title}</h2><button type="button" class="text-button" data-close>关闭</button></header><div class="inspector-body">${body}</div><footer>${actions}</footer>`;
  const scroll = $('.inspector-body', inspector)?.scrollTop ?? 0;

  if (pane === 'source') {
    const used = def.sources.map(name => DATA.endpoints[name]), urls = used.map(e => e.url).join('\n');
    inspector.innerHTML = shell('数据来源', `<p class="muted">“${esc(titleOf(id))}”用到的接口：</p><pre tabindex="0">${esc(urls)}</pre>
      <table><thead><tr><th>接口</th><th>请求</th><th>行数</th><th>最近下载（北京时间）</th></tr></thead><tbody>${def.sources.map((name, i) =>
        `<tr><td>${name}</td><td>${used[i].requests}</td><td>${used[i].rows.toLocaleString('en-US')}</td><td>${beijing(used[i].fetched)}</td></tr>`).join('')}</tbody></table>
      <p class="muted">页面使用已下载的静态快照，筛选和计算都在本地完成，不会再次请求接口。</p>`, '<button type="button" class="primary" data-copy>复制接口地址</button><span class="muted" role="status"></span>');
    $('[data-copy]', inspector).onclick = () => copy(urls);
  }

  if (pane === 'export') {
    const model = def.model(state, state.config[id]), rows = model.csv ?? model.rows, name = fileName(id);
    inspector.innerHTML = shell('导出 CSV', `<dl><dt>图表</dt><dd>${esc(titleOf(id, state.config[id]))}</dd><dt>范围</dt><dd>${esc(def.scope(state, state.config[id]))}</dd>
      <dt>行数</dt><dd>${rows.length.toLocaleString('en-US')} 行，${id === 'pace' || id === 'mates' || state.config[id].metric === 'matrix' ? '已聚合' : '未聚合'}</dd><dt>数据截至</dt><dd>${DATA.through}</dd><dt>文件名</dt><dd>${name}</dd></dl>
      <p class="muted">列名用英文，与项目里的 CSV 一致，可直接在 R 或 Python 中读取。完整原始数据在项目的 data/raw 目录。</p>`,
    `<button type="button" class="primary" data-download${rows.length ? '' : ' disabled'}>下载 CSV</button><span class="muted" role="status">${rows.length ? '' : '当前筛选没有数据'}</span>`);
    $('[data-download]', inspector).onclick = () => { download(name, toCsv(rows)); $('[role=status]', inspector).textContent = '已开始下载'; };
  }

  if (pane === 'edit') {
    const controls = Object.entries(def.fields).map(([key, f]) => {
      const options = Object.entries(f.options), fixed = options.length === 1;
      return `<label class="field"><span>${f.name}</span><select data-field="${key}"${fixed ? ' disabled' : ''}>${optionList(options, draft[key])}</select>${fixed ? `<small class="muted">${f.why}</small>` : ''}</label>`;
    }).join('');
    inspector.innerHTML = shell('编辑图表', `<p class="muted preview" role="status"></p>${controls}
      <label class="field"><span>标题</span><input data-field="title" maxlength="40" value="${esc(draft.title || def.title)}"></label>
      <p class="muted">修改只保留在当前页面，刷新后恢复默认。</p>`,
    '<button type="button" class="primary" data-apply>应用</button><button type="button" class="secondary" data-close>取消</button><button type="button" class="text-button" data-defaults>恢复默认预览</button>');
    const changed = () => JSON.stringify(focus.draft) !== JSON.stringify(state.config[id]);
    const mark = () => { $('.preview', inspector).textContent = changed() ? '预览中，尚未应用。' : '改动会立即在图表中预览。'; $('[data-apply]', inspector).disabled = !changed(); };
    $$('[data-field]', inspector).forEach(input => {
      input.oninput = () => {
        focus.draft[input.dataset.field] = input.dataset.field === 'title' && input.value.trim() === def.title ? '' : input.value.trim();
        draw(id);
        mark();
      };
    });
    $('[data-apply]', inspector).onclick = () => { remember(); state.config[id] = { ...focus.draft }; closePane(); };
    $('[data-defaults]', inspector).onclick = () => { focus.draft = { ...defaultsOf(id), title: '' }; renderPane(); draw(id); };
    mark();
  }
  $$('[data-close]', inspector).forEach(button => { button.onclick = closePane; });
  $('.inspector-body', inspector).scrollTop = scroll;
}

function setupDivider() {
  let width = 400;
  const apply = value => {                                 // panel 344-560px, chart never below 420px
    width = Math.round(Math.max(344, Math.min(560, workspace.clientWidth - 420 - 24, value)));
    workspace.style.setProperty('--dock', `${width}px`);
    divider.setAttribute('aria-valuenow', width);
    if (focus) draw(focus.id);
  };
  divider.setAttribute('aria-valuemin', 344);
  divider.setAttribute('aria-valuemax', 560);
  divider.onkeydown = event => {
    const step = { ArrowLeft: 16, ArrowRight: -16 }[event.key];
    if (step) { event.preventDefault(); apply(width + step); }
  };
  divider.onpointerdown = event => {
    divider.setPointerCapture(event.pointerId);
    const from = event.clientX, before = width;
    divider.onpointermove = move => apply(before + from - move.clientX);
    divider.onpointerup = divider.onpointercancel = () => { divider.onpointermove = null; };
  };
  apply(width);
}

// ------------------------------------------------------------------ CSV

const fileName = id => {
  const scope = id === 'tyres' || id === 'trace' || (id === 'pace' && state.config.pace.agg === 'race') ? `round${String(state.race).padStart(2, '0')}` : 'season';
  const view = id === 'trace' ? duelists(state).map(d => DATA.drivers[d].code).join('-') : state.drivers ? `${state.drivers.length}drivers` : 'all';
  return `f1_${DATA.season}_${id}${state.config[id].metric === 'matrix' ? '_matrix' : ''}_${scope}_${view}.csv`;
};

function toCsv(rows) {
  const cell = value => {
    if (value == null) return '';
    let text = typeof value === 'boolean' ? String(value).toUpperCase() : String(value);       // TRUE/FALSE loads as a logical in R and pandas
    if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = `'${text}`;     // no spreadsheet formulas
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const columns = Object.keys(rows[0]);
  return [columns, ...rows.map(row => columns.map(c => row[c]))].map(line => line.map(cell).join(',')).join('\n') + '\n';
}

function download(name, text) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function copy(text) {
  const status = $('[role=status]', inspector);
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = '已复制';
  } catch {                                                // clipboard access can be blocked inside an embedded page
    const range = document.createRange();
    range.selectNodeContents($('pre', inspector));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    status.textContent = '无法自动复制，已选中文字，请按 Ctrl 或 ⌘ 加 C';
  }
}

// ------------------------------------------------------------------ resizing (60 columns, 32px height steps)

function addResizing(id, handle) {
  const slot = slots[id] ?? handle.closest('.slot'), tile = $('.tile', slot);
  let drag = null;

  const bounds = (width, height) => {
    const left = slot.getBoundingClientRect().left - board.getBoundingClientRect().left;
    return [Math.max(336, Math.min(board.clientWidth - left, width)), Math.max(220, Math.min(1600, height))];
  };
  const commit = (width, height) => {
    const before = JSON.stringify(state.sizes[id] ?? {}), size = {};
    if (width != null) size.columns = Math.min(60, Math.max(1, Math.round(width / board.clientWidth * 60)));
    else if (state.sizes[id]?.columns) size.columns = state.sizes[id].columns;      // height-only change
    if (height != null) size.height = Math.round(height / 32) * 32;
    else if (state.sizes[id]?.height) size.height = state.sizes[id].height;
    if (JSON.stringify(size) !== before) { remember(); state.sizes[id] = size; }
    refresh();
  };
  const stop = () => {                                     // drop the preview and give the slot back to the grid
    if (!drag) return;
    clearTimeout(drag.timer);
    tile.removeAttribute('style');
    slot.classList.remove('resizing');
    slot.style.height = '';
    drag = null;
  };
  const cancel = () => { if (drag) { stop(); draw(id); } };

  handle.onpointerdown = event => {
    if (event.button) return;
    handle.setPointerCapture(event.pointerId);
    handle.focus({ preventScroll: true });
    const box = slot.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, width: box.width, height: box.height, board: board.clientWidth, dx: 0, dy: 0 };
    slot.style.height = `${box.height}px`;                 // neighbours stay where they are during the drag
    slot.classList.add('resizing');
    preview();
    event.preventDefault();
  };
  function preview() {
    const [width, height] = bounds(drag.width + drag.dx, drag.height + drag.dy);
    Object.assign(tile.style, { width: `${width - 16}px`, height: `${height - 16}px` });
    slot.style.setProperty('--body', `${CHARTS[id].minBody(state, configOf(id))}px`);
    const body = $('.tile-body', slot), plot = $('.plot', slot), model = models[id];
    if (model.empty) return;
    const full = Math.max(body.clientWidth, CHARTS[id].minWidth?.(configOf(id)) ?? 0);
    const figure = CHARTS[id].figure(model, full, body.clientHeight, state, configOf(id), body.clientWidth < 560);
    Plotly.react(plot, figure.data, figure.layout, PLOT);  // redraw at the real size, never stretch
  }
  handle.onpointermove = event => {
    if (!drag) return;
    drag.dx = event.clientX - drag.x;
    drag.dy = event.clientY - drag.y;
    drag.timer ??= setTimeout(() => { if (drag) { drag.timer = null; preview(); } }, 16);   // at most one redraw per frame
  };
  handle.onpointerup = () => {
    if (!drag) return;
    const { dx, dy, width, height, board: started } = drag, moved = Math.abs(dx) > 3 || Math.abs(dy) > 3;
    if (!moved || started !== board.clientWidth) { cancel(); return; }
    const [w, h] = bounds(width + dx, height + dy);
    stop();
    commit(Math.abs(dx) > 3 ? w : null, Math.abs(dy) > 3 ? h : null);
  };
  handle.onpointercancel = handle.onlostpointercapture = handle.onblur = cancel;
  handle.onkeydown = event => {
    if (event.key === 'Escape' && drag) { event.stopPropagation(); cancel(); return; }
    const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 32], ArrowUp: [0, -32] }[event.key];
    if (event.key === 'Home') {
      if (state.sizes[id]) { remember(); delete state.sizes[id]; refresh(); }
    } else if (step) {
      const box = slot.getBoundingClientRect(), columns = Math.round(box.width / board.clientWidth * 60);
      const [w, h] = bounds((columns + step[0]) / 60 * board.clientWidth, box.height + step[1]);
      commit(step[0] ? w : null, step[1] ? h : null);
    } else return;
    event.preventDefault();
  };
}

// ------------------------------------------------------------------ findings and navigation

const calm = matchMedia('(prefers-reduced-motion: reduce)');
function jump(id) {
  if (focus) closePane();
  const target = slots[id] ?? document.getElementById(id);
  target.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
  const heading = $('h2', target);
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function setupFindings() {
  $('#findings ol').innerHTML = DATA.findings.map((f, i) => `<li><h3>${esc(f.title)}</h3><p>${esc(f.text)}</p><button type="button" class="text-button" data-finding="${i}">看图：${CHARTS[f.tile].title}</button></li>`).join('');
  $$('[data-finding]').forEach(button => {
    button.onclick = () => {
      const { tile, view } = DATA.findings[button.dataset.finding], { grid_view: gridView, ...filters } = view;
      const quick = { grid: { metric: gridView ?? 'move' }, pace: { agg: 'season' }, mates: { metric: 'wins' } }[tile];
      if (Object.entries(quick ?? {}).some(([key, value]) => state.config[tile][key] !== value)) {
        remember();                                        // the view switch can be undone
        Object.assign(state.config[tile], quick);
      }
      update({ ...DEFAULT_VIEW, ...filters });             // start from the defaults, then apply this finding's filters
      jump(tile);
    };
  });
}

function setupNavigation() {
  const nav = $('.nav'), links = [['points', '车手积分'], ['teams', '车队积分'], ['grid', '发车与完赛'], ['pace', '速度对比'], ['mates', '队友'], ['tyres', '轮胎策略'], ['trace', '圈速对比'], ['findings', '关键发现'], ['notes', '数据说明']];
  nav.innerHTML = links.map(([id, text]) => `<button type="button" data-go="${id}">${text}</button>`).join('');
  $$('button', nav).forEach(button => { button.onclick = () => jump(button.dataset.go); });
  const wide = matchMedia('(min-width: 1180px)');          // wide screens: navigation joins the sticky filter bar
  const dock = () => (wide.matches ? $('.bar-row') : $('.head')).append(nav);
  wide.addEventListener('change', dock);
  dock();
  const visible = new Set();                               // mark the first section in view as current
  const seen = new IntersectionObserver(entries => {
    for (const entry of entries) visible[entry.isIntersecting ? 'add' : 'delete'](entry.target.id.replace('tile-', ''));
    const current = links.find(([id]) => visible.has(id))?.[0];
    if (current) $$('button', nav).forEach(button => button.setAttribute('aria-current', button.dataset.go === current));
  }, { rootMargin: '-15% 0px -70% 0px' });
  links.forEach(([id]) => seen.observe(slots[id] ?? document.getElementById(id)));
}

// ------------------------------------------------------------------ start

Object.keys(CHARTS).forEach(createTile);
setupFilters();
setupFindings();
setupDivider();
renderFilters();
fitWorkspace();
drawAll();                                                 // synchronous first draw, no animation frame needed
setupNavigation();
$('#back').onclick = closePane;
$('.skip').onclick = event => { event.preventDefault(); $('#board').focus(); };
document.addEventListener('keydown', event => { if (event.key === 'Escape') { if (menu) closeMenu(true); else if (focus) closePane(); } });

let boardWidth = board.clientWidth;
new ResizeObserver(() => {                                 // redraw when the page or the side panel changes width
  if (board.clientWidth === boardWidth) return;
  boardWidth = board.clientWidth;
  closeMenu();
  fitWorkspace();
  drawAll();
}).observe(board);
addEventListener('resize', fitWorkspace);
