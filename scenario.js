/* =========================================================================
 * scenario.js —— 手牌推断（移植自 Gongzhu-Society/ScenarioGenerator·ScenarioGen）
 *
 * 作用：根据「我的牌 + 公共出牌记录」，推断三个对手当前手上各可能持什么牌。
 * 做法：
 *  1. 逆推哪些对手在哪些花色「空门」（没有跟同花色 ≤ 必然在该门已空）
 *  2. 把「还没出现的牌」随机摊给三个对手，反复抽样直到不违背空门信息
 *  3. 输出一份「三家可能手牌」的场景；采 N 份即得蒙特卡洛采样
 *
 * 规则表示与 engine.js 一致：'S2'..'CA'，花色桶 'S'/'H'/'D'/'C'。
 * 浏览器 <script> 与 Node require 均可使用。
 * ========================================================================= */

const INIT_CARDS = [];
for (const s of ['S', 'H', 'D', 'C'])
  for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'])
    INIT_CARDS.push(s + r);

// 把 game 状态转换成 ScenarioGen 需要的三者（我在 seats，绝对坐次 0..3）
// 返回 { myseat, history, cards_on_table, cards_list, exposed, exposedHolders }
//   history: 已完成墩 [[leaderAbs, c0,c1,c2,c3], ...]
//   cards_on_table: [leaderAbs, ...已出的牌]
//   cards_list: 我的手牌
//   exposed: 亮牌信息 { SQ:true/false, C10:true/false, HA:true/false }
//   exposedHolders: [谁持SQ, 谁持C10, 谁持HA] (4个座位上的索引，-1表示不在)
function extractState(game, p) {
  const myseat = p;
  const history = [];
  // game.played 是 [{p,card},...] 扁平；按 4 个一组还原成墩
  for (let i = 0; i < game.played.length; i += 4) {
    const trick = game.played.slice(i, i + 4); // [ {p,card} x4 ]，按出牌顺序
    if (trick.length < 4) break;               // 不完整墩（当前进行中）不走这里
    history.push([trick[0].p, trick[0].card, trick[1].card, trick[2].card, trick[3].card]);
  }
  // 当前进行中的墩：cards_on_table[0]=leader，后为已出牌
  const cards_on_table = [game.leader];
  for (const t of game.trick) cards_on_table.push(t.card);
  const cards_list = game.hands[p].slice();
  // 亮牌信息（exceptSheep 模式下 SQ/C10/HA 亮出）
  const exposed = game.exposed ? game.exposed[0] : { SQ: false, C10: false, HA: false };
  // 亮牌模式：找出三张明牌分别在谁手里
  let holders = [-1, -1, -1]; // 相对我座位的三个对手
  if (exposed.SQ || exposed.C10 || exposed.HA) {
    const opponentSeats = ((myseat + 1) % 4, (myseat + 2) % 4, (myseat + 3) % 4); // 右家、对家、左家
    // 注意：这里的相对座位映射比较复杂，需要根据 void_info 来推断
    // 简化处理：如果我有三张明牌，从cards_list找；否则看game.hands各座位
    if (exposed.SQ && game.hands.some(h => h.includes('SQ'))) {
      // 找出SQ在哪
      for (let seat = 0; seat < 4; seat++) {
        if (game.hands[seat].includes('SQ')) {
          holders[0] = seat;
          break;
        }
      }
    }
    if (exposed.C10 && game.hands.some(h => h.includes('C10'))) {
      for (let seat = 0; seat < 4; seat++) {
        if (game.hands[seat].includes('C10')) {
          holders[1] = seat;
          break;
        }
      }
    }
    if (exposed.HA && game.hands.some(h => h.includes('HA'))) {
      for (let seat = 0; seat < 4; seat++) {
        if (game.hands[seat].includes('HA')) {
          holders[2] = seat;
          break;
        }
      }
    }
  }
  return { myseat, history, cards_on_table, cards_list, exposed, exposedHolders: holders };
}

// 剩余且未出现的牌 = 全副 - 已打出的 - 我手里
// exposed: { SQ, C10, HA } 亮牌信息（exceptSheep 模式下）
function genCardsRemain(history, cards_on_table, cards_list, exposed = { SQ: false, C10: false, HA: false }) {
  const remain = new Set(INIT_CARDS);
  for (const h of history) for (let i = 1; i <= 4; i++) remain.delete(h[i]);
  for (let i = 1; i < cards_on_table.length; i++) remain.delete(cards_on_table[i]);
  for (const c of cards_list) remain.delete(c);
  // 亮牌模式：三张明牌硬指派给对应座位，从随机池移除
  if (exposed.SQ) {
    const pigHolder = cards_list.includes('SQ') ? 0 : (cards_on_table.includes('SQ') ? 1 : 2);
    // 找出 pigHolder 的具体座位（相对于 myseat 的偏移）
    // 这里简化处理：把 SQ 从 remain 移除，实际分配在场景生成时再硬指派
    remain.delete('SQ');
  }
  if (exposed.C10) remain.delete('C10');
  if (exposed.HA) remain.delete('HA');
  return Array.from(remain);
}

