# -*- coding: utf-8 -*-
"""拱猪规则引擎 —— engine.js 的 Python 一比一移植（QQ/联众系，单副牌）

移植目标：与仓库根目录 engine.js 逐位一致（含 mulberry32 随机数、发牌顺序、
计分取整），以便用同一发牌种子做 JS/Python 对拍验证。

规则要点：
- 4 人，52 张，每人 13 张；出牌顺序 0→1→2→3
- 亮牌模式：exceptSheep（除羊全亮）/ all（全亮）/ free（自由）
- 第 1 局持梅花2者先出且必出 C2；之后每局由上一局收猪者先出
- 亮过的牌在该花色首次被领出时不能领出（该花色只有这一张时例外）
- 同花色跟牌；无该花色可任意垫牌
- 计分：红桃负分、猪(SQ)、羊(DJ)、变压器(C10) 倍率，全红/满贯/只拿变压器特例
- QQ 归一化计分：raw - 其余三家之和/3，乘 12
"""
import math

SUITS = ['S', 'H', 'D', 'C']
RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']
SUIT_SYMBOL = {'S': '♠', 'H': '♥', 'D': '♦', 'C': '♣'}
SUIT_NAME = {'S': '黑桃', 'H': '红桃', 'D': '方块', 'C': '梅花'}
SEAT_NAME = ['你', '右家', '对家', '左家']

HEART_VALUE = {
    'A': 50, 'K': 40, 'Q': 30, 'J': 20,
    '10': 10, '9': 10, '8': 10, '7': 10, '6': 10, '5': 10,
    '4': 0, '3': 0, '2': 0,
}

KEY_CARDS = ['SQ', 'DJ', 'C10', 'HA']


def card_suit(c):
    return c[0]


def card_rank(c):
    return c[1:]


def rank_index(r):
    return RANKS.index(r)


def heart_val(c):
    return HEART_VALUE[card_rank(c)] if card_suit(c) == 'H' else 0


def build_deck():
    return [s + r for s in SUITS for r in RANKS]


# 全副牌固定顺序，供编码用
ALL_CARDS = build_deck()
CARD_ID = {c: i for i, c in enumerate(ALL_CARDS)}


def _to_u32(x):
    return x & 0xFFFFFFFF


def _to_i32(x):
    """JS ToInt32：低 32 位，按有符号解释"""
    x &= 0xFFFFFFFF
    return x - 0x100000000 if x >= 0x80000000 else x


def _imul(a, b):
    """JS Math.imul：32 位有符号乘法取低 32 位"""
    return _to_i32((_to_u32(a) * _to_u32(b)) & 0xFFFFFFFF)


def mulberry32(seed):
    """JS mulberry32 的精确移植（逐位复现 32 位整数语义）"""
    state = [_to_i32(seed)]

    def rnd():
        s = _to_i32(state[0] + 0x6D2B79F5)   # seed = (seed + 0x6D2B79F5) | 0
        state[0] = s
        t = _imul(s ^ (_to_u32(s) >> 15), 1 | s)
        t = _to_i32(t + _imul(t ^ (_to_u32(t) >> 7), 61 | t)) ^ t
        return _to_u32(t ^ (_to_u32(t) >> 14)) / 4294967296.0

    return rnd


def shuffle(cards, rnd):
    a = list(cards)
    for i in range(len(a) - 1, 0, -1):
        j = int(math.floor(rnd() * (i + 1)))
        a[i], a[j] = a[j], a[i]
    return a


def sort_hand(h):
    return sorted(h, key=lambda c: (SUITS.index(card_suit(c)), rank_index(card_rank(c))))


def forced_expose(mode):
    if mode == 'all':
        return {'SQ': True, 'DJ': True, 'C10': True, 'HA': True}
    if mode == 'exceptSheep':
        return {'SQ': True, 'DJ': False, 'C10': True, 'HA': True}
    return {'SQ': False, 'DJ': False, 'C10': False, 'HA': False}


def js_round(x):
    """JS Math.round：.5 向 +∞ 取整（Python round 是银行家舍入）"""
    return int(math.floor(x + 0.5))


