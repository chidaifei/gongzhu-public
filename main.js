/* =========================================================================
 * 拱猪网页对局：南(你)点牌出牌，东/北/西由 AI 出牌；可自动对弈。
 * ========================================================================= */

let game = new GongZhuGame('exceptSheep');
let autopilot = false;
let speed = 350;
let waitingHuman = false;
let started = false;   // 是否已点「开始游戏」
let engineLogShown = 0; // 已渲染到界面的引擎日志条数
let timer = null;

// 三对手策略（每局随机重抽）与「你(挂机)」策略
let oppAI = ['heuristic', 'heuristic', 'heuristic'];
let myAI = 'heuristic';
const ALGO_SHORT = { heuristic: '稳健', greedy: '激进', random: '生手' };

const $ = s => document.querySelector(s);
const SIDE = ['Bottom', 'Right', 'Top', 'Left'];          // player -> 座位 id 后缀（与 HTML 驼峰一致）

/* ---------- 渲染 ---------- */

function cardEl(c, cls) {
  const d = document.createElement('div');
  d.className = 'card ' + cls + ' ' + ((cardSuit(c) === 'H' || cardSuit(c) === 'D') ? 'red' : 'black');
  // 左上角标：上花色下数字（叠放时只露角标即可认牌）
  const corner = document.createElement('span');
  corner.className = 'corner';
  const s1 = document.createElement('span'); s1.textContent = SUIT_SYMBOL[cardSuit(c)];
  const s2 = document.createElement('span'); s2.textContent = cardRank(c);
  corner.appendChild(s1); corner.appendChild(s2);
  d.appendChild(corner);
  return d;
}

function renderSeat(p) {
  const el = $('#seat' + SIDE[p]);
  el.querySelector('.seat-name').textContent = SEAT_NAME[p];
  el.querySelector('.seat-count').textContent = game.over ? '0' : game.hands[p].length;

  // 实时得分（QQ 分，局中按已收分牌算，局终用结算值）——正绿负红，跟 QQ 游戏一样
  const scEl = el.querySelector('.seat-score');
  if (scEl) {
    let pt;
    if (game.over) pt = game.pointsLast[p];
    else {
      const raw = computeRawScores(game.captured, game.exposed);
      pt = toPoints(raw)[p];
    }
    scEl.textContent = (pt > 0 ? '+' : '') + pt;
    scEl.style.color = pt >= 0 ? '#7f7' : '#f77';
  }

  // 各家手牌（mini 显示，跟记牌器一样看得清）；你的座位区不重复显示（底部已有大牌）
  const handEl = el.querySelector('.seat-hand');
  if (handEl) {
    handEl.innerHTML = '';
    if (p !== 0) game.hands[p].forEach(c => handEl.appendChild(cardEl(c, 'mini')));
  }

  // 亮牌显示成一张张小牌，醒目直观
  const ex = el.querySelector('.seat-exposed');
  ex.innerHTML = '';
  Object.keys(game.exposed[p]).forEach(k => {
    if (!game.exposed[p][k]) return;
    ex.appendChild(cardEl(k, 'mini'));
  });

  // 吃到的分牌：显示在各自座位旁，用花色花纹（♥2 ♠Q ♦J ♣10），红红黑黑
  const cap = el.querySelector('.seat-captured');
  cap.innerHTML = '';
  const sc = game.captured[p].filter(c => c === 'SQ' || c === 'DJ' || c === 'C10' || cardSuit(c) === 'H');
  sc.forEach(c => {
    const s = document.createElement('span');
    s.textContent = SUIT_SYMBOL[cardSuit(c)] + cardRank(c);
    s.style.color = (cardSuit(c) === 'H' || cardSuit(c) === 'D') ? '#ff7b7b' : '#fff';
    s.style.marginRight = '4px';
    cap.appendChild(s);
  });
}

function renderTrick() {
  // 已出的牌直接摆在桌面上：四方位 slot（0南 1东 2北 3西），无底板；
  // 墩结束后显示上一墩结果，赢家高亮（★收）——看清谁大谁收
  let cards = game.trick.map(t => ({ p: t.p, card: t.card }));
  let winner = -1;
  if (cards.length === 0 && game.lastTrickWinner !== undefined && !game.over) {
    cards = game.lastTrickCards || [];
    winner = game.lastTrickWinner;
  }
  for (let p = 0; p < 4; p++) {
    const slot = $('#trick' + p);
    if (!slot) continue;
    slot.innerHTML = '';
    const lab = document.createElement('div');
    lab.className = 'slot-label' + (p === winner ? ' win' : '');
    lab.textContent = SEAT_NAME[p] + (p === winner ? ' ★收' : '');
    slot.appendChild(lab);
    const t = cards.find(x => x.p === p);
    if (t) {
      const c = cardEl(t.card, 'trick');
      if (p === winner) c.classList.add('win');
      slot.appendChild(c);
    }
  }
}

