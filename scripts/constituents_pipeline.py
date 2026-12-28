#!/usr/bin/env python3
"""
中证红利 000922 全样本 100 只成分股采集与红利排雷体检引擎
=========================================================
- 官方成分与权重：中证指数 000922closeweight（失败保留完整 100 只投研基线）
- 每日收盘行情：腾讯财经批量接口 qt.gtimg.cn（50 只/批，2 次请求 < 0.6s，零限流）
- 财报与分红体检：东方财富 F10 数据中心（7 天本地缓存 data/fundamentals_cache.json）
- 银行/非金融双轨排雷规则：3 项伪高息一票否决红灯 + 6 项红利基本面要素（满 100 分）
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime as dt
import json
import math
from pathlib import Path
import time
from typing import Any, Dict, List, Optional, Tuple

from constituents_seed import (
    CORE_DIVIDEND_EXTENSION,
    HK_DIVIDEND_CORE_26,
    SEED_CONSTITUENTS_100,
    SUBSECTOR_META,
    SUB_SEGMENT_LOGIC,
    classify_sector_auto,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
CONSTITUENTS_OUT = DATA_DIR / "constituents.json"
FUND_CACHE_PATH = DATA_DIR / "fundamentals_cache.json"

HTTP_HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
    "Accept": "*/*",
}


def _safe_float(v: Any, default: Optional[float] = None) -> Optional[float]:
    if v is None or v == "" or v == "-":
        return default
    try:
        f = float(v)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def _is_hk(code: str) -> bool:
    return len(code) == 5 and code.isdigit()


def _tencent_symbol(code: str) -> str:
    if _is_hk(code):
        return f"hk{code}"
    if code.startswith(("92", "8", "4")):
        return f"bj{code}"
    if code.startswith(("6", "9")):
        return f"sh{code}"
    return f"sz{code}"


def _secucode(code: str) -> str:
    if _is_hk(code):
        return f"{code}.HK"
    sfx = "BJ" if code.startswith(("92", "8", "4")) else ("SH" if code.startswith(("6", "9")) else "SZ")
    return f"{code}.{sfx}"


def _build_f10_url(code: str) -> str:
    if _is_hk(code):
        return f"https://emweb.securities.eastmoney.com/PC_HKF10/pages/home/index.html?code={code}&type=web#/cwfx"
    pfx = "BJ" if code.startswith(("92", "8", "4")) else ("SH" if code.startswith(("6", "9")) else "SZ")
    return f"https://emweb.securities.eastmoney.com/pc_hsf10/pages/index.html?type=web&code={pfx}{code}#/cwfx"


def _fetch_official_000922_weights() -> Optional[List[Dict[str, Any]]]:
    """尝试从中证官网（via AKShare）拉取最新 000922 官方 100 只成分与权重"""
    try:
        import akshare as ak  # type: ignore

        fn = getattr(ak, "index_stock_cons_weight_csindex", None)
        if fn is None:
            return None
        df = fn(symbol="000922")
        if df is None or len(df) < 80:
            return None
        rows: List[Dict[str, Any]] = []
        code_col = next((c for c in df.columns if "成分券代码" in str(c)), df.columns[4] if len(df.columns) > 4 else None)
        name_col = next((c for c in df.columns if "成分券名称" in str(c)), df.columns[5] if len(df.columns) > 5 else None)
        wt_col = next((c for c in df.columns if "权重" in str(c)), df.columns[-1])
        if code_col is None or name_col is None:
            return None
        for _, r in df.iterrows():
            code = str(r[code_col]).strip().zfill(6)
            name = str(r[name_col]).strip()
            wt = _safe_float(r[wt_col], 1.0) or 1.0
            if len(code) == 6 and code.isdigit():
                rows.append({"code": code, "name": name, "weight": round(wt, 2)})
        return rows if len(rows) >= 80 else None
    except Exception as exc:
        print(f"[constituents] csindex weight skip: {exc}")
        return None


def _fetch_tencent_batch_quotes(codes: List[str], timeout: float = 10.0) -> Dict[str, Dict[str, Any]]:
    """腾讯财经批量快照（50 只/批，同时支持 A 股与港股通 5 位代码）"""
    import requests  # type: ignore

    sess = requests.Session()
    sess.headers.update(HTTP_HEADERS)
    out: Dict[str, Dict[str, Any]] = {}

    for i in range(0, len(codes), 50):
        batch = codes[i : i + 50]
        q = ",".join(_tencent_symbol(c) for c in batch)
        try:
            resp = sess.get(f"https://qt.gtimg.cn/q={q}", timeout=timeout)
            resp.raise_for_status()
            text = resp.content.decode("gbk", errors="ignore")
            for line in text.strip().splitlines():
                if '="' not in line:
                    continue
                payload = line.split('="', 1)[1].rstrip('";')
                f = payload.split("~")
                if len(f) < 47:
                    continue
                code = f[2].strip()
                if not code:
                    continue
                is_hk_stock = _is_hk(code)
                price = _safe_float(f[3], 0.0) or 0.0
                prev_close = _safe_float(f[4], price) or price
                if price <= 0 and prev_close > 0:
                    price = prev_close
                chg_pct = round(((price / prev_close - 1.0) * 100.0), 2) if prev_close > 0 else 0.0
                raw_amt = _safe_float(f[37], 0.0) or 0.0
                amount_yi = round((raw_amt / 1e8) if is_hk_stock else (raw_amt / 10000.0), 2)
                pe_ttm = _safe_float(f[39])
                float_mcap_yi = _safe_float(f[44])
                pb = _safe_float(f[58]) if (is_hk_stock and len(f) > 58) else _safe_float(f[46])
                dy_pre_tax = _safe_float(f[47]) if (is_hk_stock and len(f) > 47) else None
                ttm_div_hkd = _safe_float(f[72]) if (is_hk_stock and len(f) > 72) else None
                ts_digits = "".join(ch for ch in str(f[30]) if ch.isdigit())
                td = f"{ts_digits[:4]}-{ts_digits[4:6]}-{ts_digits[6:8]}" if len(ts_digits) >= 8 else ""

                out[code] = {
                    "name": f[1].strip(),
                    "price": round(price, 2),
                    "prev_close": round(prev_close, 2),
                    "change_pct": chg_pct,
                    "pe_ttm": round(pe_ttm, 2) if pe_ttm and pe_ttm > 0 else None,
                    "pb": round(pb, 2) if pb and pb > 0 else None,
                    "turnover_yi": amount_yi,
                    "float_mcap_yi": round(float_mcap_yi, 1) if float_mcap_yi else None,
                    "dy_pre_tax": round(dy_pre_tax, 2) if dy_pre_tax and 0.5 <= dy_pre_tax <= 18.0 else None,
                    "ttm_div_hkd": round(ttm_div_hkd, 4) if ttm_div_hkd and ttm_div_hkd > 0 else None,
                    "trade_date": td,
                }
        except Exception as exc:
            print(f"[constituents] tencent batch {i} skip: {exc}")
        if i + 50 < len(codes):
            time.sleep(0.15)
    return out


def _fetch_single_f10(code: str, timeout: float = 8.0) -> Optional[Dict[str, Any]]:
    """拉取单只股票东财 F10 核心财务指标与分红明细（同时支持 A 股与港股通）"""
    import requests  # type: ignore

    sess = requests.Session()
    sess.headers.update(HTTP_HEADERS)
    sess.headers["Referer"] = "https://emweb.securities.eastmoney.com/"
    sc = _secucode(code)

    def _get(url: str, report: str, flt: str, extra: Optional[Dict[str, str]] = None, page_size: int = 5):
        params = {
            "reportName": report,
            "columns": "ALL",
            "filter": flt,
            "pageSize": str(page_size),
            "sortColumns": "REPORT_DATE",
            "sortTypes": "-1",
        }
        if extra:
            params.update(extra)
        r = sess.get(url, params=params, timeout=timeout)
        r.raise_for_status()
        return (r.json().get("result") or {}).get("data") or []

    try:
        if _is_hk(code):
            hk_rows = _get(
                "https://datacenter.eastmoney.com/securities/api/data/v1/get",
                "RPT_HKF10_FN_MAININDICATOR",
                f'(SECURITY_CODE="{code}")',
                {"source": "F10", "client": "PC"},
                page_size=2,
            )
            if not hk_rows:
                return None
            m0 = hk_rows[0]
            report_date = str(m0.get("REPORT_DATE") or "")[:10]
            mm = report_date[5:7] if len(report_date) >= 7 else "12"
            ann_factor = {"03": 4.0, "06": 2.0, "09": 4.0 / 3.0, "12": 1.0}.get(mm, 1.0)
            roe = _safe_float(m0.get("ROE_YEARLY"))
            if roe is None:
                raw_r = _safe_float(m0.get("ROE_AVG"))
                roe = raw_r * ann_factor if raw_r is not None else None
            debt_ratio = _safe_float(m0.get("DEBT_ASSET_RATIO"))
            profit_yoy = _safe_float(m0.get("HOLDER_PROFIT_YOY"))
            raw_ocf = _safe_float(m0.get("PER_NETCASH_OPERATE"))
            ocf_ps_ann = round(raw_ocf * ann_factor, 4) if raw_ocf is not None else None
            div_ratio = _safe_float(m0.get("DIVI_RATIO"))
            payout = None
            if div_ratio is not None and div_ratio > 0:
                payout = round(div_ratio * 100.0, 1) if div_ratio <= 2.2 else round(div_ratio, 1)
            dy_pre = _safe_float(m0.get("DIVIDEND_RATE"))
            return {
                "v": 2,
                "fetched_at": dt.date.today().isoformat(),
                "report_date": report_date,
                "roe": round(roe, 2) if roe is not None else None,
                "debt_ratio": round(debt_ratio, 1) if debt_ratio is not None else None,
                "profit_yoy": round(profit_yoy, 1) if profit_yoy is not None else None,
                "payout_ratio": payout,
                "ocf_ps_ann": ocf_ps_ann,
                "dy_pre_tax": round(dy_pre, 2) if dy_pre and 0.5 <= dy_pre <= 18.0 else None,
                "cf_coverage": None,
                "ttm_div_ps": None,
                "div_years_recent": 3,
            }

        main_rows = _get(
            "https://datacenter.eastmoney.com/securities/api/data/v1/get",
            "RPT_F10_FINANCE_MAINFINADATA",
            f'(SECUCODE="{sc}")',
            {"source": "HSF10", "client": "PC"},
            page_size=4,
        )
        div_rows = _get(
            "https://datacenter-web.eastmoney.com/api/data/v1/get",
            "RPT_SHAREBONUS_DET",
            f'(SECURITY_CODE="{code}")',
            page_size=12,
        )
        if not main_rows and not div_rows:
            return None

        m0 = main_rows[0] if main_rows else {}
        report_date = str(m0.get("REPORT_DATE") or "")[:10]
        raw_roe = _safe_float(m0.get("ROEJQ")) or _safe_float(m0.get("ROEKCJQ"))
        debt_ratio = _safe_float(m0.get("ZCFZL"))
        profit_yoy = _safe_float(m0.get("PARENTNETPROFITTZ")) or _safe_float(m0.get("KCFJCXSYJLRTZ"))
        raw_eps = _safe_float(m0.get("EPSJB"))
        raw_ocf_ps = _safe_float(m0.get("MGJYXJJE"))

        # 关键财务年化校正：一季报×4、中报×2、三季报×(4/3)、年报×1，避免用 9 个月 ROE/现金流去对比全年 12 个月分红！
        mm = report_date[5:7] if len(report_date) >= 7 else "12"
        ann_factor = {"03": 4.0, "06": 2.0, "09": 4.0 / 3.0, "12": 1.0}.get(mm, 1.0)
        roe = round(raw_roe * ann_factor, 2) if raw_roe is not None else None
        eps_ann = raw_eps * ann_factor if raw_eps is not None else None
        ocf_ps_ann = raw_ocf_ps * ann_factor if raw_ocf_ps is not None else None

        # 精确 TTM（最近一个完整财年周期）每股现金分红计算：
        # 1) 剔除未通过/取消方案；2) 按报告期 YYYY-MM 去重防预案+实施重复计入；
        # 3) 以最新现金分红的报告期为锚，严格只累加近 12 个月内的不同报告期（杜绝半年报重复叠算 3 次或漏算年报）
        period_div_map: Dict[str, Tuple[dt.date, float, Optional[float]]] = {}
        div_years = set()
        for dr in div_rows:
            progress = str(dr.get("ASSIGN_PROGRESS") or "")
            if any(bad in progress for bad in ("未通过", "取消", "停止", "不分配")):
                continue
            pre_tax_10 = _safe_float(dr.get("PRETAX_BONUS_RMB"))
            if not pre_tax_10 or pre_tax_10 <= 0:
                continue
            rep_s = str(dr.get("REPORT_DATE") or dr.get("EX_DIVIDEND_DATE") or "")[:10]
            if len(rep_s) < 10:
                continue
            try:
                rep_dt = dt.date.fromisoformat(rep_s)
            except ValueError:
                continue
            ym = rep_s[:7]
            div_years.add(rep_s[:4])
            pr = _safe_float(dr.get("DIVIDEND_PAYOUT_RATIO"))
            # 同一报告期只保留一条（接口已按最新排序，先到优先；若已实施优先覆盖预案）
            if ym not in period_div_map or ("实施" in progress):
                period_div_map[ym] = (rep_dt, pre_tax_10 / 10.0, round(pr, 1) if pr and pr > 0 else None)

        ttm_div_ps = 0.0
        latest_payout = None
        if period_div_map:
            latest_rep_dt = max(v[0] for v in period_div_map.values())
            # 超过 550 天未分红视为停止派息，不沿用陈旧分红
            if (dt.date.today() - latest_rep_dt).days <= 550:
                win_start = latest_rep_dt - dt.timedelta(days=364)
                for rep_dt, amt, pr in sorted(period_div_map.values(), key=lambda x: x[0], reverse=True):
                    if rep_dt > win_start:
                        ttm_div_ps += amt
                        if latest_payout is None and pr is not None:
                            latest_payout = pr

        # 若东财分红表未返回派息率，则用 年化EPS 与 TTM每股分红实时推算真实分红率
        if latest_payout is None and ttm_div_ps > 0.01 and eps_ann is not None and eps_ann > 0.05:
            derived_pr = (ttm_div_ps / eps_ann) * 100.0
            if 5.0 <= derived_pr <= 160.0:
                latest_payout = round(derived_pr, 1)

        cf_cov = None
        if ocf_ps_ann is not None and ttm_div_ps > 0.01:
            cf_cov = round(max(0.0, ocf_ps_ann / ttm_div_ps), 2)
        elif ocf_ps_ann is not None and eps_ann is not None and eps_ann > 0.05:
            cf_cov = round(max(0.0, ocf_ps_ann / eps_ann * 1.5), 2)

        return {
            "v": 2,
            "fetched_at": dt.date.today().isoformat(),
            "report_date": report_date,
            "roe": roe,
            "debt_ratio": round(debt_ratio, 1) if debt_ratio is not None else None,
            "profit_yoy": round(profit_yoy, 1) if profit_yoy is not None else None,
            "ttm_div_ps": round(ttm_div_ps, 4) if ttm_div_ps > 0 else None,
            "payout_ratio": latest_payout,
            "cf_coverage": cf_cov,
            "div_years_recent": len(div_years),
        }
    except Exception:
        return None


def _refresh_f10_cache(codes: List[str], max_refresh_per_run: int = 130) -> Dict[str, Any]:
    """7 天增量缓存财报数据（v2 含季报年化与报告期去重 TTM 分红），防限流且加速 Actions 运行"""
    cache: Dict[str, Any] = {}
    if FUND_CACHE_PATH.exists():
        try:
            cache = json.loads(FUND_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            cache = {}

    cutoff = (dt.date.today() - dt.timedelta(days=7)).isoformat()
    stale = [
        c for c in codes
        if c not in cache or cache[c].get("v") != 2 or str(cache[c].get("fetched_at", "")) < cutoff
    ]
    targets = stale[:max_refresh_per_run]
    if not targets:
        return cache

    updated = 0
    with ThreadPoolExecutor(max_workers=5) as pool:
        futs = {pool.submit(_fetch_single_f10, c): c for c in targets}
        for fut in as_completed(futs):
            code = futs[fut]
            res = fut.result()
            if res:
                cache[code] = res
                updated += 1

    if updated > 0:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = FUND_CACHE_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(FUND_CACHE_PATH)
        print(f"[constituents] F10 fundamentals refreshed {updated}/{len(targets)} stocks")
    return cache


def run_dividend_safety_audit(
    item: Dict[str, Any],
    sector_meta: Dict[str, Any],
    cn10y: float,
) -> Dict[str, Any]:
    """
    红利投资专属排雷体检引擎（银行/非金融双轨适配）
    - 3 项伪高息一票否决红灯（触发任一条 -> 得分置 0，严禁因表面高股息盲目抄底）
    - 6 项红利基本面要素（满 100 分，≥70 过关）
    """
    is_bank = bool(sector_meta.get("is_financial"))
    req_dy = float(sector_meta.get("required_dy", 4.0))
    crowding = float(sector_meta.get("crowding", 50.0))

    dy = float(item["dividend_yield"])
    spread_10y = round(dy - cn10y, 2)
    payout = float(item["payout_ratio"])
    cf_cov = float(item["cf_coverage"])
    roe = float(item["roe"])
    pb = float(item["pb"])
    debt = float(item["debt_ratio"])
    profit_yoy = float(item["profit_yoy"])

    # ---------------- 三项伪高息一票否决红灯 ----------------
    red_overpay = (not is_bank) and (payout > 105.0 and cf_cov < 1.05)
    red_cliff = profit_yoy < -35.0
    red_balance = (not is_bank) and (debt > 82.0 and cf_cov < 1.15)

    frauds = [
        {
            "id": "overpay",
            "label": "透支/借债分红",
            "title": "借债或透支分红陷阱",
            "triggered": red_overpay,
            "reason": (
                f"当前分红率高达 {payout:.1f}%（>105%）且经营现金流覆盖仅 {cf_cov:.2f}x（<1.05x），属于吃老本或借债派息，高股息不可持续。"
                if red_overpay
                else (
                    f"银行股受资本充足率刚性监管，当前分红率 {payout:.1f}% 稳健合规，无透支分红风险。"
                    if is_bank
                    else (
                        f"当前分红率 {payout:.1f}%、现金流覆盖 {cf_cov:.2f}x，派息有真实经营现金流支撑。"
                        if cf_cov >= 1.2
                        else f"当前分红率 {payout:.1f}% 未超 105% 透支红线，但现金流覆盖仅 {cf_cov:.2f}x 偏低，须结合账面现金与下期回款持续观察。"
                    )
                )
            ),
        },
        {
            "id": "profit_cliff",
            "label": "盈利断崖伪高息",
            "title": "业绩断崖制造的伪高息",
            "triggered": red_cliff,
            "reason": (
                f"最新归母净利同比暴跌 {profit_yoy:.1f}%（<-35%），静态股息率 {dy:.2f}% 属过去盈利的滞后幻觉，来年分红大概率大幅缩水。"
                if red_cliff
                else f"最新归母净利同比 {profit_yoy:+.1f}%，未出现断崖式业绩崩塌，分红底座稳固。"
            ),
        },
        {
            "id": "balance_trap",
            "label": "高负债偿债警报",
            "title": "高杠杆叠加弱现金流风险",
            "triggered": red_balance,
            "reason": (
                f"非金融企业资产负债率达 {debt:.1f}%（>82%）且现金流覆盖不足（{cf_cov:.2f}x），偿债压力可能挤占未来现金分红。"
                if red_balance
                else (
                    "金融类高信用持牌机构适用资本充足率体系，不套用普通制造业负债率门槛。"
                    if is_bank
                    else f"资产负债率 {debt:.1f}% 处于行业可控区间，偿债结构安全。"
                )
            ),
        },
    ]

    # ---------------- 六项红利基本面体检要素（满 100 分） ----------------
    is_hk_stock = item.get("market") == "HK" or _is_hk(str(item.get("code", "")))
    dy_pre_tax = float(item.get("dy_pre_tax", dy))
    tax_rate = float(item.get("tax_rate", 0.0))
    bank_payout_hi = 62.0 if is_hk_stock else 42.0

    f1_pass = spread_10y >= 2.2
    f2_pass = (roe >= 8.0 and profit_yoy >= -5.0) if is_bank else (cf_cov >= 1.50)
    f3_pass = (24.0 <= payout <= bank_payout_hi) if is_bank else (25.0 <= payout <= 88.0)
    f4_pass = dy >= req_dy - 0.15
    f5_pass = (pb <= 1.05) if is_bank else (debt <= 70.0)
    f6_pass = (profit_yoy >= -10.0) and (dy >= 3.5)

    dy_desc = (
        f"港股通实得税后股息率 {dy:.2f}%（税前 {dy_pre_tax:.2f}%，已自动扣 {int(round(tax_rate * 100))}% 港股通红利税）"
        if is_hk_stock and tax_rate > 0
        else f"当前股息率 {dy:.2f}%"
    )

    factors = [
        {
            "id": "bond_spread",
            "title": "股债息差安全垫",
            "short_rule": "实得股息率 − 10Y国债 ≥ 2.2%" if is_hk_stock else "股息率 − 10Y国债 ≥ 2.2%",
            "weight": 20,
            "passed": f1_pass,
            "badge": f"+{spread_10y:.2f}%" if spread_10y >= 0 else f"{spread_10y:.2f}%",
            "reason": f"{dy_desc}，相对中国 10Y 国债（{cn10y:.2f}%）利差达 {spread_10y:+.2f}%（比值 {dy / max(cn10y, 0.1):.2f}x），{'具备厚实类债安全边际' if f1_pass else '相对债券息差偏薄'}。",
        },
        {
            "id": "cash_quality",
            "title": "盈利与现金流含金量" if not is_bank else "银行盈利与 ROE 质量",
            "short_rule": "ROE≥8% 且净利稳健" if is_bank else "经营现金流/分红 ≥ 1.5x",
            "weight": 18,
            "passed": f2_pass,
            "badge": f"ROE {roe:.1f}%" if is_bank else f"{cf_cov:.2f}x",
            "reason": (
                f"银行股采用 ROE 与净利增速双指标评估：当前 ROE {roe:.1f}%、净利同比 {profit_yoy:+.1f}%，{'核心盈利稳健' if f2_pass else '盈利质量偏弱，需留意息差与资产质量'}。"
                if is_bank
                else f"经营现金流对现金分红覆盖倍数约 {cf_cov:.2f}x（安全线 ≥1.5x），{'真金白银回款充足' if f2_pass else '现金流覆盖偏紧，分红弹性受限'}。"
            ),
        },
        {
            "id": "payout_health",
            "title": "股利支付率健康度",
            "short_rule": (f"银行 24%–{int(bank_payout_hi)}%" if is_bank else "健康区间 25%–88%"),
            "weight": 18,
            "passed": f3_pass,
            "badge": f"{payout:.0f}%",
            "reason": (
                f"当前分红率 {payout:.1f}%，{'处于银行稳健派息并兼顾内生资本补充的黄金区间' if f3_pass else '分红率偏离银行常规区间，需关注资本补充压力'}。"
                if is_bank
                else f"当前分红率 {payout:.1f}%，{'兼顾丰厚回馈与再投资留存，可持续性强' if f3_pass else ('分红率偏高，需警惕透支留存收益' if payout > 88 else '分红比例偏保守')}。"
            ),
        },
        {
            "id": "guangfa_comp",
            "title": "广发波动风险补偿",
            "short_rule": f"股息率 ≥ 板块应有 {req_dy:.1f}%",
            "weight": 16,
            "passed": f4_pass,
            "badge": "达标" if f4_pass else f"差{req_dy - dy:.1f}%",
            "reason": f"按广发模型「应有股息率 ≈ 2.1 + 0.9×ROE标准差」，{item['sector']}板块应提供 ≥{req_dy:.1f}% 股息率；该股当前 {dy:.2f}%，{'充分补偿盈利波动风险' if f4_pass else '略低于该行业波动补偿基准，宜等待更好买点'}。",
        },
        {
            "id": "balance_safety",
            "title": "破净安全垫" if is_bank else "财务杠杆稳健度",
            "short_rule": "银行 PB ≤ 1.05x" if is_bank else "资产负债率 ≤ 70%",
            "weight": 14,
            "passed": f5_pass,
            "badge": f"PB {pb:.2f}x" if is_bank else f"负债 {debt:.0f}%",
            "reason": (
                f"当前市净率 PB = {pb:.2f}x，{'处于破净/低估值安全区，下行保护足' if f5_pass else '估值已高于净资产，留意回调波动'}。"
                if is_bank
                else f"当前资产负债率 {debt:.1f}%，{'杠杆克制、抗周期冲击能力强' if f5_pass else '行业杠杆偏高，关注利率与再融资环境'}。"
            ),
        },
        {
            "id": "dividend_continuity",
            "title": "业绩韧性与分红持续",
            "short_rule": "净利同比 ≥ -10% 且息率≥3.5%",
            "weight": 14,
            "passed": f6_pass,
            "badge": f"净利 {profit_yoy:+.1f}%",
            "reason": f"入选 000922 要求连续 3 年现金分红；结合最新净利同比 {profit_yoy:+.1f}% 与 {dy:.2f}% 股息率，{'具备跨周期持续复投能力' if f6_pass else '短期盈利或股息承压，建议观察下期财报'}。",
        },
    ]

    red_labels = [f["label"] for f in frauds if f["triggered"]]
    raw_score = sum(f["weight"] for f in factors if f["passed"])
    pass_count = sum(1 for f in factors if f["passed"])
    missed = [f["title"] for f in factors if not f["passed"]]

    # 结合板块拥挤度给出「高切低」操作定位
    if crowding >= 75:
        rotation_tag = "高拥挤板块 · 持仓收息不追高"
    elif crowding <= 40:
        rotation_tag = "低拥挤左侧 · 高切低优先候选"
    else:
        rotation_tag = "中性拥挤板块 · 逢回调分批配置"

    if red_labels:
        score = 0
        level = "danger"
        pill = "伪高息红灯 · 一票否决"
        verdict_title = "触发财务或业绩排雷红灯，严禁因高息抄底"
        verdict_advice = f"触发红灯（{'、'.join(red_labels)}）。表面股息率 {dy:.2f}% 极易成为价值陷阱，请先核实最新公告与财报，切勿越跌越买。"
    elif raw_score < 70:
        score = raw_score
        level = "warning"
        pill = "体检偏弱 · 谨慎观察"
        verdict_title = f"红利六要素得分 {raw_score}/100，未过 70 分安全线"
        verdict_advice = f"未达标项：{'、'.join(missed)}。{rotation_tag}，宜作为观察标的等待基本面或价格进一步给出边际。"
    else:
        score = raw_score
        level = "safe"
        if crowding >= 75:
            pill = "质地过关 · 板块偏热不追高"
            verdict_title = f"基本面扎实（{raw_score}分），但所属{item['sector']}短期拥挤"
            verdict_advice = f"无排雷红灯、股债利差 +{spread_10y:.2f}%，非常适合核心底仓长期持有收息；但板块拥挤度达 {crowding:.0f}%，新资金建议等待回撤或切向低拥挤子板块。"
        elif crowding <= 40:
            pill = "安全过关 · 低拥挤高切低优选"
            verdict_title = f"质地过关（{raw_score}分）且处低拥挤左侧区"
            verdict_advice = f"无排雷红灯、股债利差 +{spread_10y:.2f}%，且所属{item['sector']}拥挤度仅 {crowding:.0f}%，是当前承接银行/水电止盈资金做内部高切低的优质候选。"
        else:
            pill = "安全过关 · 稳健收息底仓"
            verdict_title = f"基本面六要素达标（{raw_score}分）且无排雷红灯"
            verdict_advice = f"股息率 {dy:.2f}% 显著跑赢 10Y 国债，财务与分红可持续性扎实，适合逢回调纳入底仓分批复投。"

    logic = SUB_SEGMENT_LOGIC.get(item["sub_segment"], {
        "cash_engine": f"聚焦{item['sector']}核心主业，具备稳定现金回款能力。",
        "dividend_moat": "连续稳定分红并受益于央国企市值管理与新国九条派息指引。",
        "key_risk": "需持续跟踪盈利周期波动与行业拥挤度变化。",
    })

    return {
        "score": score,
        "level": level,
        "pass_count": pass_count,
        "red_count": len(red_labels),
        "pill": pill,
        "rotation_tag": rotation_tag,
        "verdict_title": verdict_title,
        "verdict_advice": verdict_advice,
        "spread_10y": spread_10y,
        "required_dy": req_dy,
        "frauds": frauds,
        "factors": factors,
        "logic": logic,
        "f10_url": _build_f10_url(item["code"]),
    }


def build_constituents_dataset(
    cn10y: float,
    trade_date: str,
    live_mode: bool = False,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """
    构建完整的 100 只中证红利 000922 成分股 + 9 大红利子板块高切低与排雷体检数据集。
    返回: (constituents_json_payload, updated_subsectors_summary_list)
    """
    # 1. 构建 100 只投研种子索引
    seed_map: Dict[str, Dict[str, Any]] = {}
    for row in SEED_CONSTITUENTS_100:
        code, name, sector, sub_seg, wt, price, chg, dy, payout, cf_cov, roe, pe, pb, debt, pyoy = row
        seed_map[code] = {
            "code": code,
            "name": name,
            "sector": sector,
            "sub_segment": sub_seg,
            "weight": wt,
            "price": price,
            "change_pct": chg,
            "dividend_yield": dy,
            "payout_ratio": payout,
            "cf_coverage": cf_cov,
            "roe": roe,
            "pe_ttm": pe,
            "pb": pb,
            "debt_ratio": debt,
            "profit_yoy": pyoy,
            "turnover_yi": round(2.5 + wt * 3.8, 2),
            "report_date": "2026-09-30",
            "pool": "000922",
            "pool_label": "000922官方",
        }

    # 2. 尝试同步官方最新 100 只成分与权重（在线模式）
    active_list: List[Dict[str, Any]] = []
    official_source = "中证红利 000922 基线 + 核心质量/低波龙头"
    if live_mode:
        official = _fetch_official_000922_weights()
        if official and len(official) >= 80:
            official_source = f"中证官方 000922（{len(official[:100])}只）+ 红利质量/低波核心龙头"
            for o in official[:100]:
                c = o["code"]
                if c in seed_map:
                    rec = dict(seed_map[c])
                    rec["name"] = o["name"] or rec["name"]
                    rec["weight"] = o["weight"]
                    rec["pool"] = "000922"
                    rec["pool_label"] = "000922官方"
                    active_list.append(rec)
                else:
                    sec, sub_seg = classify_sector_auto(c, o["name"])
                    smeta = SUBSECTOR_META[sec]
                    active_list.append({
                        "code": c,
                        "name": o["name"],
                        "sector": sec,
                        "sub_segment": sub_seg,
                        "weight": o["weight"],
                        "price": 10.0,
                        "change_pct": 0.0,
                        "dividend_yield": round(max(4.2, smeta["required_dy"] + 0.3), 2),
                        "payout_ratio": 32.0 if smeta["is_financial"] else 52.0,
                        "cf_coverage": 2.4 if smeta["is_financial"] else 1.85,
                        "roe": 11.0,
                        "pe_ttm": 9.5,
                        "pb": 0.85 if smeta["is_financial"] else 1.25,
                        "debt_ratio": 91.5 if smeta["is_financial"] else 48.0,
                        "profit_yoy": 3.5,
                        "turnover_yi": 2.8,
                        "report_date": "2026-09-30",
                        "pool": "000922",
                        "pool_label": "000922官方",
                    })
    if not active_list:
        active_list = [dict(v) for v in seed_map.values()]

    official_count = len(active_list)
    existing_codes = {x["code"] for x in active_list}

    # 2b. 补充红利质量 / 低波 / 消费红利核心龙头（解决纯 000922 股息率硬门槛导致水电/白电/食饮龙头缺失的实战盲区）
    ext_added = 0
    for ext in CORE_DIVIDEND_EXTENSION:
        code, name, sec, sub_seg, wt, price, chg, dy, payout, cf_cov, roe, pe, pb, debt, pyoy, ext_label = ext
        if code in existing_codes:
            continue
        existing_codes.add(code)
        ext_added += 1
        active_list.append({
            "code": code,
            "name": name,
            "sector": sec,
            "sub_segment": sub_seg,
            "weight": wt,
            "price": price,
            "change_pct": chg,
            "dividend_yield": dy,
            "payout_ratio": payout,
            "cf_coverage": cf_cov,
            "roe": roe,
            "pe_ttm": pe,
            "pb": pb,
            "debt_ratio": debt,
            "profit_yoy": pyoy,
            "turnover_yi": 6.5,
            "report_date": "2026-09-30",
            "pool": "core_leader",
            "pool_label": ext_label,
            "market": "A",
            "currency": "CNY",
            "tax_rate": 0.0,
            "dy_pre_tax": dy,
        })

    a_count = len(active_list)

    # 2c. 纳入 26 只港股通高股息核心标的（930914 / 513630 旗舰权重，自动按 20%/28% 折算实得税后股息率）
    hk_added = 0
    for hk in HK_DIVIDEND_CORE_26:
        code, name, sec, sub_seg, price_hkd, dy_pre, tax_rate, payout, cf_cov, roe, pe, pb, debt, pyoy, hk_label = hk
        if code in existing_codes:
            continue
        existing_codes.add(code)
        hk_added += 1
        active_list.append({
            "code": code,
            "name": name,
            "sector": sec,
            "sub_segment": sub_seg,
            "weight": 0.0,
            "price": price_hkd,
            "change_pct": 0.0,
            "dy_pre_tax": dy_pre,
            "tax_rate": tax_rate,
            "dividend_yield": round(dy_pre * (1.0 - tax_rate), 2),
            "payout_ratio": payout,
            "cf_coverage": cf_cov,
            "roe": roe,
            "pe_ttm": pe,
            "pb": pb,
            "debt_ratio": debt,
            "profit_yoy": pyoy,
            "turnover_yi": 4.2,
            "report_date": "2026-09-30",
            "pool": "hk_connect",
            "pool_label": hk_label,
            "market": "HK",
            "currency": "HKD",
        })

    # 3. 批量拉取腾讯实盘行情（A股 + 港股通）+ 7天缓存东财 F10 财报（在线模式）
    quote_ok = 0
    latest_quote_date = trade_date
    if live_mode:
        codes = [x["code"] for x in active_list]
        quotes = _fetch_tencent_batch_quotes(codes)
        f10_cache = _refresh_f10_cache(codes, max_refresh_per_run=165)

        for item in active_list:
            c = item["code"]
            is_hk_item = item.get("market") == "HK" or _is_hk(c)
            item["name"] = "".join(str(item.get("name") or "").split())
            q = quotes.get(c)
            if q:
                quote_ok += 1
                item["price"] = q["price"]
                item["change_pct"] = q["change_pct"]
                if not item["name"] and q["name"]:
                    clean_q = "".join(q["name"].split())
                    for pfx in ("XD", "XR", "DR"):
                        if clean_q.startswith(pfx):
                            clean_q = clean_q[len(pfx):]
                    item["name"] = clean_q
                if q["pe_ttm"]:
                    item["pe_ttm"] = q["pe_ttm"]
                if q["pb"]:
                    item["pb"] = q["pb"]
                if q["turnover_yi"] is not None:
                    item["turnover_yi"] = q["turnover_yi"]
                if (not is_hk_item) and q["trade_date"] and q["trade_date"] > latest_quote_date:
                    latest_quote_date = q["trade_date"]
                if is_hk_item and q.get("dy_pre_tax"):
                    item["dy_pre_tax"] = q["dy_pre_tax"]
                    tax_r = float(item.get("tax_rate", 0.20))
                    item["dividend_yield"] = round(q["dy_pre_tax"] * (1.0 - tax_r), 2)

            f10 = f10_cache.get(c)
            if f10:
                if f10.get("report_date"):
                    item["report_date"] = f10["report_date"]
                if f10.get("roe") is not None:
                    item["roe"] = f10["roe"]
                if f10.get("debt_ratio") is not None:
                    item["debt_ratio"] = f10["debt_ratio"]
                if f10.get("profit_yoy") is not None:
                    item["profit_yoy"] = f10["profit_yoy"]
                if f10.get("payout_ratio") is not None:
                    item["payout_ratio"] = f10["payout_ratio"]
                if is_hk_item:
                    if not (q and q.get("dy_pre_tax")) and f10.get("dy_pre_tax"):
                        item["dy_pre_tax"] = f10["dy_pre_tax"]
                        tax_r = float(item.get("tax_rate", 0.20))
                        item["dividend_yield"] = round(f10["dy_pre_tax"] * (1.0 - tax_r), 2)
                    if (
                        not SUBSECTOR_META[item["sector"]]["is_financial"]
                        and f10.get("ocf_ps_ann") is not None
                        and q
                        and q.get("ttm_div_hkd")
                        and q["ttm_div_hkd"] > 0.01
                    ):
                        item["cf_coverage"] = round(max(0.0, f10["ocf_ps_ann"] / q["ttm_div_hkd"]), 2)
                else:
                    if f10.get("cf_coverage") is not None and not SUBSECTOR_META[item["sector"]]["is_financial"]:
                        item["cf_coverage"] = f10["cf_coverage"]
                    if f10.get("ttm_div_ps") and item["price"] > 0:
                        live_dy = round((f10["ttm_div_ps"] / item["price"]) * 100.0, 2)
                        if 0.5 <= live_dy <= 15.0:
                            item["dividend_yield"] = live_dy
                            item["dy_pre_tax"] = live_dy

    # 4. 对全部标的逐一运行红利排雷体检引擎
    enriched_items: List[Dict[str, Any]] = []
    sector_buckets: Dict[str, List[Dict[str, Any]]] = {name: [] for name in SUBSECTOR_META}
    safety_overview = {"safe": 0, "warning": 0, "danger": 0, "low_crowding_safe": 0}

    for item in active_list:
        sec_name = item["sector"] if item["sector"] in SUBSECTOR_META else "能源制造与央企"
        item["sector"] = sec_name
        smeta = SUBSECTOR_META[sec_name]
        is_hk_item = item.get("market") == "HK" or _is_hk(item["code"])
        item["market"] = "HK" if is_hk_item else "A"
        item["currency"] = "HKD" if is_hk_item else "CNY"
        if "dy_pre_tax" not in item:
            item["dy_pre_tax"] = item["dividend_yield"]
        if "tax_rate" not in item:
            item["tax_rate"] = 0.20 if is_hk_item else 0.0

        audit = run_dividend_safety_audit(item, smeta, cn10y)

        enriched = {
            "code": item["code"],
            "name": item["name"],
            "market": item["market"],
            "currency": item["currency"],
            "sector": sec_name,
            "sector_id": smeta["id"],
            "sub_segment": item["sub_segment"],
            "pool": item.get("pool", "000922"),
            "pool_label": item.get("pool_label", "000922官方"),
            "weight": round(float(item["weight"]), 2),
            "price": round(float(item["price"]), 2),
            "change_pct": round(float(item["change_pct"]), 2),
            "dividend_yield": round(float(item["dividend_yield"]), 2),
            "dy_pre_tax": round(float(item["dy_pre_tax"]), 2),
            "tax_rate": round(float(item["tax_rate"]), 2),
            "spread_10y": audit["spread_10y"],
            "payout_ratio": round(float(item["payout_ratio"]), 1),
            "cf_coverage": round(float(item["cf_coverage"]), 2),
            "roe": round(float(item["roe"]), 1),
            "pe_ttm": round(float(item["pe_ttm"]), 1),
            "pb": round(float(item["pb"]), 2),
            "debt_ratio": round(float(item["debt_ratio"]), 1),
            "profit_yoy": round(float(item["profit_yoy"]), 1),
            "turnover_yi": round(float(item["turnover_yi"]), 2),
            "report_date": item["report_date"],
            "crowding": smeta["crowding"],
            "safety_score": audit["score"],
            "safety_level": audit["level"],
            "safety_pass": audit["pass_count"],
            "safety_red": audit["red_count"],
            "audit": audit,
        }
        enriched_items.append(enriched)
        sector_buckets[sec_name].append(enriched)
        safety_overview[audit["level"]] += 1
        if audit["level"] == "safe" and smeta["crowding"] <= 40:
            safety_overview["low_crowding_safe"] += 1

    # 默认排序：按体检安全分降序 + 拥挤度升序 + 实得股息率降序
    enriched_items.sort(key=lambda x: (-x["safety_score"], x["crowding"], -x["dividend_yield"]))

    # 5. 聚合全部红利子板块实时拥挤与基本面汇总
    sectors_summary: List[Dict[str, Any]] = []
    for sec_name, meta in SUBSECTOR_META.items():
        bucket = sector_buckets.get(sec_name, [])
        if not bucket:
            continue
        avg_dy = round(sum(x["dividend_yield"] for x in bucket) / len(bucket), 2)
        avg_chg = round(sum(x["change_pct"] for x in bucket) / len(bucket), 2)
        tot_wt = round(sum(x["weight"] for x in bucket), 1)
        safe_cnt = sum(1 for x in bucket if x["safety_level"] == "safe")
        red_cnt = sum(1 for x in bucket if x["safety_level"] == "danger")
        hk_cnt = sum(1 for x in bucket if x["market"] == "HK")
        up_cnt = sum(1 for x in bucket if x["change_pct"] > 0)
        down_cnt = sum(1 for x in bucket if x["change_pct"] < 0)

        cr = meta["crowding"]
        zone = "过热防追高" if cr >= 80 else "温和偏暖" if cr >= 65 else "中性观察" if cr >= 45 else "低拥挤左侧"

        sectors_summary.append({
            "id": meta["id"],
            "name": sec_name,
            "color": meta["color"],
            "crowding": cr,
            "zone": zone,
            "dy": avg_dy,
            "required_dy": meta["required_dy"],
            "roe_std": meta["roe_std"],
            "count": len(bucket),
            "hk_count": hk_cnt,
            "weight_sum": tot_wt,
            "avg_chg": avg_chg,
            "up_count": up_cnt,
            "down_count": down_cnt,
            "safe_count": safe_cnt,
            "red_count": red_cnt,
            "note": meta["note"],
        })

    # 按拥挤度从高到低排列（顶部过热防追高 → 底部低拥挤左侧高切低，一目了然！）
    sectors_summary.sort(key=lambda s: -s["crowding"])

    now_bj = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M CST")
    payload = {
        "meta": {
            "trade_date": latest_quote_date,
            "updated_at_bj": now_bj,
            "cn10y": round(cn10y, 2),
            "total": len(enriched_items),
            "a_count": a_count,
            "hk_count": hk_added,
            "official_count": official_count,
            "extension_count": ext_added,
            "official_source": f"000922官方({official_count}) + A股质量龙头({ext_added}) + 港股通高息({hk_added})",
            "live_quotes_count": quote_ok,
        },
        "safety_overview": safety_overview,
        "sectors": sectors_summary,
        "items": enriched_items,
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CONSTITUENTS_OUT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(CONSTITUENTS_OUT)
    print(
        f"[constituents] 完成 {len(enriched_items)} 只 A+H 红利标的体检（A股 {a_count} + 港股通 {hk_added}）| "
        f"安全 {safety_overview['safe']} / 留意 {safety_overview['warning']} / 红灯 {safety_overview['danger']} | "
        f"低拥挤安全优选 {safety_overview['low_crowding_safe']} 只 | 实时行情 {quote_ok}"
    )
    return payload, sectors_summary


if __name__ == "__main__":
    build_constituents_dataset(cn10y=1.55, trade_date="2026-12-25", live_mode=False)
