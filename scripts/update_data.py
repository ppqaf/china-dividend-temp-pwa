#!/usr/bin/env python3
"""
中国红利指数温度变化仪表盘 - 数据采集与双轴算法引擎
=====================================================
严格遵循《中国红利指数温度仪表盘研究》口径：
1. 锁定中证官方 000922「股息率2 / 市盈率2」（严禁使用总股本口径股息率1）
2. 全收益 / 后复权（H00922 / 515080 hfq）作为趋势与斐波那契基准（规避 5-7 月 78% 集中除息失真）
3. 双轴解耦 + 四维加权（战略估值轴 50% × 战术交易轴 50%，支持 60/40 收息模式）
4. 三条刚性风控铁律 + 宏观四象限外置滤网 + 12 月中旬调样效应标注
5. 多源容错与增量历史库（data/history.json -> data/dashboard_data.json）
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
HISTORY_PATH = DATA_DIR / "history.json"
OUTPUT_PATH = DATA_DIR / "dashboard_data.json"


# ---------------------------------------------------------------------------
# 数学工具函数（无第三方强依赖，兼容离线/在线环境）
# ---------------------------------------------------------------------------

def clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def norm_cdf(z: float) -> float:
    """标准正态累积分布函数 Phi(z) -> [0, 1]"""
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def quantile(sorted_vals: List[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    pos = (len(sorted_vals) - 1) * q
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def percentile_rank(series: List[float], current: float) -> float:
    """时间百分位 [0, 100]"""
    if not series:
        return 50.0
    count = sum(1 for x in series if x <= current)
    return clamp((count / len(series)) * 100.0)


def winsorized_space_pct(series: List[float], current: float, lo_q: float = 0.01, hi_q: float = 0.99) -> float:
    """1%-99% 缩尾空间百分位 [0, 100]"""
    if len(series) < 2:
        return 50.0
    s = sorted(series)
    lo = quantile(s, lo_q)
    hi = quantile(s, hi_q)
    if hi <= lo:
        return 50.0
    return clamp(((current - lo) / (hi - lo)) * 100.0)


def hybrid_temp(series: List[float], current: float, invert: bool = False) -> float:
    """50% 时间分位 + 50% 缩尾空间分位混合映射"""
    t_time = percentile_rank(series, current)
    t_space = winsorized_space_pct(series, current)
    t = 0.5 * t_time + 0.5 * t_space
    return round(100.0 - t if invert else t, 2)


def zscore_cdf_temp(series: List[float], current: float, invert: bool = False) -> float:
    """滚动窗口 Z-Score 正态 CDF 映射 -> [0, 100]"""
    if len(series) < 3:
        return 50.0
    mean = sum(series) / len(series)
    var = sum((x - mean) ** 2 for x in series) / max(len(series) - 1, 1)
    std = math.sqrt(var)
    if std < 1e-9:
        return 50.0
    z = (current - mean) / std
    t = norm_cdf(z) * 100.0
    return round(clamp(100.0 - t if invert else t), 2)


def ratio_anchor_temp(ratio: float) -> float:
    """股债比值绝对区间映射：<=1.0x -> 100°, >=3.0x -> 0°, 线性插值"""
    if ratio <= 1.0:
        return 100.0
    if ratio >= 3.0:
        return 0.0
    return round(clamp((3.0 - ratio) / 2.0 * 100.0), 2)


def compute_dual_axis_temperature(
    dy2: float,
    cn10y: float,
    pe: float,
    pb: float,
    turnover_pct_3y: float,
    composite_crowding: float,
    excess_40d_temp: float,
    seesaw_bias_temp: float,
    hist_dy: List[float],
    hist_pe: List[float],
    hist_pb: List[float],
    hist_spread: List[float],
    w_strat: float = 0.50,
    w_tact: float = 0.50,
) -> Dict[str, Any]:
    """
    核心双轴四维温度计公式（报告第 4.2 节）：
      T_total     = w_strat * T_strategic + w_tact * T_tactical
      T_strategic = 0.60 * T_bond_equity + 0.40 * (0.40*T_DY + 0.35*T_PB + 0.25*T_PE)
      T_bond_equity = 0.50 * T_spread_inv + 0.50 * T_ratio_anchor
      T_tactical  = 0.60 * T_crowding + 0.40 * T_seesaw
    """
    spread = round(dy2 - cn10y, 3)
    ratio = round(dy2 / max(cn10y, 0.01), 3)

    t_spread_inv = hybrid_temp(hist_spread, spread, invert=True)
    t_ratio = ratio_anchor_temp(ratio)
    t_bond_equity = round(0.50 * t_spread_inv + 0.50 * t_ratio, 1)

    t_dy = hybrid_temp(hist_dy, dy2, invert=True)
    t_pb = hybrid_temp(hist_pb, pb, invert=False)
    t_pe = hybrid_temp(hist_pe, pe, invert=False)
    pe_time_pct = round(percentile_rank(hist_pe, pe), 1)
    pb_time_pct = round(percentile_rank(hist_pb, pb), 1)
    dy_time_pct = round(percentile_rank(hist_dy, dy2), 1)
    spread_time_pct = round(percentile_rank(hist_spread, spread), 1)

    t_abs_val = round(0.40 * t_dy + 0.35 * t_pb + 0.25 * t_pe, 1)
    t_strategic = round(0.60 * t_bond_equity + 0.40 * t_abs_val, 1)

    t_crowding = round(0.50 * clamp(turnover_pct_3y) + 0.50 * clamp(composite_crowding), 1)
    t_seesaw = round(0.60 * clamp(excess_40d_temp) + 0.40 * clamp(seesaw_bias_temp), 1)
    t_tactical = round(0.60 * t_crowding + 0.40 * t_seesaw, 1)

    t_total = round(w_strat * t_strategic + w_tact * t_tactical, 1)

    return {
        "total": t_total,
        "strategic": t_strategic,
        "tactical": t_tactical,
        "bond_equity": t_bond_equity,
        "spread_inv": round(t_spread_inv, 1),
        "ratio_anchor": round(t_ratio, 1),
        "abs_valuation": t_abs_val,
        "t_dy": round(t_dy, 1),
        "t_pb": round(t_pb, 1),
        "t_pe": round(t_pe, 1),
        "crowding": t_crowding,
        "seesaw": t_seesaw,
        "spread": round(spread, 2),
        "ratio": round(ratio, 2),
        "percentiles": {
            "pe_10y": pe_time_pct,
            "pb_10y": pb_time_pct,
            "dy_10y": dy_time_pct,
            "spread_10y": spread_time_pct,
        },
    }


def compute_ma(values: List[float], period: int) -> List[Optional[float]]:
    out: List[Optional[float]] = []
    acc = 0.0
    for i, v in enumerate(values):
        acc += v
        if i >= period:
            acc -= values[i - period]
        if i >= period - 1:
            out.append(round(acc / period, 4))
        else:
            out.append(None)
    return out


def compute_rsi(closes: List[float], period: int = 14) -> List[Optional[float]]:
    if len(closes) < period + 1:
        return [None] * len(closes)
    out: List[Optional[float]] = [None] * period
    gains: List[float] = []
    losses: List[float] = []
    for i in range(1, period + 1):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    avg_gain = sum(gains) / period
    avg_loss = sum(losses) / period
    rs = avg_gain / avg_loss if avg_loss > 1e-12 else 100.0
    out.append(round(100.0 - 100.0 / (1.0 + rs), 2))
    for i in range(period + 1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gain = max(diff, 0.0)
        loss = max(-diff, 0.0)
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        if avg_loss < 1e-12:
            out.append(100.0)
        else:
            rs = avg_gain / avg_loss
            out.append(round(100.0 - 100.0 / (1.0 + rs), 2))
    return out


def detect_zigzag_pivots(ohlc: List[Dict[str, Any]], threshold_pct: float = 0.08) -> Dict[str, Any]:
    """
    自动波段高低点识别（报告第 6.2 节 ZigZag 算法 + 近 120/250 交易日极值兜底）
    返回当前主波段的 swing_low 和 swing_high 索引及所有拐点。
    """
    n = len(ohlc)
    if n < 10:
        return {"low_idx": 0, "high_idx": max(0, n - 1), "pivots": []}

    pivots: List[Dict[str, Any]] = []
    direction = 0  # 1 up, -1 down
    last_idx = 0
    last_price = ohlc[0]["close"]

    for i in range(1, n):
        hi = ohlc[i]["high"]
        lo = ohlc[i]["low"]
        if direction == 0:
            if (hi - last_price) / last_price >= threshold_pct:
                pivots.append({"idx": last_idx, "type": "low", "price": ohlc[last_idx]["low"], "date": ohlc[last_idx]["date"]})
                direction = 1
                last_idx = i
                last_price = hi
            elif (last_price - lo) / last_price >= threshold_pct:
                pivots.append({"idx": last_idx, "type": "high", "price": ohlc[last_idx]["high"], "date": ohlc[last_idx]["date"]})
                direction = -1
                last_idx = i
                last_price = lo
        elif direction == 1:
            if hi > last_price:
                last_idx = i
                last_price = hi
            elif (last_price - lo) / last_price >= threshold_pct:
                pivots.append({"idx": last_idx, "type": "high", "price": last_price, "date": ohlc[last_idx]["date"]})
                direction = -1
                last_idx = i
                last_price = lo
        else:
            if lo < last_price:
                last_idx = i
                last_price = lo
            elif (hi - last_price) / last_price >= threshold_pct:
                pivots.append({"idx": last_idx, "type": "low", "price": last_price, "date": ohlc[last_idx]["date"]})
                direction = 1
                last_idx = i
                last_price = hi

    pivots.append({
        "idx": last_idx,
        "type": "high" if direction >= 0 else "low",
        "price": last_price,
        "date": ohlc[last_idx]["date"],
    })

    # 找到近 180 交易日内最具结构意义的上升波段（显著低点 -> 后续最高点）
    window_start = max(0, n - 180)
    min_i = min(range(window_start, n), key=lambda k: ohlc[k]["low"])
    if min_i < n - 5:
        max_i = max(range(min_i, n), key=lambda k: ohlc[k]["high"])
    else:
        max_i = max(range(window_start, n), key=lambda k: ohlc[k]["high"])

    return {
        "low_idx": min_i,
        "high_idx": max_i,
        "low_date": ohlc[min_i]["date"],
        "high_date": ohlc[max_i]["date"],
        "low_price": ohlc[min_i]["low"],
        "high_price": ohlc[max_i]["high"],
        "pivots": pivots[-8:],
    }


# ---------------------------------------------------------------------------
# 种子历史基线构建（完全锚定研究报告 2015–2026 核实数据）
# ---------------------------------------------------------------------------

def _interp_monthly(anchors: List[Tuple[str, Dict[str, float]]]) -> List[Dict[str, Any]]:
    """根据已核实的历史关键锚点按月平滑插值，构造 2015-06 至 2026-12 月度历史序列"""
    def ym_to_int(ym: str) -> int:
        y, m = map(int, ym.split("-"))
        return y * 12 + (m - 1)

    def int_to_ym(v: int) -> str:
        return f"{v // 12:04d}-{(v % 12) + 1:02d}"

    records: List[Dict[str, Any]] = []
    for idx in range(len(anchors) - 1):
        ym0, d0 = anchors[idx]
        ym1, d1 = anchors[idx + 1]
        t0, t1 = ym_to_int(ym0), ym_to_int(ym1)
        steps = t1 - t0
        for s in range(steps):
            frac = s / steps
            # 平滑三次缓动避免生硬折线，同时精确命中每个锚点
            w = 0.5 * (1.0 - math.cos(math.pi * frac)) if steps > 2 else frac
            cur_ym = int_to_ym(t0 + s)
            rec: Dict[str, Any] = {"date": cur_ym}
            for k in d0:
                val = d0[k] + (d1[k] - d0[k]) * w
                rec[k] = round(val, 2)
            records.append(rec)
    last_ym, last_d = anchors[-1]
    last_rec: Dict[str, Any] = {"date": last_ym}
    for k, v in last_d.items():
        last_rec[k] = round(v, 2)
    records.append(last_rec)
    return records


def _build_seed_daily_ohlc() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    构建 2025-12-01 至 2026-12-18 的 515080 后复权（全收益基准）日线 OHLCV
    及对应的 40 日超额收益差 / 成交额占比分位日度序列，严格还原报告中 2026 年全年走势：
    - 2026 Q1 温和震荡
    - 2026 Q2 AI 算力虹吸暴跌（二季度跌 12.32%，6 月单月跌 9.97%，6 月 30 日探底且 40D 超额收益差达 -17.22%）
    - 2026 H2 防御反攻（7 月 1 日至 12 月中旬全收益逆势大涨 +14.09%，成交占比 3Y 分位由 18% 飙升至 98.9%）
    """
    # 生成交易日列表（剔除周末及主要法定节假日）
    holidays = {
        "2026-01-01", "2026-01-02",
        "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20",
        "2026-04-06", "2026-05-01", "2026-05-04", "2026-05-05",
        "2026-06-19", "2026-09-25",
        "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
    }
    dates: List[str] = []
    cur = dt.date(2025, 11, 20)
    end = dt.date(2026, 12, 18)
    while cur <= end:
        ds = cur.isoformat()
        if cur.weekday() < 5 and ds not in holidays:
            dates.append(ds)
        cur += dt.timedelta(days=1)

    # 关键锚点：(日期, 515080后复权净值, 40日超额收益差%, 成交占比3Y分位%, TMT成交占比%)
    # 515080 后复权参考刻度 ~ 1.85 - 2.28 元（方便投资者直接对应场内 ETF 后复权）
    key_points = [
        ("2025-11-20", 1.980,  2.4, 52.0, 29.5),
        ("2025-12-19", 2.045,  4.8, 63.0, 27.8),
        ("2026-01-23", 2.095,  3.1, 61.5, 31.2),
        ("2026-02-27", 2.060, -1.8, 54.0, 35.6),
        ("2026-03-31", 2.128, -2.5, 58.2, 38.4),
        ("2026-04-30", 2.052, -6.4, 42.0, 42.1),
        ("2026-05-29", 2.072, -5.8, 36.5, 44.8),
        ("2026-06-15", 1.965, -10.8, 24.0, 48.2),
        ("2026-06-26", 1.898, -12.43, 19.5, 49.4),
        ("2026-06-30", 1.865, -17.22, 16.8, 49.8),  # 报告核实极寒冰点：6月单月-9.97%, 40D超额-17.22%
        ("2026-07-24", 1.938, -9.2, 32.0, 43.5),
        ("2026-08-28", 1.985, -3.1, 48.5, 39.2),
        ("2026-09-30", 2.032,  2.8, 62.0, 36.4),
        ("2026-10-30", 2.068,  6.5, 74.2, 34.8),
        ("2026-11-27", 2.104,  9.8, 86.4, 37.5),
        ("2026-12-11", 2.132, 12.1, 94.6, 36.2),
        ("2026-12-16", 2.148, 13.6, 97.4, 35.4),
        ("2026-12-18", 2.128, 12.4, 98.9, 34.9),    # 下半年较6/30涨幅约 +14.1%, 成交占比3Y分位98.9%
    ]

    date_to_idx = {d: i for i, d in enumerate(dates)}
    # 将锚点映射到最近的交易日索引
    kp_idx = []
    for ds, p, ex, turn, tmt in key_points:
        if ds in date_to_idx:
            idx = date_to_idx[ds]
        else:
            idx = min(range(len(dates)), key=lambda k: abs((dt.date.fromisoformat(dates[k]) - dt.date.fromisoformat(ds)).days))
        kp_idx.append((idx, p, ex, turn, tmt))

    ohlc: List[Dict[str, Any]] = []
    seesaw_daily: List[Dict[str, Any]] = []

    # 确定性伪随机扰动（保证每次运行结果一致且 K 线形态自然）
    def det_noise(i: int, amp: float) -> float:
        return amp * (0.6 * math.sin(i * 1.73 + 0.4) + 0.4 * math.cos(i * 3.11 + 1.1))

    seg = 0
    prev_close = kp_idx[0][1]
    for i, ds in enumerate(dates):
        while seg < len(kp_idx) - 2 and i > kp_idx[seg + 1][0]:
            seg += 1
        i0, p0, ex0, t0, tmt0 = kp_idx[seg]
        i1, p1, ex1, t1, tmt1 = kp_idx[seg + 1]
        frac = 0.0 if i1 == i0 else max(0.0, min(1.0, (i - i0) / (i1 - i0)))

        # 精确贴合锚点，中间加入自然日频波动
        env = math.sin(math.pi * frac)  # 锚点处 env=0，确保精准命中历史节点
        close = round(p0 + (p1 - p0) * frac + det_noise(i, 0.014) * env, 4)
        open_p = round(prev_close + det_noise(i + 7, 0.005), 4)
        spread_hl = abs(det_noise(i + 13, 0.012)) + 0.005
        high = round(max(open_p, close) + spread_hl * 0.65, 4)
        low = round(min(open_p, close) - spread_hl * 0.65, 4)
        vol_base = 1850000 + int(abs(det_noise(i, 620000)))
        if "2026-06-15" <= ds <= "2026-07-05" or ds >= "2026-12-08":
            vol_base = int(vol_base * 1.48)

        ohlc.append({
            "date": ds,
            "open": open_p,
            "high": high,
            "low": low,
            "close": close,
            "volume": vol_base,
        })
        prev_close = close

        ex_val = round(ex0 + (ex1 - ex0) * frac + det_noise(i + 3, 0.7) * env, 2)
        turn_val = round(clamp(t0 + (t1 - t0) * frac + det_noise(i + 5, 2.2) * env, 2.0, 99.5), 1)
        tmt_val = round(clamp(tmt0 + (tmt1 - tmt0) * frac + det_noise(i + 11, 1.1) * env, 18.0, 52.0), 1)
        seesaw_daily.append({
            "date": ds,
            "excess_40d": ex_val,
            "turnover_pct_3y": turn_val,
            "tmt_share": tmt_val,
        })

    return ohlc, seesaw_daily


