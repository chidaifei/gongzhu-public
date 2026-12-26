# -*- coding: utf-8 -*-
"""gz_zero.py -- 单文件拱猪 AI：DMC 自我对弈 + 代际冠军门控（自我迭代）

规则：单副牌·除羊全亮（♠Q/♣10/♥A 发牌即亮、♦J 永不亮）。
     复用逐位验证过的 gongzhu_rules.py（engine.js 的 Python 一比一移植）。

用法：
  python gz_zero.py train                          # 从零开始自我迭代（默认 8 代 x 1500 局）
  python gz_zero.py train --gens 2 --games 150     # 小跑冒烟
  python gz_zero.py play                           # 用当前冠军和人打一局（控制台）
  python gz_zero.py eval --a best.pt --b genesis.pt --deals 200
  python gz_zero.py status                         # 看自我迭代曲线

产物都在 gz_zero_runs/：genesis.pt(第0代) / best.pt(冠军) / current.pt / genNNN.pt / log.jsonl
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'rl'))

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

import numpy as np                                   # noqa: E402
import torch                                         # noqa: E402
import torch.nn as nn                                # noqa: E402

from gongzhu_rules import (                          # noqa: E402
    GongZhuGame, CARD_ID, HEART_VALUE, KEY_CARDS, SEAT_NAME, SUIT_SYMBOL,
)

RUN_DIR = os.path.join(HERE, 'gz_zero_runs')
STATE_DIM = 380        # 见 encode()
ACT_DIM = 52
MODE = 'exceptSheep'


# ---------------------------------------------------------------- 编码
def encode(g, me):
    """行动者视角信息集 -> uint8[380]（全部 [0,1] 量化到 0..255）

      0-51    我的手牌
     52-103   已出的牌（含各家垫牌）
    104-311   当前墩 4 个出牌位 x 52（按领出者起顺位）
    312-323   三个对手（相对座位1..3）空门 x 4 花色
    324-343   各家（相对0..3）吃到分牌摘要 x5：红桃数/红桃分/猪/羊/变压器
    344-363   亮牌持有者：4 张关键牌 x（相对座位 one-hot + 未亮）
    364-367   各家剩牌数 /13
    368-371   各花色已领出墩数 /13
    372-375   本墩领出者（相对 one-hot）
    376       本墩已出张数 /4
    377       首局第一张必出 C2 标志
    378-379   备用
    """
    v = np.zeros(STATE_DIM, dtype=np.float32)
    i = 0
    for c in g.hands[me]:
        v[i + CARD_ID[c]] = 1.0
    i += 52
    for _, c in g.played:
        v[i + CARD_ID[c]] = 1.0
    i += 52
    for k, (_, c) in enumerate(g.trick):
        v[i + k * 52 + CARD_ID[c]] = 1.0
    i += 208
    void = g.void_info(me)
    for k in range(3):
        for si, s in enumerate(('S', 'H', 'D', 'C')):
            v[i + k * 4 + si] = 1.0 if void[k][s] else 0.0
    i += 12
    for p in range(4):
        base = i + ((p - me) % 4) * 5
        caps = g.captured[p]
        hearts = [c for c in caps if c[0] == 'H']
        v[base + 0] = len(hearts) / 13.0
        v[base + 1] = sum(HEART_VALUE[c[1:]] for c in hearts) / 200.0
        v[base + 2] = 1.0 if 'SQ' in caps else 0.0
        v[base + 3] = 1.0 if 'DJ' in caps else 0.0
        v[base + 4] = 1.0 if 'C10' in caps else 0.0
    i += 20
    holders = g.exposed_holders()
    for ki, key in enumerate(KEY_CARDS):
        base = i + ki * 5
        if key in holders:
            v[base + (holders[key] - me) % 4] = 1.0
        else:
            v[base + 4] = 1.0
    i += 20
    for p in range(4):
        v[i + (p - me) % 4] = len(g.hands[p]) / 13.0
    i += 4
    for si, s in enumerate(('S', 'H', 'D', 'C')):
        v[i + si] = min(g.suit_led_before[s], 13) / 13.0
    i += 4
    v[i + (g.leader - me) % 4] = 1.0
    i += 4
    v[i] = len(g.trick) / 4.0
    i += 1
    v[i] = 1.0 if (g.hand_no == 1 and len(g.played) == 0) else 0.0
    i += 1
    assert i == 378, i
    return (v * 255.0).round().astype(np.uint8)


# ---------------------------------------------------------------- 网络
class QNet(nn.Module):
    """(状态 380 + 动作 one-hot 52) -> Q 标量，约 1.0M 参数"""

    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(STATE_DIM + ACT_DIM, 512), nn.ReLU(),
            nn.Linear(512, 512), nn.ReLU(),
            nn.Linear(512, 512), nn.ReLU(),
            nn.Linear(512, 512), nn.ReLU(),
            nn.Linear(512, 1),
        )

    def forward(self, obs, act):
        return self.net(torch.cat([obs, act], dim=1)).squeeze(-1)


def q_of(net, g, p, legal):
    """当前局面下每张合法牌的 Q 值（numpy 数组，与 legal 对齐）"""
    obs = encode(g, p)
    n = len(legal)
    o = np.repeat(obs[None, :].astype(np.float32) / 255.0, n, axis=0)
    a = np.zeros((n, ACT_DIM), dtype=np.float32)
    for j, c in enumerate(legal):
        a[j, CARD_ID[c]] = 1.0
    with torch.no_grad():
        q = net(torch.from_numpy(o), torch.from_numpy(a)).numpy()
    return q


def pick(net, g, p, legal, eps=0.0, rng=None):
    if rng is not None and rng.rand() < eps:
        return legal[rng.randint(len(legal))]
    return legal[int(np.argmax(q_of(net, g, p, legal)))]


# ---------------------------------------------------------------- 回放池
class Buf:
    def __init__(self, n):
        self.limit = n
        self.n = 0
        self.obs = np.zeros((n, STATE_DIM), dtype=np.uint8)
        self.act = np.zeros(n, dtype=np.int16)
        self.ret = np.zeros(n, dtype=np.float32)

    def add(self, rows, pts):
        for obs, act, seat in rows:
            i = self.n if self.n < self.limit else np.random.randint(self.limit)
            self.n = min(self.n + 1, self.limit)
            self.obs[i] = obs
            self.act[i] = act
            self.ret[i] = pts[seat] / 100.0


def train_step(net, opt, buf, batch):
    idx = np.random.randint(0, buf.n, size=min(batch, buf.n))
    obs = torch.from_numpy(buf.obs[idx].astype(np.float32) / 255.0)
    a1h = torch.zeros(len(idx), ACT_DIM)
    a1h[torch.arange(len(idx)), torch.from_numpy(buf.act[idx].astype(np.int64))] = 1.0
    ret = torch.from_numpy(buf.ret[idx])
    q = net(obs, a1h)
    if not torch.isfinite(q).all():
        return float('nan')
    loss = nn.functional.mse_loss(q, ret)
    opt.zero_grad()
    loss.backward()
    opt.step()
    return float(loss.item())


# ---------------------------------------------------------------- 对局
def selfplay_game(net, eps, deal_seed, rng):
    g = GongZhuGame(MODE, seed=int(deal_seed))
    rows = [[] for _ in range(4)]
    while not g.over:
        p = g.current_player()
        legal = g.legal_moves(p)
        obs = encode(g, p)
        a = rng.rand()
        if a < eps:
            card = legal[rng.randint(len(legal))]
        else:
            card = legal[int(np.argmax(q_of(net, g, p, legal)))]
        rows[p].append((obs, CARD_ID[card], p))
        g.play_move(p, card)
    flat = [r for seat in rows for r in seat]
    return flat, g.points_last


def play_match(netA, netB, deals):
    """配对换位：同一发牌、A 轮流坐 4 家、其余三家是 B。
    返回 win%（A 得分高于该局 B 三家平均的局占比）和每手平均分差。"""
    wins = games = 0
    diff = 0.0
    for d in range(deals):
        seed = 1000003 * d + 77
        for seat_a in range(4):
            g = GongZhuGame(MODE, seed=seed)
            while not g.over:
                p = g.current_player()
                legal = g.legal_moves(p)
                if p == seat_a:
                    card = pick(netA, g, p, legal)
                elif netB == 'random':
                    card = legal[np.random.randint(len(legal))]
                else:
                    card = pick(netB, g, p, legal)
                g.play_move(p, card)
            pts = g.points_last
            mine = pts[seat_a]
            others = sum(pts[s] for s in range(4) if s != seat_a) / 3.0
            wins += 1 if mine > others else 0
            games += 1
            diff += mine - others
    return {'win': 100.0 * wins / games, 'pph': diff / games, 'games': games}


# ---------------------------------------------------------------- 训练主循环
def free_ram_mb():
    """物理内存快照：(可用MB, 占用%)。Windows 走 ctypes；Linux 走 /proc/meminfo（NAS 训练）"""
    import sys
    if sys.platform != 'win32':
        avail = 0
        with open('/proc/meminfo', encoding='ascii') as f:
            for line in f:
                if line.startswith('MemAvailable'):
                    avail = int(line.split()[1]) // 1024
                    break
        return avail, 0
    import ctypes

    class _MS(ctypes.Structure):
        _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong),
                    ('ullTotalPhys', ctypes.c_ulonglong), ('ullAvailPhys', ctypes.c_ulonglong),
                    ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong),
                    ('ullTotalVirtual', ctypes.c_ulonglong), ('ullAvailVirtual', ctypes.c_ulonglong),
                    ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]

    st = _MS()
    st.dwLength = ctypes.sizeof(_MS)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
    return int(st.ullAvailPhys // (1024 * 1024)), int(st.dwMemoryLoad)


def _atomic_save(sd, path):
    """先写临时文件再替换：无人值守（NAS 断电/被杀）时 torch.save 写一半
    不会把 best.pt/current.pt 写坏 —— 写坏的 checkpoint 会让续训加载崩溃死循环。"""
    tmp = path + '.tmp'
    torch.save(sd, tmp)
    os.replace(tmp, path)


def cmd_train(args):
    os.makedirs(RUN_DIR, exist_ok=True)
    # 16G 机器保险丝：空闲内存不足就等，避免夜里把别的应用挤进页面文件
    for wait_no in range(30):
        avail, load_pct = free_ram_mb()
        if avail >= args.min_free_mb:
            break
        print('!! 空闲内存 %dMB <%dMB（全机占用%d%%），等 60s 再试（第%d次）'
              % (avail, args.min_free_mb, load_pct, wait_no + 1), flush=True)
        time.sleep(60)
    else:
        print('!! 等了 30 分钟空闲内存仍不足，硬着头皮继续（下一章开跑前会再查）', flush=True)
    torch.set_num_threads(min(4, os.cpu_count() or 4))
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)

    p_gen = os.path.join(RUN_DIR, 'genesis.pt')
    p_best = os.path.join(RUN_DIR, 'best.pt')
    p_cur = os.path.join(RUN_DIR, 'current.pt')
    p_log = os.path.join(RUN_DIR, 'log.jsonl')

    if args.fresh:
        for f in (p_gen, p_best, p_cur, p_log):
            if os.path.exists(f):
                os.remove(f)

    net = QNet()
    if os.path.exists(p_cur):
        net.load_state_dict(torch.load(p_cur, map_location='cpu'))
        print('续训：从 current.pt 接着来')
    elif os.path.exists(p_best):
        net.load_state_dict(torch.load(p_best, map_location='cpu'))
        print('续训：从 best.pt 接着来')
    else:
        print('从零开始（随机初始化）')
    if not os.path.exists(p_gen):
        torch.save(net.state_dict(), p_gen)          # 第 0 代快照 = 评估基准

    genesis = QNet()
    genesis.load_state_dict(torch.load(p_gen, map_location='cpu'))
    champion = QNet()
    if os.path.exists(p_best):
        champion.load_state_dict(torch.load(p_best, map_location='cpu'))
    else:
        champion.load_state_dict(net.state_dict())

    p_anchor = os.path.join(RUN_DIR, 'anchor.pt')
    anchor = QNet()
    if os.path.exists(p_anchor):
        anchor.load_state_dict(torch.load(p_anchor, map_location='cpu'))
        print('锚点：从 anchor.pt 接着来')
    else:
        anchor.load_state_dict(champion.state_dict())
        _atomic_save(anchor.state_dict(), p_anchor)
        print('锚点：anchor.pt 不存在，用当前冠军初始化（仅首次；之后只按进位规则换，绝不静默重建）')

    opt = torch.optim.Adam(net.parameters(), lr=args.lr)
    buf = Buf(args.buffer)
    # 断点续跑：代号与累计局数接着 log.jsonl 走（监督循环反复重启时曲线才连得上）
    start_gen, games_prior, anchor_rung = 0, 0, 0
    if os.path.exists(p_log):
        with open(p_log, encoding='utf-8') as f:
            lines = f.readlines()
        if lines:
            last = json.loads(lines[-1])
            start_gen, games_prior = last['gen'], last['games_cum']
            anchor_rung = last.get('anchor_rung', 0)
    games_cum = games_prior
    t0 = time.time()

    for gen in range(start_gen + 1, start_gen + args.gens + 1):
        tg = time.time()
        losses = []
        for k in range(1, args.games + 1):
            rng = np.random.RandomState()
            rows, pts = selfplay_game(net, args.eps, rng.randint(2 ** 31), rng)
            buf.add(rows, pts)
            games_cum += 1
            if buf.n >= args.train_from:
                l = train_step(net, opt, buf, args.batch)
                if l == l:
                    losses.append(l)
            if k % 500 == 0:
                print('  gen%d %d/%d 局  buf=%d  loss=%.4f  %.0fs'
                      % (gen, k, args.games, buf.n,
                         losses[-1] if losses else -1, time.time() - tg), flush=True)

        res = {}
        res['vs_champ'] = play_match(net, champion, args.eval_deals)
        res['vs_gen'] = play_match(net, genesis, args.eval_deals)
        res['vs_rand'] = play_match(net, 'random', args.rand_deals)
        res['vs_anchor'] = play_match(net, anchor, args.eval_deals)
        promoted = res['vs_champ']['pph'] > 0 and res['vs_champ']['win'] > 50.0
        if promoted:
            champion.load_state_dict(net.state_dict())
            _atomic_save(champion.state_dict(), p_best)
        # 锚点进位：净胜冻结锚点才换，锚点只升不降；换锚大声留痕（genesis 事故的教训）
        if res['vs_anchor']['win'] >= args.anchor_win and res['vs_anchor']['pph'] > 0:
            anchor.load_state_dict(champion.state_dict())
            _atomic_save(anchor.state_dict(), p_anchor)
            anchor_rung += 1
            print('★★ 锚点进位 r%d：对旧锚点 %.1f%%/%+.0f分/手，冠军已冻结为新锚点'
                  % (anchor_rung, res['vs_anchor']['win'], res['vs_anchor']['pph']), flush=True)

        _atomic_save(net.state_dict(), p_cur)
        _atomic_save(net.state_dict(), os.path.join(RUN_DIR, 'gen%03d.pt' % gen))
        rec = {'t': time.strftime('%m-%d %H:%M:%S'), 'gen': gen,
               'games_cum': games_cum, 'secs': round(time.time() - tg),
               'loss': losses[-1] if losses else None,
               'vs_champ': res['vs_champ'], 'vs_gen': res['vs_gen'],
               'vs_rand': res['vs_rand'], 'vs_anchor': res['vs_anchor'],
               'anchor_rung': anchor_rung, 'promoted': promoted}
        with open(p_log, 'a', encoding='utf-8') as f:
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
        print('gen%d 完成(%ds): 冠军 %+7.1f分/手 %.1f%% | 第0代 %+7.1f %.1f%%'
              ' | 锚r%d %+7.1f %.1f%% | 随机 %.1f%% | loss %.4f %s'
              % (gen, rec['secs'], res['vs_champ']['pph'], res['vs_champ']['win'],
                 res['vs_gen']['pph'], res['vs_gen']['win'],
                 anchor_rung, res['vs_anchor']['pph'], res['vs_anchor']['win'],
                 res['vs_rand']['win'], rec['loss'] or -1,
                 '→ 换代 ✓' if promoted else ''), flush=True)

    print('训练结束，共 %d 局，%.0f 分钟。冠军 = gz_zero_runs/best.pt' %
          (games_cum, (time.time() - t0) / 60))


# ---------------------------------------------------------------- 人机对战
def fmt_cards(cards):
    return ' '.join(SUIT_SYMBOL[c[0]] + c[1:] for c in cards)


def cmd_play(args):
    torch.set_num_threads(2)
    net = QNet()
    p = os.path.join(RUN_DIR, args.ckpt)
    net.load_state_dict(torch.load(p, map_location='cpu'))
    print('已加载 %s' % p)
    seed = args.seed if args.seed is not None else np.random.randint(2 ** 31)
    g = GongZhuGame(MODE, seed=int(seed))
    holders = g.exposed_holders()
    key_cn = {'SQ': '猪♠Q', 'DJ': '羊♦J', 'C10': '变压器♣10', 'HA': '红桃A'}
    print('（第 %d 局，种子 %d）除羊全亮亮牌：' % (g.hand_no, seed)
          + '，'.join('%s 在 %s' % (key_cn[k], SEAT_NAME[s]) for k, s in sorted(holders.items()))
          + '；羊♦J 永不亮')
    while not g.over:
        pcur = g.current_player()
        legal = g.legal_moves(pcur)
        if pcur == 0:
            print('\n—— 你 (%s)，桌面: %s' % (SEAT_NAME[pcur],
                  ' '.join(SUIT_SYMBOL[c[0]] + c[1:] for _, c in g.trick) or '（领出）'))
            print('   手牌:', fmt_cards(g.hands[0]))
            print('   合法:', fmt_cards(legal))
            while True:
                try:
                    s = input('出牌> ').strip().upper().replace(' ', '')
                    s = s[0] + (s[1:] if len(s) > 1 else '')
                    if s in legal:
                        break
                except Exception:
                    pass
                print('  不合法，合法牌:', fmt_cards(legal))
            g.play_move(0, s)
        else:
            card = pick(net, g, pcur, legal)
            print('  %s 出 %s' % (SEAT_NAME[pcur], SUIT_SYMBOL[card[0]] + card[1:]))
            g.play_move(pcur, card)
        if len(g.trick) == 0 and g.last_trick_winner is not None and len(g.played) % 4 == 0:
            print('  —— %s 拿下这一墩' % SEAT_NAME[g.last_trick_winner])
    print('\n终局:', g.to_points_string())


# ---------------------------------------------------------------- 其它命令
def cmd_eval(args):
    torch.set_num_threads(4)
    a = QNet()
    a.load_state_dict(torch.load(os.path.join(RUN_DIR, args.a), map_location='cpu'))
    if args.b == 'random':
        r = play_match(a, 'random', args.deals)
        print('vs random: win %.1f%%  %+0.1f 分/手  (%d 局)' % (r['win'], r['pph'], r['games']))
        return
    b = QNet()
    b.load_state_dict(torch.load(os.path.join(RUN_DIR, args.b), map_location='cpu'))
    r = play_match(a, b, args.deals)
    print('%s vs %s: win %.1f%%  %+0.1f 分/手  (%d 局)'
          % (args.a, args.b, r['win'], r['pph'], r['games']))


def cmd_status(_args):
    p_log = os.path.join(RUN_DIR, 'log.jsonl')
    if not os.path.exists(p_log):
        print('还没有训练记录（gz_zero_runs/log.jsonl 不存在）')
        return
    print('代  累计局数  耗时   vs冠军          vs第0代         vs锚点          vs随机    换代')
    for ln in open(p_log, encoding='utf-8'):
        r = json.loads(ln)
        va = r.get('vs_anchor')
        va_txt = ('%+7.1f %5.1f%%' % (va['pph'], va['win'])) if va else '    --    -- '
        print('%2d  %6d  %5ds  %+7.1f %5.1f%%  %+7.1f %5.1f%%  %s  %5.1f%%  %s'
              % (r['gen'], r['games_cum'], r['secs'],
                 r['vs_champ']['pph'], r['vs_champ']['win'],
                 r['vs_gen']['pph'], r['vs_gen']['win'],
                 va_txt, r['vs_rand']['win'], '✓' if r['promoted'] else ''))


def main():
    ap = argparse.ArgumentParser(description='拱猪 AI：DMC 自我对弈 + 自我迭代')
    sub = ap.add_subparsers(dest='cmd', required=True)

    t = sub.add_parser('train')
    t.add_argument('--gens', type=int, default=8)
    t.add_argument('--games', type=int, default=1500)
    t.add_argument('--eval-deals', type=int, default=60)
    t.add_argument('--rand-deals', type=int, default=25)
    t.add_argument('--eps', type=float, default=0.01)
    t.add_argument('--lr', type=float, default=5e-4)
    t.add_argument('--batch', type=int, default=256)
    t.add_argument('--buffer', type=int, default=150000)
    t.add_argument('--train-from', type=int, default=3000)
    t.add_argument('--seed', type=int, default=42)
    t.add_argument('--min-free-mb', type=int, default=2500,
                   help='开跑前要求的最少空闲内存(MB)，不足就等')
    t.add_argument('--anchor-win', type=float, default=65.0,
                   help='对锚点胜率达到该值且净胜分为正时，冠军冻结为新锚点（梯子进位）')
    t.add_argument('--fresh', action='store_true', help='清空记录从零再来')
    t.set_defaults(fn=cmd_train)

    p = sub.add_parser('play')
    p.add_argument('--ckpt', default='best.pt')
    p.add_argument('--seed', type=int, default=None)
    p.set_defaults(fn=cmd_play)

    e = sub.add_parser('eval')
    e.add_argument('--a', default='best.pt')
    e.add_argument('--b', default='genesis.pt')
    e.add_argument('--deals', type=int, default=200)
    e.set_defaults(fn=cmd_eval)

    s = sub.add_parser('status')
    s.set_defaults(fn=cmd_status)

    args = ap.parse_args()
    args.fn(args)


if __name__ == '__main__':
    main()
