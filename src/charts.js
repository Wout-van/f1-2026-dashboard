'use strict';
/* Chart definitions. Each tile has:
     model(state, config)          -> the rows behind the chart (also the CSV export), legend and note
     figure(model, width, height)  -> Plotly traces and layout for that size                       */

const DATA = JSON.parse(document.getElementById('data').textContent);
const FONT = '"PingFang SC", "Microsoft YaHei", sans-serif';      // must support Chinese characters
const CARD = '#17181c', TEXT = '#ececea', MUTED = '#a5a7ad', GRID = 'rgba(255,255,255,.08)';
const GAIN = '#2374ab', LOSS = '#b5541c', EVEN = '#2a2c32';

const TYRES = {
  SOFT: { name: '软胎', short: '软', color: '#d8322a', ink: '#ffffff' },
  MEDIUM: { name: '中性胎', short: '中', color: '#f2c230', ink: '#17181c' },
  HARD: { name: '硬胎', short: '硬', color: '#e6e6e3', ink: '#17181c' },
  INTERMEDIATE: { name: '半雨胎', short: '半', color: '#46ab55', ink: '#101114' },
  WET: { name: '全雨胎', short: '雨', color: '#3b7be0', ink: '#ffffff' },
  UNKNOWN: { name: '胎种未知', short: '未知', color: '#5b5e66', ink: '#ffffff' }
};
const STATUS = { Finished: '完赛', Lapped: '被套圈', Retired: '退赛', 'Did not start': '未发车' };

// Lap flags: the same bit values as in scripts/process.py.
const FLAGS = [[1, 'first_lap'], [2, 'pit_in'], [4, 'pit_out'], [8, 'safety_car'],
  [16, 'virtual_safety_car'], [32, 'red_flag'], [64, 'restart_lap'], [128, 'delayed_start'],
  [256, 'abnormally_slow']];
const PIT_IN = 2;
const TRACK = [[32, '红旗', '红旗'], [8, '安全车', 'SC'], [16, '虚拟安全车', 'VSC'], [128, '延迟发车', '延迟']];

// ------------------------------------------------------------------ helpers

const LAST = DATA.races.length;
const ROUNDS = DATA.races.map(r => r.round);
const race = n => DATA.races[n - 1];
const raceName = n => `第 ${n} 站 ${race(n).short}`;
const lastName = id => DATA.drivers[id].last;
const label = (id, narrow) => narrow ? DATA.drivers[id].code : lastName(id);
const team = id => DATA.teams[id];
const ENTRY = new Map(DATA.table.map(r => [`${r.round}|${r.driver}`, r]));   // one driver in one race
const picked = (state, id) => !state.drivers || state.drivers.includes(id);
const signed = (value, digits = 0) => (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value).toFixed(digits);
const sum = list => list.reduce((a, b) => a + b, 0);

function median(list) {
  const v = list.filter(x => x != null).sort((a, b) => a - b), mid = v.length >> 1;
  return v.length ? (v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2) : null;
}

/** 84.073 -> "1:24.073" */
function lapTime(seconds, digits = 3) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')}`;
}

// Team-mates share a colour, so line style and marker shape separate them.
const mateIndex = id => DATA.driverOrder.filter(d => DATA.drivers[d].team === DATA.drivers[id].team).indexOf(id);
const DASH = ['solid', 'dash', 'dot', 'dot'], SYMBOL = ['circle', 'diamond', 'square', 'square'];

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');
const luminance = hex => sum(rgb(hex).map(v => v / 255)
  .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).map((v, i) => v * [.2126, .7152, .0722][i]));
/** Lighten a team colour until text in that colour is readable on the card (4.5:1). */
function readable(hex) {
  let t = 0;
  while ((luminance(mix(hex, '#ffffff', t)) + .05) / (luminance(CARD) + .05) < 4.6) t += .05;
  return mix(hex, '#ffffff', t);
}

const ruler = document.createElement('canvas').getContext('2d');
function textWidth(text, size = 12) {
  ruler.font = `${size}px ${FONT}`;
  return ruler.measureText(text).width;
}
const widest = (texts, size) => Math.ceil(Math.max(0, ...texts.map(t => textWidth(t, size))));

/** Move label positions (px) apart to at least `gap`, staying between lo and hi. */
function spread(positions, gap, lo, hi) {
  const order = positions.map((_, i) => i).sort((a, b) => positions[a] - positions[b]);
  const out = [];
  order.forEach((i, k) => { out[k] = Math.max(positions[i], k ? out[k - 1] + gap : lo); });
  for (let k = out.length - 1; k >= 0; k--) out[k] = Math.min(out[k], k === out.length - 1 ? hi : out[k + 1] - gap);
  return positions.map((_, i) => out[order.indexOf(i)]);
}

const axis = (title, extra = {}) => ({
  title: { text: title, font: { size: 12, color: MUTED }, standoff: 8 }, fixedrange: true, zeroline: false,
  gridcolor: GRID, tickfont: { size: 12, color: MUTED }, ...extra });
const layout = (width, height, margin, extra) => ({
  width, height, margin: { pad: 0, ...margin }, font: { family: FONT, size: 12, color: MUTED },
  paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', showlegend: false, dragmode: false,
  hovermode: 'closest', hoverlabel: { align: 'left', bgcolor: '#26282e', bordercolor: '#4a4d55',
    font: { family: FONT, size: 13, color: TEXT } }, ...extra });
const vertical = (x, color = 'rgba(255,255,255,.45)') => ({
  type: 'line', x0: x, x1: x, y0: 0, y1: 1, yref: 'paper', line: { color, width: 1, dash: 'dot' }, layer: 'below' });

// An editor field. With a single option it is shown disabled, together with the reason.
const field = (name, options, why) => ({ name, options, why });
const swatch = (color, text, kind = 'box') => `<span class="key"><i class="${kind}" style="--c:${color}"></i>${text}</span>`;
const NO_DRIVERS = '没有选择车手。请在上方“车手”里至少选一位。';
const driverScope = state => !state.drivers ? '' : ` · 已选 ${state.drivers.length} 位车手`;

// ------------------------------------------------------------------ 1. championship

