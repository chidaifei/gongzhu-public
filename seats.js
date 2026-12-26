/* =========================================================================
 * seats.js —— 四座位算法池 + 对手随机分配
 *
 * 提供一组可互换的「出牌策略」（都实现 chooseMove(game, p)），
 * 把不同策略随机安排到三个对手座位上，让每局牌风不同。
 *
 * 策略:
 *   heuristic : 现 ai.js 启发式——稳健/防守
 *   greedy    : 激进——主动甩危险牌、领短套
 *   random    : 生手——只出合法牌
 * ========================================================================= */

if (typeof module !== 'undefined' && module.exports) {
  const e = require('./engine.js');
  for (const k in e) globalThis[k] = e[k];
  const h = require('./ai.js');
  globalThis.heuristicChoose = h.aiChooseMove;
}

/* ---- QQ 感知的单牌价值（用于激进策略的甩牌优先级） ---- */
const HP = { A: 50, K: 40, Q: 30, J: 20, '10': 10, '9': 10, '8': 10, '7': 10, '6': 10, '5': 10, '4': 0, '3': 0, '2': 0 };
function dp(c) {
  if (c === 'SQ') return -200;          // 猪：最危险，优先甩
  if (c === 'C10') return -160;         // 变压器：能甩就甩
  if (c === 'DJ') return 100;           // 羊：留着
  if (c[0] === 'H') return -(HP[c.slice(1)] * 2);
  return rankIndex(cardRank(c));
}

/* ---- 激进：跟牌垫最危险、领牌挑短套且避危险 ---- */
function greedyMove(game, p) {
  const legal = game.legalMoves(p);
  if (legal.length === 1) return legal[0];
  const leadSuit = game.trick.length ? cardSuit(game.trick[0].card) : null;
  const hand = game.hands[p];

  if (leadSuit === null) {
    // 领牌：优先短套（利于断门甩牌），同门内挑危险度低的（少送猪/羊）
    const bySuit = {};
    hand.forEach(c => (bySuit[cardSuit(c)] = bySuit[cardSuit(c)] || []).push(c));
    let best = legal[0], bestScore = -Infinity;
    for (const c of legal) {
      const cnt = bySuit[cardSuit(c)].length;
      const isShort = (cnt === 1 ? 1 : 0);
      let danger = 8;
      if (cardSuit(c) === 'S' && !playedId(game, 'SQ')) danger += 25;
      if (cardSuit(c) === 'D' && !playedId(game, 'DJ')) danger += 12;
      if (cardSuit(c) === 'C' && !playedId(game, 'C10')) danger += 12;
      const score = isShort * 40 - danger;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  // 跟牌
  const follow = legal.filter(c => cardSuit(c) === leadSuit);
  if (follow.length === 0) {
    // 断门：甩最危险的（最低 dp）
    return legal.slice().sort((a, b) => dp(a) - dp(b))[0];
  }
  // 能赢且安全则最小赢；否则垫最小牌（简单版）
  return follow.slice().sort((a, b) => rankIndex(cardRank(a)) - rankIndex(cardRank(b)))[0];
}

function playedId(game, id) { return game.played.some(t => t.card === id); }

/* ---- 生手：合法随机 ---- */
function randomMove(game, p) {
  const legal = game.legalMoves(p);
  return legal[Math.floor(Math.random() * legal.length)];
}

/* ---- 解析策略函数（node/browser 皆可用） ---- */
const fnHeuristic =
  (typeof globalThis !== 'undefined' && globalThis.heuristicChoose) ? globalThis.heuristicChoose :
  (typeof aiChooseMove === 'function' ? aiChooseMove : null);

/* ---- 策略注册表 ---- */
const STRATEGIES = {
  heuristic: { name: '稳健(防守启发)', fn: fnHeuristic },
  greedy: { name: '激进(甩牌领短)', fn: greedyMove },
  random: { name: '生手(合法随机)', fn: randomMove },
};

// 取一个策略的 chooseMove 函数
function getStrategy(name) {
  return STRATEGIES[name].fn;
}

// 随机抽 3 个不同策略，作为三家对手（返回 name 数组，长度 3）
function randomOpponents(rng) {
  const pool = ['heuristic', 'greedy', 'random'];
  const shuf = pool.slice();
  for (let i = shuf.length - 1; i > 0; i--) {
    const j = Math.floor((rng || Math.random)() * (i + 1));
    const t = shuf[i]; shuf[i] = shuf[j]; shuf[j] = t;
  }
  return shuf.slice(0, 3); // 前 3 个，三种不同牌风
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStrategy, randomOpponents, STRATEGIES, greedyMove, randomMove };
}

// 浏览器：暴露全局 seats 供 main.js 使用
if (typeof window !== 'undefined') {
  window.seats = { getStrategy, randomOpponents, STRATEGIES };
}