// 逆推空门：相对坐次 [0,1,2]（相对我），True 表示该门已空
function genVoidInfo(myseat, history, cards_on_table) {
  const void_info = [
    { S: false, H: false, D: false, C: false },
    { S: false, H: false, D: false, C: false },
    { S: false, H: false, D: false, C: false },
  ];
  for (const h of history) {
    const leadSuit = h[1][0];
    for (let i = 2; i <= 4; i++) {
      const seat = (((h[0] + (i - 1)) - myseat) % 4 + 4) % 4;
      if (seat !== 3 && h[i][0] !== leadSuit) void_info[seat][leadSuit] = true;
    }
  }
  // 当前进行中的墩：cards_on_table[0]=leader，cards_on_table[1]是首张出牌
  // 空门推断只针对对手，不能包含庄家(seat 3)，只能基于首张花色推断
  const leadSuit = cards_on_table[1] ? cards_on_table[1][0] : null;
  if (leadSuit) {
    for (let i = 2; i < cards_on_table.length; i++) {
      const seat = (((cards_on_table[0] + (i - 1)) - myseat) % 4 + 4) % 4;
      if (seat !== 3 && cards_on_table[i][0] !== leadSuit) {
        void_info[seat][leadSuit] = true;
      }
    }
  }
  return void_info;
}

// 场景生成器（只实现 method 0 = shot_and_test：随机洗牌抽到合法为止）
class ScenarioGen {
  constructor(myseat, history, cards_on_table, cards_list, exposed = { SQ: false, C10: false, HA: false }, exposedHolders = [-1, -1, -1], number = 20) {
    this.myseat = myseat;
    this.void_info = genVoidInfo(myseat, history, cards_on_table);
    this.cards_remain = genCardsRemain(history, cards_on_table, cards_list, exposed);
    this.exposedHolders = exposedHolders;

    // lens：三个对手各拿多少张（相对坐次 [0,1,2]）
    const L = cards_list.length;
    const t = cards_on_table.length; // 含 leader 下标，故 已出 = t-1
    let lens;
    if (t === 1) lens = [L, 2 * L, 3 * L];
    else if (t === 2) lens = [L, 2 * L, 3 * L - 1];
    else if (t === 3) lens = [L, 2 * L - 1, 3 * L - 2];
    else lens = [L - 1, 2 * L - 2, 3 * L - 3];
    this.lens = lens;
    this.number = number;
    this.suc_ct = 0;
    this.NoVoidCap = false; // 尊重空门推断；无法满足时兜底放弃约束
  }

  check_void_legal(l1, l2, l3) {
    if (this.NoVoidCap) return true;
    const vs = this.void_info;
    const has = (list, suit) => list.some(c => c[0] === suit);
    return !(
      (vs[0].S && has(l1, 'S')) || (vs[0].H && has(l1, 'H')) ||
      (vs[0].D && has(l1, 'D')) || (vs[0].C && has(l1, 'C')) ||
      (vs[1].S && has(l2, 'S')) || (vs[1].H && has(l2, 'H')) ||
      (vs[1].D && has(l2, 'D')) || (vs[1].C && has(l2, 'C')) ||
      (vs[2].S && has(l3, 'S')) || (vs[2].H && has(l3, 'H')) ||
      (vs[2].D && has(l3, 'D')) || (vs[2].C && has(l3, 'C'))
    );
  }

  next() {
    if (this.suc_ct >= this.number) return null;
    // shot_and_test
    let guard = 0;
    while (guard++ < 200000) {
      const r = this.cards_remain.slice();
      // Fisher-Yates
      for (let i = r.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = r[i]; r[i] = r[j]; r[j] = t;
      }
      const [a, b, c] = this.lens;
      const l1 = r.slice(0, a);
      const l2 = r.slice(a, b);
      const l3 = r.slice(b, c);
      if (this.check_void_legal(l1, l2, l3)) {
        this.suc_ct++;
        // 亮牌模式：硬指派三张明牌（SQ/C10/HA）给对应座位
        if (this.exposedHolders) {
          // exposedHolders[0] = SQ在哪，[1] = C10在哪，[2] = HA在哪（绝对座位号）
          // 把这三张牌从随机分配的列表中移除，放到正确的人手里
          if (this.exposedHolders[0] >= 0) {
            // SQ 在某个座位，找到它在哪个相对列表里
            const seat = this.exposedHolders[0];
            const seatOffset = (seat - this.myseat + 4) % 4;
            if (seatOffset === 1) {
              // SQ 在 l1（相对我座位0的对手）
              l1.push('SQ');
            } else if (seatOffset === 2) {
              // SQ 在 l2（相对我座位1的对手）
              l2.push('SQ');
            } else if (seatOffset === 3) {
              // SQ 在 l3（相对我座位2的对手）
              l3.push('SQ');
            }
          }
          if (this.exposedHolders[1] >= 0) {
            const seat = this.exposedHolders[1];
            const seatOffset = (seat - this.myseat + 4) % 4;
            if (seatOffset === 1) l1.push('C10');
            else if (seatOffset === 2) l2.push('C10');
            else if (seatOffset === 3) l3.push('C10');
          }
          if (this.exposedHolders[2] >= 0) {
            const seat = this.exposedHolders[2];
            const seatOffset = (seat - this.myseat + 4) % 4;
            if (seatOffset === 1) l1.push('HA');
            else if (seatOffset === 2) l2.push('HA');
            else if (seatOffset === 3) l3.push('HA');
          }
        }
        return [l1, l2, l3];
      }
    }
    // 兜底：直接返回一份（放弃 void 约束）
    const r = this.cards_remain.slice();
    const [a, b] = this.lens;
    return [r.slice(0, a), r.slice(a, b), r.slice(b)];
  }

  [Symbol.iterator]() {
    return {
      next: () => {
        const v = this.next();
        return { done: v === null, value: v };
      },
    };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ScenarioGen, extractState, genCardsRemain, genVoidInfo, INIT_CARDS };
}

// 浏览器：显式暴露全局（class 声明不会自动上 window，统一挂上供 borrowedAI 取）
if (typeof window !== 'undefined') {
  window.ScenarioGen = ScenarioGen;
  window.extractState = extractState;
}