function pointsTile(kind) {
  const isDriver = kind === 'driver';
  const table = isDriver ? DATA.points : DATA.teamPoints;
  const order = isDriver ? DATA.driverOrder : DATA.teamOrder;
  const nameOf = (id, narrow) => isDriver ? label(id, narrow) : team(id).name;
  const colorOf = id => team(isDriver ? DATA.drivers[id].team : id).color;
  return {
    title: isDriver ? '车手积分走势' : '车队积分走势', cols: isDriver ? 36 : 24, body: () => 470, minBody: () => 260,
    sources: [isDriver ? 'driverStandings' : 'constructorStandings', 'races'],
    fields: {
      type: field('图表类型', { line: '折线', step: '阶梯线', dots: '折线加数据点' }),
      x: field('横轴', { round: '分站轮次' }, '积分按分站公布，横轴固定为轮次。'),
      metric: field('指标', { total: '累计积分', round: '单站得分', gap: '与榜首分差' }),
      agg: field('统计方式', { official: '官方累计' }, '沿用官方积分，不能改成平均或求和。'),
      sort: field('排序', { points: '按年度积分' }, '标签顺序就是积分排名。'),
      format: field('数字格式', { int: '整数' }, '积分都是整数。'),
      labels: field('线端标签', { all: '全部显示', top: '前 5 名', none: '不显示' })
    },
    scope: state => `全季 ${LAST} 站，含冲刺赛积分` + (isDriver ? driverScope(state) : ''),

    model(state, config) {
      const ids = order.filter(id => !isDriver || picked(state, id));
      const leader = ROUNDS.map((_, i) => Math.max(...order.map(id => table[id][i] ?? 0)));
      const value = (id, i) => {
        const points = table[id][i];
        if (points == null) return null;                   // before the driver's first race
        if (config.metric === 'round') return points - (i ? table[id][i - 1] ?? 0 : 0);
        return config.metric === 'gap' ? points - leader[i] : points;
      };
      const rows = ids.flatMap(id => ROUNDS.map((round, i) => ({
        round, circuit: race(round).short, [isDriver ? 'driver' : 'team']: isDriver ? DATA.drivers[id].name : team(id).name,
        points_total: table[id][i], points_round: table[id][i] == null ? null : table[id][i] - (i ? table[id][i - 1] ?? 0 : 0),
        gap_to_leader: table[id][i] == null ? null : table[id][i] - leader[i] })));
      return {
        ids, value, rows, empty: ids.length ? '' : NO_DRIVERS,
        legend: (isDriver ? '<span class="key"><i class="line"></i>队内积分较高者</span><span class="key"><i class="line dashed"></i>其队友</span>' : '')
          + `<span>竖线：${raceName(state.race)}</span>`
      };
    },

    figure({ ids, value }, width, height, state, config) {
      const narrow = width < 520, margin = { l: 46, t: 12, b: 44 };
      const final = id => value(id, LAST - 1);
      let marked = config.labels === 'none' ? [] : config.labels === 'top' ? ids.slice(0, 5) : ids;
      marked = marked.slice(0, Math.floor((height - margin.t - margin.b) / 15));     // only as many as fit
      const text = id => `${nameOf(id, narrow)} <b>${config.metric === 'total' ? final(id) : signed(final(id))}</b>`;
      margin.r = marked.length ? widest(marked.map(id => text(id).replace(/<\/?b>/g, '')), 12) + 34 : 12;
      const all = ids.flatMap(id => ROUNDS.map((_, i) => value(id, i))).filter(v => v != null);
      const top = Math.max(1, ...all) * 1.03, low = Math.min(0, ...all) * 1.03, plot = height - margin.t - margin.b;
      const toPixel = v => (top - v) / (top - low) * plot;
      const wanted = marked.map(id => toPixel(final(id)));
      const placed = spread(wanted, 15, 4, plot - 2);
      return {
        data: ids.map(id => ({
          x: ROUNDS, y: ROUNDS.map((_, i) => value(id, i)), name: nameOf(id),
          mode: config.type === 'dots' ? 'lines+markers' : 'lines', marker: { size: 5 },
          line: { color: colorOf(id), width: order.indexOf(id) < 5 ? 2.4 : 1.6,
            dash: isDriver ? DASH[mateIndex(id)] : 'solid', shape: config.type === 'step' ? 'hv' : 'linear' },
          customdata: ROUNDS.map((n, i) => [race(n).short, table[id][i],
            table[id][i] == null ? '' : signed(table[id][i] - (i ? table[id][i - 1] ?? 0 : 0))]),
          hovertemplate: `<b>${nameOf(id)}</b><br>第 %{x} 站 %{customdata[0]}<br>累计 %{customdata[1]} 分，本站 %{customdata[2]}<extra></extra>`
        })),
        layout: layout(width, height, margin, {
          hoverdistance: 30, shapes: [vertical(state.race)],
          xaxis: axis('分站轮次', { range: [.6, LAST + .15], tick0: 1, dtick: (width - margin.l - margin.r) / LAST > 20 ? 1 : 3, showgrid: false }),
          yaxis: axis(this.fields.metric.options[config.metric], { range: [low, top], tickformat: 'd' }),
          annotations: marked.map((id, k) => ({         // direct labels with a thin leader line
            x: LAST, y: final(id), text: text(id), ax: 20, ay: placed[k] - wanted[k], xanchor: 'left', showarrow: true,
            arrowhead: 0, arrowwidth: 1, arrowcolor: colorOf(id), font: { size: 12, color: readable(colorOf(id)) } }))
        })
      };
    }
  };
}

// ------------------------------------------------------------------ 2. grid vs finish