def compute_raw_scores(captured, exposed_sets):
    hearts_doubled = any('HA' in es for es in exposed_sets)
    hearts_positive = 200 * (2 if hearts_doubled else 1)
    raw = []
    for p in range(4):
        cards = captured[p]
        ex = exposed_sets[p]
        hearts = [c for c in cards if card_suit(c) == 'H']
        has_pig = 'SQ' in cards
        has_sheep = 'DJ' in cards
        has_trans = 'C10' in cards
        pig_exposed = 'SQ' in ex
        sheep_exposed = 'DJ' in ex
        trans_exposed = 'C10' in ex
        all_hearts = len(hearts) == 13
        grand_slam = all_hearts and has_pig and has_sheep and has_trans

        if grand_slam:
            # OFFICIAL: "full slam = 800 points (one deck), doubled according to exposures".
            # Same convention as full-hearts (which is a TOTAL 200/400, not a bonus).
            # Auto-exposure model: transformer is exposed -> x4  =>  800 x 4 = 3200.
            score = 800 * (4 if trans_exposed else 2)
        elif all_hearts:
            pig = -((200 if pig_exposed else 100) if has_pig else 0)
            sheep = (200 if sheep_exposed else 100) if has_sheep else 0
            mult = (4 if trans_exposed else 2) if has_trans else 1
            score = (hearts_positive + pig + sheep) * mult
        else:
            has_any_score_card = len(hearts) > 0 or has_pig or has_sheep
            if has_trans and not has_any_score_card:
                score = 100 if trans_exposed else 50
            else:
                h_sum = sum(heart_val(c) for c in hearts)
                if hearts_doubled:
                    h_sum *= 2
                pig = -((200 if pig_exposed else 100) if has_pig else 0)
                sheep = (200 if sheep_exposed else 100) if has_sheep else 0
                mult = (4 if trans_exposed else 2) if has_trans else 1
                score = (-h_sum + pig + sheep) * mult
        raw.append(score)
    return raw


def to_points(raw):
    total = sum(raw)
    return [js_round((r - (total - r) / 3.0) * 12) for r in raw]