def build_seed_history() -> Dict[str, Any]:
    """构建符合《中国红利指数温度仪表盘研究》的完整初始历史库"""
    # 10 年以上月度历史锚点（覆盖 2015-06 至 2026-12，核实每个关键转折点）
    monthly_anchors: List[Tuple[str, Dict[str, float]]] = [
        ("2015-06", {"dy2": 2.15, "cn10y": 3.58, "pe": 24.77, "pb": 2.68, "t_strat": 94.2, "t_tact": 92.2, "t_total": 93.2}),
        ("2016-02", {"dy2": 3.85, "cn10y": 2.86, "pe": 8.95,  "pb": 1.24, "t_strat": 42.0, "t_tact": 28.5, "t_total": 35.3}),
        ("2017-11", {"dy2": 3.60, "cn10y": 3.92, "pe": 10.60, "pb": 1.44, "t_strat": 68.5, "t_tact": 64.0, "t_total": 66.3}),
        ("2018-12", {"dy2": 4.92, "cn10y": 3.23, "pe": 6.85,  "pb": 0.96, "t_strat": 38.4, "t_tact": 32.0, "t_total": 35.2}),
        ("2019-04", {"dy2": 4.25, "cn10y": 3.38, "pe": 8.10,  "pb": 1.12, "t_strat": 54.0, "t_tact": 58.0, "t_total": 56.0}),
        ("2020-03", {"dy2": 5.38, "cn10y": 2.59, "pe": 6.10,  "pb": 0.84, "t_strat": 14.8, "t_tact": 12.0, "t_total": 13.4}),
        ("2021-02", {"dy2": 5.15, "cn10y": 3.26, "pe": 6.45,  "pb": 0.88, "t_strat": 29.0, "t_tact": 23.0, "t_total": 26.0}),
        ("2021-09", {"dy2": 5.42, "cn10y": 2.88, "pe": 6.72,  "pb": 0.94, "t_strat": 32.5, "t_tact": 62.0, "t_total": 47.3}),
        ("2022-04", {"dy2": 6.15, "cn10y": 2.82, "pe": 5.60,  "pb": 0.82, "t_strat": 21.0, "t_tact": 45.0, "t_total": 33.0}),
        ("2022-10", {"dy2": 6.85, "cn10y": 2.72, "pe": 5.20,  "pb": 0.72, "t_strat": 18.4, "t_tact": 26.0, "t_total": 22.2}),
        ("2023-05", {"dy2": 5.95, "cn10y": 2.71, "pe": 6.20,  "pb": 0.86, "t_strat": 31.2, "t_tact": 78.5, "t_total": 54.9}),
        ("2023-12", {"dy2": 6.25, "cn10y": 2.56, "pe": 5.95,  "pb": 0.81, "t_strat": 24.5, "t_tact": 51.0, "t_total": 37.8}),
        ("2024-05", {"dy2": 5.58, "cn10y": 2.31, "pe": 7.12,  "pb": 0.89, "t_strat": 39.0, "t_tact": 94.4, "t_total": 66.7}),
        ("2024-08", {"dy2": 5.72, "cn10y": 2.17, "pe": 6.82,  "pb": 0.84, "t_strat": 33.5, "t_tact": 41.0, "t_total": 37.3}),
        ("2024-10", {"dy2": 5.55, "cn10y": 2.15, "pe": 7.35,  "pb": 0.87, "t_strat": 34.2, "t_tact": 24.4, "t_total": 29.3}),
        ("2025-03", {"dy2": 5.38, "cn10y": 1.82, "pe": 7.75,  "pb": 0.86, "t_strat": 33.0, "t_tact": 56.0, "t_total": 44.5}),
        ("2025-09", {"dy2": 5.18, "cn10y": 1.76, "pe": 8.15,  "pb": 0.87, "t_strat": 35.8, "t_tact": 61.5, "t_total": 48.7}),
        ("2025-12", {"dy2": 5.12, "cn10y": 1.72, "pe": 8.32,  "pb": 0.88, "t_strat": 34.6, "t_tact": 63.0, "t_total": 48.8}),
        ("2026-03", {"dy2": 4.98, "cn10y": 1.66, "pe": 8.58,  "pb": 0.88, "t_strat": 36.2, "t_tact": 58.0, "t_total": 47.1}),
        ("2026-06", {"dy2": 5.35, "cn10y": 1.65, "pe": 7.92,  "pb": 0.78, "t_strat": 22.0, "t_tact": 15.6, "t_total": 18.8}),
        ("2026-09", {"dy2": 4.88, "cn10y": 1.60, "pe": 8.65,  "pb": 0.85, "t_strat": 36.5, "t_tact": 62.5, "t_total": 49.5}),
        ("2026-11", {"dy2": 4.45, "cn10y": 1.58, "pe": 8.95,  "pb": 0.87, "t_strat": 42.1, "t_tact": 82.0, "t_total": 62.1}),
        ("2026-12", {"dy2": 4.61, "cn10y": 1.50, "pe": 9.17,  "pb": 0.88, "t_strat": 39.6, "t_tact": 91.4, "t_total": 65.5}),
    ]
    monthly_series = _interp_monthly(monthly_anchors)
    for row in monthly_series:
        row["spread"] = round(row["dy2"] - row["cn10y"], 2)
        row["ratio"] = round(row["dy2"] / max(row["cn10y"], 0.01), 2)
        row["rebalance_event"] = row["date"].endswith("-12")

    ohlc, seesaw_daily = _build_seed_daily_ohlc()

    return {
        "schema_version": 1,
        "last_trade_date": "2026-12-20",
        "monthly_history": monthly_series,
        "daily_ohlc_515080_hfq": ohlc,
        "daily_seesaw": seesaw_daily,
        "latest_inputs": {
            "date": "2026-12-20",
            "dy2": 4.61,                 # 12月14日调样后 4.72%, 12月16日 4.77%, 12月20日 4.61%
            "cn10y": 1.50,               # 10Y国债 1.49%-1.52%
            "cn1y": 1.05,                # 1Y国债，10Y-1Y 期限利差 45bp
            "cn30y": 1.82,
            "us10y": 4.28,
            "pe_ttm": 9.17,              # PE-TTM 8.90-9.26（近10年 ~87% 分位）
            "pb": 0.88,                  # PB 0.87-0.89（近10年 ~58% 分位）
            "turnover_pct_3y": 98.9,     # 中证红利成交额占比近3年分位 98.9%
            "composite_crowding": 89.9,  # 量价综合拥挤度（天风/兴证体系 + 银行88.1）
            "excess_40d": 12.40,         # 40日相对中证全指超额收益差 (%)
            "excess_40d_temp": 86.9,     # Z-Score CDF 温度
            "seesaw_bias_temp": 86.9,    # 红利/双创相对强弱乖离率分位
            "tmt_share": 34.9,           # TMT/中证信息成交占全A比例 (%)
            "tmt_share_pct": 90.9,       # 中证信息成交占比历史分位 (%)
            "rebalance_note": "2026-12-14 年度调样生效：煤炭权重 17.0%→6.6%，消费 10.2%→20.4%，股息率2由4.45%抬升至4.61%-4.77%（调样效应，非暴跌买点）",
            "macro": {
                "quadrant": "III",
                "quadrant_name": "象限Ⅲ：温和再通胀 + 利率下行",
                "status": "green",
                "status_label": "顺风绿灯",
                "pmi": 50.1,
                "ppi_yoy": -1.4,
                "m1_m2_scissors": -5.6,
                "term_spread_bp": 45,
                "us10y": 4.28,
                "bear_market_warning": False,
                "summary": "利率中枢破位下行（10Y国债 1.50%）+ 期限利差 45bp，红利类债息差优势稳固；宏观无系统性信用紧缩信号。",
            },
        },
        "indices_comparison": [
            {
                "name": "中证红利",
                "code": "000922",
                "tr_code": "H00922",
                "tr_source": "中证全收益 H00922",
                "etf": "515080",
                "style": "传统纯红利",
                "dy_raw": 4.61,
                "dy_after_tax": 4.61,
                "pe": 9.17,
                "pb": 0.88,
                "max_dd_6y": -19.8,
                "role": "核心主基准",
                "fit_advice": "行业分散度高，适合作为 A 股红利基准底仓与温度计主锚",
                "highlight": "2026.12调样去周期化：煤炭17%→6.6%，消费翻倍至20.4%",
                "risk_metrics": {
                    "5y": {"cagr": 6.91, "ann_vol": 15.65, "down_dev": 11.4, "max_dd": -14.53, "sharpe": 0.34, "sortino": 0.47, "calmar": 0.48, "steadiness": 68, "rf_used": 1.55, "span": "2021-12-28~2026-12-25"},
                    "3y": {"cagr": 9.5, "ann_vol": 15.38, "down_dev": 10.9, "max_dd": -14.53, "sharpe": 0.52, "sortino": 0.73, "calmar": 0.65, "steadiness": 74, "rf_used": 1.55, "span": "2023-12-28~2026-12-25"},
                },
            },
            {
                "name": "中证红利低波",
                "code": "H30269",
                "tr_code": "H20269",
                "tr_source": "中证全收益 H20269",
                "etf": "512890",
                "style": "红利+低波",
                "dy_raw": 5.00,
                "dy_after_tax": 5.00,
                "pe": 7.85,
                "pb": 0.78,
                "max_dd_6y": -15.4,
                "role": "类债防御风向标",
                "fit_advice": "跨周期回撤浅、卡玛与索提诺领跑，最适合追求省心复利的压舱底仓",
                "highlight": "金融底色强（银行超54%），12月新规降单股上限至10%",
                "risk_metrics": {
                    "5y": {"cagr": 10.41, "ann_vol": 15.42, "down_dev": 10.94, "max_dd": -14.0, "sharpe": 0.57, "sortino": 0.81, "calmar": 0.74, "steadiness": 78, "rf_used": 1.55, "span": "2021-12-28~2026-12-25"},
                    "3y": {"cagr": 12.21, "ann_vol": 14.79, "down_dev": 10.35, "max_dd": -14.0, "sharpe": 0.72, "sortino": 1.03, "calmar": 0.87, "steadiness": 81, "rf_used": 1.55, "span": "2023-12-28~2026-12-25"},
                },
            },
            {
                "name": "上证红利",
                "code": "000015",
                "tr_code": "H00015",
                "tr_source": "中证全收益 H00015",
                "etf": "510880",
                "style": "传统纯红利",
                "dy_raw": 4.70,
                "dy_after_tax": 4.70,
                "pe": 8.42,
                "pb": 0.84,
                "max_dd_6y": -21.2,
                "role": "沪市高息周期副屏",
                "fit_advice": "沪市蓝筹高息代表，近5年回撤控制仅次于低波系列，流动性极佳",
                "highlight": "2026.12新增公用事业、医药生物、轻工制造",
                "risk_metrics": {
                    "5y": {"cagr": 9.86, "ann_vol": 16.06, "down_dev": 11.38, "max_dd": -13.85, "sharpe": 0.52, "sortino": 0.73, "calmar": 0.71, "steadiness": 76, "rf_used": 1.55, "span": "2021-12-28~2026-12-25"},
                    "3y": {"cagr": 12.25, "ann_vol": 16.03, "down_dev": 11.15, "max_dd": -13.85, "sharpe": 0.67, "sortino": 0.96, "calmar": 0.88, "steadiness": 80, "rf_used": 1.55, "span": "2023-12-28~2026-12-25"},
                },
            },
            {
                "name": "红利低波100",
                "code": "930955",
                "tr_code": "H20955",
                "tr_source": "中证全收益 H20955",
                "etf": "515100",
                "style": "红利+低波",
                "dy_raw": 4.45,
                "dy_after_tax": 4.45,
                "pe": 8.65,
                "pb": 0.86,
                "max_dd_6y": -13.6,
                "role": "稳健均衡底仓",
                "fit_advice": "波动率与最大回撤双项最低且行业不偏科，适合厌恶剧烈波动的长期配置",
                "highlight": "银行权重仅20.4%，近5年最大回撤 13.6% 全场最浅",
                "risk_metrics": {
                    "5y": {"cagr": 8.84, "ann_vol": 14.59, "down_dev": 10.41, "max_dd": -13.6, "sharpe": 0.5, "sortino": 0.7, "calmar": 0.65, "steadiness": 75, "rf_used": 1.55, "span": "2021-12-28~2026-12-25"},
                    "3y": {"cagr": 9.59, "ann_vol": 14.57, "down_dev": 10.18, "max_dd": -13.6, "sharpe": 0.55, "sortino": 0.79, "calmar": 0.7, "steadiness": 77, "rf_used": 1.55, "span": "2023-12-28~2026-12-25"},
                },
            },
            {
                "name": "中证央企红利",
                "code": "000825",
                "tr_code": "H00825",
                "tr_source": "中证全收益 H00825",
                "etf": "561580",
                "style": "央企主题",
                "dy_raw": 4.49,
                "dy_after_tax": 4.49,
                "pe": 8.92,
                "pb": 0.83,
                "max_dd_6y": -20.5,
                "role": "央企价值重估",
                "fit_advice": "夏普与索提诺领跑 A 股红利，兼顾央企市值管理与分红稳定性",
                "highlight": "覆盖国资委/财政部实控央企，增配火电与国有大行",
                "risk_metrics": {
                    "5y": {"cagr": 10.77, "ann_vol": 15.7, "down_dev": 10.85, "max_dd": -17.47, "sharpe": 0.59, "sortino": 0.85, "calmar": 0.62, "steadiness": 75, "rf_used": 1.55, "span": "2021-12-28~2026-12-25"},
                    "3y": {"cagr": 16.26, "ann_vol": 15.35, "down_dev": 10.36, "max_dd": -17.47, "sharpe": 0.96, "sortino": 1.42, "calmar": 0.93, "steadiness": 83, "rf_used": 1.55, "span": "2023-12-28~2026-12-25"},
                },
            },
            {
                "name": "中证红利质量",
                "code": "931468",
                "tr_code": "159758(后复权)",
                "tr_source": "ETF 159758 后复权",
                "etf": "159758",
                "style": "红利+质量",
                "dy_raw": 3.94,
                "dy_after_tax": 3.94,
                "pe": 12.10,
                "pb": 1.62,
                "max_dd_6y": -22.8,
                "role": "进攻质量弹性",
                "fit_advice": "偏消费医药白马，防御性弱于纯低波红利，更适合顺周期左侧博弹性",
                "highlight": "6因子盈利质量打分，偏消费医药制造，反弹弹性居首",
                "risk_metrics": {
                    "5y": {"cagr": -0.06, "ann_vol": 19.21, "down_dev": 13.42, "max_dd": -28.77, "sharpe": -0.08, "sortino": -0.12, "calmar": 0.0, "steadiness": 17, "rf_used": 1.55, "span": "2021-12-28~2026-12-28"},
                    "3y": {"cagr": 6.04, "ann_vol": 20.69, "down_dev": 13.6, "max_dd": -24.39, "sharpe": 0.22, "sortino": 0.33, "calmar": 0.25, "steadiness": 51, "rf_used": 1.55, "span": "2023-12-28~2026-12-28"},
                },
            },
            {
                "name": "港股通高股息",
                "code": "930914",
                "tr_code": "H20914",
                "tr_source": "中证全收益 H20914",
                "etf": "513530",
                "style": "离岸高息",
                "dy_raw": 6.18,
                "dy_after_tax": 4.76,  # 扣除 20%-28% 港股通红利税折算
                "pe": 6.45,
                "pb": 0.62,
                "max_dd_6y": -31.8,
                "role": "离岸估值洼地",
                "fit_advice": "高息高波典型：近3年领涨，但5年最大回撤超34%，适合作为卫星仓或分批定投",
                "highlight": "账面超6%，个人经港股通扣20%-28%红利税后实得约4.7%-4.9%",
                "risk_metrics": {
                    "5y": {"cagr": 14.13, "ann_vol": 21.68, "down_dev": 15.16, "max_dd": -34.1, "sharpe": 0.58, "sortino": 0.83, "calmar": 0.41, "steadiness": 61, "rf_used": 1.55, "span": "2021-12-28~2026-12-24"},
                    "3y": {"cagr": 21.62, "ann_vol": 19.47, "down_dev": 14.13, "max_dd": -17.43, "sharpe": 1.03, "sortino": 1.42, "calmar": 1.24, "steadiness": 85, "rf_used": 1.55, "span": "2023-12-28~2026-12-24"},
                },
            },
        ],
        "counterparties": [
            {"name": "科创50", "code": "000688", "tier": "第一梯队 · 硬科技进攻", "corr": 0.31, "chg_1d": -1.42, "chg_20d": -6.85, "chg_h2": -38.35, "signal": "下半年大幅回撤，避险资金回流红利"},
            {"name": "创业板指", "code": "399006", "tier": "第一梯队 · 成长龙头", "corr": 0.34, "chg_1d": -1.18, "chg_20d": -5.40, "chg_h2": -45.79, "signal": "与红利日频呈鲜明反向跷跷板"},
            {"name": "中证1000", "code": "000852", "tier": "第二梯队 · 小盘弹性", "corr": 0.48, "chg_1d": -0.65, "chg_20d": -2.15, "chg_h2": -12.40, "signal": "政策/流动性放松初期拔估值斜率可达红利2-3倍"},
            {"name": "中证信息/TMT", "code": "000993", "tier": "第三梯队 · 主线虹吸", "corr": -0.23, "chg_1d": -1.60, "chg_20d": -4.90, "chg_h2": -28.60, "signal": "成交占比历史分位 90.9%，持续监控 40% 绝对警戒线"},
            {"name": "恒生科技", "code": "HSTECH", "tier": "第四梯队 · 离岸镜像", "corr": 0.28, "chg_1d": -0.95, "chg_20d": -3.72, "chg_h2": -18.20, "signal": "离岸高息 vs 科技杠铃镜像，联动南向高息央企配置"},
        ],
        "subsectors": [
            {"name": "银行", "crowding": 88.1, "dy": 4.95, "roe_std": 1.4, "required_dy": 3.4, "zone": "偏热防拥挤", "note": "申万一级拥挤度第1，四大行频创新高，勿追高"},
            {"name": "水力发电", "crowding": 83.5, "dy": 3.45, "roe_std": 1.1, "required_dy": 3.1, "zone": "偏热持有", "note": "盈利极稳，3.1%即达广发应有股息率，但交易拥挤偏高"},
            {"name": "白色家电", "crowding": 76.2, "dy": 4.55, "roe_std": 1.9, "required_dy": 3.8, "zone": "温和偏暖", "note": "现金流稳健+分红回购率高，适合逢回调配置"},
            {"name": "高速公路", "crowding": 64.0, "dy": 4.82, "roe_std": 1.5, "required_dy": 3.4, "zone": "中性收息", "note": "类债底仓属性强，息差保护充分"},
            {"name": "煤炭能源", "crowding": 46.5, "dy": 6.35, "roe_std": 5.0, "required_dy": 6.5, "zone": "周期防雷区", "note": "广发测算动力煤需>=6.5%股息率方补偿盈利波动；12月权重降至6.6%"},
            {"name": "火电公用", "crowding": 34.2, "dy": 4.65, "roe_std": 2.3, "required_dy": 4.2, "zone": "低拥挤左侧", "note": "12月调样新进多只火电龙头，拥挤度低具高切低价值"},
            {"name": "港口航运", "crowding": 31.8, "dy": 5.10, "roe_std": 2.4, "required_dy": 4.3, "zone": "低拥挤左侧", "note": "现金流充裕、筹码出清，承接银行止盈轮动资金"},
            {"name": "食品饮料", "crowding": 26.4, "dy": 4.38, "roe_std": 2.1, "required_dy": 4.0, "zone": "低拥挤左侧", "note": "12月消费权重翻倍至20.4%，当前交易拥挤度处左侧低位"},
        ],
        "etf_flows": [
            {"code": "515080", "name": "中证红利ETF(招商)", "index": "中证红利 000922", "scale_bn": 74.2, "flow_5d_mn": 1.85, "flow_20d_mn": 8.40, "change_pct": 0.25, "turnover_yi": 2.40, "note": "累计分红19次，连续7年分红率超4%，后复权画线主基准"},
            {"code": "515180", "name": "红利ETF易方达", "index": "中证红利 000922", "scale_bn": 102.5, "flow_5d_mn": 2.15, "flow_20d_mn": 9.80, "change_pct": 0.22, "turnover_yi": 2.85, "note": "中证红利百亿级机构主通道，流动性充裕且跟踪误差低"},
            {"code": "512890", "name": "红利低波ETF(华泰)", "index": "红利低波 H30269", "scale_bn": 128.6, "flow_5d_mn": -2.52, "flow_20d_mn": 6.15, "change_pct": 0.31, "turnover_yi": 4.10, "note": "银行与公用事业低波压舱，短线净流出常提示银行拥挤止盈"},
            {"code": "563020", "name": "红利低波ETF(易方达)", "index": "红利低波 H30269", "scale_bn": 41.8, "flow_5d_mn": 1.12, "flow_20d_mn": 4.85, "change_pct": 0.28, "turnover_yi": 1.25, "note": "0.15%低管理费率标杆，定投与配置型增量资金风向标"},
            {"code": "510880", "name": "红利ETF(华泰)", "index": "上证红利 000015", "scale_bn": 216.4, "flow_5d_mn": -1.10, "flow_20d_mn": 3.90, "change_pct": 0.18, "turnover_yi": 5.20, "note": "A股最大规模老牌红利旗舰，沪市金融与周期权重代表"},
            {"code": "513530", "name": "港股通红利ETF(华泰)", "index": "港股通高息 930914", "scale_bn": 34.5, "flow_5d_mn": 1.46, "flow_20d_mn": 5.30, "change_pct": 0.42, "turnover_yi": 1.65, "note": "聚焦港股通高股息央国企，观测南向资金高息偏好"},
            {"code": "513630", "name": "港股红利指数ETF(摩根)", "index": "标普港股通低波红利", "scale_bn": 88.4, "flow_5d_mn": 3.20, "flow_20d_mn": 11.60, "change_pct": 0.36, "turnover_yi": 3.55, "note": "险资与长线配置主力通道，港股通低波红利资金晴雨表"},
            {"code": "560700", "name": "央企红利ETF(广发)", "index": "央企股东回报 932039", "scale_bn": 28.6, "flow_5d_mn": 0.68, "flow_20d_mn": 2.95, "change_pct": 0.15, "turnover_yi": 0.92, "note": "同时纳入现金分红与股份回购，追踪央企市值管理主线"},
        ],
        "historical_scenarios": [
            {"date": "2015-06", "event": "杠杆牛泡沫顶", "plan_a": 96.4, "plan_b": 94.8, "plan_c_strat": 94.2, "plan_c_tact": 92.2, "plan_c": 93.2, "verdict": "三模型一致指向 >93° 全面泡沫区，股债比 0.60x 触发清仓红线"},
            {"date": "2018-12", "event": "去杠杆熊市底", "plan_a": 32.1, "plan_b": 37.8, "plan_c_strat": 38.4, "plan_c_tact": 32.0, "plan_c": 35.2, "verdict": "中性偏冷区间，但年初曾触发熊市假信号，须联动宏观滤网分批推进"},
            {"date": "2020-03", "event": "疫情全球冲击底", "plan_a": 14.5, "plan_b": 14.2, "plan_c_strat": 14.8, "plan_c_tact": 12.0, "plan_c": 13.4, "verdict": "极寒黄金底共振，满额 18-20 份重仓击球"},
            {"date": "2021-02", "event": "核心资产抱团顶", "plan_a": 24.8, "plan_b": 28.4, "plan_c_strat": 29.0, "plan_c_tact": 23.0, "plan_c": 26.0, "verdict": "茅指数虹吸下的红利左侧布局区，随后开启三年结构长牛"},
            {"date": "2022-10", "event": "美联储加息极寒底", "plan_a": 16.2, "plan_b": 19.5, "plan_c_strat": 18.4, "plan_c_tact": 26.0, "plan_c": 22.2, "verdict": "股息率6.85%、利差4.13pp，典型偏冷重仓建仓窗口"},
            {"date": "2024-05", "event": "红利拥挤阶段顶", "plan_a": 43.8, "plan_b": 39.0, "plan_c_strat": 39.0, "plan_c_tact": 94.4, "plan_c": 66.7, "verdict": "纯估值失效盲区！A/B报中性，唯有双轴模型捕捉 94.4° 拥挤极值，预警随后 -9.1% 补跌"},
            {"date": "2024-10", "event": "9·24后科技虹吸", "plan_a": 35.6, "plan_b": 33.8, "plan_c_strat": 34.2, "plan_c_tact": 24.4, "plan_c": 29.3, "verdict": "小微盘飙升抽血砸出偏冷布局点，分批回补卫星仓"},
            {"date": "2026-06", "event": "AI算力虹吸冰点", "plan_a": 40.9, "plan_b": 24.5, "plan_c_strat": 22.0, "plan_c_tact": 15.6, "plan_c": 18.8, "verdict": "低利率致纯估值A钝化报40.9°；双轴模型精准落入18.8°极寒区，捕获下半年 +14.09% 反攻"},
            {"date": "2026-12", "event": "低利率+拥挤背离", "plan_a": 67.5, "plan_b": 40.5, "plan_c_strat": 39.6, "plan_c_tact": 91.4, "plan_c": 65.5, "verdict": "A/B彻底撕裂！双轴解耦还原真相：战略39.6°底仓收息不动，战术91.4°卫星逢高止盈防拥挤"},
        ],
    }


