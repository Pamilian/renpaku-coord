// 連泊コーデの提案エンジン。画面から独立していて、Node でも読み込める。
(function (root) {
  const COLORS = [
    ['black', '黒', '#26262a', 1], ['white', '白', '#fbfbf8', 1], ['gray', 'グレー', '#9a9ba0', 1],
    ['navy', 'ネイビー', '#27365c', 1], ['beige', 'ベージュ', '#d9c4a0', 1], ['brown', '茶', '#7a5238', 1],
    ['denim', 'デニム', '#55759c', 1], ['khaki', 'カーキ', '#75754c', 1], ['red', '赤', '#c8353b', 0],
    ['pink', 'ピンク', '#eaa3b4', 0], ['orange', 'オレンジ', '#e98436', 0], ['yellow', '黄', '#efc93f', 0],
    ['green', '緑', '#3f8a5c', 0], ['blue', '青', '#3d7fd0', 0], ['purple', '紫', '#8560a8', 0]
  ].map(([id, name, hex, neutral]) => ({ id, name, hex, neutral: !!neutral }));
  const CATS = { top: 'トップス', bottom: 'ボトムス', one: 'ワンピース', outer: '羽織り', shoes: '靴' };
  const SLOTS = ['top', 'bottom', 'one', 'outer', 'shoes'];
  const SCENES = { walk: '街歩き', neat: 'きれいめ', active: 'アクティブ', relax: 'くつろぎ' };
  const TRAITS = { rain: '雨OK', nowrinkle: 'シワになりにくい', bulky: 'かさばる' };
  const SLEEVES = { short: '半袖', long: '長袖', none: '袖無し', mid: '七分丈' };
  const DEFAULT_G = {
    top: [120, 180, 280, 420, 600], bottom: [250, 350, 480, 600, 750], one: [250, 350, 500, 700, 900],
    outer: [150, 350, 650, 1000, 1500], shoes: [350, 600, 750, 950, 1200]
  };
  const LIMIT = { top: 1, one: 1, bottom: 3 }; // 洗濯までに着る回数の目安
  const neutral = Object.fromEntries(COLORS.map(c => [c.id, c.neutral]));

  const weightOf = it => it.weight > 0 ? it.weight : DEFAULT_G[it.cat][it.warmth - 1];
  const step = (v, t) => { let i = 0; while (i < t.length && v < t[i]) i++; return i; };
  // 暑がりに合わせ、標準より約2℃低い気温で1段階薄い服にする。
  // ヒートテックを着る日は、トップスとワンピースの暖かさだけ体感を足して判定する
  const HEAT = { at: 13, max: 20, add: 3 };
  const needs = d => ({
    top: 1 + step(d.hi + (d.heat ? HEAT.add : 0), [25, 20, 14, 7]),
    bottom: 1 + step(d.hi, [26, 18, 10, 3]),
    outer: d.lo >= 21 ? 0 : 2 + step(d.lo, [12, 6, 1])
  });

  // 旅行条件を日ごとに展開する
  function expand(trip) {
    const n = trip.nights + 1;
    let seg = 0; // それまでに夜の洗濯をした回数
    return Array.from({ length: n }, (_, i) => {
      const d = (trip.days || [])[i] || {}, now = seg, wash = i < n - 1 && (!!d.wash || trip.laundry === i + 1);
      if (wash) seg++;
      const hi = d.hi ?? trip.hi, lo = Math.min(d.lo ?? trip.lo, hi);
      return { hi, lo, rain: !!d.rain, scene: d.scene || 'walk', locks: d.locks || {},
        heat: hi <= HEAT.max && (d.heat ?? (trip.heat !== false && hi <= HEAT.at)),
        wash, seg: now };
    });
  }

  // 袖の長さと最高気温の相性。寒い日の半袖や袖無しは、ほかに着る服があれば選ばない
  const sleeved = cat => cat === 'top' || cat === 'one';
  const chilly = (it, d) => it.sleeve === 'none' && d.hi <= 15 || it.sleeve === 'short' && d.hi <= 14 || it.sleeve === 'mid' && d.hi <= 9;
  function sleeveCost(it, d) {
    if (!sleeved(it.cat)) return 0;
    if (it.sleeve === 'none') return d.hi <= 15 ? 130 : d.hi <= 19 ? 15 : d.hi <= 23 ? 4 : 0;
    if (it.sleeve === 'short') return d.hi <= 14 ? 100 : d.hi <= 15 ? 15 : d.hi <= 19 ? 4 : 0;
    if (it.sleeve === 'mid') return d.hi <= 9 ? 90 : d.hi >= 31 ? 4 : 0;
    return it.sleeve !== 'long' ? 0 : d.hi >= 28 ? 15 : d.hi >= 20 ? 4 : 0;
  }
  // 洗濯できない服は、洗濯した後も着た回数を引き継ぐ
  const segOf = (it, d) => it && it.washable === false ? 0 : d.seg;

  function fit(it, d) {
    const n = d.need || needs(d);
    let c = sleeveCost(it, d);
    const want = it.cat === 'one' ? n.top : it.cat === 'shoes' ? 0 : n[it.cat];
    if (it.cat === 'outer' && !want) c += 14 + it.warmth * 3;
    else if (want) { const g = it.warmth - want; c += g < 0 ? g * g * 5 : g * g * 3.5; }
    if (it.scenes && it.scenes.length && !it.scenes.includes(d.scene)) c += 14;
    if (d.rain && (it.cat === 'shoes' || it.cat === 'outer')) c += (it.traits || []).includes('rain') ? -5 : 5;
    if (!(it.traits || []).includes('nowrinkle') && it.cat !== 'shoes') c += 0.6;
    return c;
  }

  function context(items, trip) {
    const ok = items.filter(i => i.status === 'ok');
    const by = new Map(ok.map(i => [i.id, i]));
    const days = expand(trip).map(d => ({ ...d, need: needs(d) }));
    const fits = days.map(d => new Map(ok.map(i => [i.id, fit(i, d)])));
    // 必ず詰める服。使えない状態の服は数えない
    const pins = new Set((trip.pins || []).filter(id => by.has(id)));
    return { ok, by, days, fits, pins, style: Math.min(1, Math.max(0, (trip.balance ?? 50) / 100)) };
  }

  function cost(plan, x) {
    let c = 0;
    const s = x.style, used = new Map(), first = new Set(), born = new Map(), pairs = new Map();
    plan.forEach((o, i) => {
      const d = x.days[i], list = [];
      for (const k of SLOTS) {
        const it = o[k] && x.by.get(o[k]);
        if (!it) continue;
        list.push(it);
        c += x.fits[i].get(it.id);
        const key = it.id + '|' + segOf(it, d);
        used.set(key, (used.get(key) || 0) + 1);
        if (!i) first.add(it.id);
        if (!born.has(it.id)) born.set(it.id, d.seg);
      }
      if (!o.one) { if (!o.top) c += 200; if (!o.bottom) c += 200; }
      if (!o.shoes) c += 200;
      if (d.need.outer && !o.outer) c += 45 + d.need.outer * 10;
      const vivid = new Set(list.filter(t => !neutral[t.color]).map(t => t.color));
      if (vivid.size > 1) c += (vivid.size - 1) * (6 + 14 * s);
      const body = [o.top, o.bottom].map(id => x.by.get(id)).filter(Boolean);
      if (body.length === 2 && body[0].color === body[1].color) c += 1 + 5 * s;
      if (!vivid.size) c += 2 * s;
      const p = [o.top, o.bottom, o.one].join('|');
      c += (pairs.get(p) || 0) * (4 + 12 * s);
      pairs.set(p, (pairs.get(p) || 0) + 1);
      const prev = plan[i - 1];
      if (prev) {
        const same = o.top && o.top === prev.top ? o.top : o.one && o.one === prev.one ? o.one : null;
        if (same) c += segOf(x.by.get(same), d) > segOf(x.by.get(same), x.days[i - 1]) ? 6 : 30;
        if (o.bottom && o.bottom === prev.bottom) c += 3 * s;
        if (o.outer && o.outer === prev.outer) c += 1.5 * s;
      }
    });
    const seen = new Set();
    // 詰めると決めた服は、2日目以降に着て、1日目には着ない
    for (const id of x.pins) {
      if (first.has(id)) c += 60;
      if (!plan.some((o, i) => i && SLOTS.some(k => o[k] === id))) c += 60;
    }
    for (const [key, n] of used) {
      const id = key.split('|')[0], it = x.by.get(id), lim = LIMIT[it.cat];
      if (lim && n > lim) c += (n - lim) * 40;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!first.has(id) && !x.pins.has(id)) {
        c += weightOf(it) / 1000 * (4 + 30 * (1 - s)) + 1.5 * (1 - s);
        // 洗濯した後は、新しい服を足すより、洗った服の使い回しを優先する
        if (lim && born.get(id) > 0) c += 14 - 6 * s;
        if ((it.traits || []).includes('bulky')) c += 8 * (1 - s) + 2;
      }
    }
    return c;
  }

  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }

  const clean = (o, lock) => {
    if (o.one) { if (lock.top || lock.bottom) o.one = null; else o.top = o.bottom = null; }
    return o;
  };

  function propose(items, trip, seed = 1) {
    const x = context(items, trip), R = rng(seed), CAP = 14;
    const locks = x.days.map(d => Object.fromEntries(Object.entries(d.locks).filter(([, id]) => x.by.has(id))));
    const cand = x.days.map((d, i) => Object.fromEntries(SLOTS.map(k => {
      const all = x.ok.filter(t => t.cat === k).map(t => [t.id, x.fits[i].get(t.id) + R() * 2])
        .sort((a, b) => a[1] - b[1]).map(t => t[0]);
      return [k, [...all.filter(id => x.pins.has(id)), ...all.filter(id => !x.pins.has(id)).slice(0, CAP)]];
    })));
    const pick = a => a.length ? a[Math.floor(R() * Math.min(5, a.length))] : null;

    const descend = plan => {
      let best = cost(plan, x);
      const attempt = (i, o) => {
        const old = plan[i]; plan[i] = clean(o, locks[i]);
        const c = cost(plan, x);
        if (c < best - 1e-9) { best = c; return true; }
        plan[i] = old; return false;
      };
      for (let round = 0; round < 8; round++) {
        let moved = false;
        for (let i = 0; i < plan.length; i++) {
          const L = locks[i];
          for (const k of SLOTS) {
            if (L[k] || (k === 'one' && (L.top || L.bottom)) || ((k === 'top' || k === 'bottom') && L.one)) continue;
            const opts = k === 'outer' ? [null, ...cand[i][k]] : cand[i][k];
            for (const id of opts) {
              if (id === plan[i][k]) continue;
              if ((k === 'top' || k === 'bottom') && plan[i].one) {
                const other = k === 'top' ? 'bottom' : 'top';
                for (const q of cand[i][other].slice(0, 5)) if (attempt(i, { ...plan[i], one: null, [k]: id, [other]: q })) moved = true;
              } else if (attempt(i, { ...plan[i], [k]: id })) moved = true;
            }
          }
        }
        // 同じ服をまとめて別の服に置き換える(持ち物の数を減らす動き)
        for (const k of SLOTS) for (const a of new Set(plan.map(o => o[k]).filter(Boolean)))
          for (const b of x.ok) {
            if (b.cat !== k || b.id === a) continue;
            const next = plan.map((o, i) => o[k] === a && !locks[i][k] ? { ...o, [k]: b.id } : o);
            const c = cost(next, x);
            if (c < best - 1e-9) { best = c; next.forEach((o, i) => plan[i] = o); moved = true; break; }
          }
        if (!moved) break;
      }
      return best;
    };

    let win = null, score = Infinity;
    for (let r = 0; r < 5; r++) {
      const plan = x.days.map((d, i) => {
        const L = locks[i], o = {};
        for (const k of SLOTS) o[k] = L[k] || (k === 'one' ? null : pick(cand[i][k]));
        if (!L.one && (!o.top || !o.bottom) && cand[i].one.length && !L.top && !L.bottom) o.one = pick(cand[i].one);
        return clean(o, L);
      });
      const c = descend(plan);
      if (c < score) { score = c; win = plan; }
    }
    return win;
  }

  // 前に着て、洗濯した後にもう一度着る服か
  function reused(items, trip, plan, i, slot) {
    const D = expand(trip), it = items.find(t => t.id === plan[i][slot]);
    if (!it || !LIMIT[it.cat] || it.washable === false) return false;
    for (let j = i - 1; j >= 0; j--) if (plan[j][slot] === it.id) return D[j].seg < D[i].seg;
    return false;
  }

  // 差し替え候補を、その日だけ替えた場合に良い順で返す
  function alternatives(items, trip, plan, i, slot) {
    const x = context(items, trip);
    return x.ok.filter(t => t.cat === slot && t.id !== plan[i][slot]).map(t => {
      const next = plan.slice(); next[i] = swap(plan[i], slot, t.id);
      return [t, cost(next, x)];
    }).sort((a, b) => a[1] - b[1]).map(a => a[0]);
  }
  function swap(o, slot, id) {
    const n = { ...o, [slot]: id };
    if (id && slot === 'one') n.top = n.bottom = null;
    if (id && (slot === 'top' || slot === 'bottom')) n.one = null;
    return n;
  }

  function luggage(items, plan, pins = []) {
    const by = new Map(items.map(i => [i.id, i]));
    const ids = o => SLOTS.map(k => o[k]).filter(id => by.has(id));
    const worn = new Set(plan.length ? ids(plan[0]) : []), used = new Set(plan.flatMap(ids));
    const spare = pins.filter(id => by.has(id) && by.get(id).status === 'ok' && !used.has(id)), all = new Set([...used, ...spare]);
    const get = a => a.map(id => by.get(id)), sum = a => a.reduce((n, t) => n + weightOf(t), 0);
    const w = get([...worn]), p = get([...all].filter(id => !worn.has(id)));
    return { worn: w, packed: p, spare: get(spare), wornG: sum(w), packedG: sum(p), estimated: p.some(t => !(t.weight > 0)) };
  }

  function warnings(items, trip, plan) {
    const x = context(items, trip), out = [];
    const listDays = a => a.map(i => i + 1).join('・') + '日目';
    const miss = f => x.days.map((d, i) => f(plan[i], d) ? i : -1).filter(i => i >= 0);
    for (const k of ['top', 'bottom', 'shoes']) {
      const m = miss(o => !o[k] && !(k !== 'shoes' && o.one));
      if (m.length) out.push(`${listDays(m)}の${CATS[k]}がありません`);
    }
    const uses = new Map();
    plan.forEach((o, i) => ['top', 'one', 'bottom'].forEach(k => { if (o[k]) { const q = k + '|' + o[k] + '|' + segOf(x.by.get(o[k]), x.days[i]); uses.set(q, (uses.get(q) || 0) + 1); } }));
    let t = 0, b = 0;
    for (const [q, n] of uses) { const k = q.split('|')[0]; if (k === 'bottom') b += Math.ceil(n / 3) - 1; else t += n - 1; }
    if (t) out.push(`トップスがあと${t}着あると、毎日着替えられます`);
    if (b) out.push(`ボトムスがあと${b}着あると、無理なく着回せます`);
    const bare = miss((o, d) => ['top', 'one'].some(k => { const a = x.by.get(o[k]); return a && chilly(a, d); }));
    if (bare.length) out.push(`${listDays(bare)}は気温のわりに袖が短めです。長袖の服があると安心です`);
    const cold = miss((o, d) => d.need.outer && !o.outer);
    if (cold.length) out.push(`${listDays(cold)}は冷えるので、羽織りがほしいところです`);
    const thin = miss((o, d) => { const a = x.by.get(o.outer); return d.need.outer && a && a.warmth < d.need.outer - 1; });
    if (thin.length) out.push(`${listDays(thin)}の羽織りは、気温のわりに薄めです`);
    const wet = miss((o, d) => { const a = x.by.get(o.shoes); return d.rain && a && !(a.traits || []).includes('rain'); });
    if (wet.length) out.push(`${listDays(wet)}は雨ですが、雨OKの靴ではありません`);
    const spare = luggage(items, plan, trip.pins).spare;
    if (spare.length) out.push(`${spare.map(t => `「${t.name}」`).join('')}は着る日がないので、予備として詰めます`);
    return out;
  }

  // 洗濯と洗濯の間でいちばん多く使う枚数。洗濯するなら乾かす間の1枚を足す
  function packs(days) {
    const m = new Map();
    days.forEach(d => m.set(d.seg, (m.get(d.seg) || 0) + 1));
    return m.size > 1 ? Math.min(days.length, Math.max(...m.values()) + 1) : days.length;
  }
  // 下着・靴下の必要組数(着ていく分を含む)
  function sets(trip) {
    return packs(expand(trip));
  }

  // 荷物に入れるヒートテックの枚数。1日目に着ていく分は除き、洗濯する旅行では乾かす間の1枚を足す
  function heats(trip) {
    const D = expand(trip);
    return packs(D.filter(d => d.heat)) - (D[0].heat ? 1 : 0);
  }

  // クジラ週間天気API の対応都市(API の一覧と同じ並び)。一覧の ID は鹿児島と奄美が重複しているため、都市名で呼ぶ
  const CITIES = ['釧路', '旭川', '札幌', '青森', '秋田', '仙台', '新潟', '金沢', '東京', '宇都宮', '長野', '名古屋', '大阪', '高松', '松江', '広島', '高知', '福岡', '鹿児島', '奄美', '那覇', '石垣'];
  // API の JSON を { at, days: { 'YYYY-MM-DD': { f, rain, hi, lo, near } } } に直す
  function parseForecast(json) {
    const m = /^(\d{4})\/(\d\d?)\/(\d\d?)/.exec(json && json.mkdate || '');
    const list = json && Object.values(json).find(Array.isArray);
    if (!m || !list || !list.length) throw new Error('forecast format');
    const num = v => /^-?\d+$/.test(v) && Math.abs(+v) < 60 ? +v : null;
    const rows = [];
    for (const r of list.slice(0, 10)) {
      const n = parseInt(r && r.date, 10);
      for (let k = -1; k < 10; k++) {
        const d = new Date(+m[1], m[2] - 1, +m[3] + k);
        if (d.getDate() !== n) continue;
        const hi = num(r.maxtemp), lo = num(r.mintemp), f = String(r.forecast || '').slice(0, 30);
        // 当日と翌日は最高と最低が同じ値で返ることがあり、その場合は気温として使わない
        rows.push({ key: [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(n).padStart(2, '0')].join('-'),
          f, rain: /[雨雪]/.test(f), ok: hi !== null && lo !== null && hi > lo, hi, lo });
        break;
      }
    }
    if (!rows.length) throw new Error('forecast format');
    const days = {};
    rows.forEach((r, i) => {
      const src = r.ok ? r : rows.map((q, j) => [q, Math.abs(i - j)]).filter(a => a[0].ok).sort((a, b) => a[1] - b[1]).map(a => a[0])[0];
      days[r.key] = { f: r.f, rain: r.rain, hi: src ? src.hi : null, lo: src ? src.lo : null, near: !r.ok };
    });
    return { at: String(json.mkdate).slice(0, 16), days };
  }

  const api = { CITIES, parseForecast, COLORS, CATS, SLOTS, SCENES, TRAITS, SLEEVES, sleeved, sleeveCost, weightOf, needs, expand, propose, reused, alternatives, swap, luggage, warnings, sets, heats, HEAT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Engine = api;
})(typeof self !== 'undefined' ? self : this);
