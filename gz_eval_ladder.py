# -*- coding: utf-8 -*-
"""gz_eval_ladder.py —— gz_zero 世代梯子评测（固定陪练池 + 固定牌库 + 轮坐4家）

协议（与 gz_zero.py 内置 play_match 同源，按 2026-11-14 评测方案扩展）：
  · 陪练池 3 个 checkpoint 固定不动、不参评（弱/中/强三档）
  · 候选逐个上场：同一副牌轮坐 4 家，其余 3 家固定分配给 3 个陪练
    （先出者不用单独变——引擎规则第 1 局由持 C2 者先出，轮坐已覆盖
     相对先出者的全部 4 个位置；"C2 在谁手里"由不同副牌自然提供）
  · 所有候选共用同一批发牌 seed → 牌级配对，候选间可两两直接比较
  · 全程贪心（eps=0），无任何随机采样，结果可复现
  · 指标：每手平均分差 pph ± 95%CI（按副配对，n=副数）、副级胜率、局级胜率

用法：
  python gz_eval_ladder.py --pilot                # 150 副，只跑弱/强两个候选试速度和方差
  python gz_eval_ladder.py --deals 2000           # 正式跑全部候选
  python gz_eval_ladder.py --deals 2000 --only best_snap,gen13467
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, 'rl'))

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

import numpy as np                                   # noqa: E402
import torch                                         # noqa: E402

import gz_zero as GZ                                 # noqa: E402
from gongzhu_rules import GongZhuGame                # noqa: E402

CKPT_DIR = os.path.join(GZ.RUN_DIR, 'eval', 'ckpt')
# 陪练池（固定，不参评）：第0代弱锚 / NAS窗口头·中锚 / NAS窗口尾·强锚
SPARRING = ['genesis.pt', 'gen11900.pt', 'gen13300.pt']
# 候选（上场打分）：本地纪元代表 + NAS窗口三段 + 现役冠军快照
CANDIDATES = ['gen300.pt', 'gen12400.pt', 'gen12900.pt', 'gen13467.pt', 'best_snap.pt']
SEED_BASE = 424243                                   # 与训练侧 eval 的 77 错开
SEED_STEP = 1000003


def ckpt_path(name):
    p = os.path.join(CKPT_DIR, name)
    if os.path.exists(p):
        return p
    return os.path.join(GZ.RUN_DIR, name)


def load_nets(names):
    nets = {}
    for n in names:
        net = GZ.QNet()
        net.load_state_dict(torch.load(ckpt_path(n), map_location='cpu'))
        net.eval()
        nets[n] = net
    return nets


def play_one(seat_net, seed):
    """打一局：seat_net = {座位: net}。返回 pts[4]"""
    gg = GongZhuGame(GZ.MODE, seed=seed)
    while not gg.over:
        p = gg.current_player()
        legal = gg.legal_moves(p)
        card = legal[int(np.argmax(GZ.q_of(seat_net[p], gg, p, legal)))]
        gg.play_move(p, card)
    return gg.points_last


def run_candidate(net, sparring_nets, seeds):
    """一个候选打全部牌库。返回每副的分差序列（副内4轮换位求和）与局级明细"""
    deal_diffs = []            # 每副：sum(候选分 - 对家三陪练均值)
    rot_wins = 0
    rot_games = 0
    t0 = time.time()
    for i, seed in enumerate(seeds):
        dsum = 0.0
        for r in range(4):
            others = [s for s in range(4) if s != r]
            seat_net = {r: net}
            for j, s in enumerate(others):           # 陪练按座位升序固定分配
                seat_net[s] = sparring_nets[j]
            pts = play_one(seat_net, seed)
            opp = sum(pts[s] for s in others) / 3.0
            dsum += pts[r] - opp
            rot_wins += 1 if pts[r] > opp else 0
            rot_games += 1
        deal_diffs.append(dsum)
        if (i + 1) % 100 == 0:
            el = time.time() - t0
            print('    副 %d/%d  已用 %.0fs  预计剩 %.0fs'
                  % (i + 1, len(seeds), el, el / (i + 1) * (len(seeds) - i - 1)),
                  flush=True)
    return np.array(deal_diffs), rot_wins, rot_games


def ci95(arr):
    n = len(arr)
    return 1.96 * float(np.std(arr, ddof=1)) / (n ** 0.5) if n > 1 else 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--deals', type=int, default=2000)
    ap.add_argument('--pilot', action='store_true')
    ap.add_argument('--only', type=str, default=None, help='逗号分隔，只跑这些候选')
    ap.add_argument('--tag', type=str, default=None)
    args = ap.parse_args()

    torch.set_num_threads(4)
    cands = CANDIDATES if not args.only else ['%s.pt' % x for x in args.only.split(',')]
    if args.pilot:
        cands = ['gen300.pt', 'best_snap.pt']
        args.deals = 150
    tag = args.tag or ('pilot' if args.pilot else 'n%d' % args.deals)

    seeds = [SEED_BASE + SEED_STEP * d for d in range(args.deals)]
    print('== 梯子评测 %s ==' % tag, flush=True)
    print('候选: %s' % ', '.join(c[:-3] for c in cands))
    print('陪练(固定): %s' % ', '.join(s[:-3] for s in SPARRING))
    print('副数 %d x 轮坐4 = %d 局/候选' % (args.deals, args.deals * 4), flush=True)

    sparring_nets = list(load_nets(SPARRING).values())
    results = {}
    for name in cands:
        print('>> 候选 %s' % name[:-3], flush=True)
        net = load_nets([name])[name]
        diffs, rw, rg = run_candidate(net, sparring_nets, seeds)
        results[name] = {
            'pph': float(diffs.sum() / (len(seeds) * 4)),
            'ci95': ci95(diffs / 4.0),
            'deal_win': float((diffs > 0).mean() * 100),
            'rot_win': 100.0 * rw / rg,
            'deal_diffs': diffs.tolist(),
        }
        r = results[name]
        print('   pph %+0.2f ±%.2f  副胜率 %.1f%%  局胜率 %.1f%%'
              % (r['pph'], r['ci95'], r['deal_win'], r['rot_win']), flush=True)

    # ── 候选两两配对（同副牌直接相减）──
    pairs = {}
    for i, a in enumerate(cands):
        for b in cands[i + 1:]:
            d = np.array(results[a]['deal_diffs']) - np.array(results[b]['deal_diffs'])
            pairs['%s-vs-%s' % (a[:-3], b[:-3])] = {
                'pph': float(d.mean() / 4.0), 'ci95': ci95(d / 4.0),
                'deal_win': float((d > 0).mean() * 100),
            }
    print('\n== 两两配对（每手分差 ± 95%%CI，正=前者强）==', flush=True)
    for k, v in sorted(pairs.items(), key=lambda kv: -kv[1]['pph']):
        print('  %-22s %+0.2f ±%.2f  副胜率 %.1f%%'
              % (k, v['pph'], v['ci95'], v['deal_win']), flush=True)

    out = {'tag': tag, 'deals': args.deals, 'seeds_base': SEED_BASE,
           'sparring': SPARRING, 'results': results, 'pairs': pairs}
    path = os.path.join(GZ.RUN_DIR, 'eval', 'ladder_%s.json' % tag)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)
    print('\n结果已存 %s' % path, flush=True)


if __name__ == '__main__':
    main()