class GongZhuGame:
    """拱猪单副牌引擎（镜像 engine.js 的 GongZhuGame）"""

    def __init__(self, mode='exceptSheep', seed=None):
        self.mode = mode
        self.rng = mulberry32(seed) if seed is not None else None
        self.hands = [[], [], [], []]
        self.captured = [[], [], [], []]
        self.exposed = [set(), set(), set(), set()]
        self.played = []          # [(p, card)]
        self.trick = []           # [(p, card)]
        self.leader = 0
        self.suit_led_before = {'S': 0, 'H': 0, 'D': 0, 'C': 0}
        self.last_pig_winner = None
        self.last_trick_winner = None
        self.last_trick_cards = []
        self.hand_no = 0
        self.over = False
        self.raw_last = [0, 0, 0, 0]
        self.points_last = [0, 0, 0, 0]
        self.cumulative = [0, 0, 0, 0]
        self.log = []
        self._rnd = self.rng if self.rng is not None else _default_rng()
        self._deal()

    # ---------- 发牌 ----------
    def _deal(self):
        self.hand_no += 1
        first = self.hand_no == 1
        deck = shuffle(build_deck(), self._rnd)
        self.hands = [[], [], [], []]
        for i in range(52):
            self.hands[i % 4].append(deck[i])
        self.hands = [sort_hand(h) for h in self.hands]

        self.captured = [[], [], [], []]
        self.played = []
        self.trick = []
        self.suit_led_before = {'S': 0, 'H': 0, 'D': 0, 'C': 0}
        self.last_trick_winner = None
        self.last_trick_cards = []
        self.over = False

        self.exposed = [set(), set(), set(), set()]
        fe = forced_expose(self.mode)
        for p in range(4):
            for c in self.hands[p]:
                if fe.get(c) is True:
                    self.exposed[p].add(c)
        # 第 4 张自动亮（双副牌才有意义；单副每种关键牌只有 1 张，空转）
        for k in KEY_CARDS:
            holders = [p for p in range(4) if k in self.hands[p]]
            exp_count = sum(1 for p in holders if k in self.exposed[p])
            if len(holders) >= 3 and exp_count == 3:
                last = next((p for p in holders if k not in self.exposed[p]), None)
                if last is not None:
                    self.exposed[last].add(k)

        c2_holder = next(i for i, h in enumerate(self.hands) if 'C2' in h)
        self.leader = c2_holder if first else (
            self.last_pig_winner if self.last_pig_winner is not None else c2_holder)

    # ---------- 出牌 ----------
    def current_player(self):
        if self.over:
            return -1
        return (self.leader + len(self.trick)) % 4

    def legal_moves(self, p):
        hand = self.hands[p]
        if len(self.trick) == 0:
            if self.hand_no == 1 and len(self.played) == 0:
                return ['C2']
            out = []
            for c in hand:
                s = card_suit(c)
                if self.suit_led_before[s] == 0 and c in self.exposed[p]:
                    cnt = sum(1 for x in hand if card_suit(x) == s)
                    if cnt > 1:
                        continue
                out.append(c)
            return out
        lead_suit = card_suit(self.trick[0][1])
        follow = [c for c in hand if card_suit(c) == lead_suit]
        pool = follow if follow else list(hand)
        out = []
        for c in pool:
            if card_suit(c) != lead_suit:
                out.append(c)
                continue
            if self.suit_led_before[lead_suit] == 0 and c in self.exposed[p]:
                if len(follow) > 1:
                    continue
            out.append(c)
        return out

    def must_follow(self, p):
        if len(self.trick) == 0:
            return False
        return any(card_suit(c) == card_suit(self.trick[0][1]) for c in self.hands[p])

    def play_move(self, p, card):
        legal = self.legal_moves(p)
        if card not in legal:
            raise ValueError(f'非法出牌：P{p} 出了 {card}，合法为 {legal}')
        i = self.hands[p].index(card)
        self.hands[p].pop(i)
        self.trick.append((p, card))
        self.played.append((p, card))
        if len(self.trick) == 4:
            self._resolve_trick()

    def _resolve_trick(self):
        lead_suit = card_suit(self.trick[0][1])
        self.suit_led_before[lead_suit] += 1
        winner = self.trick[0]
        for t in self.trick:
            if card_suit(t[1]) == lead_suit and \
                    rank_index(card_rank(t[1])) > rank_index(card_rank(winner[1])):
                winner = t
        self.last_trick_winner = winner[0]
        self.last_trick_cards = list(self.trick)
        for t in self.trick:
            self.captured[winner[0]].append(t[1])
        if any(t[1] == 'SQ' for t in self.trick):
            self.last_pig_winner = winner[0]

        self.trick = []
        self.leader = winner[0]
        if len(self.played) == 52:
            self._finish_hand()

    def _finish_hand(self):
        self.over = True
        self.raw_last = compute_raw_scores(self.captured, self.exposed)
        self.points_last = to_points(self.raw_last)
        for i in range(4):
            self.cumulative[i] += self.points_last[i]

    def next_hand(self):
        if not self.over:
            raise RuntimeError('本局未结束')
        self._deal()

    # ---------- 信息集（公开信息，供 AI 使用）----------
    def exposed_holders(self):
        """公开的亮牌持有者：{card: seat}（来自 exposed，不是偷看手牌）"""
        out = {}
        for p in range(4):
            for c in self.exposed[p]:
                out[c] = p
        return out

    def void_info(self, me):
        """空门推断（相对我座位）：[(相对座位,S/H/D/C是否已空)]，相对座位 0..2 为三个对手"""
        void = [{'S': False, 'H': False, 'D': False, 'C': False} for _ in range(3)]
        # 已完成墩
        for i in range(0, len(self.played) - len(self.played) % 4, 4):
            trick = self.played[i:i + 4]
            if len(trick) < 4:
                break
            lead_suit = card_suit(trick[0][1])
            for k in range(1, 4):
                seat = (trick[k][0] - me) % 4
                if seat != 0 and card_suit(trick[k][1]) != lead_suit:
                    void[seat - 1][lead_suit] = True
        # 当前轮
        if len(self.trick) >= 2:
            lead_suit = card_suit(self.trick[0][1])
            for k in range(1, len(self.trick)):
                seat = (self.trick[k][0] - me) % 4
                if seat != 0 and card_suit(self.trick[k][1]) != lead_suit:
                    void[seat - 1][lead_suit] = True
        return void

    def unseen_cards(self, me):
        """未见牌（对手手牌候选）= 全副 - 我的手牌 - 已出"""
        seen = set(self.hands[me]) | {c for _, c in self.played}
        return [c for c in ALL_CARDS if c not in seen]

    def to_points_string(self):
        return ' | '.join(f'{SEAT_NAME[i]} 原始 {self.raw_last[i]} → {self.points_last[i]} 分'
                          for i in range(4))


def _default_rng():
    import random
    return random.random


if __name__ == '__main__':
    g = GongZhuGame('exceptSheep', seed=1)
    print('发牌:')
    for p in range(4):
        print(' ', SEAT_NAME[p], ' '.join(g.hands[p]))
    print('亮牌:', g.exposed)
    n = 0
    while not g.over:
        p = g.current_player()
        mv = g.legal_moves(p)[0]
        g.play_move(p, mv)
        n += 1
    print(f'打满 {n} 张')
    print(g.to_points_string())
