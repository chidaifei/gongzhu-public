/* =========================================================================
 * 拱猪规则引擎（QQ / 联众系）
 * - 4 人，一副牌 52 张，每人 13 张
 * - 亮牌模式：exceptSheep（除羊全亮）/ all（全亮）/ free（自由）
 * - QQ 计分：原始分 → 归一化 → ×12 积分
 * - 特殊：全红、满贯（猪羊满圈）、只拿变压器、第4张自动亮、亮牌首轮禁出
 * 浏览器（<script>）与 Node（require）均可使用。
 * ========================================================================= */

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUIT_SYMBOL = { S: '♠', H: '♥', D: '♦', C: '♣' };
const SUIT_NAME = { S: '黑桃', H: '红桃', D: '方块', C: '梅花' };
// 座位 0=你(下) 1=右家 2=对家 3=左家（出牌顺序 0→1→2→3）
const SEAT_NAME = ['你', '右家', '对家', '左家'];
const SEAT_SIDE = ['bottom', 'right', 'top', 'left'];

// 红桃分（正值，最后按负分计；亮红桃A 则整体 ×2）
const HEART_VALUE = {
  'A': 50, 'K': 40, 'Q': 30, 'J': 20,
  '10': 10, '9': 10, '8': 10, '7': 10, '6': 10, '5': 10,
  '4': 0, '3': 0, '2': 0,
};

// 可亮牌：猪、羊、变压器、红桃A
const KEY_CARDS = ['SQ', 'DJ', 'C10', 'HA'];

const cardSuit = c => c[0];
const cardRank = c => c.slice(1);
const rankIndex = r => RANKS.indexOf(r);
const heartVal = c => (cardSuit(c) === 'H') ? HEART_VALUE[cardRank(c)] : 0;

function buildDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(s + r);
  return d;
}

