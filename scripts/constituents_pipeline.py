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
    classify_ownership,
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


OFFICIAL_CACHE_PATH = DATA_DIR / "official_000922_cache.json"


def _fetch_official_000922_weights() -> Optional[List[Dict[str, Any]]]:
    """尝试从中证官网（via AKShare）拉取最新 000922 官方 100 只成分与权重（3次重试 + 上期官方缓存兜底）"""
    try:
        import akshare as ak  # type: ignore

        fn = getattr(ak, "index_stock_cons_weight_csindex", None)
        if fn is not None:
            df = None
            last_err = None
            for attempt in range(3):
                try:
                    df = fn(symbol="000922")
                    if df is not None and len(df) >= 80:
                        break
                except Exception as exc:
                    last_err = exc
                    time.sleep(2.0 * (attempt + 1))
            if df is not None and len(df) >= 80:
                rows: List[Dict[str, Any]] = []
                code_col = next((c for c in df.columns if "成分券代码" in str(c)), df.columns[4] if len(df.columns) > 4 else None)
                name_col = next((c for c in df.columns if "成分券名称" in str(c)), df.columns[5] if len(df.columns) > 5 else None)
                wt_col = next((c for c in df.columns if "权重" in str(c)), df.columns[-1])
                if code_col is not None and name_col is not None:
                    for _, r in df.iterrows():
                        code = str(r[code_col]).strip().zfill(6)
                        name = str(r[name_col]).strip()
                        wt = _safe_float(r[wt_col], 1.0) or 1.0
                        if len(code) == 6 and code.isdigit():
                            rows.append({"code": code, "name": name, "weight": round(wt, 2)})
                if len(rows) >= 80:
                    try:
                        DATA_DIR.mkdir(parents=True, exist_ok=True)
                        tmp = OFFICIAL_CACHE_PATH.with_suffix(".json.tmp")
                        tmp.write_text(json.dumps(rows[:100], ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                        tmp.replace(OFFICIAL_CACHE_PATH)
                    except Exception:
                        pass
                    return rows[:100]
            if last_err:
                print(f"[constituents] csindex weight retry exhausted: {last_err}")
    except Exception as exc:
        print(f"[constituents] csindex weight skip: {exc}")

    # 降级兜底：优先复用最近一次成功拉取的官方 000922 100 只成分缓存，防止瞬时网络波动导致样本缩水
    if OFFICIAL_CACHE_PATH.exists():
        try:
            cached = json.loads(OFFICIAL_CACHE_PATH.read_text(encoding="utf-8"))
            if isinstance(cached, list) and len(cached) >= 80:
                print(f"[constituents] using persisted official_000922_cache ({len(cached)} stocks)")
                return cached[:100]
        except Exception:
            pass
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
                high_52w = _safe_float(f[48]) if (is_hk_stock and len(f) > 49) else (_safe_float(f[67]) if len(f) > 68 else None)
                low_52w = _safe_float(f[49]) if (is_hk_stock and len(f) > 49) else (_safe_float(f[68]) if len(f) > 68 else None)
                pos_52w = None
                gain_from_52w_low = None
                if (
                    price > 0
                    and high_52w is not None
                    and low_52w is not None
                    and low_52w > 0
                    and high_52w > low_52w
                    and low_52w <= price * 1.15
                    and high_52w >= price * 0.85
                ):
                    pos_52w = round(max(0.0, min(100.0, (price - low_52w) / (high_52w - low_52w) * 100.0)), 1)
                    gain_from_52w_low = round(((price / low_52w) - 1.0) * 100.0, 1)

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
                    "high_52w": round(high_52w, 2) if pos_52w is not None and high_52w else None,
                    "low_52w": round(low_52w, 2) if pos_52w is not None and low_52w else None,
                    "pos_52w": pos_52w,
                    "gain_from_52w_low": gain_from_52w_low,
                    "trade_date": td,
                }
        except Exception as exc:
            print(f"[constituents] tencent batch {i} skip: {exc}")
        if i + 50 < len(codes):
            time.sleep(0.15)
    return out


def _bj_today() -> dt.date:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()


def _clean_date_str(v: Any) -> Optional[str]:
    s = str(v or "").strip()[:10]
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        try:
            dt.date.fromisoformat(s)
            return s
        except ValueError:
            return None
    return None


def _format_a_period(rep_date: str) -> str:
    if len(rep_date) < 7:
        return ""
    yr, mm = rep_date[:4], rep_date[5:7]
    return {"03": f"{yr}一季", "06": f"{yr}中期", "09": f"{yr}三季", "12": f"{yr}年报"}.get(mm, f"{yr}期")


def _extract_hk_per_share_hkd(plan_text: str) -> Optional[float]:
    import re

    if not plan_text:
        return None
    m_hkd = re.search(r"港币\s*([0-9]+(?:\.[0-9]+)?)\s*元?", plan_text)
    if m_hkd:
        return round(float(m_hkd.group(1)), 4)
    m_hkd2 = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*港元", plan_text)
    if m_hkd2:
        return round(float(m_hkd2.group(1)), 4)
    return None


def _fetch_single_f10(code: str, timeout: float = 8.0) -> Optional[Dict[str, Any]]:
    """拉取单只股票东财 F10 核心财务指标与分红除息日历（同时支持 A 股与港股通）"""
    import requests  # type: ignore

    sess = requests.Session()
    sess.headers.update(HTTP_HEADERS)
    sess.headers["Referer"] = "https://emweb.securities.eastmoney.com/"
    sc = _secucode(code)
    today_bj = _bj_today()

    def _get(
        url: str,
        report: str,
        flt: str,
        extra: Optional[Dict[str, str]] = None,
        page_size: int = 5,
        sort_col: str = "REPORT_DATE",
    ):
        params = {
            "reportName": report,
            "columns": "ALL",
            "filter": flt,
            "pageSize": str(page_size),
            "sortColumns": sort_col,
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
                page_size=6,
            )
            if not hk_rows:
                return None

            hk_div_rows: List[Dict[str, Any]] = []
            try:
                hk_div_rows = _get(
                    "https://datacenter.eastmoney.com/securities/api/data/v1/get",
                    "RPT_HKF10_INFO_DIVIDEND",
                    f'(SECURITY_CODE="{code}")',
                    {"source": "F10", "client": "PC"},
                    page_size=5,
                    sort_col="EX_DIVIDEND_DATE",
                )
            except Exception:
                hk_div_rows = []

            hk_div_event = None
            last_hk_ex = None
            valid_hk_divs = []
            for dr in hk_div_rows:
                prog = str(dr.get("ASSIGN_PROGRESS") or "").strip()
                if any(bad in prog for bad in ("未通过", "取消", "不分配", "停止")):
                    continue
                plan_raw = str(dr.get("PLAN_EXPLAIN") or "").strip()
                if not plan_raw or "不派" in plan_raw:
                    continue
                ex_d = _clean_date_str(dr.get("EX_DIVIDEND_DATE"))
                rec_d = _clean_date_str(dr.get("RECORD_DATE"))
                pay_d = _clean_date_str(dr.get("DIVIDEND_DATE"))
                not_d = _clean_date_str(dr.get("NOTICE_DATE"))
                if ex_d and ex_d <= today_bj.isoformat() and (last_hk_ex is None or ex_d > last_hk_ex):
                    last_hk_ex = ex_d
                valid_hk_divs.append({
                    "period": str(dr.get("ASSIGN_PERIOD") or "").strip(),
                    "plan": plan_raw[:44],
                    "per_share": _extract_hk_per_share_hkd(plan_raw),
                    "progress": prog or "实施分配",
                    "record_date": rec_d,
                    "ex_date": ex_d,
                    "pay_date": pay_d,
                    "notice_date": not_d,
                })

            if valid_hk_divs:
                upcoming = [x for x in valid_hk_divs if x["ex_date"] and x["ex_date"] >= today_bj.isoformat()]
                if upcoming:
                    upcoming.sort(key=lambda x: x["ex_date"])
                    hk_div_event = dict(upcoming[0])
                else:
                    hk_div_event = dict(valid_hk_divs[0])
                hk_div_event["last_ex_date"] = last_hk_ex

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
            rev_yoy = _safe_float(m0.get("OPERATE_INCOME_YOY"))
            np_raw = _safe_float(m0.get("HOLDER_PROFIT"))
            np_yi = round(np_raw / 1e8, 2) if np_raw is not None else None
            raw_ocf = _safe_float(m0.get("PER_NETCASH_OPERATE"))
            raw_eps = _safe_float(m0.get("BASIC_EPS"))
            ocf_ps_ann = round(raw_ocf * ann_factor, 4) if raw_ocf is not None else None
            ocf_to_profit = round(raw_ocf / raw_eps, 2) if (raw_ocf is not None and raw_eps is not None and raw_eps > 0.02) else None
            div_ratio = _safe_float(m0.get("DIVI_RATIO"))
            payout = None
            if div_ratio is not None and div_ratio > 0:
                payout = round(div_ratio * 100.0, 1) if div_ratio <= 2.2 else round(div_ratio, 1)
            dy_pre = _safe_float(m0.get("DIVIDEND_RATE"))

            dps_now = _safe_float(m0.get("DPS_HKD"))
            dps_ly = _safe_float(m0.get("DPS_HKD_LY"))
            div_yoy_pct = round(((dps_now / dps_ly - 1.0) * 100.0), 1) if (dps_now is not None and dps_ly is not None and dps_ly > 0.005) else None

            # 跨期对照：上一完整财年年报 & 去年同期
            prev_ann_row = None
            prior_same_row = None
            cur_year = int(report_date[:4]) if len(report_date) >= 4 and report_date[:4].isdigit() else 0
            cur_md = report_date[5:10] if len(report_date) >= 10 else ""
            for r in hk_rows[1:]:
                rd = str(r.get("REPORT_DATE") or "")[:10]
                if not rd:
                    continue
                if prev_ann_row is None and (str(r.get("DATE_TYPE_CODE") or "") == "001" or rd.endswith("-12-31")):
                    prev_ann_row = r
                if prior_same_row is None and cur_year > 0 and rd == f"{cur_year - 1}-{cur_md}":
                    prior_same_row = r

            prev_ann_np = _safe_float(prev_ann_row.get("HOLDER_PROFIT")) if prev_ann_row else None
            prev_ann_roe = _safe_float(prev_ann_row.get("ROE_YEARLY")) if prev_ann_row else None
            prior_same_np = _safe_float(prior_same_row.get("HOLDER_PROFIT")) if prior_same_row else None
            prior_same_roe = _safe_float(prior_same_row.get("ROE_YEARLY")) if prior_same_row else None

            return {
                "v": 5,
                "fetched_at": today_bj.isoformat(),
                "report_date": report_date,
                "roe": round(roe, 2) if roe is not None else None,
                "debt_ratio": round(debt_ratio, 1) if debt_ratio is not None else None,
                "profit_yoy": round(profit_yoy, 1) if profit_yoy is not None else None,
                "rev_yoy": round(rev_yoy, 1) if rev_yoy is not None else None,
                "np_yi": np_yi,
                "ded_np_yi": None,
                "ded_profit_yoy": None,
                "non_recurring_ratio": None,
                "ocf_to_profit": ocf_to_profit,
                "prev_annual_year": str(prev_ann_row.get("REPORT_DATE") or "")[:4] if prev_ann_row else None,
                "prev_annual_np_yi": round(prev_ann_np / 1e8, 2) if prev_ann_np is not None else None,
                "prev_annual_ded_np_yi": None,
                "prev_annual_roe": round(prev_ann_roe, 2) if prev_ann_roe is not None else None,
                "prior_same_np_yi": round(prior_same_np / 1e8, 2) if prior_same_np is not None else None,
                "prior_same_ded_np_yi": None,
                "prior_same_roe": round(prior_same_roe, 2) if prior_same_roe is not None else None,
                "payout_ratio": payout,
                "ocf_ps_ann": ocf_ps_ann,
                "dy_pre_tax": round(dy_pre, 2) if dy_pre and 0.5 <= dy_pre <= 18.0 else None,
                "cf_coverage": None,
                "ttm_div_ps": None,
                "div_halted": False,
                "div_yoy_pct": div_yoy_pct,
                "latest_div_date": None,
                "div_event": hk_div_event,
                "div_years_recent": 3,
                "sjkzr": None,
                "top_holders": [],
            }

        main_rows = _get(
            "https://datacenter.eastmoney.com/securities/api/data/v1/get",
            "RPT_F10_FINANCE_MAINFINADATA",
            f'(SECUCODE="{sc}")',
            {"source": "HSF10", "client": "PC"},
            page_size=6,
        )
        div_rows = _get(
            "https://datacenter-web.eastmoney.com/api/data/v1/get",
            "RPT_SHAREBONUS_DET",
            f'(SECURITY_CODE="{code}")',
            page_size=12,
        )
        if not main_rows and not div_rows:
            return None

        # 同步采集 A 股实际控制人(sjkzr)与前三大股东(sdgd)，用于自动判定央企/国企/民企/公众属性
        a_sjkzr: Optional[str] = None
        a_top_holders: List[Dict[str, Any]] = []
        try:
            pfx = "BJ" if code.startswith(("92", "8", "4")) else ("SH" if code.startswith(("6", "9")) else "SZ")
            sh_resp = sess.get(
                f"https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/PageAjax?code={pfx}{code}",
                timeout=timeout,
            )
            if sh_resp.status_code == 200:
                sh_js = sh_resp.json()
                ctrl_names = [
                    str(x.get("HOLDER_NAME")).strip()
                    for x in (sh_js.get("sjkzr") or [])
                    if x and x.get("HOLDER_NAME")
                ]
                if ctrl_names:
                    a_sjkzr = "; ".join(ctrl_names)
                for hr in (sh_js.get("sdgd") or [])[:3]:
                    h_name = str(hr.get("HOLDER_NAME") or "").strip()
                    if h_name:
                        h_ratio = _safe_float(hr.get("HOLD_NUM_RATIO"))
                        a_top_holders.append({
                            "name": h_name,
                            "ratio": round(h_ratio, 2) if h_ratio is not None else None,
                        })
        except Exception:
            pass

        m0 = main_rows[0] if main_rows else {}
        report_date = str(m0.get("REPORT_DATE") or "")[:10]
        raw_roe = _safe_float(m0.get("ROEJQ")) or _safe_float(m0.get("ROEKCJQ"))
        debt_ratio = _safe_float(m0.get("ZCFZL"))
        profit_yoy = _safe_float(m0.get("PARENTNETPROFITTZ")) or _safe_float(m0.get("KCFJCXSYJLRTZ"))
        rev_yoy = _safe_float(m0.get("TOTALOPERATEREVETZ"))
        np_raw = _safe_float(m0.get("PARENTNETPROFIT"))
        ded_np_raw = _safe_float(m0.get("KCFJCXSYJLR"))
        ded_profit_yoy = _safe_float(m0.get("KCFJCXSYJLRTZ"))
        raw_eps = _safe_float(m0.get("EPSJB"))
        raw_ocf_ps = _safe_float(m0.get("MGJYXJJE"))

        np_yi = round(np_raw / 1e8, 2) if np_raw is not None else None
        ded_np_yi = round(ded_np_raw / 1e8, 2) if ded_np_raw is not None else None
        non_recurring_ratio = (
            round((np_raw - ded_np_raw) / np_raw, 3)
            if (np_raw is not None and ded_np_raw is not None and np_raw > 1e5)
            else None
        )
        ocf_to_profit = (
            round(raw_ocf_ps / raw_eps, 2)
            if (raw_ocf_ps is not None and raw_eps is not None and raw_eps > 0.02)
            else None
        )

        # 关键财务年化校正：一季报×4、中报×2、三季报×(4/3)、年报×1，避免用 9 个月 ROE/现金流去对比全年 12 个月分红！
        mm = report_date[5:7] if len(report_date) >= 7 else "12"
        ann_factor = {"03": 4.0, "06": 2.0, "09": 4.0 / 3.0, "12": 1.0}.get(mm, 1.0)
        roe = round(raw_roe * ann_factor, 2) if raw_roe is not None else None
        eps_ann = raw_eps * ann_factor if raw_eps is not None else None
        ocf_ps_ann = raw_ocf_ps * ann_factor if raw_ocf_ps is not None else None

        # 跨期对照：上一完整财年年报 & 去年同期报告（精准识别“上年亏损”与“低基数幻觉”）
        prev_ann_row = None
        prior_same_row = None
        cur_year = int(report_date[:4]) if len(report_date) >= 4 and report_date[:4].isdigit() else 0
        cur_md = report_date[5:10] if len(report_date) >= 10 else ""
        for r in main_rows[1:]:
            rd = str(r.get("REPORT_DATE") or "")[:10]
            if not rd:
                continue
            if prev_ann_row is None and rd.endswith("-12-31"):
                prev_ann_row = r
            if prior_same_row is None and cur_year > 0 and rd == f"{cur_year - 1}-{cur_md}":
                prior_same_row = r

        prev_ann_np = _safe_float(prev_ann_row.get("PARENTNETPROFIT")) if prev_ann_row else None
        prev_ann_ded = _safe_float(prev_ann_row.get("KCFJCXSYJLR")) if prev_ann_row else None
        prev_ann_roe = _safe_float(prev_ann_row.get("ROEJQ")) if prev_ann_row else None
        prior_same_np = _safe_float(prior_same_row.get("PARENTNETPROFIT")) if prior_same_row else None
        prior_same_ded = _safe_float(prior_same_row.get("KCFJCXSYJLR")) if prior_same_row else None
        prior_same_roe_raw = _safe_float(prior_same_row.get("ROEJQ")) if prior_same_row else None
        prior_same_roe = round(prior_same_roe_raw * ann_factor, 2) if prior_same_roe_raw is not None else None

        # 精确 TTM（最近一个完整财年周期）每股现金分红计算 + 停发/缩水识别 + 最近一期除息日历
        period_div_map: Dict[str, Tuple[dt.date, float, Optional[float]]] = {}
        div_years = set()
        valid_a_events: List[Dict[str, Any]] = []
        last_a_ex: Optional[str] = None

        for dr in div_rows:
            progress = str(dr.get("ASSIGN_PROGRESS") or "").strip()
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
            if ym not in period_div_map or ("实施" in progress):
                period_div_map[ym] = (rep_dt, pre_tax_10 / 10.0, round(pr, 1) if pr and pr > 0 else None)

            ex_d = _clean_date_str(dr.get("EX_DIVIDEND_DATE"))
            rec_d = _clean_date_str(dr.get("EQUITY_RECORD_DATE"))
            not_d = _clean_date_str(dr.get("NOTICE_DATE"))
            if ex_d and ex_d <= today_bj.isoformat() and (last_a_ex is None or ex_d > last_a_ex):
                last_a_ex = ex_d

            bonus_str = f"{pre_tax_10:.4f}".rstrip("0").rstrip(".")
            valid_a_events.append({
                "period": _format_a_period(rep_s),
                "plan": f"每10股派{bonus_str}元",
                "per_share": round(pre_tax_10 / 10.0, 4),
                "progress": progress,
                "record_date": rec_d,
                "ex_date": ex_d,
                "notice_date": not_d,
            })

        a_div_event = None
        if valid_a_events:
            upcoming_a = [x for x in valid_a_events if x["ex_date"] and x["ex_date"] >= today_bj.isoformat()]
            if upcoming_a:
                upcoming_a.sort(key=lambda x: x["ex_date"])
                a_div_event = dict(upcoming_a[0])
            else:
                # 优先取最新一期（含待定除息日的预案/过会方案，或最近一次已除息事件）
                a_div_event = dict(valid_a_events[0])
            a_div_event["last_ex_date"] = last_a_ex

        ttm_div_ps = 0.0
        latest_payout = None
        div_halted = False
        latest_div_date = None
        div_yoy_pct = None

        if period_div_map:
            latest_rep_dt = max(v[0] for v in period_div_map.values())
            latest_div_date = latest_rep_dt.isoformat()
            # 超过 550 天未分红明确标记为「分红断供」，严禁回退使用板块默认股息率！
            if (today_bj - latest_rep_dt).days <= 550:
                win_start = latest_rep_dt - dt.timedelta(days=364)
                for rep_dt, amt, pr in sorted(period_div_map.values(), key=lambda x: x[0], reverse=True):
                    if rep_dt > win_start:
                        ttm_div_ps += amt
                        if latest_payout is None and pr is not None:
                            latest_payout = pr
            else:
                div_halted = True

            # 按完整自然财年汇总每股分红，对比最近两个完整年度以检测「分红大幅缩水」
            yearly_sum: Dict[int, float] = {}
            yearly_has_annual: Dict[int, bool] = {}
            for ym, (rep_dt, amt, _) in period_div_map.items():
                y = rep_dt.year
                yearly_sum[y] = yearly_sum.get(y, 0.0) + amt
                if rep_dt.month == 12:
                    yearly_has_annual[y] = True
            full_years = sorted([y for y, has_ann in yearly_has_annual.items() if has_ann], reverse=True)
            if len(full_years) >= 2:
                y_cur, y_prev = full_years[0], full_years[1]
                if y_cur - y_prev == 1 and yearly_sum.get(y_prev, 0.0) > 0.01:
                    div_yoy_pct = round(((yearly_sum[y_cur] / yearly_sum[y_prev]) - 1.0) * 100.0, 1)
        elif div_rows:
            div_halted = True

        # 若东财分红表未返回派息率，则用 年化EPS 与 TTM每股分红实时推算真实分红率
        if div_halted:
            latest_payout = 0.0
            cf_cov = 0.0
        else:
            if latest_payout is None and ttm_div_ps > 0.005 and eps_ann is not None and eps_ann > 0.05:
                derived_pr = (ttm_div_ps / eps_ann) * 100.0
                if 0.5 <= derived_pr <= 220.0:
                    latest_payout = round(derived_pr, 1)

            cf_cov = None
            if ocf_ps_ann is not None and ttm_div_ps > 0.01:
                cf_cov = round(max(0.0, ocf_ps_ann / ttm_div_ps), 2)
            elif ocf_ps_ann is not None and eps_ann is not None and eps_ann > 0.05:
                cf_cov = round(max(0.0, ocf_ps_ann / eps_ann * 1.5), 2)

        return {
            "v": 5,
            "fetched_at": today_bj.isoformat(),
            "report_date": report_date,
            "roe": roe,
            "debt_ratio": round(debt_ratio, 1) if debt_ratio is not None else None,
            "profit_yoy": round(profit_yoy, 1) if profit_yoy is not None else None,
            "rev_yoy": round(rev_yoy, 1) if rev_yoy is not None else None,
            "np_yi": np_yi,
            "ded_np_yi": ded_np_yi,
            "ded_profit_yoy": round(ded_profit_yoy, 1) if ded_profit_yoy is not None else None,
            "non_recurring_ratio": non_recurring_ratio,
            "ocf_to_profit": ocf_to_profit,
            "prev_annual_year": str(prev_ann_row.get("REPORT_DATE") or "")[:4] if prev_ann_row else None,
            "prev_annual_np_yi": round(prev_ann_np / 1e8, 2) if prev_ann_np is not None else None,
            "prev_annual_ded_np_yi": round(prev_ann_ded / 1e8, 2) if prev_ann_ded is not None else None,
            "prev_annual_roe": round(prev_ann_roe, 2) if prev_ann_roe is not None else None,
            "prior_same_np_yi": round(prior_same_np / 1e8, 2) if prior_same_np is not None else None,
            "prior_same_ded_np_yi": round(prior_same_ded / 1e8, 2) if prior_same_ded is not None else None,
            "prior_same_roe": prior_same_roe,
            "ttm_div_ps": round(ttm_div_ps, 4) if ttm_div_ps > 0 else (0.0 if div_halted else None),
            "payout_ratio": latest_payout,
            "cf_coverage": cf_cov,
            "div_halted": div_halted,
            "div_yoy_pct": div_yoy_pct,
            "latest_div_date": latest_div_date,
            "div_event": a_div_event,
            "div_years_recent": len(div_years),
            "sjkzr": a_sjkzr,
            "top_holders": a_top_holders,
        }
    except Exception:
        return None


def _needs_f10_refresh(entry: Optional[Dict[str, Any]], today_bj: dt.date) -> bool:
    """分层智能缓存：常规财报 7 天刷新；派息旺季（5–7月/12–1月）2 天刷新；有待实施预案或临近除息日则每日必刷"""
    if not entry or entry.get("v") != 5:
        return True
    fetched_s = str(entry.get("fetched_at") or "")
    try:
        age_days = (today_bj - dt.date.fromisoformat(fetched_s)).days
    except ValueError:
        return True

    if age_days >= 7:
        return True

    ev = entry.get("div_event")
    if isinstance(ev, dict):
        ex_s = ev.get("ex_date")
        if ex_s:
            try:
                d_ex = (dt.date.fromisoformat(ex_s) - today_bj).days
                if -5 <= d_ex <= 35 and age_days >= 1:
                    return True
            except ValueError:
                pass
        else:
            # 董事会/股东大会已披露方案但尚未确定除息日 -> 每日追踪实施公告
            not_s = ev.get("notice_date")
            if not_s:
                try:
                    if (today_bj - dt.date.fromisoformat(not_s)).days <= 90 and age_days >= 1:
                        return True
                except ValueError:
                    pass

    # 分红高峰季（年报分红 5–7 月、中期分红 12–1 月）缩短缓存至 2 天，第一时间捕获新公告除息日
    if today_bj.month in (5, 6, 7, 12, 1) and age_days >= 2:
        return True
    return False


def _refresh_f10_cache(codes: List[str], max_refresh_per_run: int = 165) -> Dict[str, Any]:
    """智能分层缓存财报、除息日历与实控人数据（v5），常规 7 天、派息旺季 2 天、临近除息/待定预案每日更新"""
    cache: Dict[str, Any] = {}
    if FUND_CACHE_PATH.exists():
        try:
            cache = json.loads(FUND_CACHE_PATH.read_text(encoding="utf-8"))
        except Exception:
            cache = {}

    today_bj = _bj_today()
    stale = [c for c in codes if _needs_f10_refresh(cache.get(c), today_bj)]
    targets = stale[:max_refresh_per_run]
    if not targets:
        return cache

    updated = 0
    with ThreadPoolExecutor(max_workers=6) as pool:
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
        print(f"[constituents] F10 v5 fundamentals, ex-dividend & controller refreshed {updated}/{len(targets)} stocks")
    return cache


def _fmt_yi(val: Optional[float], unit: str = "亿") -> str:
    if val is None:
        return "—"
    if abs(val) < 0.1 and val != 0:
        return f"{val * 10000:.0f}万"
    return f"{val:.2f}{unit}"


def detect_financial_anomalies(
    item: Dict[str, Any],
    sector_meta: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """
    十维红利财报异常雷达（跨期对照 × 利润表交叉 × 现金流验真 × 分红连续性）
    严格区分「高危失真 (critical)」「重点核实 (warn)」「周期提示 (info)」三级，
    用财务小白秒懂的大白话拆解真实内情与避坑建议。
    """
    is_bank = bool(sector_meta.get("is_financial"))
    is_hk = item.get("market") == "HK" or _is_hk(str(item.get("code", "")))
    unit = "亿港元" if is_hk else "亿元"

    dy = float(item.get("dividend_yield", 0.0))
    dy_pre = float(item.get("dy_pre_tax", dy))
    payout = float(item.get("payout_ratio", 0.0))
    cf_cov = float(item.get("cf_coverage", 0.0))
    roe = float(item.get("roe", 0.0))
    profit_yoy = float(item.get("profit_yoy", 0.0))

    rev_yoy = item.get("rev_yoy")
    np_yi = item.get("np_yi")
    ded_np_yi = item.get("ded_np_yi")
    ded_profit_yoy = item.get("ded_profit_yoy")
    non_rec_ratio = item.get("non_recurring_ratio")
    ocf_to_profit = item.get("ocf_to_profit")
    prev_ann_year = item.get("prev_annual_year")
    prev_ann_np = item.get("prev_annual_np_yi")
    prev_ann_ded = item.get("prev_annual_ded_np_yi")
    prior_same_np = item.get("prior_same_np_yi")
    prior_same_roe = item.get("prior_same_roe")
    div_halted = bool(item.get("div_halted", False))
    div_yoy_pct = item.get("div_yoy_pct")
    latest_div_date = item.get("latest_div_date")

    anomalies: List[Dict[str, Any]] = []
    fired_ids = set()

    def _add(aid: str, severity: str, tag: str, title: str, detail: str, action: str) -> None:
        if aid in fired_ids:
            return
        fired_ids.add(aid)
        anomalies.append({
            "id": aid,
            "severity": severity,  # "critical" | "warn" | "info"
            "tag": tag,
            "title": title,
            "detail": detail,
            "action": action,
        })

    # 1. 分红断供 / 大幅缩水（红利投资最致命异常）
    if div_halted or dy <= 0.01:
        last_txt = f"（上次现金分红报告期停留在 {latest_div_date}）" if latest_div_date else ""
        _add(
            "div_halt",
            "critical",
            "分红断供",
            "分红已中断 · 近 18 个月无现金派息",
            f"该股近 18 个月未实施新的现金分红{last_txt}，实得股息率已归零，不再满足红利股持续收息的基本前提。",
            "红利策略坚决回避已停发分红标的，需等公司重新恢复稳定年度派息后再纳入观察。",
        )
    elif div_yoy_pct is not None and div_yoy_pct <= -40.0:
        _add(
            "div_cut",
            "warn",
            "分红大降",
            f"年度每股分红较上年缩水 {abs(div_yoy_pct):.1f}%",
            f"最近完整财年每股现金分红同比大降 {abs(div_yoy_pct):.1f}%，反映盈利承压或派息意愿收缩。",
            "切勿拿历史高息印象做锚，按缩水后的最新分红重新测算实得股息率是否仍有吸引力。",
        )

    # 2. 上年全年亏损或本期亏损
    cur_loss = (np_yi is not None and np_yi < 0) or (roe < 0)
    prev_loss = (prev_ann_np is not None and prev_ann_np < 0) or (prev_ann_ded is not None and prev_ann_ded < 0)
    if cur_loss:
        np_txt = f"本期归母净利亏损 {_fmt_yi(np_yi, unit)}" if (np_yi is not None and np_yi < 0) else f"本期年化 ROE 为负（{roe:.1f}%）"
        _add(
            "prior_annual_loss",
            "critical",
            "本期亏损",
            "主营处于亏损状态 · 分红无源之水",
            f"{np_txt}，企业当前处于亏钱阶段，任何表面股息率都只是过去盈利的滞后残留。",
            "亏损企业随时可能停发分红，小白投资者直接回避，切勿因跌幅大或历史高息接飞刀。",
        )
    elif prev_loss:
        yr = prev_ann_year or "上年度"
        parts = []
        if prev_ann_np is not None and prev_ann_np < 0:
            parts.append(f"归母净利亏损 {_fmt_yi(prev_ann_np, unit)}")
        if prev_ann_ded is not None and prev_ann_ded < 0:
            parts.append(f"扣非净利亏损 {_fmt_yi(prev_ann_ded, unit)}")
        _add(
            "prior_annual_loss",
            "critical",
            "上年亏损",
            f"{yr}年报出现亏损 · 盈利根基脆弱",
            f"{yr}完整财年{'、'.join(parts)}；刚经历年度亏损的企业现金储备与分红连续性通常明显受损。",
            "即使本期账面看似扭亏或同比高增，也需至少观察 2–3 个季度稳定盈利与恢复派息后再做决定。",
        )

    # 3. 非经常性损益注水（扣非主业严重背离，如卖资产/炒股撑起假暴增）
    if (not is_hk) and (np_yi is not None and np_yi > 0) and (ded_np_yi is not None):
        non_rec_pct = (non_rec_ratio * 100.0) if non_rec_ratio is not None else 0.0
        if ded_np_yi <= 0:
            _add(
                "non_recurring_boost",
                "critical",
                "扣非亏损",
                "账面赚钱但主业扣非实为亏损",
                f"本期归母净利虽为 {_fmt_yi(np_yi, unit)}，但剔除一次性项目后的扣非净利亏损 {_fmt_yi(ded_np_yi, unit)}，盈利全靠政府补助、卖资产或投资收益硬撑。",
                "一次性横财明年不会再来，主业不赚钱的红利股极易在次年业绩变脸并削减分红，建议回避。",
            )
        elif non_rec_pct >= 45.0 or (profit_yoy >= 50.0 and ded_profit_yoy is not None and ded_profit_yoy <= -15.0):
            ded_yoy_txt = f"（扣非同比 {ded_profit_yoy:+.1f}%）" if ded_profit_yoy is not None else ""
            _add(
                "non_recurring_boost",
                "critical",
                "非经常注水",
                f"利润含水分 · 非经常损益占比 {non_rec_pct:.0f}%",
                f"本期归母净利 {_fmt_yi(np_yi, unit)}（同比 {profit_yoy:+.1f}%），但主业扣非净利仅 {_fmt_yi(ded_np_yi, unit)}{ded_yoy_txt}，近 {non_rec_pct:.0f}% 利润来自投资收益或资产处置等一次性项目。",
                "切勿被归母净利暴涨和虚高 ROE 迷惑！判断红利股必须看「扣非净利润」，一次性暴利大概率不可持续。",
            )

    # 4. 超低基数暴增幻觉（如兰花科创 +1268.8% / 恒源煤电 +390.2%）
    has_low_base = (
        (prior_same_np is not None and prior_same_np <= 0)
        or (prior_same_roe is not None and prior_same_roe < 2.0)
        or (roe < 5.0)
        or prev_loss
    )
    if profit_yoy >= 80.0 and has_low_base:
        sev = "critical" if (roe < 5.0 or (prior_same_np is not None and prior_same_np <= 0) or prev_loss) else "warn"
        base_parts = []
        if prior_same_np is not None:
            if prior_same_np <= 0:
                base_parts.append(f"去年同期亏损 {_fmt_yi(prior_same_np, unit)}")
            else:
                base_parts.append(f"去年同期仅微利 {_fmt_yi(prior_same_np, unit)}")
        elif prior_same_roe is not None and prior_same_roe < 2.0:
            base_parts.append(f"去年同期年化 ROE 仅 {prior_same_roe:.1f}%")
        if np_yi is not None:
            base_parts.append(f"本期实际净利 {_fmt_yi(np_yi, unit)}")
        base_parts.append(f"当前年化 ROE 仅 {roe:.1f}%")
        _add(
            "low_base_surge",
            sev,
            "低基数幻觉",
            f"净利同比 {profit_yoy:+.1f}% 系超低基数放大",
            f"{'，'.join(base_parts)}。因为去年基数接近零甚至为负，稍微赚一点钱在数学上就会算出几倍甚至十几倍的惊人增速，并非公司基本面爆发。",
            "遇到三位或四位数净利增速，务必先看「年化 ROE」和「上年盈亏」；ROE 仍低于 5% 说明盈利依然孱弱，不要追高。",
        )

    # 5. 营收下滑但净利暴涨背离（对缺乏扣非数据的港股如电能实业尤为关键！）
    if profit_yoy >= 40.0 and rev_yoy is not None and rev_yoy <= -5.0:
        sev = "critical" if (profit_yoy >= 150.0 and rev_yoy <= -10.0 and "non_recurring_boost" not in fired_ids) else "warn"
        _add(
            "rev_profit_diverge",
            sev,
            "营收背离",
            f"营收下滑 {rev_yoy:.1f}%，净利却暴涨 {profit_yoy:+.1f}%",
            f"生意总规模在收缩（营业收入同比 {rev_yoy:.1f}%），账面净利润却反向大涨 {profit_yoy:+.1f}%，通常是出售股权/资产、公允价值重估或一次性会计收益所致。",
            "主业没有同步增长的利润暴涨极难持续，点右上角 F10 核实是否存在一次性资产出售，勿将异常高利外推为长期盈利。",
        )

    # 6. 纸面富贵（经营现金流与利润或分红背离）
    if not is_bank and not div_halted:
        if ocf_to_profit is not None and ocf_to_profit < 0.50 and (np_yi is None or np_yi > 0):
            ocf_desc = (
                "本期经营现金流为负（主业还在净流出真金白银）"
                if ocf_to_profit < 0
                else f"经营现金流仅为账面净利润的 {ocf_to_profit:.2f} 倍（<0.5x），说明大量利润停留在应收账款或纸面估值中"
            )
            _add(
                "profit_cash_diverge",
                "warn",
                "现金流偏弱",
                "账面盈利与真实回款背离（纸面富贵）",
                f"{ocf_desc}；当前现金流对分红覆盖为 {cf_cov:.2f}x。",
                "红利股发的是真现金而不是账面利润，若连续两期收现比低，未来存在缩减分红风险。",
            )
        elif cf_cov < 1.0 and dy > 0.5:
            _add(
                "profit_cash_diverge",
                "warn",
                "现金流不足",
                f"经营现金流覆盖分红仅 {cf_cov:.2f}x（<1.0x）",
                f"主业实际赚进兜里的现金流不足以覆盖当年现金分红（安全线 ≥1.5x），可能需动用账面留存资金或举债派息。",
                "关注下期季报经营现金流能否回升至 1.2x 以上，谨慎重仓。",
            )

    # 7. 超低盈利能力（微利硬撑）
    roe_floor = 6.0 if is_bank else 5.0
    if 0.0 <= roe < roe_floor:
        _add(
            "weak_roe_trap",
            "warn",
            "盈利孱弱",
            f"年化 ROE 仅 {roe:.1f}% · 资本赚钱效率过低",
            f"股东净资产回报率不足 {roe_floor:.0f}%，接近或低于普通稳健理财收益，说明公司处于行业低谷或竞争力偏弱。",
            "长期高分红必须以扎实赚钱能力为前提，微利企业很难长期维持高派息。",
        )

    # 8. 透支老本 / 超额派息
    if (not is_bank) and (not div_halted) and (payout > 95.0 or (payout > 85.0 and cf_cov < 1.2)):
        _add(
            "overpay_anomaly",
            "warn",
            "超额派息",
            f"分红率高达 {payout:.1f}% · 存在透支留存风险",
            f"当年派息金额接近或超过全年净利润（健康带 25%–88%），叠加现金流覆盖 {cf_cov:.2f}x，属于“分光甚至吃老本”式分红。",
            "除非账上躺着巨额净现金且资本开支极低，否则超 100% 派息率难以连年复制。",
        )

    # 9. 异常高股息警报（市场往往在提前定价业绩下修）
    if (not div_halted) and (dy >= 8.0 or (is_hk and dy_pre >= 9.5)):
        dy_txt = f"税后 {dy:.2f}%（税前 {dy_pre:.2f}%）" if is_hk else f"{dy:.2f}%"
        _add(
            "extreme_dy_trap",
            "warn",
            "股息畸高",
            f"静态股息率达 {dy_txt} · 警惕高息陷阱",
            "A/H 市场极少存在无风险的 8%+ 超高股息，往往是股价持续阴跌叠加市场提前预期明年业绩或分红大幅缩水所致。",
            "切忌按静态股息率排名盲目买第一名，务必核查其行业景气度与最新单季利润是否已拐头向下。",
        )

    # 10. 业绩大幅滑坡 OR 真实高景气周期高点提示（区分“真高增”与“假异常”）
    if profit_yoy <= -25.0:
        sev = "critical" if profit_yoy <= -35.0 else "warn"
        _add(
            "profit_drop",
            sev,
            "业绩骤降",
            f"归母净利同比下滑 {profit_yoy:.1f}%",
            f"最新财报利润大幅回落 {abs(profit_yoy):.1f}%，当前静态股息率 {dy:.2f}% 反映的是过去盈利，来年分红金额大概率同步缩水。",
            "等业绩增速企稳收窄至 -10% 以内再评估左侧买点，避免“赚了股息亏了本金”。",
        )
    elif (
        profit_yoy >= 80.0
        and "low_base_surge" not in fired_ids
        and "non_recurring_boost" not in fired_ids
        and "rev_profit_diverge" not in fired_ids
        and "prior_annual_loss" not in fired_ids
    ):
        ded_txt = f"、扣非同比 {ded_profit_yoy:+.1f}%" if ded_profit_yoy is not None else ""
        rev_txt = f"、营收同比 {rev_yoy:+.1f}%" if rev_yoy is not None else ""
        _add(
            "cycle_high_surge",
            "info",
            "周期高景气",
            f"主业真实高增（{profit_yoy:+.1f}%）· 防周期高点外推",
            f"归母净利高增且有主业印证（年化 ROE {roe:.1f}%{ded_txt}{rev_txt}），并非低基数或财务注水；但高景气周期股盈利弹性极大。",
            "不要按景气顶点的翻倍利润外推永久股息，资源/周期龙头更适合在周期低谷而非景气沸点重仓。",
        )

    sev_rank = {"critical": 0, "warn": 1, "info": 2}
    anomalies.sort(key=lambda a: sev_rank.get(a["severity"], 9))
    return anomalies


def run_dividend_safety_audit(
    item: Dict[str, Any],
    sector_meta: Dict[str, Any],
    cn10y: float,
) -> Dict[str, Any]:
    """
    红利投资专属排雷体检引擎（银行/非金融双轨适配 + 十维异常雷达防误判联锁）
    - 3 项伪高息一票否决红灯（触发任一条 -> 得分置 0，严禁因表面高股息盲目抄底）
    - 6 项红利基本面要素（满 100 分，≥70 过关）
    - 10 维财报异常雷达（存在高危失真异常时自动触发评分联锁，杜绝“100分安全”误导）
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
    div_halted = bool(item.get("div_halted", False))

    anomalies = detect_financial_anomalies(item, sector_meta)
    crit_anomalies = [a for a in anomalies if a["severity"] == "critical"]
    warn_anomalies = [a for a in anomalies if a["severity"] == "warn"]

    # ---------------- 三项伪高息一票否决红灯 ----------------
    red_overpay = (not is_bank) and (not div_halted) and (payout > 105.0 and cf_cov < 1.05)
    red_cliff = profit_yoy < -35.0 or div_halted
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
                    "近期已暂停现金分红，当前无透支派息情形，但已失去红利收息资格。"
                    if div_halted
                    else (
                        f"银行股受资本充足率刚性监管，当前分红率 {payout:.1f}% 稳健合规，无透支分红风险。"
                        if is_bank
                        else (
                            f"当前分红率 {payout:.1f}%、现金流覆盖 {cf_cov:.2f}x，派息有真实经营现金流支撑。"
                            if cf_cov >= 1.2
                            else f"当前分红率 {payout:.1f}% 未超 105% 透支红线，但现金流覆盖仅 {cf_cov:.2f}x 偏低，须结合账面现金与下期回款持续观察。"
                        )
                    )
                )
            ),
        },
        {
            "id": "profit_cliff",
            "label": "分红断供/盈利断崖" if div_halted else "盈利断崖伪高息",
            "title": "分红中断或业绩断崖陷阱",
            "triggered": red_cliff,
            "reason": (
                f"近 18 个月未实施现金分红（上次派息停留在 {item.get('latest_div_date') or '较早财年'}），红利现金流已断供。"
                if div_halted
                else (
                    f"最新归母净利同比暴跌 {profit_yoy:.1f}%（<-35%），静态股息率 {dy:.2f}% 属过去盈利的滞后幻觉，来年分红大概率大幅缩水。"
                    if profit_yoy < -35.0
                    else f"最新归母净利同比 {profit_yoy:+.1f}%，未出现断崖式业绩崩塌。"
                )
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
    f2_pass = (roe >= 8.0 and profit_yoy >= -5.0) if is_bank else ((not div_halted) and cf_cov >= 1.50 and roe >= 5.0)
    f3_pass = (24.0 <= payout <= bank_payout_hi) if is_bank else ((not div_halted) and 25.0 <= payout <= 88.0)
    f4_pass = dy >= req_dy - 0.15
    f5_pass = (pb <= 1.05) if is_bank else (debt <= 70.0)
    f6_pass = (not div_halted) and (profit_yoy >= -10.0) and (dy >= 3.5) and (not any(a["id"] in ("prior_annual_loss", "non_recurring_boost") for a in crit_anomalies))

    dy_desc = (
        f"港股通实得税后股息率 {dy:.2f}%（税前 {dy_pre_tax:.2f}%，已自动扣 {int(round(tax_rate * 100))}% 港股通红利税）"
        if is_hk_stock and tax_rate > 0
        else ("近 18 个月无现金分红（当前股息率 0.00%）" if div_halted else f"当前股息率 {dy:.2f}%")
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
            "short_rule": "ROE≥8% 且净利稳健" if is_bank else "现金流覆盖≥1.5x 且 ROE≥5%",
            "weight": 18,
            "passed": f2_pass,
            "badge": f"ROE {roe:.1f}%" if is_bank else (f"{cf_cov:.2f}x" if roe >= 5.0 else f"ROE {roe:.1f}%"),
            "reason": (
                f"银行股采用 ROE 与净利增速双指标评估：当前 ROE {roe:.1f}%、净利同比 {profit_yoy:+.1f}%，{'核心盈利稳健' if f2_pass else '盈利质量偏弱，需留意息差与资产质量'}。"
                if is_bank
                else f"经营现金流对现金分红覆盖倍数约 {cf_cov:.2f}x（安全线 ≥1.5x），年化 ROE {roe:.1f}%（底线 ≥5%），{'真金白银回款与盈利能力双达标' if f2_pass else ('年化盈利能力过低（ROE < 5%）或已停息，暂不达标' if (roe < 5.0 or div_halted) else '现金流覆盖偏紧，分红弹性受限')}。"
            ),
        },
        {
            "id": "payout_health",
            "title": "股利支付率健康度",
            "short_rule": (f"银行 24%–{int(bank_payout_hi)}%" if is_bank else "健康区间 25%–88%"),
            "weight": 18,
            "passed": f3_pass,
            "badge": "停发" if div_halted else f"{payout:.0f}%",
            "reason": (
                f"当前分红率 {payout:.1f}%，{'处于银行稳健派息并兼顾内生资本补充的黄金区间' if f3_pass else '分红率偏离银行常规区间，需关注资本补充压力'}。"
                if is_bank
                else (
                    "近期已停发分红，分红率为 0%。"
                    if div_halted
                    else f"当前分红率 {payout:.1f}%，{'兼顾丰厚回馈与再投资留存，可持续性强' if f3_pass else ('分红率偏高，需警惕透支留存收益' if payout > 88 else '分红比例偏保守')}。"
                )
            ),
        },
        {
            "id": "guangfa_comp",
            "title": "广发波动风险补偿",
            "short_rule": f"股息率 ≥ 板块应有 {req_dy:.1f}%",
            "weight": 16,
            "passed": f4_pass,
            "badge": "达标" if f4_pass else f"差{req_dy - dy:.1f}%",
            "reason": f"按广发模型「应有股息率 ≈ 2.1 + 0.9×ROE标准差」，{item['sector']}板块应提供 ≥{req_dy:.1f}% 股息率；该股当前 {dy:.2f}%，{'充分补偿盈利波动风险' if f4_pass else '低于该行业波动补偿基准，宜等待更好买点'}。",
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
            "short_rule": "净利稳健、无重大亏损/注水且息率≥3.5%",
            "weight": 14,
            "passed": f6_pass,
            "badge": "财报异常" if any(a["id"] in ("prior_annual_loss", "non_recurring_boost", "div_halt") for a in crit_anomalies) else f"净利 {profit_yoy:+.1f}%",
            "reason": (
                f"检测到高危财报异常（{'、'.join(a['tag'] for a in crit_anomalies[:2])}），表面净利同比 {profit_yoy:+.1f}% 存在失真或持续性隐患，暂不判定为稳健延续。"
                if any(a["id"] in ("prior_annual_loss", "non_recurring_boost", "div_halt") for a in crit_anomalies)
                else f"入选高息池要求持续现金分红；结合最新净利同比 {profit_yoy:+.1f}% 与 {dy:.2f}% 股息率，{'具备跨周期持续复投能力' if f6_pass else '短期盈利或股息承压，建议观察下期财报'}。"
            ),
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
        pill = "分红断供 · 一票否决" if div_halted else "伪高息红灯 · 一票否决"
        verdict_title = "已停止分红或触发排雷红灯，严禁因表面指标抄底" if div_halted else "触发财务或业绩排雷红灯，严禁因高息抄底"
        anom_note = f"；同时检出财报异常（{'、'.join(a['tag'] for a in crit_anomalies[:3])}）" if crit_anomalies else ""
        verdict_advice = f"触发红灯（{'、'.join(red_labels)}）{anom_note}。请优先查看下方「财报异常提醒」并核实最新公告，切勿盲目接飞刀。"
    elif crit_anomalies:
        # 防误判联锁：存在高危财报失真（如上年亏损、低基数幻觉、非经常损益注水）时，强制封顶为「需留意」
        score = min(raw_score, 58)
        level = "warning"
        pill = "财报高危异常 · 勿轻信表象"
        verdict_title = f"检出 {len(crit_anomalies)} 项高危财报异常 · 已自动降级拦截"
        verdict_advice = f"核心异常：{'、'.join(a['title'] for a in crit_anomalies[:2])}。系统已自动拦截高分评价，请务必阅读下方「财报异常提醒」拆解内情后再决策。"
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

    max_anom_level = "critical" if crit_anomalies else ("warn" if warn_anomalies else ("info" if anomalies else "none"))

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
        "anomalies": anomalies,
        "anomaly_count": len(anomalies),
        "anomaly_critical_count": len(crit_anomalies),
        "anomaly_warn_count": len(warn_anomalies),
        "anomaly_max_level": max_anom_level,
        "anomaly_top_tag": anomalies[0]["tag"] if anomalies else "",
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
                if q.get("pos_52w") is not None:
                    item["pos_52w"] = q["pos_52w"]
                if q.get("gain_from_52w_low") is not None:
                    item["gain_from_52w_low"] = q["gain_from_52w_low"]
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
                for fk in (
                    "rev_yoy",
                    "np_yi",
                    "ded_np_yi",
                    "ded_profit_yoy",
                    "non_recurring_ratio",
                    "ocf_to_profit",
                    "prev_annual_year",
                    "prev_annual_np_yi",
                    "prev_annual_ded_np_yi",
                    "prev_annual_roe",
                    "prior_same_np_yi",
                    "prior_same_ded_np_yi",
                    "prior_same_roe",
                    "div_halted",
                    "div_yoy_pct",
                    "latest_div_date",
                    "div_event",
                    "sjkzr",
                    "top_holders",
                ):
                    if f10.get(fk) is not None:
                        item[fk] = f10[fk]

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
                    if f10.get("div_halted"):
                        # 明确已停发分红：严禁沿用板块默认股息率（修复兰花科创/开滦股份假高息隐患）
                        item["dividend_yield"] = 0.0
                        item["dy_pre_tax"] = 0.0
                        item["payout_ratio"] = 0.0
                        if not SUBSECTOR_META[item["sector"]]["is_financial"]:
                            item["cf_coverage"] = 0.0
                    else:
                        if f10.get("cf_coverage") is not None and not SUBSECTOR_META[item["sector"]]["is_financial"]:
                            item["cf_coverage"] = f10["cf_coverage"]
                        if f10.get("ttm_div_ps") and item["price"] > 0:
                            live_dy = round((f10["ttm_div_ps"] / item["price"]) * 100.0, 2)
                            if 0.0 <= live_dy <= 18.0:
                                item["dividend_yield"] = live_dy
                                item["dy_pre_tax"] = live_dy

    # 4. 对全部标的逐一运行红利排雷体检引擎 + 实控人企业属性识别
    enriched_items: List[Dict[str, Any]] = []
    sector_buckets: Dict[str, List[Dict[str, Any]]] = {name: [] for name in SUBSECTOR_META}
    safety_overview = {"safe": 0, "warning": 0, "danger": 0, "low_crowding_safe": 0, "anomalous": 0}
    ownership_overview = {"central_soe": 0, "local_soe": 0, "private": 0, "other": 0}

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

        div_event_out = None
        if isinstance(item.get("div_event"), dict):
            div_event_out = dict(item["div_event"])
            ps = _safe_float(div_event_out.get("per_share"))
            px = float(item["price"])
            if ps and ps > 0 and px > 0:
                div_event_out["single_dy"] = round((ps / px) * 100.0, 2)

        own = classify_ownership(item["code"], item.get("sjkzr"), item.get("top_holders"))
        ownership_overview[own["ownership_type"]] = ownership_overview.get(own["ownership_type"], 0) + 1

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
            "ownership_type": own["ownership_type"],
            "ownership_label": own["ownership_label"],
            "controller_name": own["controller_name"],
            "controller_note": own["controller_note"],
            "weight": round(float(item["weight"]), 2),
            "price": round(float(item["price"]), 2),
            "change_pct": round(float(item["change_pct"]), 2),
            "pos_52w": item.get("pos_52w"),
            "gain_from_52w_low": item.get("gain_from_52w_low"),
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
            "rev_yoy": item.get("rev_yoy"),
            "ded_profit_yoy": item.get("ded_profit_yoy"),
            "turnover_yi": round(float(item["turnover_yi"]), 2),
            "report_date": item["report_date"],
            "crowding": smeta["crowding"],
            "safety_score": audit["score"],
            "safety_level": audit["level"],
            "safety_pass": audit["pass_count"],
            "safety_red": audit["red_count"],
            "anomaly_count": audit["anomaly_count"],
            "anomaly_critical_count": audit["anomaly_critical_count"],
            "anomaly_max_level": audit["anomaly_max_level"],
            "anomaly_top_tag": audit["anomaly_top_tag"],
            "div_event": div_event_out,
            "audit": audit,
        }
        enriched_items.append(enriched)
        sector_buckets[sec_name].append(enriched)
        safety_overview[audit["level"]] += 1
        if audit["level"] == "safe" and smeta["crowding"] <= 40:
            safety_overview["low_crowding_safe"] += 1
        if audit["anomaly_critical_count"] > 0 or audit["anomaly_warn_count"] > 0:
            safety_overview["anomalous"] += 1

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
        "ownership_overview": ownership_overview,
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
