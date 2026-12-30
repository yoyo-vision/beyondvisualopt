// 多焦點（漸進）鏡片視野互動示意——原生 TypeScript + WebGL 1.0（含 Canvas 2D 降級）
// ─────────────────────────────────────────────────────────────────────────
// 互動模型（照真實戴法設計）：
//   左右拖＝轉頭：鏡片跟著視線左右移動（周邊盲區會隨視角產生真實的游動／傾斜感）
//   上下拖＝眼睛往上、往下看：鏡片不動（掛在臉上），視線穿過鏡片不同高度
// 清不清楚＝「視線穿過的鏡片分區」對不對得上「看的東西有多遠」。
// 這是定性教學示意，分區形狀為標準漸進片弧形幾何，不模擬任何特定鏡片品牌。
//
// 相容性（門市 iPad Air 2／iPadOS 15）：
//   不用 ctx.filter（Safari 15 不支援）→ 模糊改用多階降採樣＋WebGL 非等向散光採樣
//   不用 ctx.roundRect（Safari 16 才有）→ 圓角矩形與鏡框外形皆自行繪製路徑
//   畫布 touch-action:none 寫在元件 CSS，手指拖曳才不會捲動頁面

type Mode = 'fit' | 'low' | 'pd';
type Level = 'low' | 'mid' | 'high';
type Zone = 0 | 1 | 2 | 3; // 0 遠用區、1 中距離通道、2 近用區、3 兩側模糊區

// 三種對照：dx＝通道相對瞳孔的橫向偏移、dy＝分區相對瞳孔往下偏移（以鏡片寬高為單位）
// 偏移量適度放大，讓手機小螢幕也一眼看得出差別
const MODES: Record<Mode, { dx: number; dy: number }> = {
  fit: { dx: 0, dy: 0 },
  low: { dx: 0, dy: 0.13 },
  pd: { dx: 0.175, dy: 0 },
};

// ── 鏡片幾何（鏡片內座標：u 橫向 -0.5～0.5，v 縱向 0～1）──
const FC = 0.34;        // 配鏡十字高度＝驗配準確時瞳孔平視的位置
const T_MID = 0.03;     // 遠用區下緣（相對配鏡十字）
const T_NEAR = 0.25;    // 近用區起點（相對配鏡十字）
// 設計等級：只改清楚範圍的寬窄，差異刻意放大方便對照，不是任何鏡片的實測值
// 法務（2026-12-30）：三級只能差在清楚範圍的寬窄；模糊輕重要相同，低等級的遠用區兩側也不可明顯起霧
// corr＝中距離通道半寬、near＝近用區最寬處半寬、rise＝兩側模糊區往上擴的幅度（low＝預設，英文頁也用這級）
// 法務（2026-12-30）：「高」已是上限，corr ≤ 0.15、near ≤ 0.37、rise ≥ 0.08；調等級比例要回送法務
const LEVELS: Record<Level, { corr: number; near: number; rise: number }> = {
  low: { corr: 0.068, near: 0.17, rise: 0.28 },
  mid: { corr: 0.105, near: 0.265, rise: 0.17 },
  high: { corr: 0.15, near: 0.37, rise: 0.08 }, // corr 要小於 MODES.pd.dx，「瞳距沒對準」才會落在模糊區
};
let { corr: CORR, near: NEAR_HW, rise: EDGE_RISE } = LEVELS.low;
const ROUND = 0.075;    // 盲區靠通道轉角的圓弧半徑

// ── 中英文字串（英文頁在 #pv-root 加 data-pv-lang="en"；mount 時切換，場景與標籤都讀 T）──
const STR = {
  zh: {
    zones: ['遠用區', '中距離通道', '近用區', '兩側模糊區'],
    bands: ['遠處街景', '電腦螢幕', '手機與書'],
    labels: ['遠用區', '中距離通道', '近用區', '兩側模糊區'],
    eyeLevel: '平視',
    font: '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif',
    road: '中正路 →', roadSub: 'Zhongzheng Rd.', bus: '公車站',
    agenda: '本週排程',
    agendaRows: ['週一 09:30 例行會議', '週二 14:00 回覆廠商報價', '週三 10:00 整理月報表', '週四 16:30 確認出貨'],
    month: '12 月', note: ['記得回電', '下午三點'],
    msgs: [['今晚七點見', false], ['好，我帶傘', true], ['記得帶鑰匙', false], ['收到', true]] as [string, boolean][],
    para: '午後雲量增加，傍晚前後有短暫陣雨，出門記得帶傘。週末氣溫回升，早晚溫差大，',
    list: '購物清單', items: ['牛奶 2 瓶', '雞蛋 1 盒', '吐司', '洗碗精'],
    status: (b: string, z: string, c: boolean) => `示意｜視線：${b}｜穿過：${z}｜這一區畫面${c ? '清楚' : '模糊'}`,
  },
  en: {
    zones: ['distance zone', 'intermediate corridor', 'near zone', 'side blur zone'],
    bands: ['street', 'computer screen', 'phone & book'],
    labels: ['Distance', 'Intermediate', 'Near', 'Blur zone'],
    eyeLevel: 'Eye level',
    font: '-apple-system,"Helvetica Neue",Arial,"PingFang TC",sans-serif',
    road: 'Zhongzheng Rd. →', roadSub: '中正路', bus: 'BUS STOP',
    agenda: 'This Week',
    agendaRows: ['Mon 09:30 Meeting', 'Tue 14:00 Call supplier', 'Wed 10:00 Report', 'Thu 16:30 Shipping'],
    month: 'DEC', note: ['Call back', 'at 3 PM'],
    msgs: [['Dinner at 7?', false], ['Sounds good', true], ['Bring your keys', false], ['Got it', true]] as [string, boolean][],
    para: 'Clouds build in the afternoon, with brief showers around dusk, so take an umbrella. Temperatures climb again over the weekend, with cool mornings and evenings. ',
    list: 'Shopping list', items: ['Milk ×2', 'Eggs', 'Bread', 'Dish soap'],
    status: (b: string, z: string, c: boolean) => `Demo | Looking at: ${b} | Through: ${z} | This area looks ${c ? 'clear' : 'blurry'}`,
  },
};
let T = STR.zh;
let FONT = T.font;

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const clamp01 = (x: number) => clamp(x, 0, 1);
const smoothstep = (a: number, b: number, x: number) => {
  const k = clamp01((x - a) / (b - a));
  return k * k * (3 - 2 * k);
};

// 平滑取小值：讓遠用上緣弧線與通道內緣交會成圓弧，不出現尖角
function smin(x: number, y: number, k: number) {
  const h = clamp01(0.5 + (0.5 * (y - x)) / k);
  return y + (x - y) * h - k * h * (1 - h);
}

// 通道→近用區的清楚半寬：通道段窄，往下平滑張開成近用區
function clearHW(t: number) {
  return CORR + (NEAR_HW - CORR) * smoothstep(T_NEAR - 0.03, T_NEAR + 0.23, t);
}

// 遠用區下緣：從配鏡十字附近往兩側弧形上揚
function farEdge(a: number) {
  const x = Math.max(0, a - CORR) / 0.43;
  return T_MID - EDGE_RISE * (x <= 0.0001 ? 0 : Math.pow(x, 1.35));
}

// 兩側盲區距離函數（> 0 代表在盲區內，數值越大越深入）
function lobe(u: number, v: number, m: { dx: number; dy: number }) {
  const t = v - (FC + m.dy);
  const a = Math.abs(u - m.dx);
  return smin(t - farEdge(a), a - clearHW(t), ROUND);
}

// 鏡片上某一點屬於哪一區（狀態列、遮罩、等高線共用同一份定義）
function zoneAt(u: number, v: number, m: { dx: number; dy: number }): Zone {
  if (lobe(u, v, m) > 0) return 3;
  const t = v - (FC + m.dy);
  return t < T_MID ? 0 : t < T_NEAR ? 1 : 2;
}