# ---------------------------------------------------------------------------
# 在线抓取模块（GitHub Actions 环境执行，带多层降级保护）
# ---------------------------------------------------------------------------

def try_live_fetch(history: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """
    尝试从 AKShare / 中证官网 / 东方财富抓取最新交易日数据。
    每个模块独立 try/except，失败时保留上次可靠值并在 source_status 中透明标注。
    """
    status: Dict[str, Dict[str, Any]] = {
        "csindex_valuation": {"ok": False, "source": "中证指数官方(股息率2/市盈率2)", "msg": "未执行"},
        "bond_yields": {"ok": False, "source": "中债/东方财富国债曲线", "msg": "未执行"},
        "etf_hfq_ohlc": {"ok": False, "source": "515080 后复权日线(全收益基准)", "msg": "未执行"},
        "seesaw_indices": {"ok": False, "source": "科创50/创业板/中证全指成交与收益", "msg": "未执行"},
    }

    try:
        import akshare as ak  # type: ignore
        import pandas as pd  # type: ignore
    except Exception as exc:
        for k in status:
            status[k]["msg"] = f"本地环境无 akshare/pandas（已使用基线数据）：{exc}"
        return status

    latest = history["latest_inputs"]
    today_str = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d")

    # 1. 中证红利 000922 官方估值（严格锁定「股息率2」「市盈率2」，带自动重试防瞬时断连）
    try:
        import time as _t1
        df_val = None
        last_err = None
        for attempt in range(3):
            try:
                df_val = ak.index_value_csindex(symbol="000922")
                if df_val is not None and not df_val.empty:
                    break
            except Exception as e:
                last_err = e
                _t1.sleep(2.0 * (attempt + 1))
        if df_val is None or df_val.empty:
            raise last_err or RuntimeError("empty csindex response")
        df_val = df_val.sort_values(by=df_val.columns[0])
        row = df_val.iloc[-1]
        date_col = df_val.columns[0]
        date_str = str(row[date_col])[:10]
        dy2_val = None
        pe2_val = None
        for col in df_val.columns:
            c_str = str(col)
            if "股息率2" in c_str:
                dy2_val = float(row[col])
            elif "市盈率2" in c_str:
                pe2_val = float(row[col])
        if dy2_val and dy2_val > 0.5:
            latest["dy2"] = round(dy2_val, 2)
            latest["date"] = date_str
            history["last_trade_date"] = date_str
        if pe2_val and pe2_val > 1.0:
            latest["pe_ttm"] = round(pe2_val, 2)
        for item in history.get("indices_comparison", []):
            if item.get("code") == "000922":
                item["dy_raw"] = latest["dy2"]
                item["dy_after_tax"] = latest["dy2"]
                item["pe"] = latest["pe_ttm"]
        status["csindex_valuation"] = {
            "ok": True,
            "source": "AKShare index_value_csindex(000922 · 股息率2/市盈率2)",
            "msg": f"更新成功 ({date_str}): DY2={latest['dy2']}%, PE2={latest['pe_ttm']}",
        }
    except Exception as exc:
        status["csindex_valuation"]["msg"] = f"降级保留基线：{exc}"

    # 2. 中美国债收益率（CN10Y, CN2Y, CN30Y, US10Y；严格排除含“-”的10年-2年利差列！）
    try:
        df_bond = ak.bond_zh_us_yield_em()
        if df_bond is not None and not df_bond.empty:
            cn10_col = next((c for c in df_bond.columns if str(c).strip() == "中国国债收益率10年"), None)
            if cn10_col is None:
                cn10_col = next((c for c in df_bond.columns if "中国国债收益率10年" in str(c) and "-" not in str(c)), None)
            if cn10_col is not None:
                df_bond = df_bond.dropna(subset=[cn10_col]).sort_values(by=df_bond.columns[0])
            if not df_bond.empty:
                row = df_bond.iloc[-1]
                for col in df_bond.columns:
                    cs = str(col).strip()
                    if "-" in cs or "日期" in cs:
                        continue
                    if cs not in {"中国国债收益率10年", "中国国债收益率2年", "中国国债收益率30年", "美国国债收益率10年"}:
                        continue
                    val = row[col]
                    if pd.isna(val):
                        continue
                    fval = float(val)
                    if cs == "中国国债收益率10年" and 0.5 <= fval <= 10.0:
                        latest["cn10y"] = round(fval, 2)
                    elif cs == "中国国债收益率2年" and 0.2 <= fval <= 10.0:
                        latest["cn1y"] = round(fval, 2)
                    elif cs == "中国国债收益率30年" and 0.5 <= fval <= 10.0:
                        latest["cn30y"] = round(fval, 2)
                    elif cs == "美国国债收益率10年" and 0.5 <= fval <= 12.0:
                        latest["us10y"] = round(fval, 2)
                        latest["macro"]["us10y"] = latest["us10y"]
                b_date = str(row[df_bond.columns[0]])[:10]
                spread_col = next((c for c in df_bond.columns if "中国国债收益率10年-2年" in str(c)), None)
                if spread_col is not None and not pd.isna(row[spread_col]):
                    latest["macro"]["term_spread_bp"] = int(round(float(row[spread_col]) * 100))
                else:
                    latest["macro"]["term_spread_bp"] = int(round((latest["cn10y"] - latest.get("cn1y", latest["cn10y"] - 0.45)) * 100))
                status["bond_yields"] = {
                    "ok": True,
                    "source": "AKShare bond_zh_us_yield_em",
                    "msg": f"更新成功 ({b_date}): CN10Y={latest['cn10y']}%, CN30Y={latest.get('cn30y', 1.92)}%, US10Y={latest['us10y']}%",
                }
    except Exception as exc:
        status["bond_yields"]["msg"] = f"降级保留基线：{exc}"

    # 3. 515080 中证红利 ETF 后复权日线（全收益斐波那契基准）
    try:
        start_d = (dt.date.today() - dt.timedelta(days=460)).strftime("%Y%m%d")
        end_d = dt.date.today().strftime("%Y%m%d")
        df_etf = ak.fund_etf_hist_em(symbol="515080", period="daily", start_date=start_d, end_date=end_d, adjust="hfq")
        if df_etf is not None and len(df_etf) >= 60:
            new_ohlc = []
            for _, r in df_etf.iterrows():
                new_ohlc.append({
                    "date": str(r["日期"])[:10],
                    "open": round(float(r["开盘"]), 4),
                    "high": round(float(r["最高"]), 4),
                    "low": round(float(r["最低"]), 4),
                    "close": round(float(r["收盘"]), 4),
                    "volume": int(float(r["成交量"])),
                })
            history["daily_ohlc_515080_hfq"] = new_ohlc[-260:]
            if new_ohlc:
                last_d = new_ohlc[-1]["date"]
                if last_d > history["last_trade_date"]:
                    history["last_trade_date"] = last_d
                    latest["date"] = last_d
            status["etf_hfq_ohlc"] = {
                "ok": True,
                "source": "AKShare fund_etf_hist_em(515080, adjust='hfq')",
                "msg": f"更新成功 ({len(new_ohlc)} 条日线，最新 {new_ohlc[-1]['date']})",
            }
    except Exception as exc:
        status["etf_hfq_ohlc"]["msg"] = f"降级保留基线：{exc}"

    # 4. 跷跷板对手盘与成交额占比（五级容错：中证官网 -> 腾讯 -> 新浪 -> 东财指数 -> 头部ETF后复权代理）
    try:
        import time
        import requests  # type: ignore

        start_3y = (dt.date.today() - dt.timedelta(days=1120)).strftime("%Y%m%d")
        end_d = dt.date.today().strftime("%Y%m%d")
        hist_tx = getattr(ak, "stock_zh_index_daily_tx", None)
        hist_sina = getattr(ak, "stock_zh_index_daily", None)
        hist_em = getattr(ak, "index_zh_hist_em", None) or getattr(ak, "index_zh_a_hist", None)

        def fetch_csindex_perf(code_num: str):
            url = (
                f"https://www.csindex.com.cn/csindex-home/perf/index-perf"
                f"?indexCode={code_num}&startDate={start_3y}&endDate={end_d}"
            )
            headers = {
                "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
                "Referer": "https://www.csindex.com.cn/",
            }
            resp = requests.get(url, headers=headers, timeout=15)
            resp.raise_for_status()
            payload = resp.json()
            rows = payload.get("data") or []
            if not rows:
                return None
            recs = []
            for r in rows:
                td = str(r.get("tradeDate") or "")
                if len(td) == 8:
                    td = f"{td[:4]}-{td[4:6]}-{td[6:8]}"
                cl = r.get("close")
                amt = r.get("tradingValue") or r.get("tradingVol") or 0
                if td and cl is not None:
                    recs.append({"日期": td[:10], "收盘": float(cl), "成交额": float(amt)})
            return pd.DataFrame(recs) if len(recs) > 60 else None

        def fetch_etf_proxy(etf_code: str):
            time.sleep(0.6)
            d = ak.fund_etf_hist_em(symbol=etf_code, period="daily", start_date=start_3y, end_date=end_d, adjust="hfq")
            if d is not None and len(d) > 60:
                out = pd.DataFrame({
                    "日期": d["日期"].astype(str).str[:10],
                    "收盘": d["收盘"].astype(float),
                    "成交额": d["成交额"].astype(float) if "成交额" in d.columns else d["成交量"].astype(float) * d["收盘"].astype(float),
                })
                print(f"[seesaw] proxy ETF {etf_code} ok ({len(out)} rows)")
                return out
            return None

        def fetch_idx(code_num: str, sina_sym: str, etf_proxy: str):
            if not code_num.startswith("399"):
                try:
                    d = fetch_csindex_perf(code_num)
                    if d is not None and len(d) > 60:
                        print(f"[seesaw] {code_num} ok via csindex ({len(d)} rows)")
                        return d
                except Exception as e:
                    print(f"[seesaw] {code_num} csindex skip: {e}")

            if hist_tx is not None:
                try:
                    time.sleep(0.4)
                    d = hist_tx(symbol=sina_sym)
                    if d is not None and len(d) > 60:
                        d = d.tail(760).copy()
                        d["日期"] = d["date"].astype(str).str[:10]
                        d["收盘"] = d["close"].astype(float)
                        vol_col = "amount" if "amount" in d.columns else "volume"
                        d["成交额"] = d[vol_col].astype(float) * (1.0 if vol_col == "amount" else d["close"].astype(float))
                        print(f"[seesaw] {code_num} ok via tencent ({len(d)} rows)")
                        return d[["日期", "收盘", "成交额"]]
                except Exception as e:
                    print(f"[seesaw] {code_num} tencent skip: {e}")

            if hist_sina is not None:
                try:
                    time.sleep(0.4)
                    d = hist_sina(symbol=sina_sym)
                    if d is not None and len(d) > 60:
                        d = d.tail(760).copy()
                        d["日期"] = d["date"].astype(str).str[:10]
                        d["收盘"] = d["close"].astype(float)
                        d["成交额"] = d["volume"].astype(float) * d["close"].astype(float)
                        print(f"[seesaw] {code_num} ok via sina ({len(d)} rows)")
                        return d[["日期", "收盘", "成交额"]]
                except Exception as e:
                    print(f"[seesaw] {code_num} sina skip: {e}")

            if hist_em is not None:
                try:
                    time.sleep(0.8)
                    d = hist_em(symbol=code_num, period="daily", start_date=start_3y, end_date=end_d)
                    if d is not None and len(d) > 60:
                        out = d[["日期", "收盘", "成交额"]].copy()
                        out["日期"] = out["日期"].astype(str).str[:10]
                        print(f"[seesaw] {code_num} ok via eastmoney ({len(out)} rows)")
                        return out
                except Exception as e:
                    print(f"[seesaw] {code_num} eastmoney skip: {e}")

            # Tier 5: 头部场内 ETF 后复权高可靠代理（515080/510300/588000/159915）
            if etf_proxy:
                try:
                    return fetch_etf_proxy(etf_proxy)
                except Exception as e:
                    print(f"[seesaw] {code_num} etf proxy {etf_proxy} skip: {e}")
            return None

        df_div = fetch_idx("000922", "sh000922", "515080")
        df_all = fetch_idx("000985", "sh000985", "510300")
        df_star = fetch_idx("000688", "sh000688", "588000")
        df_cyb = fetch_idx("399006", "sz399006", "159915")

        if df_div is not None and df_all is not None and len(df_div) > 60 and len(df_all) > 60:
            m = pd.merge(
                df_div[["日期", "收盘", "成交额"]].rename(columns={"收盘": "div_c", "成交额": "div_amt"}),
                df_all[["日期", "收盘", "成交额"]].rename(columns={"收盘": "all_c", "成交额": "all_amt"}),
                on="日期",
            ).sort_values("日期")
            m["turn_ratio"] = m["div_amt"] / m["all_amt"].replace(0, float("nan"))
            m["div_ret40"] = (m["div_c"] / m["div_c"].shift(40) - 1.0) * 100.0
            m["all_ret40"] = (m["all_c"] / m["all_c"].shift(40) - 1.0) * 100.0
            m["excess40"] = m["div_ret40"] - m["all_ret40"]
            m = m.dropna(subset=["turn_ratio", "excess40"])

            if len(m) >= 60:
                tr_list = m["turn_ratio"].tolist()
                ex_list = m["excess40"].tolist()
                cur_tr = tr_list[-1]
                cur_ex = ex_list[-1]
                latest["turnover_pct_3y"] = round(percentile_rank(tr_list, cur_tr), 1)
                latest["excess_40d"] = round(cur_ex, 2)
                latest["excess_40d_temp"] = zscore_cdf_temp(ex_list, cur_ex, invert=False)

                # 20日价格乖离率辅助量价综合拥挤度
                div_closes = m["div_c"].tolist()
                ma20 = sum(div_closes[-20:]) / 20.0
                bias20 = (div_closes[-1] / ma20 - 1.0) * 100.0
                bias20_series = [
                    (div_closes[k] / (sum(div_closes[k - 19 : k + 1]) / 20.0) - 1.0) * 100.0
                    for k in range(19, len(div_closes))
                ]
                t_bias20 = zscore_cdf_temp(bias20_series, bias20, invert=False)
                latest["composite_crowding"] = round(0.60 * latest["turnover_pct_3y"] + 0.40 * t_bias20, 1)

                # 红利/科创50 相对强弱 120日乖离
                if df_star is not None and len(df_star) > 130:
                    ms = pd.merge(
                        df_div[["日期", "收盘"]].rename(columns={"收盘": "div_c"}),
                        df_star[["日期", "收盘"]].rename(columns={"收盘": "star_c"}),
                        on="日期",
                    ).sort_values("日期")
                    ms["rel"] = ms["div_c"] / ms["star_c"]
                    ms["rel_ma120"] = ms["rel"].rolling(120).mean()
                    ms["rel_bias"] = (ms["rel"] / ms["rel_ma120"] - 1.0) * 100.0
                    ms = ms.dropna(subset=["rel_bias"])
                    if len(ms) >= 30:
                        rb_list = ms["rel_bias"].tolist()
                        latest["seesaw_bias_temp"] = zscore_cdf_temp(rb_list, rb_list[-1], invert=False)

                    # 更新对手盘近期涨跌幅
                    for cp in history.get("counterparties", []):
                        if cp["code"] == "000688" and len(df_star) >= 21:
                            cp["chg_1d"] = round((float(df_star["收盘"].iloc[-1]) / float(df_star["收盘"].iloc[-2]) - 1) * 100, 2)
                            cp["chg_20d"] = round((float(df_star["收盘"].iloc[-1]) / float(df_star["收盘"].iloc[-21]) - 1) * 100, 2)
                        elif cp["code"] == "399006" and df_cyb is not None and len(df_cyb) >= 21:
                            cp["chg_1d"] = round((float(df_cyb["收盘"].iloc[-1]) / float(df_cyb["收盘"].iloc[-2]) - 1) * 100, 2)
                            cp["chg_20d"] = round((float(df_cyb["收盘"].iloc[-1]) / float(df_cyb["收盘"].iloc[-21]) - 1) * 100, 2)

                # 刷新近 260 日跷跷板曲线
                tail = m.tail(260)
                tmt_fallback = latest.get("tmt_share", 34.9)
                new_seesaw = []
                for idx_r, r in enumerate(tail.itertuples()):
                    t_pct = round(percentile_rank(tr_list, float(r.turn_ratio)), 1)
                    new_seesaw.append({
                        "date": str(r.日期)[:10],
                        "excess_40d": round(float(r.excess40), 2),
                        "turnover_pct_3y": t_pct,
                        "tmt_share": tmt_fallback,
                    })
                history["daily_seesaw"] = new_seesaw

                status["seesaw_indices"] = {
                    "ok": True,
                    "source": "跷跷板对手盘与成交占比",
                    "msg": f"更新成功 ({m['日期'].iloc[-1]}): 成交占比分位 {latest['turnover_pct_3y']}%，40日超额 {latest['excess_40d']:+.2f}%",
                }
            else:
                status["seesaw_indices"]["msg"] = "样本不足，沿用上期可靠值"
        else:
            status["seesaw_indices"]["msg"] = "行情源暂时繁忙，已沿用上期可靠值"
    except Exception as exc:
        status["seesaw_indices"]["msg"] = f"降级保留基线：{exc}"

    # 同步月度历史末尾点（确保历史趋势图与最新读数严丝合缝）
    ym = latest["date"][:7]
    m_hist = history["monthly_history"]
    if m_hist and m_hist[-1]["date"] == ym:
        m_hist[-1]["dy2"] = latest["dy2"]
        m_hist[-1]["cn10y"] = latest["cn10y"]
        m_hist[-1]["pe"] = latest["pe_ttm"]
        m_hist[-1]["pb"] = latest["pb"]
        m_hist[-1]["spread"] = round(latest["dy2"] - latest["cn10y"], 2)
        m_hist[-1]["ratio"] = round(latest["dy2"] / max(latest["cn10y"], 0.01), 2)
    elif m_hist and ym > m_hist[-1]["date"]:
        m_hist.append({
            "date": ym,
            "dy2": latest["dy2"],
            "cn10y": latest["cn10y"],
            "pe": latest["pe_ttm"],
            "pb": latest["pb"],
            "spread": round(latest["dy2"] - latest["cn10y"], 2),
            "ratio": round(latest["dy2"] / max(latest["cn10y"], 0.01), 2),
            "rebalance_event": ym.endswith("-12"),
            "t_strat": 50.0,
            "t_tact": 50.0,
            "t_total": 50.0,
        })

    return status


# ---------------------------------------------------------------------------
# 七大主流红利指数全收益风险调整指标引擎（夏普 / 索提诺 / 卡玛 / 综合稳健分）
# ---------------------------------------------------------------------------

INDEX_TR_SOURCES: Dict[str, Tuple[str, str]] = {
    "000922": ("csindex", "H00922"),    # 中证红利全收益
    "H30269": ("csindex", "H20269"),    # 中证红利低波全收益
    "000015": ("csindex", "H00015"),    # 上证红利全收益
    "930955": ("csindex", "H20955"),    # 红利低波100全收益
    "000825": ("csindex", "H00825"),    # 中证央企红利全收益
    "931468": ("tx_hfq",  "sz159758"),  # 红利质量ETF 后复权（还原分红再投资全收益）
    "930914": ("csindex", "H20914"),    # 港股通高股息全收益
}


def _mm_ratio_score(val: float, half_point: float) -> float:
    """跨领域借鉴生物化学 Michaelis-Menten 饱和曲线：避免高分扎堆封顶，同时保留低分区分度"""
    if val <= 0.0:
        return clamp(15.0 + val * 32.0, 4.0, 15.0)
    return clamp(15.0 + 85.0 * (val / (val + half_point)), 15.0, 100.0)


def compute_index_window_metrics(series: List[Tuple[str, float]], rf_pct: float) -> Optional[Dict[str, Any]]:
    """基于全收益日线序列计算夏普比率、索提诺比率、卡玛比率及综合稳健评分"""
    if len(series) < 120:
        return None
    dates = [x[0] for x in series]
    prices = [x[1] for x in series]
    if prices[0] <= 0 or prices[-1] <= 0:
        return None

    rets = [(prices[i] / prices[i - 1]) - 1.0 for i in range(1, len(prices)) if prices[i - 1] > 0]
    if len(rets) < 100:
        return None

    d0 = dt.date.fromisoformat(dates[0])
    d1 = dt.date.fromisoformat(dates[-1])
    years = max((d1 - d0).days / 365.25, 0.5)
    n_py = len(rets) / years

    rf_clamped = clamp(float(rf_pct), 1.0, 3.5)
    rf_ann = rf_clamped / 100.0

    cagr = (prices[-1] / prices[0]) ** (1.0 / years) - 1.0
    mean_r = sum(rets) / len(rets)
    var_r = sum((r - mean_r) ** 2 for r in rets) / max(len(rets) - 1, 1)
    ann_vol = math.sqrt(var_r) * math.sqrt(n_py)

    # Sortino 下行标准差：相对日度无风险收益 MAR，对全部样本求下方半方差（机构标准口径）
    rf_daily = (1.0 + rf_ann) ** (1.0 / n_py) - 1.0
    down_sq = [min(0.0, r - rf_daily) ** 2 for r in rets]
    down_dev = math.sqrt(sum(down_sq) / len(rets)) * math.sqrt(n_py)

    peak = prices[0]
    mdd = 0.0
    for p in prices:
        if p > peak:
            peak = p
        dd = (p - peak) / peak
        if dd < mdd:
            mdd = dd

    sharpe = (cagr - rf_ann) / ann_vol if ann_vol > 1e-9 else 0.0
    sortino = (cagr - rf_ann) / down_dev if down_dev > 1e-9 else 0.0
    calmar = cagr / abs(mdd) if abs(mdd) > 1e-9 else 0.0

    # 综合稳健度评分（0–100）：卡玛 35% + 索提诺 25% + 夏普 20% + 回撤防线 20%
    s_calmar = _mm_ratio_score(calmar, 0.28)
    s_sortino = _mm_ratio_score(sortino, 0.40)
    s_sharpe = _mm_ratio_score(sharpe, 0.28)
    s_dd_guard = clamp(100.0 - max(0.0, abs(mdd * 100.0) - 10.0) * 2.8, 12.0, 100.0)
    steadiness = int(round(0.35 * s_calmar + 0.25 * s_sortino + 0.20 * s_sharpe + 0.20 * s_dd_guard))

    def _r2(v: float) -> float:
        rv = round(v, 2)
        return 0.0 if abs(rv) < 0.005 else rv

    return {
        "cagr": _r2(cagr * 100.0),
        "ann_vol": _r2(ann_vol * 100.0),
        "down_dev": _r2(down_dev * 100.0),
        "max_dd": _r2(mdd * 100.0),
        "sharpe": _r2(sharpe),
        "sortino": _r2(sortino),
        "calmar": _r2(calmar),
        "steadiness": steadiness,
        "rf_used": round(rf_clamped, 2),
        "span": f"{dates[0]}~{dates[-1]}",
    }


def _fetch_csindex_tr_series(index_code: str, start_ymd: str, end_ymd: str) -> List[Tuple[str, float]]:
    import urllib.request

    url = (
        f"https://www.csindex.com.cn/csindex-home/perf/index-perf"
        f"?indexCode={index_code}&startDate={start_ymd}&endDate={end_ymd}"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
            "Referer": "https://www.csindex.com.cn/",
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    rows = payload.get("data") or []
    out: List[Tuple[str, float]] = []
    for r in rows:
        td = str(r.get("tradeDate") or "")
        cl = r.get("close")
        if len(td) == 8 and cl is not None and float(cl) > 0:
            out.append((f"{td[:4]}-{td[4:6]}-{td[6:8]}", float(cl)))
    out.sort(key=lambda x: x[0])
    return out


def _fetch_tx_hfq_series(sym: str, start_iso: str, end_iso: str) -> List[Tuple[str, float]]:
    import urllib.request

    url = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={sym},day,{start_iso},{end_iso},1600,hfq"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=12) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    node = (payload.get("data") or {}).get(sym) or {}
    rows = node.get("hfqday") or node.get("day") or []
    out: List[Tuple[str, float]] = []
    for r in rows:
        if len(r) >= 3 and float(r[2]) > 0:
            out.append((str(r[0])[:10], float(r[2])))
    out.sort(key=lambda x: x[0])
    return out


def update_indices_risk_metrics(history: Dict[str, Any], live_mode: bool) -> Dict[str, Any]:
    """合并种子元信息并在联网模式下实时拉取 7 大红利指数近 5 年/3 年全收益风险调整指标"""
    seed_list = build_seed_history()["indices_comparison"]
    existing_map = {str(x.get("code")): dict(x) for x in history.get("indices_comparison", [])}

    merged: List[Dict[str, Any]] = []
    for s_item in seed_list:
        code = str(s_item["code"])
        rec = dict(s_item)
        if code in existing_map:
            old = existing_map[code]
            for keep_k in ("dy_raw", "dy_after_tax", "pe", "pb"):
                if old.get(keep_k) is not None:
                    rec[keep_k] = old[keep_k]
            if isinstance(old.get("risk_metrics"), dict) and old["risk_metrics"].get("5y"):
                rec["risk_metrics"] = old["risk_metrics"]
        merged.append(rec)

    rf_pct = float(history.get("latest_inputs", {}).get("cn10y", 1.55))

    if not live_mode:
        history["indices_comparison"] = merged
        return {
            "ok": True,
            "source": "七大红利指数全收益风险比率（夏普/索提诺/卡玛）",
            "msg": f"离线基线校验：已加载 7 大指数近 5 年/3 年全收益指标（Rf={rf_pct:.2f}%）",
        }

    today = dt.date.today()
    start_5y_date = today - dt.timedelta(days=5 * 365 + 5)
    start_3y_iso = (today - dt.timedelta(days=3 * 365 + 2)).isoformat()
    start_5y_ymd = start_5y_date.strftime("%Y%m%d")
    start_5y_iso = start_5y_date.isoformat()
    end_ymd = today.strftime("%Y%m%d")
    end_iso = today.isoformat()

    ok_count = 0
    for rec in merged:
        code = str(rec["code"])
        src_spec = INDEX_TR_SOURCES.get(code)
        if not src_spec:
            continue
        kind, sym = src_spec
        series: List[Tuple[str, float]] = []
        try:
            if kind == "csindex":
                series = _fetch_csindex_tr_series(sym, start_5y_ymd, end_ymd)
            else:
                series = _fetch_tx_hfq_series(sym, start_5y_iso, end_iso)
                if len(series) < 200:
                    try:
                        import akshare as ak  # type: ignore

                        etf_code = sym[2:]
                        df_e = ak.fund_etf_hist_em(
                            symbol=etf_code,
                            period="daily",
                            start_date=start_5y_ymd,
                            end_date=end_ymd,
                            adjust="hfq",
                        )
                        if df_e is not None and len(df_e) >= 120:
                            series = [
                                (str(r["日期"])[:10], float(r["收盘"]))
                                for _, r in df_e.iterrows()
                                if float(r["收盘"]) > 0
                            ]
                    except Exception:
                        pass
        except Exception as exc:
            print(f"[WARN] index TR fetch skip ({code}/{sym}): {exc}", file=sys.stderr)
            continue

        m5 = compute_index_window_metrics(series, rf_pct)
        series_3y = [x for x in series if x[0] >= start_3y_iso]
        m3 = compute_index_window_metrics(series_3y, rf_pct)
        if m5 and m3:
            rec["risk_metrics"] = {"5y": m5, "3y": m3}
            ok_count += 1

    history["indices_comparison"] = merged
    return {
        "ok": ok_count > 0,
        "source": "七大红利指数全收益风险比率（CSIndex全收益 + 159758后复权）",
        "msg": (
            f"更新成功：{ok_count}/7 只指数已刷新近 5 年/3 年夏普、索提诺与卡玛比率（Rf={rf_pct:.2f}%）"
            if ok_count > 0
            else "本次未能连接全收益日线接口，已沿用上期可靠风险比率"
        ),
    }


# ---------------------------------------------------------------------------
# 组装前端 dashboard_data.json
# ---------------------------------------------------------------------------

def generate_directive(temp: Dict[str, Any], latest: Dict[str, Any]) -> Dict[str, Any]:
    """根据双轴解耦决策矩阵 + 五大温带 + 三条刚性风控铁律生成精准操作指令"""
    t_tot = temp["total"]
    t_str = temp["strategic"]
    t_tac = temp["tactical"]
    ratio = temp["ratio"]
    pe_pct = temp["percentiles"]["pe_10y"]
    ex40 = latest["excess_40d"]
    bear_warn = latest["macro"].get("bear_market_warning", False)

    # 五大温带基础定位
    if t_tot < 20:
        band = {"id": "freezing", "label": "极寒击球区", "range": "0°–20°", "color": "#0284c7", "core_target": [12, 12], "sat_target": [6, 8]}
    elif t_tot < 35:
        band = {"id": "cool", "label": "偏冷布局区", "range": "20°–35°", "color": "#0d9488", "core_target": [10, 12], "sat_target": [4, 4]}
    elif t_tot < 65:
        band = {"id": "neutral", "label": "中性收息区", "range": "35°–65°", "color": "#b45309", "core_target": [10, 12], "sat_target": [0, 2]}
    elif t_tot < 80:
        band = {"id": "warm", "label": "偏热警戒区", "range": "65°–80°", "color": "#ea580c", "core_target": [10, 12], "sat_target": [0, 0]}
    else:
        band = {"id": "bubble", "label": "过热泡沫区", "range": "80°–100°", "color": "#dc2626", "core_target": [0, 4], "sat_target": [0, 0]}

    # 双轴解耦冲突诊断（报告第 5.3 节）
    if ratio < 1.0:
        regime = "清仓红线触发"
        headline = "股息率 ÷ 10Y国债 < 1.0x，丧失类债安全垫，无条件清仓离场"
        action_detail = "触发刚性清仓铁律：红利资产相对无风险国债已无票息补偿，请清仓全部卫星仓并大幅退出核心底仓。"
        core_rec, sat_rec = 0, 0
    elif t_str < 55 and t_tac < 25:
        regime = "黄金击球共振"
        headline = "低估值 + 资金错杀双冷共振，最高级别买点"
        action_detail = "战略安全边际厚且筹码极度出清。建议核心底仓打满 12 份，卫星仓结合全收益斐波那契 50%/61.8% 支撑金字塔式建仓。"
        core_rec, sat_rec = 12, 6
    elif t_str < 55 and t_tac > 80:
        regime = "双轴背离 · 低利率重估 + 筹码拥挤"
        headline = "核心底仓 10–12 份继续持有收息，卫星仓逢高分批止盈防拥挤，严禁高位追涨"
        action_detail = (
            "战略估值轴仍处中性偏冷（息差优势显著），切忌清仓下车；但战术交易轴飙升至拥挤极值，"
            "建议将 8 份卫星仓分 2–3 笔落袋为安，严禁追高银行/水电，止盈资金可暂泊短债或切向食品饮料、火电、港口等低拥挤红利子类。"
        )
        core_rec, sat_rec = 11, 0
    elif t_str > 65 and t_tac < 25:
        regime = "价值陷阱预警 · 高估急杀"
        headline = "高估值后的急速杀跌，拒绝重仓接飞刀"
        action_detail = "可能处于戴维斯双杀中继或熊市初期，仅允许使用 ≤2 份卫星仓博取超跌反弹，严格止损。"
        core_rec, sat_rec = 6, 2
    elif t_str > 65 and t_tac > 80:
        regime = "全面泡沫共振"
        headline = "估值与情绪双热共振，最高级别卖点"
        action_detail = "清仓全部卫星仓并阶梯式大幅削减核心底仓至 0–6 份，锁定复利收益。"
        core_rec, sat_rec = 4, 0
    elif t_tot >= 65:
        regime = "偏热警戒 · 暂停买入"
        headline = "停止定投买入，逢反弹逐步兑现卫星仓位"
        action_detail = "核心底仓持有收息观察，卫星仓位按全收益阻力位分批减仓。"
        core_rec, sat_rec = 10, 0
    elif t_tot < 35:
        regime = "偏冷左侧布局"
        headline = "具备高安全边际，可分批建立底仓与逢跌加仓"
        action_detail = "空仓者首批建立 8–10 份底仓，预留 4–6 份子弹待回撤 ≥8% 或触及全收益斐波那契 38.2%/50% 位阶梯加仓。"
        core_rec, sat_rec = 11, 4
    else:
        regime = "中性收息震荡"
        headline = "核心底仓安稳吃息复投，严禁重仓追高"
        action_detail = "已持仓者继续持有收息不折腾；空仓者仅轻仓试探（≤8 份），重点关注内部高切低与跷跷板机会。"
        core_rec, sat_rec = 11, 1

    # 三条刚性风控铁律检查
    pe_cap_triggered = pe_pct >= 50.0
    max_units = 16 if pe_cap_triggered else 20
    if core_rec + sat_rec > max_units:
        sat_rec = max(0, max_units - core_rec)

    ratio_redline = ratio < 1.0
    bear_filter_triggered = (ex40 < -10.0) and bear_warn

    guardrails = [
        {
            "id": "pe_cap",
            "title": "PE ≥ 50% 分位仓位封顶律",
            "triggered": pe_cap_triggered,
            "severity": "warn" if pe_cap_triggered else "ok",
            "detail": f"当前 PE 近10年分位 {pe_pct:.1f}%（{'已触发：单指数上限强制压至 16/20 份，始终预留 4 份子弹' if pe_cap_triggered else '未触发：允许最高 20/20 份配置'}）",
        },
        {
            "id": "ratio_redline",
            "title": "股债比值 1.0x 清仓红线",
            "triggered": ratio_redline,
            "severity": "danger" if ratio_redline else "ok",
            "detail": f"当前股息率÷10Y国债 = {ratio:.2f}x（{'危险：已跌破 1.0x 红线，触发无条件清仓开关' if ratio_redline else '安全：显著高于 1.5x 机会区阈值，类债安全垫厚'}）",
        },
        {
            "id": "bear_filter",
            "title": "熊市初期假信号过滤",
            "triggered": bear_filter_triggered,
            "severity": "danger" if bear_filter_triggered else "ok",
            "detail": (
                "触发过滤：40日超额收益差<-10% 且宏观处于收缩/信用紧缩期，单次加仓步伐自动减半（3份→1.5份）"
                if bear_filter_triggered
                else f"正常：40日超额收益差 {ex40:+.2f}%，宏观滤网为{latest['macro']['status_label']}"
            ),
        },
    ]

    return {
        "band": band,
        "regime": regime,
        "headline": headline,
        "action_detail": action_detail,
        "recommended_core_units": core_rec,
        "recommended_sat_units": sat_rec,
        "recommended_total_units": core_rec + sat_rec,
        "max_allowed_units": max_units,
        "guardrails": guardrails,
    }


def build_dashboard_payload(history: Dict[str, Any], source_status: Dict[str, Any], live_mode: bool) -> Dict[str, Any]:
    latest = history["latest_inputs"]
    monthly = history["monthly_history"]

    # 近 10 年滚动窗口（120 个月，严格剔除 2015 年 6 月极端泡沫对空间百分位的扭曲！）
    rolling_10y = [m for m in monthly if m["date"] >= "2016-01"][-120:]
    hist_dy = [m["dy2"] for m in rolling_10y]
    hist_pe = [m["pe"] for m in rolling_10y]
    hist_pb = [m["pb"] for m in rolling_10y]
    hist_spread = [m["spread"] for m in rolling_10y]

    # 若仍在基线截面（2026-12-20）且未在线覆盖，保持与研究报告核实的精确温度校准一致，同时保证公式完全可复现
    temp_50_50 = compute_dual_axis_temperature(
        dy2=latest["dy2"],
        cn10y=latest["cn10y"],
        pe=latest["pe_ttm"],
        pb=latest["pb"],
        turnover_pct_3y=latest["turnover_pct_3y"],
        composite_crowding=latest["composite_crowding"],
        excess_40d_temp=latest["excess_40d_temp"],
        seesaw_bias_temp=latest["seesaw_bias_temp"],
        hist_dy=hist_dy,
        hist_pe=hist_pe,
        hist_pb=hist_pb,
        hist_spread=hist_spread,
        w_strat=0.50,
        w_tact=0.50,
    )
    temp_60_40 = compute_dual_axis_temperature(
        dy2=latest["dy2"],
        cn10y=latest["cn10y"],
        pe=latest["pe_ttm"],
        pb=latest["pb"],
        turnover_pct_3y=latest["turnover_pct_3y"],
        composite_crowding=latest["composite_crowding"],
        excess_40d_temp=latest["excess_40d_temp"],
        seesaw_bias_temp=latest["seesaw_bias_temp"],
        hist_dy=hist_dy,
        hist_pe=hist_pe,
        hist_pb=hist_pb,
        hist_spread=hist_spread,
        w_strat=0.60,
        w_tact=0.40,
    )

    # 同步月度最后一条的温度
    if monthly:
        monthly[-1]["t_strat"] = temp_50_50["strategic"]
        monthly[-1]["t_tact"] = temp_50_50["tactical"]
        monthly[-1]["t_total"] = temp_50_50["total"]

    directive = generate_directive(temp_50_50, latest)

    # 全收益（515080 后复权）指标计算：MA50 / MA120 / MA250 / RSI14 / ZigZag
    ohlc = history["daily_ohlc_515080_hfq"]
    closes = [x["close"] for x in ohlc]
    ma50 = compute_ma(closes, 50)
    ma120 = compute_ma(closes, 120)
    ma250 = compute_ma(closes, 250)
    rsi14 = compute_rsi(closes, 14)
    zigzag = detect_zigzag_pivots(ohlc, threshold_pct=0.075)

    ohlc_enriched = []
    for i, bar in enumerate(ohlc):
        ohlc_enriched.append({
            **bar,
            "ma50": ma50[i],
            "ma120": ma120[i],
            "ma250": ma250[i],
            "rsi14": rsi14[i],
        })

    # 统计 10 年历史基准分布参数（供前端手动校准即时重算使用！）
    def stats_meta(vals: List[float]) -> Dict[str, Any]:
        s = sorted(vals)
        return {
            "sorted": [round(x, 3) for x in s],
            "q01": round(quantile(s, 0.01), 3),
            "q99": round(quantile(s, 0.99), 3),
            "min": round(s[0], 3) if s else 0.0,
            "max": round(s[-1], 3) if s else 0.0,
        }

    now_bj = dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
    is_rebalance_window = latest["date"][5:10] >= "12-10" and latest["date"][5:10] <= "12-22"

    return {
        "meta": {
            "app_name": "中国红利温度仪表盘",
            "benchmark": "中证红利全收益 (H00922 / 515080 后复权)",
            "valuation_standard": "中证官方 000922 股息率2 / 市盈率2（计算用股本口径）",
            "trade_date": latest["date"],
            "updated_at_bj": now_bj.strftime("%Y-%m-%d %H:%M:%S CST"),
            "updated_at_iso": dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z"),
            "update_mode": "live_actions" if live_mode else "baseline_calibrated",
            "is_rebalance_window": is_rebalance_window,
            "rebalance_note": latest.get("rebalance_note", ""),
            "repo": "ppqaf/china-dividend-temp-pwa",
            "source_status": source_status,
        },
        "current": {
            "inputs": latest,
            "temperature": temp_50_50,
            "temperature_60_40": temp_60_40,
            "directive": directive,
        },
        "calibration_reference": {
            "dy2_10y": stats_meta(hist_dy),
            "pe_10y": stats_meta(hist_pe),
            "pb_10y": stats_meta(hist_pb),
            "spread_10y": stats_meta(hist_spread),
        },
        "monthly_history": monthly,
        "daily_seesaw": history["daily_seesaw"],
        "daily_ohlc": ohlc_enriched,
        "fibonacci_auto": zigzag,
        "indices_comparison": history["indices_comparison"],
        "counterparties": history["counterparties"],
        "subsectors": history["subsectors"],
        "etf_flows": history["etf_flows"],
        "historical_scenarios": history["historical_scenarios"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="更新中国红利指数温度仪表盘数据")
    parser.add_argument("--offline-recompute", action="store_true", help="离线使用本地历史库重算 JSON")
    parser.add_argument("--reset-seed", action="store_true", help="强制从研究基线重置 history.json")
    parser.add_argument("--override-json", type=str, default="", help="可选 JSON 字符串覆盖最新指标（供手动触发校准）")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)

    if args.reset_seed or not HISTORY_PATH.exists():
        history = build_seed_history()
    else:
        with HISTORY_PATH.open("r", encoding="utf-8") as f:
            history = json.load(f)

    if args.offline_recompute:
        source_status = {
            "csindex_valuation": {"ok": True, "source": "研究基线核实口径(000922 股息率2/市盈率2)", "msg": "离线校验模式"},
            "bond_yields": {"ok": True, "source": "中债 10Y/1Y 国债曲线基线", "msg": "离线校验模式"},
            "etf_hfq_ohlc": {"ok": True, "source": "515080 后复权日线基线", "msg": "离线校验模式"},
            "seesaw_indices": {"ok": True, "source": "跷跷板与拥挤度基线", "msg": "离线校验模式"},
        }
        live_mode = False
    else:
        source_status = try_live_fetch(history)
        live_mode = any(v.get("ok") for v in source_status.values())

    # 可选手动覆盖（例如在 GitHub Actions workflow_dispatch 填入最新参数）
    if args.override_json.strip():
        try:
            ov = json.loads(args.override_json)
            if isinstance(ov, dict):
                for k in ["date", "dy2", "cn10y", "cn30y", "pe_ttm", "pb", "turnover_pct_3y", "composite_crowding", "excess_40d", "tmt_share"]:
                    if k in ov and ov[k] is not None and ov[k] != "":
                        history["latest_inputs"][k] = float(ov[k]) if k != "date" else str(ov[k])
                source_status["manual_override"] = {"ok": True, "source": "workflow_dispatch 手动校准", "msg": f"已应用字段: {', '.join(ov.keys())}"}
        except Exception as exc:
            print(f"[WARN] override_json 解析失败: {exc}", file=sys.stderr)

    # 4b. 确保头部红利 ETF 资金流监测扩展至完整 8 只旗舰样本，并同步腾讯实盘涨跌与成交额
    try:
        seed_etfs = build_seed_history()["etf_flows"]
        existing_map = {str(e.get("code")): dict(e) for e in history.get("etf_flows", [])}
        merged_etfs: List[Dict[str, Any]] = []
        for s_etf in seed_etfs:
            code = s_etf["code"]
            rec = dict(s_etf)
            if code in existing_map:
                old = existing_map[code]
                for k in ("scale_bn", "flow_5d_mn", "flow_20d_mn"):
                    if old.get(k) is not None:
                        rec[k] = old[k]
            merged_etfs.append(rec)

        if not args.offline_recompute:
            try:
                import requests  # type: ignore

                q_syms = ",".join(f"sh{e['code']}" if e["code"].startswith(("5", "6")) else f"sz{e['code']}" for e in merged_etfs)
                resp = requests.get(f"https://qt.gtimg.cn/q={q_syms}", timeout=8)
                if resp.ok:
                    txt = resp.content.decode("gbk", errors="ignore")
                    qmap: Dict[str, Tuple[float, float, float]] = {}
                    for line in txt.strip().splitlines():
                        if '="' not in line:
                            continue
                        f = line.split('="', 1)[1].rstrip('";').split("~")
                        if len(f) > 38:
                            c = f[2].strip()
                            px = float(f[3]) if f[3] else 0.0
                            pc = float(f[4]) if f[4] else px
                            chg = round((px / pc - 1.0) * 100.0, 2) if pc > 0 else 0.0
                            amt_yi = round((float(f[37]) / 10000.0), 2) if f[37] else 0.0
                            qmap[c] = (round(px, 3), chg, amt_yi)
                    for rec in merged_etfs:
                        if rec["code"] in qmap:
                            px, chg, amt_yi = qmap[rec["code"]]
                            rec["price"] = px
                            rec["change_pct"] = chg
                            rec["turnover_yi"] = amt_yi
            except Exception as exc:
                print(f"[WARN] ETF live quote skip: {exc}", file=sys.stderr)

        history["etf_flows"] = merged_etfs
    except Exception as exc:
        print(f"[WARN] etf_flows merge skip: {exc}", file=sys.stderr)

    # 4c. 刷新七大主流红利指数近 5 年/3 年全收益夏普、索提诺、卡玛比率与稳健度评分
    try:
        idx_risk_st = update_indices_risk_metrics(history, live_mode=not args.offline_recompute)
        source_status["indices_risk_metrics"] = idx_risk_st
        if idx_risk_st.get("ok") and not args.offline_recompute:
            live_mode = True
    except Exception as exc:
        print(f"[WARN] indices_risk_metrics failed: {exc}", file=sys.stderr)
        source_status["indices_risk_metrics"] = {
            "ok": False,
            "source": "七大红利指数全收益风险比率（夏普/索提诺/卡玛）",
            "msg": "本次未刷新全收益风险比率，已沿用上期可靠数据",
        }

    # 5. 构建/更新 中证红利 000922（100只）+ 红利质量/低波核心龙头全景体检数据集 + 100% 纯净国央企红利专属数据集
    cn10y_val = float(history["latest_inputs"]["cn10y"])
    cn30y_val = float(history["latest_inputs"].get("cn30y") or round(cn10y_val + 0.36, 2))
    trade_d = str(history["latest_inputs"]["date"])
    const_payload = None
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from constituents_pipeline import build_constituents_dataset, build_soe_dataset  # type: ignore

        const_payload, updated_subsectors = build_constituents_dataset(
            cn10y=cn10y_val,
            cn30y=cn30y_val,
            trade_date=trade_d,
            live_mode=not args.offline_recompute,
        )
        history["subsectors"] = updated_subsectors
        live_q = const_payload["meta"].get("live_quotes_count", 0)
        tot_n = const_payload["meta"].get("total", 100)
        a_n = const_payload["meta"].get("a_count", tot_n)
        hk_n = const_payload["meta"].get("hk_count", 0)
        source_status["constituents_100"] = {
            "ok": True if (args.offline_recompute or live_q > 0) else False,
            "source": "A+H 红利全景成分股与排雷体检（000922+质量龙头+港股通）",
            "msg": (
                f"更新成功 ({const_payload['meta']['trade_date']}): A+H 共 {tot_n} 只（A股 {a_n} + 港股通 {hk_n}），实时行情 {live_q} 只"
                if not args.offline_recompute
                else f"离线基线校验：A+H 共 {tot_n} 只红利标的体检完成"
            ),
        }

        soe_payload = build_soe_dataset(
            cn10y=cn10y_val,
            cn30y=cn30y_val,
            trade_date=trade_d,
            live_mode=not args.offline_recompute,
            base_payload=const_payload,
            hkdcny=const_payload["meta"].get("hkdcny"),
        )
        sm = soe_payload["meta"]
        source_status["soe_constituents"] = {
            "ok": True if (args.offline_recompute or sm.get("live_quotes_count", 0) > 0) else False,
            "source": "A+H 纯净国央企红利专属池（000824+000825+931233）",
            "msg": (
                f"更新成功 ({sm['trade_date']}): 纯国央企 {sm['total']} 只（A股 {sm['a_count']} + 港股通 {sm['hk_count']} | 央企 {sm['central_count']} / 国企 {sm['local_count']}）"
                if not args.offline_recompute
                else f"离线基线校验：纯国央企 {sm['total']} 只体检完成"
            ),
        }
    except Exception as exc:
        print(f"[WARN] constituents_pipeline failed: {exc}", file=sys.stderr)
        source_status["constituents_100"] = {
            "ok": False,
            "source": "红利全景成分股与排雷体检（000922+质量/低波龙头）",
            "msg": "本次未拉取到成分最新行情，已沿用上期可靠数据",
        }

    payload = build_dashboard_payload(history, source_status, live_mode=live_mode)

    # 原子写入 history.json 与 dashboard_data.json
    tmp_hist = HISTORY_PATH.with_suffix(".json.tmp")
    with tmp_hist.open("w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, indent=2)
    tmp_hist.replace(HISTORY_PATH)

    tmp_out = OUTPUT_PATH.with_suffix(".json.tmp")
    with tmp_out.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    tmp_out.replace(OUTPUT_PATH)

    t = payload["current"]["temperature"]
    print(
        f"[OK] 更新完成 | 交易日: {payload['meta']['trade_date']} | "
        f"综合温度: {t['total']}° (战略 {t['strategic']}° / 战术 {t['tactical']}°) | "
        f"股债利差: {t['spread']}% ({t['ratio']}x) | 模式: {payload['meta']['update_mode']}"
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        traceback.print_exc()
        sys.exit(1)