// 外面未出的牌：四列（黑桃 红桃 梅花 方块）纵向格，A在上2在下，
// 每张牌固定位置；不在我手上且未打出的显示，出完的原地空出不显示
function renderOutside() {
  const el = $('#outsideBody');
  el.innerHTML = '';
  if (!started || game.over) return;
  const mine = new Set(game.hands[0]);
  const playedSet = new Set(game.played.map(t => t.card));
  const order = ['S', 'H', 'C', 'D'];                 // 黑桃 红桃 梅花 方块
  const ranks = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'];
  const grid = document.createElement('div');
  grid.className = 'os-grid';
  for (const r of ranks) {
    for (const s of order) {
      const cell = document.createElement('div');
      cell.className = 'os-cell';
      const c = s + r;
      if (!mine.has(c) && !playedSet.has(c)) {
        const red = (s === 'H' || s === 'D');
        cell.innerHTML =
          '<span class="os-cs" style="color:' + (red ? '#ff7b7b' : '#e8e8e8') + '">' + SUIT_SYMBOL[s] + '</span>' +
          '<span style="color:' + (red ? '#ff7b7b' : '#e8e8e8') + '">' + r + '</span>';
      }
      grid.appendChild(cell);
    }
  }
  el.appendChild(grid);
}

function renderHand() {
  const handEl = $('#hand');
  handEl.innerHTML = '';
  if (!started || game.over) { $('#handHint').textContent = ''; return; }
  const hand = game.hands[0];
  const legal = waitingHuman ? game.legalMoves(0) : [];
  hand.forEach(c => {
    const d = cardEl(c, 'hand-card');
    if (waitingHuman && legal.includes(c)) d.classList.add('legal');   // 只给可出的牌金色提示，不灰化别的牌
    d.onclick = () => onHandClick(c);
    handEl.appendChild(d);
  });
  $('#handHint').textContent =
    waitingHuman
      ? (game.played.length === 0 ? '首张必须出梅花2' : '点击高亮牌出牌')
      : '';
}

function specialLabel(p) {
  if (!game.over) return '';
  const caps = game.captured[p];
  const hearts = caps.filter(c => cardSuit(c) === 'H').length;
  const slam = hearts === 13 && caps.includes('SQ') && caps.includes('DJ') && caps.includes('C10');
  if (slam) return '满贯';
  if (hearts === 13) return '全红';
  return '';
}

function renderScore() {
  const tb = $('#scoreTable tbody');
  tb.innerHTML = '';
  for (let p = 0; p < 4; p++) {
    const tr = document.createElement('tr');
    if (p === 0) tr.classList.add('me');
    const label = specialLabel(p);
    const rawTxt = game.over ? game.rawLast[p] : '—';
    const ptTxt = game.over ? game.pointsLast[p] : '—';
    tr.innerHTML =
      `<td>${SEAT_NAME[p]}</td>` +
      `<td>${rawTxt} ${label ? `<span class="grand">${label}</span>` : ''}</td>` +
      `<td class="${game.pointsLast[p] > 0 ? 'good' : ''}">${ptTxt}</td>` +
      `<td class="${game.cumulative[p] > 0 ? 'good' : ''}">${game.cumulative[p]}</td>`;
    tb.appendChild(tr);
  }
}

function renderStatus() {
  const st = $('#status');
  if (!started) { st.textContent = '点击「开始游戏」开始对局\n模式：' + game.modeName() + ' · QQ计分'; return; }
  if (game.over) {
    const best = game.cumulative.indexOf(Math.max(...game.cumulative));
    const nextDelay = autopilot ? Math.max(1, Math.round(speed * 3 / 1000)) : 6;
    st.textContent = `第 ${game.handNo} 局结束 · ${SEAT_NAME[best]} 暂时领先\n${nextDelay} 秒后自动开始下一局（点「新的一局」立即开始）`;
  } else {
    const p = game.currentPlayer();
    const trickNo = Math.floor(game.played.length / 4) + 1;
    let txt = `第 ${game.handNo} 局 · 第 ${trickNo} 轮\n轮到 ${SEAT_NAME[p]}`;
    if (p === 0 && waitingHuman) txt += ' — 轮到你出牌';
    st.textContent = txt;
  }
}

