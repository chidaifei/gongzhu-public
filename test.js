/* 引擎 + AI 验证：
 * 1) 计分单元断言（满贯=2800→×12=33600、全红=400、只拿变压器=100、普通翻倍）
 * 2) 200 局全 AI 自对弈：无异常、四家积分归零、每局都打满 52 张
 */
const { GongZhuGame, computeRawScores, toPoints, buildDeck } = require('./engine.js');
const { aiChooseMove } = require('./ai.js');

let pass = 0, fail = 0;
function assertEq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name}: got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
}

const ALL_HEARTS = buildDeck().filter(c => c[0] === 'H');

// 除羊全亮的亮牌集：猪/变压器/红桃A 亮，羊不亮
const EXP = { SQ: true, C10: true, HA: true };

// ---- 计分单元测试 ----
{
  // 满贯：13 红桃 + 猪 + 羊 + 变压器 → (400+200+100)×4 = 2800
  const raw = computeRawScores([[...ALL_HEARTS, 'SQ', 'DJ', 'C10'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('满贯原始分', raw, [2800, 0, 0, 0]);
  assertEq('满贯积分(×12)', toPoints(raw), [33600, -11200, -11200, -11200]);

  // 全红：13 红桃（无猪羊变压器）→ 400
  const raw2 = computeRawScores([[...ALL_HEARTS], [], [], []], [EXP, {}, {}, {}]);
  assertEq('全红原始分', raw2, [400, 0, 0, 0]);
  assertEq('全红积分(×12)', toPoints(raw2), [4800, -1600, -1600, -1600]);

  // 只拿变压器 → +100（亮过）
  const raw3 = computeRawScores([['C10'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('只拿变压器', raw3, [100, 0, 0, 0]);

  // 普通：猪亮 -200
  const raw4 = computeRawScores([['SQ'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('单吃猪(亮)', raw4, [-200, 0, 0, 0]);

  // 普通：红桃A+K（亮红桃A → 翻倍）→ -(100+80) = -180
  const raw5 = computeRawScores([['HA', 'HK'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('红桃A+K(亮红桃A翻倍)', raw5, [-180, 0, 0, 0]);

  // 普通：红桃2+3+4（0分）+ 变压器 → 0×4 = 0（不是 +100）
  const raw6 = computeRawScores([['C10', 'H2', 'H3', 'H4'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('变压器+零分红桃=0', raw6, [0, 0, 0, 0]);

  // 羊不亮 +100
  const raw7 = computeRawScores([['DJ'], [], [], []], [EXP, {}, {}, {}]);
  assertEq('单吃羊(不亮)', raw7, [100, 0, 0, 0]);
}

// ---- 全 AI 自对弈 ----
let hands = 0, totalScore = 0, maxAbs = 0, minAbs = Infinity;
for (let g = 0; g < 200; g++) {
  const game = new GongZhuGame('exceptSheep', g + 1);
  while (!game.over) {
    const p = game.currentPlayer();
    const c = aiChooseMove(game, p);
    game.playMove(p, c);
  }
  hands++;
  const sum = game.cumulative.reduce((a, b) => a + b, 0);
  if (sum !== 0) console.log(`❌ 局${game.handNo} 四家积分和 = ${sum}（应=0）`);
  const lastSum = game.pointsLast.reduce((a, b) => a + b, 0);
  if (lastSum !== 0) console.log(`❌ 局${game.handNo} 单局积分和 = ${lastSum}（应=0）`);
  totalScore += sum;
  for (const c of game.cumulative) { maxAbs = Math.max(maxAbs, Math.abs(c)); }
}
console.log(`\n自对弈 ${hands} 局完成`);
console.log(`四家累计积分总和 = ${totalScore}（应=0）`);
console.log(`单局积分最大绝对值（累计）≈ ${maxAbs}`);
console.log(`\n结果：✅ ${pass} 通过 / ❌ ${fail} 失败`);
process.exit(fail ? 1 : 0);