// 某一點的模糊輕重（照漸進片散光分布的走勢，與 shader 的 blurDepth 同一條公式）：
//   邊界內側就開始起霧、往外漸重；電腦到手機高度的兩側最重；往遠用區、最下緣與鏡片外緣轉輕
function aberration(u: number, v: number, m: { dx: number; dy: number }) {
  const t = v - (FC + m.dy);
  const a = Math.abs(u - m.dx);
  return smoothstep(-0.03, 0.19, lobe(u, v, m))
    * smoothstep(-0.34, 0.10, t) * (1 - 0.32 * smoothstep(0.34, 0.66, t))
    * (1 - 0.25 * smoothstep(0.32, 0.50, a));
}

// 鏡片度數由上往下連續加深（0＝看遠、1＝看近），不是一格一格跳；與 shader 的 powerCurve 同一條公式
const POW_TOP = -0.02, POW_BOT = 0.36; // 開始加深／加到滿的位置（相對配鏡十字）
const powerCurve = (t: number) => smoothstep(POW_TOP, POW_BOT, t);

// 配鏡高度不對時的離焦量：這個高度需要的度數，減掉鏡片實際給的度數
function defocusAt(v: number, m: { dy: number }) {
  return clamp01(Math.abs(powerCurve(v - FC - m.dy) - powerCurve(v - FC)) * 1.9);
}

// 場景分帶：依「驗配準確」高度劃分，切換對照模式時場景不動、只有鏡片分區移動
function bandAt(v: number): 0 | 1 | 2 {
  const t = v - FC;
  return t < T_MID ? 0 : t < T_NEAR ? 1 : 2;
}

// ── 畫布與路徑小工具（相容 Safari 15，不用 ctx.roundRect / ctx.filter）──
function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx2d(c: HTMLCanvasElement) {
  return c.getContext('2d')!;
}

function roundRectPath(x: CanvasRenderingContext2D, rx: number, ry: number, rw: number, rh: number, r: number) {
  const rr = Math.min(r, rw * 0.5, rh * 0.5);
  x.beginPath();
  x.moveTo(rx + rr, ry);
  x.lineTo(rx + rw - rr, ry);
  x.quadraticCurveTo(rx + rw, ry, rx + rw, ry + rr);
  x.lineTo(rx + rw, ry + rh - rr);
  x.quadraticCurveTo(rx + rw, ry + rh, rx + rw - rr, ry + rh);
  x.lineTo(rx + rr, ry + rh);
  x.quadraticCurveTo(rx, ry + rh, rx, ry + rh - rr);
  x.lineTo(rx, ry + rr);
  x.quadraticCurveTo(rx, ry, rx + rr, ry);
  x.closePath();
}

// 鏡框外形：上寬下略收斂的現代圓角光學鏡片
function lensPath(x: CanvasRenderingContext2D, l: number, t: number, w: number, h: number) {
  const rt = Math.min(w, h) * 0.18;
  const rb = Math.min(w, h) * 0.25;
  const ins = w * 0.055;
  x.beginPath();
  x.moveTo(l + rt, t);
  x.lineTo(l + w - rt, t);
  x.quadraticCurveTo(l + w, t, l + w, t + rt);
  x.lineTo(l + w - ins * 0.65, t + h - rb);
  x.quadraticCurveTo(l + w - ins, t + h, l + w - ins - rb, t + h);
  x.lineTo(l + ins + rb, t + h);
  x.quadraticCurveTo(l + ins, t + h, l + ins * 0.65, t + h - rb);
  x.lineTo(l, t + rt);
  x.quadraticCurveTo(l, t, l + rt, t);
  x.closePath();
}

// 多階降採樣再放大（iOS 15 也能跑的高效柔和模糊）
function blurCanvas(src: HTMLCanvasElement, factor: number) {
  const steps: HTMLCanvasElement[] = [src];
  let w = src.width, h = src.height, f = 1;
  while (f * 2 <= factor) {
    w = Math.max(2, w * 0.5);
    h = Math.max(2, h * 0.5);
    f *= 2;
    const c = makeCanvas(w, h);
    const x = ctx2d(c);
    x.imageSmoothingEnabled = true;
    x.drawImage(steps[steps.length - 1], 0, 0, c.width, c.height);
    steps.push(c);
  }
  let cur = steps[steps.length - 1];
  for (let i = steps.length - 2; i >= 0; i--) {
    const c = makeCanvas(steps[i].width, steps[i].height);
    const x = ctx2d(c);
    x.imageSmoothingEnabled = true;
    x.drawImage(cur, 0, 0, c.width, c.height);
    cur = c;
  }
  return cur;
}

// 固定亂數（確保城市天際線每次重繪一致）
function seeded(seed: number) {
  return () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
}

