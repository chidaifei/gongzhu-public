/* =========================================================================
 * 拱猪 AI（基础启发式，第一版）
 * 目标：先保证合法、大体合理，跑通整局；后续再升级为蒙特卡洛决策。
 * 策略要点：
 *  - 领出：选“安全花色”的最低牌（尽量断门、避免送猪/变压器/被贴红桃）
 *  - 跟牌：无同花色时垫牌，优先甩危险牌（猪、变压器、大红桃）
 *  - 跟牌能赢时：若当前轮安全（没有红桃/猪/变压器，且自己残余风险小）就
 *    用最小可赢牌吃下；否则垫最小牌避免拿分。
 * ========================================================================= */

if (typeof module !== 'undefined' && module.exports) {
  const e = require('./engine.js');
  for (const k in e) globalThis[k] = e[k]; // 与浏览器共用全局命名
}

// 某牌“吃下来对己方的危险度”（越高越不想拿）
function captureDanger(card, game) {
  if (card === 'SQ') return 1000;
  if (card === 'C10') return 900;
  if (cardSuit(card) === 'H') return 200 + heartVal(card); // A=250 … 5=210, 2~4=200
  return 0;
}

// 断门（无同花色垫牌）时的甩牌优先级：越高越先甩
function dumpPriority(card, game) {
  if (card === 'SQ') return 1000;   // 猪必须甩
  if (card === 'C10') return 900;   // 变压器尽量甩
  if (cardSuit(card) === 'H') return 200 + heartVal(card);
  if (card === 'DJ') return -100;   // 羊留着（自己吃 +100），不甩
  // 其他花色：甩高牌帮助断门
  return rankIndex(cardRank(card)) * 3;
}

// 领出危险度（越低越适合领出）
function leadDanger(card, game, p) {
  const s = cardSuit(card);
  const hand = game.hands[p];
  const cnt = hand.filter(c => cardSuit(c) === s).length;
  let d = 8;

  if (s === 'H') {
    // 领红桃：若自己的红桃全是 0 分小牌则较安全，否则会引别人贴红桃给自己
    const safe = hand.filter(c => cardSuit(c) === 'H' && heartVal(c) === 0).length;
    d += (safe === cnt) ? 2 : 35;
  }
  if (s === 'S' && !playedAlready('SQ', game)) d += 25;  // 猪未出，领黑桃容易被贴猪
  if (s === 'D' && !playedAlready('DJ', game)) d += 12;  // 羊未出，领方块可能送羊
  if (s === 'C' && !playedAlready('C10', game)) d += 12; // 变压器未出，领梅花风险
  // 短套优先（利于断门，以后甩危险牌）
  d -= (3 - cnt) * 3;
  return d;
}

// 某张关键牌是否已经出过
function playedAlready(id, game) {
  return game.played.some(t => t.card === id);
}

// 当前轮最高牌（跟牌用）
function trickCurrentWinner(game) {
  const leadSuit = cardSuit(game.trick[0].card);
  let best = game.trick[0];
  for (const t of game.trick) {
    if (cardSuit(t.card) === leadSuit &&
        rankIndex(cardRank(t.card)) > rankIndex(cardRank(best.card))) best = t;
  }
  return best;
}

// 当前轮是否“安全可吃”：轮上无负分、无变压器，且自己残余风险不大
function trickSafeToTake(game, p) {
  const cards = game.trick.map(t => t.card);
  if (cards.some(c => c === 'SQ' || c === 'C10' || (cardSuit(c) === 'H' && heartVal(c) > 0))) return false;
  // 手牌残余红桃/猪太多时，赢下来被迫领出会很危险
  const heartsLeft = game.hands[p].filter(c => cardSuit(c) === 'H' && heartVal(c) > 0).length;
  const hasPigLeft = game.hands[p].includes('SQ');
  if (heartsLeft >= 3 || hasPigLeft) return false;
  return true;
}

function minRank(cards) {
  let m = cards[0];
  for (const c of cards) if (rankIndex(cardRank(c)) < rankIndex(cardRank(m))) m = c;
  return m;
}

function aiChooseLead(game, p, legal) {
  let best = legal[0], bestD = Infinity;
  for (const c of legal) {
    const d = leadDanger(c, game, p);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

function aiChooseFollow(game, p, legal) {
  const leadSuit = cardSuit(game.trick[0].card);
  const follow = legal.filter(c => cardSuit(c) === leadSuit);

  if (follow.length === 0) {
    // 断门：垫最危险的牌
    return legal.slice().sort((a, b) => dumpPriority(b, game) - dumpPriority(a, game))[0];
  }

  const win = trickCurrentWinner(game);
  const beating = follow.filter(c => rankIndex(cardRank(c)) > rankIndex(cardRank(win.card)));

  if (beating.length > 0 && trickSafeToTake(game, p)) {
    return minRank(beating); // 最小可赢牌吃下，保留大牌
  }
  return minRank(follow);    // 垫最小牌
}

function aiChooseMove(game, p) {
  const legal = game.legalMoves(p);
  if (legal.length === 1) return legal[0];
  if (game.trick.length === 0) return aiChooseLead(game, p, legal);
  return aiChooseFollow(game, p, legal);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { aiChooseMove };
}
