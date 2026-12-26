# 拱猪 · 自博弈 AI（Gongzhu Self-Play）

> 拱猪（单副牌 · QQ 规则 · 除羊全亮）的规则引擎 + 极简 AlphaZero 式自我对弈训练器 + 浏览器试玩。

## 这是什么

- **规则引擎**：`engine.js`（浏览器/Node 通用）与 `rl/gongzhu_rules.py`（Python 移植），完整实现 QQ/联众系拱猪：亮牌（除羊全亮/全亮/自由）、首轮禁出、第一手必出 ♣2、猪/羊/变压器/红桃计分、全红、满贯、只拿变压器、归一化 ×12 积分。
- **自博弈训练器 `gz_zero.py`**：单文件、约 1M 参数的小型 DQN（DMC）风格自我迭代——每代用当前策略自我对弈 2500 局收集样本，训练新网络，再与冠军/锚点/随机策略对抗做代际门控，赢了才换代。只用公开信息（自己的手牌 + 已出的牌 + 亮牌持有者 + 空门 + 各家吃到的分牌），不偷看对手手牌。
- **网页试玩**：`index.html` 可直接打开，点牌打一局，对手是启发式/激进/随机策略，也可挂机自动对弈。

## 快速开始

```bash
pip install -r requirements.txt

# 冒烟训练（2 代 × 150 局，几分钟）
python gz_zero.py train --gens 2 --games 150

# 用当前冠军和人打一局（控制台）
python gz_zero.py play

# 两个 checkpoint 对打
python gz_zero.py eval --a best.pt --b genesis.pt --deals 200

# 查看训练曲线（读 gz_zero_runs/log.jsonl）
python gz_zero.py status

# 世代梯子评测（固定陪练池 + 配对牌库，轮坐四家）
python gz_eval_ladder.py --pilot
```

网页试玩（无需构建）：

```bash
python -m http.server 8000
# 浏览器打开 http://localhost:8000/index.html
```

Node 下跑规则/计分测试：

```bash
node test.js
```

## 实测训练结果

在一个 4 核 x86 主机上无 GPU 持续跑了约 3 个月（约 167 秒/代，2500 局/代）：

| 指标 | 数值 |
|---|---|
| 总代数 | gen 34,538 |
| 累计对局 | 86,345,000+ |
| 锚点阶梯（rung） | 最高 11 |
| 最近 1000 代 vs 固定强锚点 | 胜率 54.9%，pph（每手平均分差）-221 |
| 收敛判定 | 最近 ~9000 代 rung 未再进位、pph 横盘，停止训练 |

权重文件（`best.pt` 约 4 MB）未随仓库提交，需要可自行训练或提 issue。

## 目录

```
engine.js            拱猪规则引擎（JS，浏览器 + Node）
ai.js                启发式策略（稳健）
scenario.js          手牌推断 / 场景采样（移植自 Gongzhu-Society/ScenarioGenerator，MIT）
seats.js             策略注册表 + 对手随机分配
main.js / index.html / style.css   网页对玩
test.js              规则与计分测试（node test.js）
gz_zero.py           自博弈训练器（DMC + 代际冠军门控）
gz_eval_ladder.py    世代梯子评测
rl/gongzhu_rules.py  规则引擎 Python 版（gz_zero.py 依赖）
docs/拱猪规则与方法论.md   规则细节、方法论与牌理笔记
```

`gz_zero.py` 的产物（`gz_zero_runs/`：`genesis.pt` / `best.pt` / `current.pt` / `genNNN.pt` / `log.jsonl`）与 `rl/checkpoints/` 已在 `.gitignore` 中排除。

## 规则与计分要点

完整规则见 [docs/拱猪规则与方法论.md](docs/拱猪规则与方法论.md)。摘要：

- 4 人一副牌，每人 13 张，出牌顺序 0→1→2→3
- ♠Q（猪）、♣10（变压器）、♥A 发牌即亮；羊 ♦J 永不亮
- 亮过的牌在该花色首次被领出时不能领出（只剩这一张时例外）
- 第一手持 ♣2 者必须领出 ♣2，之后上一手抓到猪者先出
- 猪 −100（亮 −200）｜羊 +100（亮 +200）｜红桃 0/−10/−20/−30/−40/−50（♥A 亮则红桃分 ×2）｜变压器使收牌人其他分牌 ×2（亮 ×4）｜全红 200（♥A 亮 400）｜满贯 3200
- QQ 归一化：`raw − 其余三家平均`，再 ×12

## 方法笔记（踩过的坑）

- 评估必须 **配对 + 换边 + 大样本**（座位偏差实测可达 200 分/手量级）
- 以 **pph（每手分差）与固定锚点的胜率** 为进步信号，而非单次评估
- 自我对弈 + 门控可行，但对手信息必须限制在公开信息内，否则学出"偷看"策略
- 详见 [docs/拱猪规则与方法论.md](docs/拱猪规则与方法论.md)

## 致谢与参考

- [Gongzhu-Society/ScenarioGenerator](https://github.com/Gongzhu-Society/ScenarioGenerator)（MIT）——`scenario.js` 手牌推断算法来源
- 论文：[DouZero: Mastering DouDizhu with Self-Play Deep Reinforcement Learning](https://arxiv.org/abs/2106.06135)、[ScrofaZero: Mastering Trick-taking Poker Game Gongzhu by Deep Reinforcement Learning](https://arxiv.org/abs/2102.07495)

## License

[MIT](LICENSE)