// ── 精緻場景繪製：上＝遠處街景、中＝電腦與書桌牆面、下＝桌上手機／書／購物清單 ──
function drawScene(x: CanvasRenderingContext2D, W: number, H: number, b1: number, b2: number) {
  const k = clamp(W / 820, 0.56, 1.15);
  const font = (px: number, w = 500) => `${w} ${Math.max(8, Math.round(px * k))}px ${FONT}`;
  const rnd = seeded(17);

  // ── 1. 遠處街景（0 ～ b1）──
  const sky = x.createLinearGradient(0, 0, 0, b1);
  sky.addColorStop(0, '#b9cde0');
  sky.addColorStop(0.6, '#dde8f0');
  sky.addColorStop(1, '#f1efe8');
  x.fillStyle = sky;
  x.fillRect(0, 0, W, b1);

  // 柔和雲層
  x.fillStyle = 'rgba(255,255,255,0.55)';
  [
    [0.24, 0.16, 58, 13],
    [0.72, 0.14, 72, 15],
  ].forEach(([cxr, cyr, rw, rh]) => {
    x.beginPath();
    x.ellipse(W * cxr, b1 * cyr, rw * k, rh * k, 0, 0, Math.PI * 2);
    x.ellipse(W * cxr - rw * 0.42 * k, b1 * cyr + 3 * k, rw * 0.55 * k, rh * 0.75 * k, 0, 0, Math.PI * 2);
    x.ellipse(W * cxr + rw * 0.45 * k, b1 * cyr + 4 * k, rw * 0.5 * k, rh * 0.7 * k, 0, 0, Math.PI * 2);
    x.fill();
  });

  // 遠景剪影大樓（空氣透視層）
  let bx = -12 * k;
  while (bx < W) {
    const bw = (42 + rnd() * 58) * k;
    const bh = b1 * (0.42 + rnd() * 0.42);
    x.fillStyle = '#c5d1dc';
    x.fillRect(bx, b1 - bh, bw, bh);
    bx += bw + (6 + rnd() * 14) * k;
  }

  // 中近景建築與清晰窗格（直橫線條在盲區內會明顯傾斜、扭曲）
  bx = -6 * k;
  while (bx < W) {
    const bw = (48 + rnd() * 62) * k;
    const bh = b1 * (0.34 + rnd() * 0.46);
    const top = b1 - bh;
    const palette = ['#9aa8b6', '#8d9ca9', '#a6b3bf', '#8595a4'];
    x.fillStyle = palette[Math.floor(rnd() * palette.length)];
    x.fillRect(bx, top, bw, bh);
    // 屋頂女兒牆線條
    x.fillStyle = '#738392';
    x.fillRect(bx, top, bw, 3 * k);
    // 窗戶格
    const ww = 5.5 * k, wh = 7.5 * k;
    for (let wy = top + 9 * k; wy < b1 - 16 * k; wy += 14 * k) {
      for (let wx = bx + 7 * k; wx < bx + bw - 9 * k; wx += 12 * k) {
        x.fillStyle = rnd() > 0.25 ? 'rgba(54,70,88,0.58)' : 'rgba(240,236,218,0.68)';
        x.fillRect(wx, wy, ww, wh);
      }
    }
    bx += bw + 5 * k;
  }

  // 街邊綠樹帶
  for (let tx = 14 * k; tx < W; tx += 36 * k) {
    const tr = (11 + (tx % 7)) * k;
    x.fillStyle = tx % 2 === 0 ? '#748d7a' : '#657f6c';
    x.beginPath();
    x.arc(tx, b1 - 6 * k, tr, Math.PI, 0);
    x.fill();
  }

  // 路牌（中央上方，遠用區清晰目標）
  const sw = Math.min(W * 0.36, 224 * k), sh = 68 * k;
  const sx = W * 0.5 - sw * 0.5, sy = b1 * 0.16;
  x.fillStyle = '#4e5964';
  x.fillRect(W * 0.5 - 3.5 * k, sy + sh - 2 * k, 7 * k, b1 - sy - sh + 2 * k);
  x.fillStyle = 'rgba(15,26,44,0.18)';
  roundRectPath(x, sx + 3 * k, sy + 4 * k, sw, sh, 8 * k);
  x.fill();
  x.fillStyle = '#1d558d';
  roundRectPath(x, sx, sy, sw, sh, 8 * k);
  x.fill();
  x.strokeStyle = 'rgba(255,255,255,0.92)';
  x.lineWidth = 2 * k;
  roundRectPath(x, sx + 4.5 * k, sy + 4.5 * k, sw - 9 * k, sh - 9 * k, 5 * k);
  x.stroke();
  x.fillStyle = '#ffffff';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.font = font(27, 700);
  const roadFit = Math.min(1, (sw - 16 * k) / x.measureText(T.road).width);
  x.font = `700 ${Math.max(8, Math.round(27 * k * roadFit))}px ${FONT}`;
  x.fillText(T.road, W * 0.5, sy + sh * 0.42);
  x.font = font(11.5, 500);
  x.fillStyle = 'rgba(255,255,255,0.9)';
  x.fillText(T.roadSub, W * 0.5, sy + sh * 0.76);

  // 公車站牌（左側）
  const px = W * 0.145, py = b1 * 0.21;
  const bwSign = Math.min(W * 0.2, 86 * k), bhSign = 88 * k;
  x.fillStyle = '#535d68';
  x.fillRect(px - 2.5 * k, py + bhSign - 2 * k, 5 * k, b1 - py - bhSign + 2 * k);
  x.fillStyle = 'rgba(15,26,44,0.15)';
  roundRectPath(x, px - bwSign / 2 + 2.5 * k, py + 3 * k, bwSign, bhSign, 6 * k);
  x.fill();
  x.fillStyle = '#ffffff';
  roundRectPath(x, px - bwSign / 2, py, bwSign, bhSign, 6 * k);
  x.fill();
  x.fillStyle = '#2d684c';
  roundRectPath(x, px - bwSign / 2, py, bwSign, 24 * k, 6 * k);
  x.fill();
  x.fillRect(px - bwSign / 2, py + 16 * k, bwSign, 8 * k);
  x.strokeStyle = '#2d684c';
  x.lineWidth = 2 * k;
  roundRectPath(x, px - bwSign / 2, py, bwSign, bhSign, 6 * k);
  x.stroke();
  x.fillStyle = '#ffffff';
  x.font = font(14.5, 700);
  const busTitleFit = Math.min(1, (bwSign - 8 * k) / x.measureText(T.bus).width);
  x.font = `700 ${Math.max(7, Math.round(14.5 * k * busTitleFit))}px ${FONT}`;
  x.fillText(T.bus, px, py + 12.5 * k);
  x.fillStyle = '#2c333a';
  x.font = font(10.5, 500);
  const busRows = ['07:30  08:10', '08:50  09:30', '10:10  10:50', '11:30  12:10'];
  const busFit = Math.min(1, (bwSign - 10 * k) / x.measureText(busRows[2]).width);
  x.font = `${500} ${Math.max(6.5, Math.round(10.5 * k * busFit * 10) / 10)}px ${FONT}`;
  busRows.forEach((t, i) =>
    x.fillText(t, px, py + 36 * k + i * 13.5 * k)
  );

  // 街鐘（右側）
  const cx = W * 0.83, cy = b1 * 0.39, cr = Math.min(W * 0.082, 34 * k);
  x.fillStyle = '#4e5964';
  x.fillRect(cx - 2.5 * k, cy + cr - 2 * k, 5 * k, b1 - cy - cr + 2 * k);
  x.fillStyle = 'rgba(15,26,44,0.16)';
  x.beginPath(); x.arc(cx + 2 * k, cy + 3 * k, cr, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#ffffff';
  x.beginPath(); x.arc(cx, cy, cr, 0, Math.PI * 2); x.fill();
  x.strokeStyle = '#24303e'; x.lineWidth = 3 * k; x.stroke();
  x.strokeStyle = '#c9a84c'; x.lineWidth = 1 * k;
  x.beginPath(); x.arc(cx, cy, cr - 3 * k, 0, Math.PI * 2); x.stroke();
  // 刻度
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const r1 = cr * (i % 3 === 0 ? 0.78 : 0.82), r2 = cr * 0.88;
    x.strokeStyle = '#333';
    x.lineWidth = (i % 3 === 0 ? 1.8 : 1) * k;
    x.beginPath();
    x.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    x.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    x.stroke();
  }
  x.fillStyle = '#24303e';
  x.font = font(8.5, 700);
  [12, 3, 6, 9].forEach(n => {
    const a = (n / 12) * Math.PI * 2 - Math.PI / 2;
    x.fillText(String(n), cx + Math.cos(a) * cr * 0.54, cy + Math.sin(a) * cr * 0.54);
  });
  x.lineCap = 'round';
  x.strokeStyle = '#1a2f4e';
  x.lineWidth = 2.4 * k;
  x.beginPath();
  x.moveTo(cx, cy);
  x.lineTo(cx + Math.cos(-Math.PI / 2 + (10.17 / 12) * Math.PI * 2) * cr * 0.44, cy + Math.sin(-Math.PI / 2 + (10.17 / 12) * Math.PI * 2) * cr * 0.44);
  x.stroke();
  x.lineWidth = 1.7 * k;
  x.beginPath();
  x.moveTo(cx, cy);
  x.lineTo(cx + Math.cos(-Math.PI / 2 + (2 / 12) * Math.PI * 2) * cr * 0.64, cy + Math.sin(-Math.PI / 2 + (2 / 12) * Math.PI * 2) * cr * 0.64);
  x.stroke();
  x.fillStyle = '#c9a84c';
  x.beginPath(); x.arc(cx, cy, 2.2 * k, 0, Math.PI * 2); x.fill();

  // ── 2. 中距離：室內牆面＋電腦螢幕（b1 ～ b2）──
  const mh = b2 - b1;
  const wall = x.createLinearGradient(0, b1, 0, b2);
  wall.addColorStop(0, '#eee8dd');
  wall.addColorStop(1, '#e3dacb');
  x.fillStyle = wall;
  x.fillRect(0, b1, W, mh);
  // 窗台線（有高光與陰影，做出遠近景空間隔斷）
  x.fillStyle = '#cfc4b2';
  x.fillRect(0, b1, W, 5 * k);
  x.fillStyle = 'rgba(255,255,255,0.55)';
  x.fillRect(0, b1 + 1 * k, W, 1.5 * k);

  // 電腦螢幕（中央）
  const mw = Math.min(W * 0.46, 354 * k), mhh = mh * 0.80;
  const mx = W * 0.5 - mw * 0.5, my = b1 + mh * 0.08;
  // 螢幕腳架
  x.fillStyle = '#5f6770';
  x.fillRect(W * 0.5 - 12 * k, my + mhh - 2 * k, 24 * k, mh * 0.14);
  // 螢幕外框陰影
  x.fillStyle = 'rgba(15,26,44,0.16)';
  roundRectPath(x, mx + 3 * k, my + 4 * k, mw, mhh, 7 * k);
  x.fill();
  // 外框
  x.fillStyle = '#21252b';
  roundRectPath(x, mx, my, mw, mhh, 7 * k);
  x.fill();
  // 內螢幕
  const pad = 5 * k;
  const iw = mw - pad * 2, ih = mhh - pad * 2;
  x.fillStyle = '#fcfbf8';
  roundRectPath(x, mx + pad, my + pad, iw, ih, 3.5 * k);
  x.fill();
  // 螢幕頂端標題列
  const barH = Math.max(15 * k, ih * 0.21);
  x.fillStyle = '#1a2f4e';
  roundRectPath(x, mx + pad, my + pad, iw, barH, 3.5 * k);
  x.fill();
  x.fillRect(mx + pad, my + pad + barH - 4 * k, iw, 4 * k);
  x.fillStyle = '#c9a84c';
  x.beginPath(); x.arc(mx + pad + 9 * k, my + pad + barH * 0.5, 2.5 * k, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#ffffff';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.font = font(12.5, 700);
  x.fillText(T.agenda, W * 0.5, my + pad + barH * 0.52);

  // 螢幕文字置中（對齊窄通道中央）
  const rows = T.agendaRows;
  x.font = font(11.5, 500);
  const fit = Math.min(1, (iw - 14 * k) / x.measureText(rows[1]).width);
  const bodyTop = my + pad + barH + 3 * k;
  const lh = (ih - barH - 6 * k) / rows.length;
  rows.forEach((t, i) => {
    const ry = bodyTop + lh * (i + 0.5);
    if (i > 0) {
      x.fillStyle = 'rgba(26,47,78,0.08)';
      x.fillRect(mx + pad + 8 * k, bodyTop + lh * i, iw - 16 * k, 1);
    }
    x.font = font(11.5 * fit, 500);
    x.fillStyle = '#2d3138';
    x.fillText(t, W * 0.5, ry);
  });

  // 左：月曆
  const calw = Math.min(W * 0.17, 84 * k), calh = mh * 0.74;
  const calx = Math.max(8 * k, W * 0.08), caly = b1 + mh * 0.14;
  x.fillStyle = 'rgba(15,26,44,0.12)';
  roundRectPath(x, calx + 2 * k, caly + 3 * k, calw, calh, 4 * k);
  x.fill();
  x.fillStyle = '#ffffff';
  roundRectPath(x, calx, caly, calw, calh, 4 * k);
  x.fill();
  x.fillStyle = '#b5483c';
  roundRectPath(x, calx, caly, calw, calh * 0.25, 4 * k);
  x.fill();
  x.fillRect(calx, caly + calh * 0.18, calw, calh * 0.07);
  x.fillStyle = '#ffffff';
  x.font = font(10.5, 700);
  x.fillText(T.month, calx + calw * 0.5, caly + calh * 0.13);
  x.fillStyle = '#333840';
  x.font = font(8, 500);
  for (let d = 0; d < 21; d++) {
    x.fillText(
      String(d + 1),
      calx + calw * (0.13 + (d % 7) * 0.123),
      caly + calh * (0.40 + Math.floor(d / 7) * 0.21)
    );
  }

  // 右：便利貼（微傾斜）
  const nw = Math.min(W * 0.16, 78 * k), nh = mh * 0.58;
  const nx = Math.min(W - nw - 8 * k, W * 0.80), ny = b1 + mh * 0.22;
  x.save();
  x.translate(nx + nw * 0.5, ny + nh * 0.5);
  x.rotate(-0.035);
  x.fillStyle = 'rgba(15,26,44,0.12)';
  x.fillRect(-nw * 0.5 + 2 * k, -nh * 0.5 + 3 * k, nw, nh);
  x.fillStyle = '#f5e28d';
  x.fillRect(-nw * 0.5, -nh * 0.5, nw, nh);
  x.fillStyle = '#e7cf6e';
  x.fillRect(-nw * 0.5, -nh * 0.5, nw, 8 * k);
  x.fillStyle = '#473e2d';
  x.font = font(10.5, 600);
  const noteFit = Math.min(1, (nw - 8 * k) / Math.max(...T.note.map(t => x.measureText(t).width)));
  x.font = `600 ${Math.max(7, Math.round(10.5 * k * noteFit))}px ${FONT}`;
  x.fillText(T.note[0], 0, -nh * 0.08);
  x.fillText(T.note[1], 0, nh * 0.22);
  x.restore();

  // ── 3. 近距離：木質桌面＋手機＋書＋購物清單（b2 ～ H）──
  const nhh = H - b2;
  const wood = x.createLinearGradient(0, b2, 0, H);
  wood.addColorStop(0, '#d9c3a5');
  wood.addColorStop(1, '#bf9f7a');
  x.fillStyle = wood;
  x.fillRect(0, b2, W, nhh);
  // 桌緣分隔陰影與木紋細線
  x.fillStyle = '#a88966';
  x.fillRect(0, b2, W, 3 * k);
  x.strokeStyle = 'rgba(120,86,52,0.10)';
  x.lineWidth = 1;
  for (let wy = b2 + 16 * k; wy < H; wy += 20 * k) {
    x.beginPath();
    x.moveTo(0, wy);
    x.bezierCurveTo(W * 0.35, wy - 2 * k, W * 0.65, wy + 2 * k, W, wy);
    x.stroke();
  }

  // 手機（中央，近用區主打目標）
  const phw = Math.min(W * 0.30, 122 * k), phh = nhh * 0.84;
  const phx = W * 0.5 - phw * 0.5, phy = b2 + nhh * 0.08;
  x.fillStyle = 'rgba(15,26,44,0.22)';
  roundRectPath(x, phx + 3 * k, phy + 4 * k, phw, phh, 11 * k);
  x.fill();
  x.fillStyle = '#1b1d21';
  roundRectPath(x, phx, phy, phw, phh, 11 * k);
  x.fill();
  const pp = 4.5 * k;
  x.fillStyle = '#f6f6f3';
  roundRectPath(x, phx + pp, phy + pp * 1.4, phw - pp * 2, phh - pp * 2.8, 7 * k);
  x.fill();
  // 聽筒／狀態列時間
  x.fillStyle = '#1b1d21';
  roundRectPath(x, W * 0.5 - 14 * k, phy + pp * 1.7, 28 * k, 4 * k, 2 * k);
  x.fill();
  x.fillStyle = '#22262c';
  x.textAlign = 'center';
  x.font = font(12, 700);
  x.fillText('14:30', W * 0.5, phy + pp * 2 + 11 * k);

  const msgs = T.msgs;
  x.font = font(9.5, 500);
  msgs.forEach(([t, me], i) => {
    const by = phy + pp * 2 + 23 * k + i * 19.5 * k;
    if (by + 15 * k > phy + phh - pp * 2) return;
    const tw = Math.min(phw - pp * 4, x.measureText(t).width + 11 * k);
    const bxx = me ? phx + phw - pp - 4 * k - tw : phx + pp + 4 * k;
    x.fillStyle = me ? '#9cd498' : '#ffffff';
    roundRectPath(x, bxx, by, tw, 15.5 * k, 5 * k);
    x.fill();
    x.strokeStyle = 'rgba(0,0,0,0.06)';
    x.lineWidth = 1;
    x.stroke();
    x.fillStyle = '#202429';
    x.textAlign = 'left';
    x.fillText(t, bxx + 5.5 * k, by + 8 * k);
  });

  // 書本（左側）
  const bkx = Math.max(8 * k, W * 0.045), bky = b2 + nhh * 0.12;
  const bkw = Math.min(W * 0.28, 210 * k), bkh = nhh * 0.78;
  x.fillStyle = 'rgba(15,26,44,0.16)';
  roundRectPath(x, bkx + 2.5 * k, bky + 3.5 * k, bkw, bkh, 4 * k);
  x.fill();
  // 深色精裝書皮邊緣
  x.fillStyle = '#5c4b3b';
  roundRectPath(x, bkx - 2.5 * k, bky - 2 * k, bkw + 5 * k, bkh + 4 * k, 5 * k);
  x.fill();
  // 書頁
  x.fillStyle = '#fcf9f1';
  roundRectPath(x, bkx, bky, bkw, bkh, 3 * k);
  x.fill();
  // 中央／右緣裝訂陰影
  const spine = x.createLinearGradient(bkx + bkw - 10 * k, 0, bkx + bkw, 0);
  spine.addColorStop(0, 'rgba(0,0,0,0)');
  spine.addColorStop(1, 'rgba(120,96,68,0.22)');
  x.fillStyle = spine;
  x.fillRect(bkx + bkw - 10 * k, bky, 10 * k, bkh);
  x.fillStyle = '#3a3530';
  x.font = font(9.5, 500);
  x.textAlign = 'left';
  const para = T.para;
  if (T === STR.en) {
    // 英文：依單字斷行（不拆字），文字用完就從頭接續
    const words = para.trim().split(' ');
    const maxW = bkw - 16 * k;
    let wi = 0;
    for (let y = bky + 13 * k; y < bky + bkh - 8 * k; y += 14.5 * k) {
      let line = words[wi % words.length];
      wi++;
      while (x.measureText(line + ' ' + words[wi % words.length]).width <= maxW) {
        line += ' ' + words[wi % words.length];
        wi++;
      }
      x.fillText(line, bkx + 8 * k, y);
    }
  } else {
    const perLine = Math.max(4, Math.floor((bkw - 16 * k) / (10 * k)));
    for (let i = 0, y = bky + 13 * k; y < bky + bkh - 8 * k; i++, y += 14.5 * k) {
      const s = (i * perLine) % para.length;
      x.fillText((para + para).slice(s, s + perLine), bkx + 8 * k, y);
    }
  }

  // 購物清單便條紙（右側）
  const lw = Math.min(W * 0.22, 146 * k), lhh = nhh * 0.68;
  const lx = Math.min(W - lw - 8 * k, W * 0.74), ly = b2 + nhh * 0.16;
  x.fillStyle = 'rgba(15,26,44,0.15)';
  roundRectPath(x, lx + 2.5 * k, ly + 3.5 * k, lw, lhh, 4 * k);
  x.fill();
  x.fillStyle = '#ffffff';
  roundRectPath(x, lx, ly, lw, lhh, 4 * k);
  x.fill();
  x.fillStyle = '#1a2f4e';
  roundRectPath(x, lx, ly, lw, 5 * k, 3 * k);
  x.fill();
  x.fillStyle = '#1a2f4e';
  x.font = font(10.5, 700);
  x.fillText(T.list, lx + 8 * k, ly + 17 * k);
  x.fillStyle = '#333';
  x.font = font(9.5, 500);
  T.items.forEach((t, i) => {
    const iy = ly + 33 * k + i * 14.5 * k;
    if (iy < ly + lhh - 6 * k) x.fillText('□ ' + t, lx + 8 * k, iy);
  });
}

// ── 沿等值線追蹤平滑弧線（用於金色邊界與等高線，避免階梯鋸齒）──
function traceIsoContour(
  x: CanvasRenderingContext2D,
  off: { dx: number; dy: number },
  level: number,
  P: (u: number, v: number) => [number, number]
) {
  const f = (u: number, v: number) => lobe(u, v, off) - level;
  const eps = 0.002;

  for (const sd of [-1, 1]) {
    // 從鏡片外側邊緣出發，二分法找出上緣弧線起點
    const uStart = off.dx + sd * 0.56;
    let lo = -0.7, hi = 0.9; // 起點往上找夠遠，模糊區上緣高過鏡片頂端時也畫得出來
    if (f(uStart, lo) * f(uStart, hi) > 0) continue;
    for (let it = 0; it < 14; it++) {
      const mid = (lo + hi) * 0.5;
      if (f(uStart, mid) > 0) hi = mid; else lo = mid;
    }

    let u = uStart, v = (lo + hi) * 0.5;
    let prevTx = -sd, prevTy = 0;
    const pts: [number, number][] = [P(u, v)];

    // 沿著梯度的垂直切線方向步進，每步再用牛頓法貼回等值線
    for (let step = 0; step < 190; step++) {
      const gx = (f(u + eps, v) - f(u - eps, v)) / (2 * eps);
      const gy = (f(u, v + eps) - f(u, v - eps)) / (2 * eps);
      const len = Math.hypot(gx, gy) || 1;
      let tx = -gy / len;
      let ty = gx / len;
      if (tx * prevTx + ty * prevTy < 0) { tx = -tx; ty = -ty; }
      prevTx = tx; prevTy = ty;

      u += tx * 0.008;
      v += ty * 0.008;

      // 兩次牛頓投影，確保誤差 < 0.0001
      for (let k = 0; k < 2; k++) {
        const val = f(u, v);
        const ngx = (f(u + eps, v) - f(u - eps, v)) / (2 * eps);
        const ngy = (f(u, v + eps) - f(u, v - eps)) / (2 * eps);
        const n2 = ngx * ngx + ngy * ngy + 1e-8;
        u -= (val * ngx) / n2;
        v -= (val * ngy) / n2;
      }

      pts.push(P(u, v));
      if (v > 1.04 || Math.abs(u - off.dx) > 0.58) break;
    }

    if (pts.length < 2) continue;
    x.beginPath();
    x.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) x.lineTo(pts[i][0], pts[i][1]);
    x.stroke();
  }
}