// 可复现随机数（测试用）
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(a, rnd) {
  rnd = rnd || Math.random;
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

const HAND_SUIT_ORDER = ['S', 'H', 'C', 'D'];   // 手牌花色顺序：黑 红 梅 方
function sortHand(h) {
  return h.slice().sort((a, b) =>
    (HAND_SUIT_ORDER.indexOf(cardSuit(a)) - HAND_SUIT_ORDER.indexOf(cardSuit(b))) ||
    (rankIndex(cardRank(a)) - rankIndex(cardRank(b))));
}

// 亮牌模式 → 强制亮牌集
function forcedExpose(mode) {
  if (mode === 'all') return { SQ: true, DJ: true, C10: true, HA: true };
  if (mode === 'exceptSheep') return { SQ: true, DJ: false, C10: true, HA: true };
  return { SQ: false, DJ: false, C10: false, HA: false }; // free：由玩家选择
}

/* -------------------------------------------------------------------------
 * 单副牌计分
 * captured[p]：p 吃到的牌（含 0 分牌）
 * exposedSets[p]：p 亮出的牌，形如 { SQ:true, C10:true }
 * 返回原始分数组 [p0,p1,p2,p3]
 * ------------------------------------------------------------------------- */
function computeRawScores(captured, exposedSets) {
  const heartsDoubled = exposedSets.some(es => es['HA'] === true);
  const heartsPositive = 200 * (heartsDoubled ? 2 : 1); // 13 张红桃全部转正后的分值
  const raw = [0, 0, 0, 0];

  for (let p = 0; p < 4; p++) {
    const cards = captured[p];
    const ex = exposedSets[p];
    const hearts = cards.filter(c => cardSuit(c) === 'H');
    const hasPig = cards.includes('SQ');
    const hasSheep = cards.includes('DJ');
    const hasTrans = cards.includes('C10');
    const pigExposed = !!ex['SQ'];
    const sheepExposed = !!ex['DJ'];
    const transExposed = !!ex['C10'];
    const allHearts = hearts.length === 13;
    const grandSlam = allHearts && hasPig && hasSheep && hasTrans;

    let score;
    if (grandSlam) {
      // 猪羊满圈：全红 + 猪 + 羊 + 变压器，全部转正
      score = (heartsPositive + (pigExposed ? 200 : 100) + (sheepExposed ? 200 : 100))
        * (transExposed ? 4 : 2);
    } else if (allHearts) {
      // 全红：红桃转正；猪/羊/变压器按普通规则计
      const pig = hasPig ? (pigExposed ? -200 : -100) : 0;
      const sheep = hasSheep ? (sheepExposed ? 200 : 100) : 0;
      const mult = hasTrans ? (transExposed ? 4 : 2) : 1;
      score = (heartsPositive + pig + sheep) * mult;
    } else {
      const hasAnyScoreCard = hearts.length > 0 || hasPig || hasSheep;
      if (hasTrans && !hasAnyScoreCard) {
        // 只拿变压器、没有其他分牌
        score = transExposed ? 100 : 50;
      } else {
        let hSum = hearts.reduce((s, c) => s + heartVal(c), 0);
        if (heartsDoubled) hSum *= 2;
        const pig = hasPig ? (pigExposed ? -200 : -100) : 0;
        const sheep = hasSheep ? (sheepExposed ? 200 : 100) : 0;
        const mult = hasTrans ? (transExposed ? 4 : 2) : 1;
        score = (-hSum + pig + sheep) * mult;   // 红桃为负分
      }
    }
    raw[p] = score;
  }
  return raw;
}

// QQ 计分：归一化后 ×12
// 某家 = 原始分 − (其余三家原始分之和 ÷ 3)，再 ×12
function toPoints(raw) {
  const total = raw.reduce((a, b) => a + b, 0);
  return raw.map(r => Math.round((r - (total - r) / 3) * 12));
}

/* -------------------------------------------------------------------------
 * 主引擎
 * ------------------------------------------------------------------------- */
class GongZhuGame {
  constructor(mode = 'exceptSheep', seed = null) {
    this.mode = mode;                    // 'exceptSheep' | 'all' | 'free'
    this.rng = (seed !== null && seed !== undefined) ? mulberry32(seed) : Math.random;

    this.hands = [[], [], [], []];       // 各家手牌
    this.captured = [[], [], [], []];    // 各家吃到的牌
    this.exposed = [{}, {}, {}, {}];     // 各家亮出的牌
    this.played = [];                    // 本局所有出牌 [{p,card}]
    this.trick = [];                     // 当前轮 [{p,card}]
    this.leader = 0;                     // 当前轮首家
    this.suitLedBefore = { S: 0, H: 0, D: 0, C: 0 }; // 各花色已作为领出花色的轮数（用于亮牌禁出）
    this.lastPigWinner = null;           // 上一局吃猪者（下一局首家）
    this.lastTrickWinner = undefined;    // 上一墩赢家（界面显示）
    this.lastTrickCards = [];            // 上一墩各家出的牌
    this.handNo = 0;                     // 当前局数（1 起）
    this.over = false;                   // 本局是否结束

    this.rawLast = [0, 0, 0, 0];
    this.pointsLast = [0, 0, 0, 0];
    this.cumulative = [0, 0, 0, 0];      // 累计积分
    this.log = [];
    this._deal();
  }

  _deal() {
    this.handNo++;
    const first = this.handNo === 1;
    const deck = shuffle(buildDeck(), this.rng);
    this.hands = [[], [], [], []];
    for (let i = 0; i < 52; i++) this.hands[i % 4].push(deck[i]);
    this.hands = this.hands.map(sortHand);

    this.captured = [[], [], [], []];
    this.played = [];
    this.trick = [];
    this.suitLedBefore = { S: 0, H: 0, D: 0, C: 0 };
    this.lastTrickWinner = undefined;
    this.lastTrickCards = [];
    this.over = false;

    // 亮牌
    this.exposed = [{}, {}, {}, {}];
    const fe = forcedExpose(this.mode);
    for (let p = 0; p < 4; p++) {
      for (const c of this.hands[p]) {
        if (fe[c] === true) this.exposed[p][c] = true;
      }
    }
    // 第 4 张自动亮：同一种关键牌已亮 3 张时，剩余 1 张自动亮
    for (const k of KEY_CARDS) {
      const holders = [];
      for (let p = 0; p < 4; p++) if (this.hands[p].includes(k)) holders.push(p);
      const expCount = holders.filter(p => this.exposed[p][k] === true).length;
      if (holders.length >= 3 && expCount === 3) {
        const last = holders.find(p => !this.exposed[p][k]);
        if (last !== undefined) this.exposed[last][k] = true;
      }
    }

    // 首家：第一局持梅花2者先出且必须出梅花2；之后每局由上一局吃猪者先出
    const c2Holder = this.hands.findIndex(h => h.includes('C2'));
    this.leader = first ? c2Holder : (this.lastPigWinner !== null ? this.lastPigWinner : c2Holder);

    this.log.push(
      first
        ? `第 ${this.handNo} 局开始（${this.modeName()}）· ${SEAT_NAME[this.leader]} 持梅花2先出`
        : `第 ${this.handNo} 局开始（${this.modeName()}）· 上一局 ${SEAT_NAME[this.lastPigWinner]} 收猪，本轮先出`
    );
  }

  modeName() {
    return { exceptSheep: '除羊全亮', all: '全亮', free: '自由亮牌' }[this.mode] || this.mode;
  }

  // 当前轮出牌的是哪家（-1 表示本局结束）
  currentPlayer() {
    if (this.over) return -1;
    return (this.leader + this.trick.length) % 4;
  }

  // 领出 / 跟牌的全部合法选择
  legalMoves(p) {
    const hand = this.hands[p];
    if (this.trick.length === 0) {
      // 仅第 1 局：本局第一张必须出梅花2（由持梅花2者先出）；之后每局由收猪者任意先出
      if (this.handNo === 1 && this.played.length === 0) return ['C2'];
      return hand.filter(c => {
        const s = cardSuit(c);
        // 亮过的牌在该花色首次领出时不能出（除非只有这一张）
        if (this.suitLedBefore[s] === 0 && this.exposed[p][c] === true) {
          const cnt = hand.filter(x => cardSuit(x) === s).length;
          if (cnt > 1) return false;
        }
        return true;
      });
    }
    const leadSuit = cardSuit(this.trick[0].card);
    const follow = hand.filter(c => cardSuit(c) === leadSuit);
    const pool = follow.length ? follow : hand.slice(); // 无同花色则可垫牌
    return pool.filter(c => {
      if (cardSuit(c) !== leadSuit) return true;        // 垫牌不受亮牌限制
      if (this.suitLedBefore[leadSuit] === 0 && this.exposed[p][c] === true) {
        if (follow.length > 1) return false;
      }
      return true;
    });
  }

  // 是否必须跟牌（用于 UI 提示）
  mustFollow(p) {
    if (this.trick.length === 0) return false;
    return this.hands[p].some(c => cardSuit(c) === cardSuit(this.trick[0].card));
  }

  playMove(p, card) {
    const legal = this.legalMoves(p);
    if (!legal.includes(card)) {
      throw new Error(`非法出牌：P${p} 出了 ${card}，合法为 [${legal.join(',')}]`);
    }
    const i = this.hands[p].indexOf(card);
    if (i === -1) {
      throw new Error(`出牌错误：P${p} 手里没有 ${card}`);
    }
    this.hands[p].splice(i, 1);
    this.trick.push({ p, card });
    this.played.push({ p, card });
    if (this.trick.length === 4) this._resolveTrick();
  }

  _resolveTrick() {
    const leadSuit = cardSuit(this.trick[0].card);
    this.suitLedBefore[leadSuit]++;
    let winner = this.trick[0];
    for (const t of this.trick) {
      if (cardSuit(t.card) === leadSuit &&
          rankIndex(cardRank(t.card)) > rankIndex(cardRank(winner.card))) winner = t;
    }
    // 赢家吃下整轮牌；记录上一墩结果（界面"谁大谁收"显示用）
    this.lastTrickWinner = winner.p;
    this.lastTrickCards = this.trick.map(t => ({ p: t.p, card: t.card }));
    for (const t of this.trick) this.captured[winner.p].push(t.card);
    if (this.trick.some(t => t.card === 'SQ')) this.lastPigWinner = winner.p;

    const desc = this.trick.map(t =>
      `${SEAT_NAME[t.p]}${SUIT_SYMBOL[cardSuit(t.card)]}${cardRank(t.card)}`).join(' ');
    this.log.push(`[${Math.floor(this.played.length / 4)}轮] ${SEAT_NAME[winner.p]} 吃到 → ${desc}`);
    this.trick = [];
    this.leader = winner.p;

    if (this.played.length === 52) this._finishHand();
  }

  _finishHand() {
    this.over = true;
    this.rawLast = computeRawScores(this.captured, this.exposed);
    this.pointsLast = toPoints(this.rawLast);
    for (let i = 0; i < 4; i++) this.cumulative[i] += this.pointsLast[i];
    const s = this.rawLast.map((r, i) =>
      `${SEAT_NAME[i]} 原始 ${r} → ${this.pointsLast[i]} 分`).join(' | ');
    this.log.push(`【第 ${this.handNo} 局结算】${s}`);
  }

  nextHand() {
    if (!this.over) throw new Error('本局未结束');
    this._deal();
  }

  // 各家吃到的分牌（用于 UI）
  capturedScoreCards() {
    return this.captured.map(cards => cards.filter(c => c === 'SQ' || c === 'DJ' || c === 'C10' || cardSuit(c) === 'H'));
  }

  // 亮牌摘要
  exposeSummary() {
    const names = { SQ: '♠Q猪', DJ: '♦J羊', C10: '♣10变压器', HA: '♥A' };
    const out = [];
    for (let p = 0; p < 4; p++) {
      const ks = Object.keys(this.exposed[p]).filter(k => this.exposed[p][k]);
      if (ks.length) out.push(`${SEAT_NAME[p]}：${ks.map(k => names[k]).join('、')}`);
    }
    return out;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    GongZhuGame, computeRawScores, toPoints, forcedExpose,
    buildDeck, cardSuit, cardRank, rankIndex, heartVal,
    SUITS, RANKS, SUIT_SYMBOL, SUIT_NAME, SEAT_NAME, SEAT_SIDE,
    HEART_VALUE, KEY_CARDS, mulberry32, sortHand,
  };
}