const gridTile = {
  title: '发车位与完赛名次', cols: 60, quick: 'metric', sources: ['results', 'races'],
  body: (state, config, row = 25) => config.metric === 'matrix' ? 54 + 23 * row : 96 + row * Math.max(3, DATA.driverOrder.filter(id => picked(state, id)).length),
  minBody: (state, config) => gridTile.body(state, config, 17),
  fields: {
    type: field('图表类型', { heat: '热力图' }, '每格对应一个车手和一场比赛，只适合热力图。'),
    x: field('横轴', { round: '分站' }, '横轴由“指标”决定：分布视图用发车位，其他视图用分站。'),
    metric: field('指标', { move: '名次变化', grid: '发车位', finish: '完赛名次', matrix: '发车位与完赛名次分布' }),
    agg: field('统计方式', { each: '逐场数值' }, '每格是一场比赛的官方结果，没有聚合。分布视图统计次数。'),
    sort: field('车手排序', { points: '按年度积分', team: '按车队', move: '按平均名次变化' }),
    format: field('数字格式', { int: '整数' }, '名次都是整数。'),
    labels: field('格内数字', { on: '显示', off: '隐藏' })
  },
  scope: (state, config) => `全季 ${LAST} 站正赛` + (config.metric === 'matrix' ? '，格内是出现次数' : config.metric === 'move' ? '，格内是“发车位→完赛名次”' : '') + driverScope(state),

  model(state, config) {
    let ids = DATA.driverOrder.filter(id => picked(state, id));
    const entries = id => ROUNDS.map(n => ENTRY.get(`${n}|${id}`)).filter(Boolean);
    const average = id => { const done = entries(id).filter(r => r.classified); return done.length ? sum(done.map(r => r.grid - r.finish)) / done.length : -99; };
    if (config.sort === 'team') ids.sort((a, b) => DATA.teamOrder.indexOf(DATA.drivers[a].team) - DATA.teamOrder.indexOf(DATA.drivers[b].team));
    if (config.sort === 'move') ids.sort((a, b) => average(b) - average(a));
    const races = ids.flatMap(entries);
    const rows = races.map(r => ({ round: r.round, circuit: race(r.round).short, driver: DATA.drivers[r.driver].name,
      team: team(r.team).name, grid: r.grid, finish: r.classified ? r.finish : null, status: r.status,
      positions_gained: r.classified ? r.grid - r.finish : null, points: r.points }));
    if (config.metric !== 'matrix') {
      const moves = [-10, -5, 0, 5, 10];
      return { ids, rows, empty: ids.length ? '' : NO_DRIVERS, legend: (config.metric === 'move'
        ? '<span>名次变化</span>' + moves.map(v => swatch(moveColor(v), v === -10 ? '−10 或更多' : v === 10 ? '+10 或更多' : signed(v) || '0')).join('')
        : swatch(RANKS[0][1], '靠前') + swatch(RANKS[1][1], '靠后')) + swatch('#1e1f24', '退：未取得完赛名次')
        + `<span>白框：${raceName(state.race)}</span>` };
    }
    // Distribution view: how often did grid slot x end in finishing position y?
    const counts = new Map();
    for (const r of races) {
      const key = `${r.grid}|${r.classified ? r.finish : 0}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return { ids, counts, empty: ids.length ? '' : NO_DRIVERS, legend: '<span>白框：名次没有变化</span><span>白框右上方：名次上升</span><span>白框左下方：名次下降</span>',
      rows: [...counts].map(([key, count]) => ({ grid: +key.split('|')[0], finish: +key.split('|')[1] || null, count }))
        .sort((a, b) => a.grid - b.grid || (a.finish ?? 99) - (b.finish ?? 99)) };
  },

  // Below these widths the tile scrolls sideways instead of shrinking the numbers.
  minWidth: config => config.metric === 'matrix' ? 700 : 1210,
  sticky: (model, config, narrow) => config.metric === 'matrix' ? null : model.ids.map(id => label(id, narrow)),

  figure(model, width, height, state, config, narrow) {
    if (config.metric === 'matrix') return matrix(model, width, height, config);
    const { ids } = model, margin = { l: narrow ? 46 : 92, r: 58, t: 84, b: 6 };
    const cell = (id, n) => ENTRY.get(`${n}|${id}`);
    const grid = pick => ids.map(id => ROUNDS.map(n => { const r = cell(id, n); return r ? pick(r) : null; }));
    const text = r => config.metric === 'grid' ? `${r.grid}` : config.metric === 'finish' ? (r.classified ? `${r.finish}` : '退')
      : `${r.grid}→${r.classified ? r.finish : '退'}`;
    const info = r => `<b>${lastName(r.driver)}</b> · ${raceName(r.round)}<br>` + (r.classified
      ? `第 ${r.grid} 位发车，第 ${r.finish} 位完赛（${signed(r.grid - r.finish) || '不变'}）<br>${STATUS[r.status]}，${r.points} 分`
      : `第 ${r.grid} 位发车，${r.status === 'Lapped' ? '圈数不足，没有名次' : STATUS[r.status]}（完成 ${r.laps} 圈）`);
    const ordered = ids.map((_, i) => i), isOut = r => !r.classified && config.metric !== 'grid';
    const heat = (z, colorscale, zmin, zmax) => ({ type: 'heatmap', x: ROUNDS, y: ordered, z, zmin, zmax, colorscale, xgap: 2, ygap: 2,
      showscale: false, hoverongaps: false, text: grid(text).map(row => row.map(t => t ?? '')), texttemplate: config.labels === 'on' ? '%{text}' : '', textfont: { size: 12, color: TEXT },
      customdata: grid(info), hovertemplate: '%{customdata}<extra></extra>' });
    return {
      data: [
        config.metric === 'move' ? heat(grid(r => isOut(r) ? null : r.grid - r.finish), MOVES, -12, 12)
          : heat(grid(r => isOut(r) ? null : r[config.metric]), RANKS, 1, 22),
        heat(grid(r => isOut(r) ? 0 : null), [[0, '#1e1f24'], [1, '#1e1f24']], 0, 1)        // no classified finish
      ],
      layout: layout(width, height, margin, {
        xaxis: axis('', { side: 'top', range: [.5, LAST + .5], tickvals: ROUNDS, ticktext: ROUNDS.map(n => `${n} ${race(n).short}`), tickangle: -45, showgrid: false }),
        yaxis: axis('', { range: [ids.length - .5, -.5], tickvals: ordered, ticktext: ids.map(id => label(id, narrow) + ' '), showgrid: false, tickfont: { size: 12, color: TEXT } }),
        shapes: [{ type: 'rect', x0: state.race - .5, x1: state.race + .5, y0: -.5, y1: ids.length - .5, line: { color: 'rgba(255,255,255,.8)', width: 1.5 } }]
      })
    };
  }
};
const MOVES = [[0, LOSS], [.5, EVEN], [1, GAIN]], RANKS = [[0, '#2f6f95'], [1, '#24262b']];
const moveColor = v => v < 0 ? mix(EVEN, LOSS, Math.min(1, -v / 12)) : mix(EVEN, GAIN, Math.min(1, v / 12));

function matrix({ counts }, width, height, config) {
  const size = Math.max(...DATA.table.map(r => r.grid)), slots = Array.from({ length: size }, (_, i) => i + 1);
  const finishes = [...slots.slice(0, 22), 0];             // 0 = no classified finish, drawn as the last row
  const z = finishes.map(f => slots.map(g => counts.get(`${g}|${f}`) ?? null));
  return {
    data: [{ type: 'heatmap', x: slots, y: finishes.map((_, i) => i + 1), z, xgap: 2, ygap: 2, zmin: 0, zmax: Math.max(4, ...counts.values()) * .8,
      colorscale: [[0, '#24262b'], [1, '#2f7fb0']], showscale: false, hoverongaps: false, texttemplate: config.labels === 'on' ? '%{z}' : '',
      textfont: { size: 12, color: TEXT }, customdata: finishes.map(f => slots.map(() => f ? `第 ${f} 位完赛` : '未取得完赛名次')),
      hovertemplate: '第 %{x} 位发车，%{customdata}：%{z} 次<extra></extra>' }],
    layout: layout(width, height, { l: 62, r: 6, t: 48, b: 6 }, {
      xaxis: axis('发车位', { side: 'top', range: [.5, size + .5], tickvals: slots, showgrid: false }),
      yaxis: axis('完赛名次', { range: [23.5, .5], tickvals: finishes.map((_, i) => i + 1), ticktext: finishes.map(f => f || '未完赛'), showgrid: false }),
      shapes: slots.slice(0, 22).map(i => ({ type: 'rect', x0: i - .5, x1: i + .5, y0: i - .5, y1: i + .5, line: { color: 'rgba(255,255,255,.5)', width: 1 } }))
    })
  };
}

// ------------------------------------------------------------------ 3. qualifying vs race pace

const paceTile = {
  title: '排位速度与正赛速度', cols: 34, body: () => 480, minBody: () => 300, quick: 'agg', sources: ['qualifying', 'laps', 'race_control'],
  fields: {
    type: field('图表类型', { lines: '散点加队友连线', dots: '散点' }),
    x: field('横轴', { quali: '排位差距' }, '两轴要用同一口径，对角线才有意义。'),
    metric: field('纵轴指标', { pace: '正赛速度差距' }, '两轴要用同一口径，对角线才有意义。'),
    agg: field('统计范围', { season: '全季中位数', race: '所选分站' }),
    sort: field('排序', { none: '不适用' }, '散点图没有排列顺序。'),
    format: field('数字格式', { d2: '两位小数', d1: '一位小数', d3: '三位小数' }),
    labels: field('标签', { name: '姓氏', code: '三字代码', none: '不显示' })
  },
  scope: (state, config) => (config.agg === 'season' ? '全季中位数，每站最快车手为 0%' : `${raceName(state.race)}，最快车手为 0%`) + driverScope(state),

  model(state, config) {
    const season = config.agg === 'season', points = [];
    for (const id of DATA.driverOrder.filter(d => picked(state, d))) {
      const own = DATA.table.filter(r => r.driver === id && (season || r.round === state.race));
      if (!own.length || (season && own.length < 5)) continue;            // too few races for a season median
      const quali = own.map(r => r.quali).filter(v => v != null), pace = own.map(r => r.pace).filter(v => v != null);
      if (quali.length && pace.length) points.push({ id, team: season ? DATA.drivers[id].team : own[0].team,
        x: median(quali), y: median(pace), nq: quali.length, nr: pace.length });
    }
    return {
      points, empty: points.length ? '' : state.drivers && !state.drivers.length ? NO_DRIVERS : '所选车手在这个范围内没有可用的排位或正赛速度。',
      legend: '<span class="key"><i class="dot"></i>队内积分较高者</span><span class="key"><i class="dot diamond"></i>其队友</span><span>连线：同队车手</span>',
      rows: points.map(p => ({ driver: DATA.drivers[p.id].name, team: team(p.team).name, scope: season ? 'season median' : `round ${state.race}`,
        quali_gap_pct: +p.x.toFixed(4), race_pace_gap_pct: +p.y.toFixed(4), quali_sessions: p.nq, races_with_pace: p.nr }))
    };
  },

  figure({ points }, width, height, state, config) {
    const margin = { l: 56, r: 12, t: 12, b: 48 }, most = Math.max(.5, ...points.flatMap(p => [p.x, p.y]));
    const low = -most * .05, high = most * 1.12, digits = +config.format[1];
    const px = v => margin.l + (v - low) / (high - low) * (width - margin.l - margin.r);
    const py = v => margin.t + (high - v) / (high - low) * (height - margin.t - margin.b);
    const mates = config.type === 'dots' ? [] : Object.values(Object.groupBy(points, p => p.team)).filter(g => g.length === 2);
    const labels = config.labels === 'none' ? [] : placeLabels(
      points.map(p => ({ x: px(p.x), y: py(p.y), text: label(p.id, config.labels === 'code' || width < 480), color: readable(team(p.team).color) })),
      [...mates.map(pair => pair.map(p => [px(p.x), py(p.y)])), [[px(low), py(low)], [px(high), py(high)]]], [margin.l, margin.t, width - margin.r, height - margin.b]);
    return {
      data: [
        ...mates.map(pair => ({ x: pair.map(p => p.x), y: pair.map(p => p.y), mode: 'lines', hoverinfo: 'skip', line: { color: mix(team(pair[0].team).color, CARD, .35), width: 1.5 } })),
        { x: points.map(p => p.x), y: points.map(p => p.y), mode: 'markers', marker: { size: 10, color: points.map(p => team(p.team).color),
          symbol: points.map(p => SYMBOL[mateIndex(p.id)]), line: { color: CARD, width: 1 } },
        customdata: points.map(p => `<b>${lastName(p.id)}</b> · ${team(p.team).name}<br>排位慢 ${p.x.toFixed(digits)}%，正赛慢 ${p.y.toFixed(digits)}%`
          + (config.agg === 'season' ? `<br>${p.nq} 场排位，${p.nr} 场正赛` : '')), hovertemplate: '%{customdata}<extra></extra>' }
      ],
      layout: layout(width, height, margin, {
        xaxis: axis('排位差距（%），越靠左越快', { range: [low, high], ticksuffix: '%', nticks: 7 }),
        yaxis: axis('正赛速度差距（%），越靠下越快', { range: [low, high], ticksuffix: '%', nticks: 7 }),
        shapes: [{ type: 'line', x0: low, y0: low, x1: high, y1: high, line: { color: 'rgba(255,255,255,.35)', width: 1, dash: 'dot' }, layer: 'below' }],
        annotations: [
          ...labels.map(({ dx, dy, text, color, anchor, far }, i) => ({ x: points[i].x, y: points[i].y, text, font: { size: 12, color }, xanchor: anchor,
            ...(far ? { showarrow: true, ax: dx, ay: dy, arrowhead: 0, arrowwidth: 1, arrowcolor: color, standoff: 6 } : { showarrow: false, xshift: dx, yshift: -dy }) })),
          { xref: 'paper', yref: 'paper', x: 0.01, y: .99, xanchor: 'left', yanchor: 'top', text: '线上方：正赛比排位差距大', showarrow: false, font: { size: 12, color: MUTED } },
          { xref: 'paper', yref: 'paper', x: .99, y: .02, xanchor: 'right', yanchor: 'bottom', text: '线下方：正赛比排位差距小', showarrow: false, font: { size: 12, color: MUTED } }
        ]
      })
    };
  }
};

/** Put each label where it overlaps nothing: near its marker, or further away with a leader line. */
function placeLabels(items, lines, [left, top, right, bottom]) {
  const taken = items.map(p => [p.x - 7, p.y - 7, p.x + 7, p.y + 7]);      // markers and connecting lines are obstacles
  for (const [[x0, y0], [x1, y1]] of lines) {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 6);
    for (let i = 1; i < steps; i++) { const x = x0 + (x1 - x0) * i / steps, y = y0 + (y1 - y0) * i / steps; taken.push([x - 2, y - 2, x + 2, y + 2]); }
  }
  const spots = [[11, 0], [-11, 0], [0, -16], [0, 16]];
  for (const r of [18, 28, 40, 54]) for (let k = 0; k < 16; k++) spots.push([Math.round(r * Math.cos(k * Math.PI / 8)), Math.round(r * Math.sin(k * Math.PI / 8))]);
  const crowd = p => items.filter(q => Math.hypot(p.x - q.x, p.y - q.y) < 50).length, out = [];
  for (const p of [...items].sort((a, b) => crowd(b) - crowd(a))) {         // most crowded points choose first
    const w = textWidth(p.text) + 2, anchor = dx => dx > 4 ? 'left' : dx < -4 ? 'right' : 'center';
    const box = ([dx, dy]) => { const x = p.x + dx - { left: 0, right: w, center: w / 2 }[anchor(dx)]; return [x, p.y + dy - 8, x + w, p.y + dy + 8]; };
    const cost = spot => {
      const b = box(spot), overlap = sum(taken.map(a => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))));
      return overlap * 4 + Math.hypot(...spot) + (b[0] < left || b[2] > right || b[1] < top || b[3] > bottom ? 1e4 : 0);
    };
    const best = spots.reduce((a, spot) => cost(spot) < cost(a) ? spot : a);
    taken.push(box(best));
    out[items.indexOf(p)] = { text: p.text, color: p.color, dx: best[0], dy: best[1], anchor: anchor(best[0]), far: Math.hypot(...best) > 17 };
  }
  return out;
}

// ------------------------------------------------------------------ team-mates

const matesTile = {
  title: '队友对比', cols: 26, body: () => 480, minBody: () => 340, quick: 'metric', sources: ['qualifying', 'results', 'laps'],
  fields: {
    type: field('图表类型', { bars: '对向条形图' }, '一队两位车手，左右对照最直接。'),
    x: field('横轴', { value: '胜出场次或速度差' }, '横轴随“指标”变化。'),
    metric: field('指标', { wins: '胜出场次', gap: '中位速度差' }),
    agg: field('统计方式', { season: '全季' }, '单站只有一次对比，按全季统计才有意义。'),
    sort: field('排序', { points: '按车队积分', margin: '按排位差距' }),
    format: field('数字格式', { d2: '两位小数', d1: '一位小数', d3: '三位小数' }),
    labels: field('数字标签', { on: '显示', off: '隐藏' })
  },
  scope: (state, config) => (config.metric === 'wins' ? '全季胜出场次' : '全季中位差，条形伸向较快的车手') + '，搭档满 18 站的组合' + driverScope(state),

  model(state, config) {
    const pairs = DATA.teammates.filter(p => p.races >= 18 && (picked(state, p.driver_a) || picked(state, p.driver_b))).map(p => {
      // The driver with more championship points goes on the left.
      const swap = DATA.driverOrder.indexOf(p.driver_a) > DATA.driverOrder.indexOf(p.driver_b), s = swap ? -1 : 1;
      return { team: p.team_id, a: swap ? p.driver_b : p.driver_a, b: swap ? p.driver_a : p.driver_b, races: p.races,
        quali: swap ? [p.quali_b, p.quali_a] : [p.quali_a, p.quali_b], race: swap ? [p.race_b, p.race_a] : [p.race_a, p.race_b],
        qualiGap: p.quali_gap_pct * s, raceGap: p.pace_gap_pct * s };
    });
    pairs.sort((x, y) => config.sort === 'margin' ? Math.abs(y.qualiGap) - Math.abs(x.qualiGap) : DATA.teamOrder.indexOf(x.team) - DATA.teamOrder.indexOf(y.team));
    return { pairs, empty: pairs.length ? '' : state.drivers && !state.drivers.length ? NO_DRIVERS : '所选车手没有搭档满 18 站的队友。',
      legend: swatch('#b9bbc0', '上：排位') + swatch('#6b6d74', '下：正赛'),
      rows: pairs.map(p => ({ team: team(p.team).name, driver_a: DATA.drivers[p.a].name, driver_b: DATA.drivers[p.b].name, races: p.races,
        quali_wins_a: p.quali[0], quali_wins_b: p.quali[1], race_wins_a: p.race[0], race_wins_b: p.race[1],
        quali_gap_pct_a_minus_b: p.qualiGap, race_pace_gap_pct_a_minus_b: p.raceGap })) };
  },

  figure({ pairs }, width, height, state, config) {
    const wins = config.metric === 'wins', names = [pairs.map(p => lastName(p.a)), pairs.map(p => lastName(p.b))];
    const margin = { l: widest(names[0]) + 14, r: widest(names[1]) + 14, t: 8, b: 44 }, digits = +config.format[1];
    const bars = (kind, offset, shade) => [0, 1].map(side => {
      const value = p => wins ? p[kind][side] : Math.max(0, (side ? 1 : -1) * p[kind + 'Gap']);    // the slower side stays empty
      return { type: 'bar', orientation: 'h', width: .34, y: pairs.map((_, i) => i + offset), x: pairs.map(p => (side ? 1 : -1) * value(p)),
        marker: { color: pairs.map(p => mix(team(p.team).color, CARD, shade)) }, textposition: 'outside', constraintext: 'none', cliponaxis: false,
        text: pairs.map(p => config.labels === 'off' ? '' : wins ? `${value(p)}` : value(p) ? `${value(p).toFixed(digits)}%` : ''), textfont: { size: 12, color: TEXT },
        customdata: pairs.map(p => `<b>${team(p.team).name}</b> · ${kind === 'quali' ? '排位' : '正赛'}<br>` + (wins
          ? `${lastName(p.a)} ${p[kind][0]}–${p[kind][1]} ${lastName(p.b)}` : `${lastName(p[kind + 'Gap'] < 0 ? p.a : p.b)} 快 ${Math.abs(p[kind + 'Gap']).toFixed(digits)}%`)),
        hovertemplate: '%{customdata}<extra></extra>' };
    });
    const most = Math.max(...pairs.flatMap(p => wins ? [...p.quali, ...p.race] : [Math.abs(p.qualiGap), Math.abs(p.raceGap)])) * (wins ? 1.14 : 1.3);
    const ticks = wins ? [-20, -10, 0, 10, 20] : [-1, -.5, 0, .5, 1];
    return {
      data: [...bars('quali', -.19, 0), ...bars('race', .19, .45)],
      layout: layout(width, height, margin, {
        bargap: 0, barmode: 'overlay',
        xaxis: axis(wins ? '胜出场次' : '较快一方的优势（%）', { range: [-most, most], tickvals: ticks, ticktext: ticks.map(v => `${Math.abs(v)}${wins ? '' : '%'}`) }),
        yaxis: axis('', { range: [pairs.length - .5, -.5], tickvals: [], showgrid: false }),
        shapes: [{ type: 'line', x0: 0, x1: 0, y0: 0, y1: 1, yref: 'paper', line: { color: 'rgba(255,255,255,.4)', width: 1 } }],
        annotations: pairs.flatMap((p, i) => [0, 1].map(side => ({ xref: 'paper', x: side, y: i, xanchor: side ? 'left' : 'right', xshift: side ? 8 : -8,
          text: names[side][i], showarrow: false, font: { size: 12, color: TEXT } })))
      })
    };
  }
};

// ------------------------------------------------------------------ 4. tyre strategy

/** Lap ranges under red flag, safety car or VSC, read from the race winner's lap flags. */
function trackStatus(round) {
  const winner = DATA.table.find(r => r.round === round && r.finish === 1), ranges = [];
  DATA.laps[round][winner.driver].f.forEach((flag, i) => {
    const status = TRACK.find(([bit]) => flag & bit), open = ranges.at(-1);
    if (!status) return;
    if (open?.name === status[1] && open.end === i) open.end = i + 1;
    else ranges.push({ name: status[1], short: status[2], start: i + 1, end: i + 1 });
  });
  return ranges;
}

const tyresTile = {
  title: '轮胎策略', cols: 60, sources: ['stints', 'laps', 'race_control'],
  minBody: state => tyresTile.body(state, null, 17),
  body: (state, config, row = 25) => 76 + row * (1 + Math.max(3, DATA.table.filter(r => r.round === state.race && r.stints.length && picked(state, r.driver)).length)),
  fields: {
    type: field('图表类型', { bars: '条形时间线' }, '每一段轮胎都有起止圈，只适合时间线。'),
    x: field('横轴', { lap: '圈数' }, '轮胎段按圈记录，横轴固定为圈数。'),
    metric: field('指标', { compound: '轮胎种类' }, '颜色只表示胎种，与车队颜色无关。'),
    agg: field('统计方式', { each: '逐段' }, '每一条就是一段轮胎，没有聚合。'),
    sort: field('车手排序', { finish: '按完赛名次', grid: '按发车位', team: '按车队' }),
    format: field('数字格式', { int: '整数' }, '圈数都是整数。'),
    labels: field('条内标签', { full: '胎种和圈数', laps: '仅圈数', none: '不显示' })
  },
  scope: state => `${raceName(state.race)}，共 ${race(state.race).laps} 圈` + driverScope(state),

  model(state, config) {
    const all = DATA.table.filter(r => r.round === state.race && picked(state, r.driver));
    const cars = all.filter(r => r.stints.length), absent = all.filter(r => !r.stints.length);
    const by = { finish: r => r.finish, grid: r => r.grid, team: r => DATA.teamOrder.indexOf(r.team) * 100 + r.finish }[config.sort];
    cars.sort((a, b) => by(a) - by(b));
    const used = Object.keys(TYRES).filter(t => cars.some(r => r.stints.some(s => s[0] === t)));
    const status = trackStatus(state.race), periods = TRACK.filter(t => t[1] !== t[2] && status.some(s => s.name === t[1]));
    return {
      cars, used, status,
      empty: cars.length ? '' : state.drivers && !state.drivers.length ? NO_DRIVERS : '所选车手没有参加这一站正赛。',
      legend: used.map(t => swatch(TYRES[t].color, `${TYRES[t].name}`)).join('') + (status.length ? periods.map(t => `<span>${t[2]}：${t[1]}</span>`).join('') : '<span>全场没有安全车、虚拟安全车或红旗</span>')
        + (absent.length ? `<span>未发车：${absent.map(r => lastName(r.driver)).join('、')}</span>` : ''),
      rows: cars.flatMap(r => r.stints.map(([compound, start, end, age], i) => ({ round: state.race, circuit: race(state.race).short, driver: DATA.drivers[r.driver].name,
        team: team(r.team).name, finish: r.classified ? r.finish : null, stint: i + 1, compound, lap_start: start, lap_end: end, laps: end - start + 1, tyre_age_at_start: age })))
    };
  },

  figure({ cars, used, status }, width, height, state, config) {
    const narrow = width < 560, laps = race(state.race).laps;
    const names = ['赛道状态', ...cars.map(r => `${r.classified ? r.finish : '退'}  ${label(r.driver, narrow)}`)];
    const margin = { l: widest(names) + 14, r: 10, t: 6, b: 44 }, perLap = (width - margin.l - margin.r) / laps;
    const fits = (text, n) => textWidth(text) + 6 <= n * perLap ? text : '';
    const bar = (rows, extra) => ({ type: 'bar', orientation: 'h', width: .74, base: rows.map(r => r.start - 1), x: rows.map(r => r.end - r.start + 1), y: rows.map(r => r.y),
      text: rows.map(r => r.text), textposition: 'inside', insidetextanchor: 'middle', textangle: 0, constraintext: 'none', cliponaxis: true,
      customdata: rows.map(r => r.info), hovertemplate: '%{customdata}<extra></extra>', ...extra });
    const neutral = status.map((s, i, list) => {
      const inside = fits(s.short, s.end - s.start + 1), free = (list[i + 1]?.start ?? laps) - s.end - 1;
      return { ...s, y: 0, inside, text: inside || fits(s.short, free), info: `<b>${s.name}</b><br>冠军的第 ${s.start}–${s.end} 圈` };
    });
    return {
      data: [bar(neutral, { marker: { color: '#8b8e96' }, textposition: neutral.map(s => s.inside ? 'inside' : 'outside'),
          insidetextfont: { size: 12, color: '#101114' }, outsidetextfont: { size: 12, color: MUTED } }),
        ...used.map(t => bar(cars.flatMap((r, i) => r.stints.filter(s => s[0] === t).map(([, start, end, age]) => {
          const n = end - start + 1, full = config.labels === 'full' ? `${TYRES[t].short} ${n}` : config.labels === 'laps' ? `${n}` : '';
          return { start, end, y: i + 1, text: fits(full, n) || (config.labels === 'full' ? fits(TYRES[t].short, n) : ''),
            info: `<b>${lastName(r.driver)}</b> · ${TYRES[t].name}<br>第 ${start}–${end} 圈，共 ${n} 圈<br>${age ? `装上时已用 ${age} 圈` : '全新轮胎'}` };
        })), { marker: { color: TYRES[t].color, line: { color: CARD, width: 1.5 } }, textfont: { size: 12, color: TYRES[t].ink } }))],
      layout: layout(width, height, margin, {
        barmode: 'overlay', bargap: 0,
        xaxis: axis('圈数', { range: [0, laps], nticks: narrow ? 6 : 14, tickformat: 'd' }),
        yaxis: axis('', { range: [names.length - .5, -.5], tickvals: names.map((_, i) => i), ticktext: names.map(n => n + ' '), showgrid: false, tickfont: { size: 12, color: TEXT } }),
        shapes: status.map(s => ({ type: 'rect', x0: s.start - 1, x1: s.end, y0: 0, y1: 1, yref: 'paper', fillcolor: 'rgba(255,255,255,.07)', line: { width: 0 }, layer: 'below' }))
      })
    };
  }
};

// ------------------------------------------------------------------ 5. lap time trace

/** The two drivers to compare; falls back to another starter if the chosen one missed the race. */
function duelists(state) {
  const starters = raceDrivers(state.race);
  const a = starters.includes(state.a) ? state.a : starters.find(id => id !== state.b);
  const b = starters.includes(state.b) && state.b !== a ? state.b : starters.find(id => id !== a);
  return [a, b];
}
const raceDrivers = round => DATA.table.filter(r => r.round === round && r.laps > 0 && DATA.laps[round][r.driver]).sort((x, y) => x.finish - y.finish).map(r => r.driver);

const traceTile = {
  title: '逐圈圈速对比', cols: 60, body: () => 500, minBody: () => 340, duel: true, sources: ['laps', 'race_control', 'pit'],
  fields: {
    type: field('图表类型', { line: '折线', dots: '折线加数据点', scatter: '散点' }),
    x: field('横轴', { lap: '圈数' }, '逐圈对比，横轴固定为圈数。'),
    metric: field('指标', { time: '圈速', field: '与同圈全场中位数之差' }),
    agg: field('统计方式', { each: '逐圈数值' }, '逐圈显示，不做平滑或平均。'),
    sort: field('排序', { lap: '按圈数' }, '时间顺序不能改变。'),
    format: field('数字格式', { d3: '三位小数', d2: '两位小数', d1: '一位小数' }),
    labels: field('进站标记', { on: '显示', off: '隐藏' })
  },
  scope: state => `${raceName(state.race)}，只保留有效圈。车手由本图的选择框决定，不受上方车手筛选影响`,

  model(state) {
    const ids = duelists(state), laps = DATA.laps[state.race], n = race(state.race).laps;
    const at = (id, lap) => ({ time: laps[id].t[lap - 1] == null ? null : laps[id].t[lap - 1] / 1000, flag: laps[id].f[lap - 1] ?? 0 });
    const reasons = flag => FLAGS.filter(([bit]) => flag & bit).map(([, name]) => name).join('|');
    const rows = Array.from({ length: n }, (_, i) => {
      const [a, b] = ids.map(id => at(id, i + 1)), ok = [a, b].map(l => l.time != null && !l.flag);
      const field = median(Object.values(laps).map(l => l.t[i] != null && !l.f[i] ? l.t[i] / 1000 : null));
      return { lap: i + 1, a_time_s: a.time, a_clean: ok[0], a_excluded_because: reasons(a.flag), b_time_s: b.time, b_clean: ok[1], b_excluded_because: reasons(b.flag),
        b_minus_a_s: ok[0] && ok[1] ? +(b.time - a.time).toFixed(3) : null, field_median_s: field == null ? null : +field.toFixed(3) };
    });
    const gaps = rows.map(r => r.b_minus_a_s).filter(v => v != null), gap = median(gaps), [a, b] = ids.map(lastName);
    const faster = gap >= 0 ? a : b;
    return {
      ids, rows, status: trackStatus(state.race), empty: rows.some(r => r.a_clean || r.b_clean) ? '' : '两位车手在这一站都没有有效圈。',
      note: gaps.length ? `两人都有效的 ${gaps.length} 圈里，${a} 更快 ${gaps.filter(v => v > 0).length} 圈，${b} 更快 ${gaps.filter(v => v < 0).length} 圈；按中位数，${faster} 每圈快 ${Math.abs(gap).toFixed(3)} 秒。`
        : '没有两人都有效的圈，无法比较。',
      legend: '<span>空缺：被剔除的圈</span><span>灰色区域：安全车、虚拟安全车或红旗</span>' + '<span class="key"><i class="pit"></i>进站</span>',
      csv: rows.map(r => ({ round: state.race, circuit: race(state.race).short, driver_a: DATA.drivers[ids[0]].name, driver_b: DATA.drivers[ids[1]].name, ...r }))
    };
  },

  figure({ ids, rows, status }, width, height, state, config) {
    const digits = +config.format[1], margin = { l: 62, r: 12, t: 26, b: 44 }, relative = config.metric === 'field';
    const colors = ids.map(id => team(ENTRY.get(`${state.race}|${id}`).team).color);
    // Similar team colours would be confusing here, so the second driver becomes off-white.
    const close = Math.hypot(...rgb(colors[0]).map((v, i) => v - rgb(colors[1])[i])) < 90;
    if (close) colors[1] = '#ececea';
    const value = (r, side) => r[`${side}_clean`] ? r[`${side}_time_s`] - (relative ? r.field_median_s : 0) : null;
    const values = ['a', 'b'].map(side => rows.map(r => value(r, side))), all = values.flat().filter(v => v != null);
    const pad = Math.max(.15, (Math.max(...all) - Math.min(...all)) * .08), low = Math.min(...all) - pad * 2.2, high = Math.max(...all) + pad;
    const step = [.1, .2, .5, 1, 2, 5, 10, 20].find(s => (high - low) / s <= 7) ?? 40;
    const ticks = []; for (let t = Math.ceil(low / step) * step; t <= high; t += step) ticks.push(+t.toFixed(3));
    const show = v => relative ? signed(v, digits) + ' 秒' : lapTime(v, digits);
    const gaps = rows.map(r => r.b_minus_a_s), most = Math.max(.1, ...gaps.map(v => Math.abs(v ?? 0))) * 1.25;
    const pits = ids.flatMap((id, k) => DATA.laps[state.race][id].f.map((flag, i) => flag & PIT_IN ? { lap: i + 1, id, color: colors[k], y: low + pad * (k ? .45 : 1.25) } : null)).filter(Boolean);
    const names = ids.map(lastName), hint = ([a, b]) => `↑ ${a} 更快　↓ ${b} 更快`, head = (text, y, yref, color) => ({ xref: 'paper', x: 0, y, yref, xanchor: 'left', yanchor: 'bottom', text, showarrow: false, font: { size: 12, color } });
    return {
      data: [
        ...ids.map((id, k) => ({ x: rows.map(r => r.lap), y: values[k], name: names[k], mode: config.type === 'line' ? 'lines+markers' : config.type === 'dots' ? 'lines+markers' : 'markers',
          connectgaps: false, line: { color: colors[k], width: 2, dash: k && close ? 'dot' : 'solid' }, marker: { color: colors[k], size: config.type === 'line' ? 3 : 6 },
          customdata: values[k].map(v => v == null ? '' : show(v)), hovertemplate: `${names[k]} %{customdata}<extra></extra>` })),
        { x: config.labels === 'on' ? pits.map(p => p.lap) : [], y: pits.map(p => p.y), mode: 'markers', marker: { symbol: 'triangle-up', size: 9, color: pits.map(p => p.color) },
          customdata: pits.map(p => lastName(p.id)), hovertemplate: '%{customdata} 进站<extra></extra>' },
        { type: 'bar', x: rows.map(r => r.lap), y: gaps, yaxis: 'y2', marker: { color: gaps.map(v => v > 0 ? colors[0] : colors[1]) },
          customdata: gaps.map(v => v == null ? '' : `${v >= 0 ? names[0] : names[1]} 快 ${Math.abs(v).toFixed(digits)} 秒`), hovertemplate: '%{customdata}<extra></extra>' }
      ],
      layout: layout(width, height, margin, {
        hovermode: 'x unified', hoversubplots: 'axis', hoverdistance: 25, bargap: .25,
        xaxis: axis('圈数', { unifiedhovertitle: { text: '第 %{x} 圈' }, spikethickness: 1, spikedash: 'solid', spikecolor: 'rgba(255,255,255,.5)', range: [.2, rows.length + .8], nticks: width < 560 ? 6 : 14, anchor: 'y2', tickformat: 'd' }),
        yaxis: axis(relative ? '与中位数之差' : '圈速', { domain: [.4, 1], range: [low, high], tickvals: ticks, ticktext: ticks.map(t => relative ? signed(t, step < 1 ? 1 : 0) || '0' : lapTime(t, step < 1 ? 1 : 0)) }),
        yaxis2: axis('差距（秒）', { domain: [0, .3], range: [-most, most], nticks: 5, zeroline: true, zerolinecolor: 'rgba(255,255,255,.4)' }),
        shapes: status.map(s => ({ type: 'rect', x0: s.start - .5, x1: s.end + .5, y0: 0, y1: 1, yref: 'paper', fillcolor: 'rgba(255,255,255,.07)', line: { width: 0 }, layer: 'below' })),
        annotations: [
          { ...head(names.map((name, k) => `<span style="color:${readable(colors[k])}">${k && close ? '┄' : '━'} ${name}</span>`).join('　'), 1, 'paper', TEXT), yshift: 4 },
          { ...head(textWidth(hint(names)) < width - margin.l - margin.r ? hint(names) : hint(ids.map(id => label(id, true))), .3, 'paper', MUTED), yshift: 4 }
        ]
      })
    };
  }
};

const CHARTS = { points: pointsTile('driver'), teams: pointsTile('team'), grid: gridTile, pace: paceTile, mates: matesTile, tyres: tyresTile, trace: traceTile };