// ── WebGL 1.0 光學模擬渲染器（漸進離焦＋非等向斜向散光＋真實幾何扭曲＋轉頭游動）──
interface GLRenderer {
  canvas: HTMLCanvasElement;
  uploadScenes: (sharp: HTMLCanvasElement, soft: HTMLCanvasElement) => void;
  render: (
    lw: number, lh: number,
    rectNorm: [number, number, number, number],
    off: { dx: number; dy: number },
    swimVel: number
  ) => void;
}

function createGLRenderer(): GLRenderer | null {
  const glCanvas = makeCanvas(2, 2);
  const gl = glCanvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false })
    || (glCanvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
  if (!gl) return null;

  const vsSrc = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const fsSrc = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    uniform sampler2D uSharp;
    uniform sampler2D uSoft;
    uniform vec4 uLensRect;
    uniform vec2 uModeOff;
    uniform vec2 uCssSize;
    uniform float uSwimVel;
    uniform vec3 uLevel; // 設計等級：x＝通道半寬、y＝近用區半寬、z＝模糊區上擴幅度
    varying vec2 vUv;

    const float FC = ${FC.toFixed(3)};
    const float T_MID = ${T_MID.toFixed(3)};
    const float T_NEAR = ${T_NEAR.toFixed(3)};
    const float ROUND = ${ROUND.toFixed(4)};

    float lobeVal(float u, float v, vec2 off) {
      float t = v - (FC + off.y);
      float a = abs(u - off.x);
      float x = max(0.0, a - uLevel.x) / 0.43;
      float fEdge = T_MID - uLevel.z * (x <= 0.0001 ? 0.0 : pow(x, 1.35));
      float cHW = uLevel.x + (uLevel.y - uLevel.x) * smoothstep(T_NEAR - 0.03, T_NEAR + 0.23, t);
      float d1 = t - fEdge;
      float d2 = a - cHW;
      float h = clamp(0.5 + 0.5 * (d2 - d1) / ROUND, 0.0, 1.0);
      return d2 + (d1 - d2) * h - ROUND * h * (1.0 - h);
    }

    // 與 aberration() 同一條公式，改一邊要一起改
    float blurDepth(float lv, float t, float a) {
      return smoothstep(-0.03, 0.19, lv)
        * smoothstep(-0.34, 0.10, t) * (1.0 - 0.32 * smoothstep(0.34, 0.66, t))
        * (1.0 - 0.25 * smoothstep(0.32, 0.50, a));
    }

    float powerCurve(float t) {
      return smoothstep(${POW_TOP.toFixed(3)}, ${POW_BOT.toFixed(3)}, t);
    }

    vec4 sampleScene(vec2 uv, float softMix) {
      vec4 c0 = texture2D(uSharp, uv);
      if (softMix <= 0.01) return c0;
      vec4 c1 = texture2D(uSoft, uv);
      return mix(c0, c1, softMix);
    }

    void main() {
      float u = vUv.x - 0.5;
      float v = vUv.y;
      float t = v - (FC + uModeOff.y);
      float duC = u - uModeOff.x;
      float side = duC < 0.0 ? -1.0 : 1.0;

      float lv = lobeVal(u, v, uModeOff);
      float abRaw = blurDepth(lv, t, abs(duC));
      float ab = abRaw;

      // 鏡片度數與場景物距的對位差（驗配偏低時看電腦、看手機會進到離焦區）
      float lensPow = powerCurve(t);
      float scenePow = powerCurve(v - FC);
      float defocus = clamp(abs(lensPow - scenePow) * 1.9, 0.0, 1.0);

      // 近用區微幅正度數放大＋盲區深度傾斜／曲率扭曲＋轉頭游動感
      float vert = smoothstep(-0.04, 0.50, t);
      float abWarp = abRaw <= 0.0001 ? 0.0 : pow(abRaw, 1.15);
      float nearMag = 0.022 * smoothstep(T_MID, T_NEAR + 0.14, t) * (1.0 - 0.45 * min(ab, 1.0));
      float skewX = side * abWarp * (0.030 * (t - 0.05) + 0.024 * vert)
                  + uSwimVel * (0.055 * abWarp * (0.35 + 0.65 * vert));
      float skewY = -side * abWarp * (0.022 + 0.020 * vert) * (0.55 + 0.45 * sin(abs(duC) * 7.5))
                  + uSwimVel * side * 0.028 * abWarp;

      vec2 baseUv = uLensRect.xy + vUv * uLensRect.zw;
      vec2 centerOffset = (vUv - vec2(0.5 + uModeOff.x, FC + uModeOff.y)) * nearMag;
      vec2 sampleUv = clamp(baseUv - centerOffset * uLensRect.zw + vec2(skewX, skewY), 0.001, 0.999);

      float streakR = ab * 17.0 + defocus * 7.5;
      if (streakR < 0.25) {
        gl_FragColor = texture2D(uSharp, sampleUv);
        return;
      }

      // 左右盲區互為鏡像的斜向散光軸（約 ±42°）
      vec2 cssPx = vec2(1.0 / uCssSize.x, 1.0 / uCssSize.y);
      vec2 axMain = normalize(vec2(side * 0.78, 1.0)) * cssPx;
      vec2 axPerp = vec2(-axMain.y / cssPx.y * cssPx.x, axMain.x / cssPx.x * cssPx.y);
      float minorR = ab * 9.0 + defocus * 7.5;
      float softMix = smoothstep(0.16, 0.68, max(ab * 0.95, defocus * 0.7));

      vec4 acc = vec4(0.0);
      float wSum = 0.0;

      // 橢圓形模糊核：20 點黃金角螺旋填滿整個橢圓，文字糊成一片而不是拖出重影
      for (int i = 0; i < 20; i++) {
        float r = sqrt((float(i) + 0.5) / 20.0);
        float th = float(i) * 2.39996;
        float w = exp(-1.1 * r * r);
        vec2 uvTap = clamp(sampleUv + axMain * (cos(th) * r * streakR) + axPerp * (sin(th) * r * minorR), 0.001, 0.999);
        acc += sampleScene(uvTap, softMix) * w;
        wSum += w;
      }

      vec3 col = acc.rgb / wSum;
      // 光線散開後對比略降（像起薄霧），不把盲區壓暗
      gl_FragColor = vec4(mix(col, vec3(0.80), 0.10 * min(ab, 1.0)), 1.0);
    }
  `;

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
    return s;
  };

  try {
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link error');
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const mkTex = (unit: number, name: string) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(prog, name), unit);
      return t;
    };

    const texSharp = mkTex(0, 'uSharp');
    const texSoft = mkTex(1, 'uSoft');
    const uLensRect = gl.getUniformLocation(prog, 'uLensRect');
    const uModeOff = gl.getUniformLocation(prog, 'uModeOff');
    const uCssSize = gl.getUniformLocation(prog, 'uCssSize');
    const uSwimVel = gl.getUniformLocation(prog, 'uSwimVel');
    const uLevel = gl.getUniformLocation(prog, 'uLevel');

    return {
      canvas: glCanvas,
      uploadScenes(sharp, soft) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texSharp);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sharp);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, texSoft);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, soft);
      },
      render(lw, lh, rectNorm, off, swimVel) {
        if (glCanvas.width !== lw || glCanvas.height !== lh) {
          glCanvas.width = lw;
          glCanvas.height = lh;
        }
        gl.viewport(0, 0, lw, lh);
        gl.uniform4f(uLensRect, rectNorm[0], rectNorm[1], rectNorm[2], rectNorm[3]);
        gl.uniform2f(uModeOff, off.dx, off.dy);
        gl.uniform2f(uCssSize, rectNorm[2] > 0 ? lw / rectNorm[2] : lw, rectNorm[3] > 0 ? lh / rectNorm[3] : lh);
        gl.uniform1f(uSwimVel, swimVel);
        gl.uniform3f(uLevel, CORR, NEAR_HW, EDGE_RISE);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      },
    };
  } catch {
    return null;
  }
}

// ── Canvas 2D 降級版：無 WebGL 時仍提供柔和漸進散光、輕微傾斜與游動 ──
function smearSymmetric(src: HTMLCanvasElement, len: number, dirX: number, dirY: number, n = 9) {
  const c = makeCanvas(src.width, src.height);
  const x = ctx2d(c);
  for (let i = 0; i < n; i++) {
    const s = (i / (n - 1)) * 2 - 1;
    const w = Math.exp(-2.2 * s * s);
    x.globalAlpha = w * 0.28;
    x.drawImage(src, s * len * 0.5 * dirX, s * len * 0.5 * dirY);
  }
  x.globalAlpha = 1;
  return c;
}

function shearGentle(src: HTMLCanvasElement, y0: number, k: number) {
  const c = makeCanvas(src.width, src.height);
  const x = ctx2d(c);
  x.drawImage(src, 0, 0);
  for (let y = Math.max(0, Math.floor(y0)); y < src.height; y += 3) {
    x.drawImage(src, 0, y, src.width, 3, k * (y - y0), y, src.width, 3);
  }
  return c;
}

export function mount(root: HTMLElement) {
  // 語言：英文頁的 #pv-root 帶 data-pv-lang="en"
  T = root.dataset.pvLang === 'en' ? STR.en : STR.zh;
  FONT = T.font;
  const stage = root.querySelector<HTMLElement>('[data-pv-stage]')!;
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!;
  const statusEl = root.querySelector<HTMLElement>('[data-pv-status]');
  const captionEl = root.querySelector<HTMLElement>('[data-pv-desc]');
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-pv-mode]'));
  const levelButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-pv-level]'));
  const levelCaptionEl = root.querySelector<HTMLElement>('[data-pv-level-desc]');
  const hint = root.querySelector<HTMLElement>('[data-pv-hint]');
  const ctx = ctx2d(canvas);
  const glRenderer = createGLRenderer();

  let mode: Mode = 'fit';
  let W = 0, H = 0, dpr = 1;
  let Ly = 0, Lw = 0, Lh = 0;
  let gx = 0, gy = 0;
  let prevGx = 0, swimVel = 0;
  let sharp: HTMLCanvasElement, outerBg: HTMLCanvasElement;
  let soft: HTMLCanvasElement, sideL: HTMLCanvasElement, sideR: HTMLCanvasElement, tmp: HTMLCanvasElement;
  const overlays: Partial<Record<Mode, HTMLCanvasElement>> = {};
  const fallbackMasks: Partial<Record<Mode, { sharp: HTMLCanvasElement; left: HTMLCanvasElement; right: HTMLCanvasElement }>> = {};

  let started = false;
  let hoverDist = 0;
  let lastPt: { x: number; y: number } | null = null;
  let raf = 0;

  // GA4：Layout 已在 <head> 定義 gtag
  const track = (name: string, params: Record<string, string>) => {
    const g = (window as unknown as { gtag?: (...a: unknown[]) => void }).gtag;
    if (typeof g === 'function') g('event', name, { event_category: 'ProgressiveView', page_location: location.href, ...params });
  };
  const markStarted = (method: string) => {
    if (started) return;
    started = true;
    if (hint) hint.style.opacity = '0';
    track('pview_interact_start', { method });
  };

  // 建立分區弧線、漸層底色與標示層（僅在初始化／切換模式時運算）
  function buildOverlay(m: Mode) {
    const off = MODES[m];
    const c = makeCanvas(Lw * dpr, Lh * dpr);
    const x = ctx2d(c);

    const gw = 140, gh = Math.round((140 * Lh) / Lw);

    x.save();
    x.scale(dpr, dpr);
    lensPath(x, 0, 0, Lw, Lh);
    x.clip();

    const P = (u: number, v: number): [number, number] => [(u + 0.5) * Lw, v * Lh];
    const f = FC + off.dy;

    // 清楚範圍的邊界：細虛線只當輔助標示，實際的模糊是漸層、沒有硬邊界
    x.lineCap = 'round';
    x.lineJoin = 'round';
    x.setLineDash([]);
    x.strokeStyle = 'rgba(15,30,51,0.30)';
    x.lineWidth = 2.2;
    traceIsoContour(x, off, 0, P);
    x.setLineDash([3, 6]);
    x.strokeStyle = 'rgba(201,168,76,0.95)';
    x.lineWidth = 1.3;
    traceIsoContour(x, off, 0, P);
    x.setLineDash([]);

    // 配鏡十字（鏡片定位記號）
    const [fx, fy] = P(off.dx, f);
    x.strokeStyle = 'rgba(15,30,51,0.55)';
    x.lineWidth = 3;
    x.beginPath();
    x.moveTo(fx - 7, fy); x.lineTo(fx + 7, fy);
    x.moveTo(fx, fy - 7); x.lineTo(fx, fy + 7);
    x.stroke();
    x.strokeStyle = '#ffffff';
    x.lineWidth = 1.6;
    x.beginPath();
    x.moveTo(fx - 7, fy); x.lineTo(fx + 7, fy);
    x.moveTo(fx, fy - 7); x.lineTo(fx, fy + 7);
    x.stroke();

    // 分區文字標示（精算座標以確保 375px 手機與各模式下皆不裁切、不壓到關鍵物）
    const fs = Lw < 360 ? 11 : 12.5;
    x.font = `600 ${fs}px ${FONT}`;
    x.textBaseline = 'middle';
    const label = (t: string, u: number, v: number, align: CanvasTextAlign = 'center') => {
      const [px, py] = P(u, v);
      x.textAlign = align;
      x.lineWidth = 3.2;
      x.strokeStyle = 'rgba(15,30,51,0.78)';
      x.strokeText(t, px, py);
      x.fillStyle = '#f5e8c4';
      x.fillText(t, px, py);
    };

    label(T.labels[0], clamp(off.dx - 0.19, -0.30, 0.25), f - 0.08);

    // 中距離通道標籤：靠通道外側以細線引出，pd 模式往左引出避免超出右緣
    const corrToLeft = off.dx > 0.05;
    const corrLabelU = corrToLeft ? off.dx - CORR - 0.035 : off.dx + CORR + 0.035;
    const corrV = f + T_MID + 0.095;
    const [lx0, ly0] = P(corrToLeft ? off.dx - CORR * 0.6 : off.dx + CORR * 0.6, corrV);
    const [lx1, ly1] = P(corrToLeft ? off.dx - CORR - 0.025 : off.dx + CORR + 0.025, corrV);
    x.strokeStyle = 'rgba(245,232,196,0.85)';
    x.lineWidth = 1.2;
    x.beginPath(); x.moveTo(lx0, ly0); x.lineTo(lx1, ly1); x.stroke();
    label(T.labels[1], corrLabelU, corrV, corrToLeft ? 'right' : 'left');

    // 近用區標籤放在手機右側（置中會壓到手機畫面上的對話泡泡）
    // 近用區夠寬就標在裡面；較窄時標在外側、用細線引出，避免標籤落在模糊區被誤認
    const nearV = Math.min(0.92, f + T_NEAR + 0.22);
    if (NEAR_HW > 0.25 || off.dx > 0.05) {
      label(T.labels[2], off.dx + 0.135, nearV, 'left');
    } else {
      const [nx0, ny0] = P(off.dx + NEAR_HW - 0.02, nearV);
      const [nx1, ny1] = P(off.dx + NEAR_HW + 0.025, nearV);
      x.strokeStyle = 'rgba(245,232,196,0.85)';
      x.lineWidth = 1.2;
      x.beginPath(); x.moveTo(nx0, ny0); x.lineTo(nx1, ny1); x.stroke();
      label(T.labels[2], off.dx + NEAR_HW + 0.035, nearV, 'left');
    }
    label(T.labels[3], off.dx > 0.05 ? -0.25 : -0.30, Math.min(0.84, f + T_MID + 0.19));

    // 眼睛平視高度參考線（固定於鏡框內瞳孔預設高度，方便對照低驗配偏移）
    const ey = FC * Lh;
    x.fillStyle = 'rgba(255,255,255,0.92)';
    x.fillRect(0, ey - 1, 13, 2);
    x.fillRect(Lw - 13, ey - 1, 13, 2);
    x.font = `500 ${fs - 1}px ${FONT}`;
    x.textAlign = 'left';
    x.lineWidth = 3;
    x.strokeStyle = 'rgba(15,30,51,0.78)';
    x.strokeText(T.eyeLevel, 17, ey);
    x.fillStyle = '#ffffff';
    x.fillText(T.eyeLevel, 17, ey);
    x.restore();

    overlays[m] = c;

    // 若無 WebGL，同步產生 2D 降級遮罩
    if (!glRenderer) {
      const mSmall = [makeCanvas(gw, gh), makeCanvas(gw, gh), makeCanvas(gw, gh)];
      const mImgs = mSmall.map(sc => ctx2d(sc).createImageData(gw, gh));
      for (let j = 0; j < gh; j++) {
        const v = (j + 0.5) / gh;
        const inFocus = 1 - smoothstep(0.1, 0.8, defocusAt(v, off));
        for (let i = 0; i < gw; i++) {
          const u = (i + 0.5) / gw - 0.5;
          const z = zoneAt(u, v, off);
          const p = (j * gw + i) * 4;
          if (z !== 3) {
            mImgs[0].data[p + 3] = Math.round(255 * inFocus);
          } else {
            const ab = clamp01(aberration(u, v, off));
            mImgs[0].data[p + 3] = Math.round(255 * inFocus * Math.pow(1 - ab, 3.5));
            mImgs[u < off.dx ? 1 : 2].data[p + 3] = Math.round(255 * Math.min(1, 0.25 + ab));
          }
        }
      }
      const big = mSmall.map((sc, idx) => {
        ctx2d(sc).putImageData(mImgs[idx], 0, 0);
        const b = makeCanvas(Lw * dpr, Lh * dpr);
        const bx = ctx2d(b);
        bx.imageSmoothingEnabled = true;
        bx.drawImage(sc, 0, 0, b.width, b.height);
        return b;
      });
      fallbackMasks[m] = { sharp: big[0], left: big[1], right: big[2] };
    }
  }

  function setup() {
    const r = stage.getBoundingClientRect();
    const newW = Math.round(r.width), newH = Math.round(r.height);
    if (!newW || !newH || (newW === W && newH === H)) return;
    const ratioX = W ? gx / W : 0.5;
    const ratioY = H ? gy / H : -1;
    W = newW; H = newH;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    Ly = H * 0.04;
    Lh = H * 0.92;
    Lw = Math.min(W * 0.92, Lh * 1.32);
    const b1 = Ly + (FC + T_MID) * Lh;
    const b2 = Ly + (FC + T_NEAR) * Lh;

    sharp = makeCanvas(W * dpr, H * dpr);
    const sx = ctx2d(sharp);
    sx.scale(dpr, dpr);
    drawScene(sx, W, H, b1, b2);

    soft = blurCanvas(sharp, Math.round(4 * dpr));
    const outerBlur = blurCanvas(sharp, Math.round(9 * dpr));
    outerBg = makeCanvas(outerBlur.width, outerBlur.height);
    const ox = ctx2d(outerBg);
    ox.drawImage(outerBlur, 0, 0);
    ox.fillStyle = 'rgba(15,26,44,0.52)';
    ox.fillRect(0, 0, outerBg.width, outerBg.height);

    if (glRenderer) {
      glRenderer.uploadScenes(sharp, soft);
    } else {
      const y0 = (Ly + FC * Lh) * dpr;
      const smear = 16 * dpr;
      sideL = blurCanvas(smearSymmetric(shearGentle(sharp, y0, 0.07), smear, 0.72, 0.92), Math.round(2 * dpr));
      sideR = blurCanvas(smearSymmetric(shearGentle(sharp, y0, -0.07), smear, -0.72, 0.92), Math.round(2 * dpr));
      tmp = makeCanvas(Lw * dpr, Lh * dpr);
    }

    rebuildOverlay();

    gx = ratioX * W;
    gy = ratioY >= 0 ? ratioY * H : b1 + (b2 - b1) * 0.5; // 預設視線落在電腦螢幕
    prevGx = gx;
    clampGaze();
    draw();
  }

  // 清掉已算好的分區圖層，照目前的尺寸與設計等級重算
  function rebuildOverlay() {
    (Object.keys(overlays) as Mode[]).forEach(k => delete overlays[k]);
    (Object.keys(fallbackMasks) as Mode[]).forEach(k => delete fallbackMasks[k]);
    buildOverlay(mode);
  }

  function clampGaze() {
    gx = clamp(gx, 0, W);
    gy = clamp(gy, Ly + Lh * 0.02, Ly + Lh * 0.97);
  }

  function paintThrough2D(layer: HTMLCanvasElement, mask: HTMLCanvasElement, lx: number, ly: number, shift = 0) {
    const t = ctx2d(tmp);
    t.globalCompositeOperation = 'source-over';
    t.clearRect(0, 0, tmp.width, tmp.height);
    const sx0 = Math.max(0, lx), sx1 = Math.min(layer.width, lx + tmp.width);
    if (sx1 <= sx0) return;
    t.drawImage(layer, sx0, ly, sx1 - sx0, tmp.height, sx0 - lx + shift, 0, sx1 - sx0, tmp.height);
    t.globalCompositeOperation = 'destination-in';
    t.drawImage(mask, 0, 0);
    ctx.drawImage(tmp, lx, ly);
  }

  function draw() {
    raf = 0;
    const ov = overlays[mode];
    if (!ov) return;

    // 計算轉頭速度並平滑衰減（造成周邊畫面的真實游動感，靜止後自動停止重繪）
    const dGx = (gx - prevGx) / Math.max(1, W);
    prevGx = gx;
    swimVel = clamp(swimVel * 0.76 + dGx * 3.8, -1, 1);
    if (Math.abs(swimVel) < 0.002) swimVel = 0;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(outerBg, 0, 0);

    const lx = Math.round((gx - Lw * 0.5) * dpr);
    const ly = Math.round(Ly * dpr);
    const lw = Math.round(Lw * dpr);
    const lh = Math.round(Lh * dpr);

    ctx.save();
    lensPath(ctx, lx, ly, lw, lh);
    ctx.clip();

    if (glRenderer) {
      glRenderer.render(
        lw, lh,
        [lx / canvas.width, ly / canvas.height, lw / canvas.width, lh / canvas.height],
        MODES[mode],
        swimVel
      );
      ctx.drawImage(glRenderer.canvas, lx, ly, lw, lh);
    } else {
      const mk = fallbackMasks[mode]!;
      ctx.drawImage(soft, 0, 0);
      const swm = Math.round((gx - W * 0.5) * 0.05 * dpr + swimVel * 14 * dpr);
      paintThrough2D(sideL, mk.left, lx, ly, swm);
      paintThrough2D(sideR, mk.right, lx, ly, -swm);
      paintThrough2D(sharp, mk.sharp, lx, ly);
    }

    ctx.drawImage(ov, lx, ly, lw, lh);

    // 鏡片上方微弱光學反光（增加玻璃立體質感，不遮擋視野）
    const sheen = ctx.createLinearGradient(lx, ly, lx + lw * 0.35, ly + lh * 0.45);
    sheen.addColorStop(0, 'rgba(255,255,255,0.11)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.03)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(lx, ly, lw, lh);
    ctx.restore();

    // 鏡框陰影與雙層藏藍／品牌金框線
    ctx.save();
    ctx.shadowColor = 'rgba(10,18,32,0.45)';
    ctx.shadowBlur = 14 * dpr;
    ctx.shadowOffsetY = 5 * dpr;
    ctx.lineWidth = 7 * dpr;
    ctx.strokeStyle = '#1a2f4e';
    lensPath(ctx, lx, ly, lw, lh);
    ctx.stroke();
    ctx.restore();

    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeStyle = '#c9a84c';
    lensPath(ctx, lx, ly, lw, lh);
    ctx.stroke();

    // 兩側鏡腳／樁頭細部提示，強化鏡片意象
    const earY = ly + lh * 0.19;
    ctx.fillStyle = '#1a2f4e';
    ctx.fillRect(lx - 8 * dpr, earY, 10 * dpr, 6 * dpr);
    ctx.fillRect(lx + lw - 2 * dpr, earY, 10 * dpr, 6 * dpr);
    ctx.fillStyle = '#c9a84c';
    ctx.fillRect(lx - 4 * dpr, earY + 1.5 * dpr, 4 * dpr, 3 * dpr);
    ctx.fillRect(lx + lw, earY + 1.5 * dpr, 4 * dpr, 3 * dpr);

    // 視線準星（代表瞳孔視線落點）
    const cx = gx * dpr, cy = gy * dpr;
    ctx.lineWidth = 2.8 * dpr;
    ctx.strokeStyle = 'rgba(15,26,44,0.72)';
    ctx.beginPath(); ctx.arc(cx, cy, 13 * dpr, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.6 * dpr;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(cx, cy, 13 * dpr, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#c9a84c';
    ctx.beginPath(); ctx.arc(cx, cy, 3 * dpr, 0, Math.PI * 2); ctx.fill();

    updateStatus();
    if (swimVel !== 0) schedule();
  }

  let lastStatus = '';
  function updateStatus() {
    if (!statusEl) return;
    const v = (gy - Ly) / Lh;
    const z = zoneAt(0, v, MODES[mode]);
    const band = bandAt(v);
    const clear = z !== 3 && defocusAt(v, MODES[mode]) < 0.25;
    // 法務：前綴「示意」、主詞鎖在「這一區畫面」，避免被讀成對訪客本人的檢測結果
    const s = T.status(T.bands[band], T.zones[z], clear);
    if (s === lastStatus) return;
    lastStatus = s;
    statusEl.textContent = s;
    statusEl.dataset.clear = clear ? '1' : '0';
  }

  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
  const toLocal = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  let dragging = false;
  canvas.addEventListener('pointerdown', e => {
    dragging = true;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 舊瀏覽器沒有也沒關係 */ }
    const p = toLocal(e);
    gx = p.x; gy = p.y; clampGaze(); schedule();
    markStarted(e.pointerType === 'mouse' ? 'mouse_drag' : 'touch_drag');
  });

  canvas.addEventListener('pointermove', e => {
    const p = toLocal(e);
    // 桌機滑鼠：滑過就跟著動；手指／觸控筆：按住拖曳才動
    if (!dragging && e.pointerType !== 'mouse') return;
    if (!dragging && lastPt) {
      hoverDist += Math.abs(p.x - lastPt.x) + Math.abs(p.y - lastPt.y);
      if (hoverDist > 150) markStarted('mouse_hover');
    }
    lastPt = p;
    gx = p.x; gy = p.y; clampGaze(); schedule();
  });

  const end = () => { dragging = false; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => { lastPt = null; });

  // 鍵盤：方向鍵移動視線（無障礙）
  canvas.addEventListener('keydown', e => {
    const step = 16;
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = map[e.key];
    if (!d) return;
    e.preventDefault();
    gx += d[0]; gy += d[1]; clampGaze(); schedule();
    markStarted('keyboard');
  });

  // 三個對照按鈕
  buttons.forEach(b => {
    b.addEventListener('click', () => {
      const m = b.dataset.pvMode as Mode;
      if (!MODES[m] || m === mode) return;
      mode = m;
      if (!overlays[m]) buildOverlay(m);
      buttons.forEach(o => o.setAttribute('aria-pressed', String(o === b)));
      if (captionEl) captionEl.textContent = b.dataset.pvCaption || '';
      track('pview_toggle_fit', { fit_mode: m });
      schedule();
    });
  });

  // 設計等級按鈕（英文頁沒有這組，維持 low）
  levelButtons.forEach(b => {
    b.addEventListener('click', () => {
      const lv = b.dataset.pvLevel as Level;
      if (!LEVELS[lv] || b.getAttribute('aria-pressed') === 'true') return;
      ({ corr: CORR, near: NEAR_HW, rise: EDGE_RISE } = LEVELS[lv]);
      rebuildOverlay();
      levelButtons.forEach(o => o.setAttribute('aria-pressed', String(o === b)));
      if (levelCaptionEl) levelCaptionEl.textContent = b.dataset.pvCaption || '';
      track('pview_toggle_level', { lens_level: lv });
      schedule();
    });
  });

  setup();
  root.dataset.pvReady = '1';

  if (typeof ResizeObserver !== 'undefined') {
    let t = 0;
    new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(setup, 120); }).observe(stage);
  } else {
    window.addEventListener('resize', () => setup());
  }
}