function renderAll() {
  for (let p = 0; p < 4; p++) renderSeat(p);
  renderTrick();
  renderHand();
  renderOutside();
  renderScore();
  renderStatus();
  flushEngineLog();
  $('#btnNew').disabled = !game.over;
}

function appendLog(msg) {
  const el = $('#log');
  const d = document.createElement('div');
  d.textContent = msg;
  el.appendChild(d);
  el.scrollTop = el.scrollHeight;
}

// 把引擎日志（局开始/吃墩/结算）逐条刷到界面
function flushEngineLog() {
  while (engineLogShown < game.log.length) {
    appendLog(game.log[engineLogShown]);
    engineLogShown++;
  }
}

/* ---------- 对局流程 ---------- */

// 按座位分发出牌：0=你(挂机用 myAI)，1/2/3=随机分配的对手策略
function dispatchMove(game, p) {
  if (p === 0) return seats.getStrategy(myAI)(game, p);
  return seats.getStrategy(oppAI[p - 1])(game, p);
}

function renderAlgoLine() {
  const el = $('#algoLine');
  if (!el) return;
  const me = autopilot ? ALGO_SHORT[myAI] + '(挂机)' : '手动';
  el.textContent = `你=${me} · 右家=${ALGO_SHORT[oppAI[0]]} · 对家=${ALGO_SHORT[oppAI[1]]} · 左家=${ALGO_SHORT[oppAI[2]]}`;
}

function advance() {
  clearTimeout(timer);
  if (game.over) {
    renderAll();
    // 打完自动开下一局：自动对弈等短一点，手动模式等 6 秒（点「新的一局」可立即开始）
    timer = setTimeout(newHand, autopilot ? speed * 3 : 6000);
    return;
  }

  const p = game.currentPlayer();
  if (p === 0 && !autopilot) { waitingHuman = true; renderAll(); return; }

  const card = dispatchMove(game, p);
  game.playMove(p, card);
  if (!game.over) appendLog(`${SEAT_NAME[p]} 出 ${SUIT_SYMBOL[cardSuit(card)]}${cardRank(card)}`);
  renderAll();
  timer = setTimeout(advance, speed);
}

function onHandClick(c) {
  if (!waitingHuman) return;
  const legal = game.legalMoves(0);
  if (!legal.includes(c)) { appendLog('⚠ 这张不能出'); return; }
  waitingHuman = false;
  game.playMove(0, c);
  appendLog(`你 出 ${SUIT_SYMBOL[cardSuit(c)]}${cardRank(c)}`);
  renderAll();
  timer = setTimeout(advance, speed);
}

function newHand() {
  if (!game.over) { appendLog('本局还没打完'); return; }
  clearTimeout(timer); waitingHuman = false;
  game.nextHand();
  oppAI = seats.randomOpponents();   // 三家对手重新随机分配
  appendLog('—— 新的一局（对手：' + oppAI.map(a => ALGO_SHORT[a]).join(' / ') + '）——');
  renderAll();
  renderAlgoLine();
  advance();
}

function startGame() {
  clearTimeout(timer); waitingHuman = false;
  started = true;
  game = new GongZhuGame($('#modeSel').value);
  oppAI = seats.randomOpponents();
  engineLogShown = 0;
  $('#log').innerHTML = '';
  appendLog('—— 开始游戏（对手：' + oppAI.map(a => ALGO_SHORT[a]).join(' / ') + '）——');
  renderAll();
  renderAlgoLine();
  advance();
}

/* ---------- 初始化 ---------- */

function stopGame() {
  clearTimeout(timer);
  autopilot = false;
  waitingHuman = false;
  if ($('#autoToggle')) $('#autoToggle').checked = false;
  appendLog('⏹ 已停止（点「开始游戏」或勾选自动对弈继续）');
  renderAll();
  renderAlgoLine();
}

function setup() {
  $('#btnStart').onclick = startGame;
  $('#btnNew').onclick = newHand;
  $('#btnStop').onclick = stopGame;
  $('#autoToggle').onchange = e => {
    autopilot = e.target.checked;
    if (autopilot) advance();   // 开启即接管，即使正等你出牌
  };
  $('#speedSel').onchange = e => { speed = parseInt(e.target.value, 10); };
  speed = parseInt($('#speedSel').value, 10) || speed;   // 初始用下拉值（默认 2 秒）
  $('#myAISel').onchange = e => { myAI = e.target.value; renderAlgoLine(); };
  renderAll();   // 初始停在「点击开始游戏」，不自动发牌
  renderAlgoLine();
}

setup();
