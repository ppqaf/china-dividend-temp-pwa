/**
 * 中国红利指数温度仪表盘 - 统一苹果动效语言内核 (DividendMotion)
 * ============================================================
 * 单一曲线、单一节奏、全链路可打断、尊重 prefers-reduced-motion、零重排满帧。
 */
(function (global) {
  'use strict';

  const activeTweens = new Map();
  const reducedMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function prefersReduced() {
    return Boolean(reducedMQ && reducedMQ.matches);
  }

  // 与 CSS --ease-spring 匹配的苹果丝滑减速曲线 (fast launch, velvet settle, zero overshoot)
  function easeSpring(t) {
    return 1 - Math.pow(1 - t, 3.6);
  }

  /**
   * 可打断数值补间：若同一 key 正在动画，从当前中间值无缝接续，绝不回跳或闪烁。
   */
  function tween(key, from, to, duration, onUpdate, onDone) {
    const existing = activeTweens.get(key);
    let startVal = from;
    if (existing) {
      cancelAnimationFrame(existing.rafId);
      if (typeof existing.current === 'number' && Number.isFinite(existing.current)) {
        startVal = existing.current;
      }
      activeTweens.delete(key);
    }

    if (prefersReduced() || duration <= 0 || Math.abs(to - startVal) < 1e-4) {
      onUpdate(to);
      if (onDone) onDone();
      return;
    }

    const startTime = performance.now();
    const record = { rafId: 0, current: startVal };

    function frame(now) {
      const elapsed = now - startTime;
      const p = Math.min(1, elapsed / duration);
      const val = startVal + (to - startVal) * easeSpring(p);
      record.current = val;
      onUpdate(val);
      if (p < 1) {
        record.rafId = requestAnimationFrame(frame);
      } else {
        activeTweens.delete(key);
        onUpdate(to);
        if (onDone) onDone();
      }
    }

    record.rafId = requestAnimationFrame(frame);
    activeTweens.set(key, record);
  }

  function cancelTween(key) {
    const existing = activeTweens.get(key);
    if (existing) {
      cancelAnimationFrame(existing.rafId);
      activeTweens.delete(key);
    }
  }

  /**
   * iOS 分段控件共享滑动滑块（仅动 transform，零重排）
   */
  function syncSegmentedThumb(container, immediate = false) {
    if (!container) return;
    const activeBtn = container.querySelector('.seg-btn.active, .sheet-tab.active');
    if (!activeBtn) return;

    let thumb = container.querySelector(':scope > .seg-thumb');
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'seg-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      container.insertBefore(thumb, container.firstChild);
    }

    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    const height = activeBtn.offsetHeight;
    const top = activeBtn.offsetTop;

    if (width <= 0) return;

    if (immediate || prefersReduced()) {
      thumb.style.transition = 'none';
      thumb.style.width = width + 'px';
      thumb.style.height = height + 'px';
      thumb.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      // Force style flush once so subsequent clicks animate cleanly
      void thumb.offsetWidth;
      thumb.style.transition = '';
    } else {
      thumb.style.width = width + 'px';
      thumb.style.height = height + 'px';
      thumb.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }
  }

  /**
   * 底部 5 Tab 栏共享滑动指示胶囊
   */
  function syncTabIndicator(tabBar, immediate = false) {
    if (!tabBar) return;
    const activeTab = tabBar.querySelector('.tab-item.active');
    if (!activeTab) return;

    let pill = tabBar.querySelector(':scope > .tab-active-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'tab-active-pill';
      pill.setAttribute('aria-hidden', 'true');
      tabBar.insertBefore(pill, tabBar.firstChild);
    }

    const pillW = Math.min(54, Math.max(40, activeTab.offsetWidth - 14));
    const x = activeTab.offsetLeft + (activeTab.offsetWidth - pillW) / 2;

    if (immediate || prefersReduced()) {
      pill.style.transition = 'none';
      pill.style.width = pillW + 'px';
      pill.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
      void pill.offsetWidth;
      pill.style.transition = '';
    } else {
      pill.style.width = pillW + 'px';
      pill.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
    }
  }

  /**
   * 底部抽屉跟手下拉关闭（1:1 指随、向上微阻尼、快速轻拂关闭、未达阈值丝滑回弹）
   */
  function bindSheetSwipe(backdrop, sheet, onDismiss) {
    if (!backdrop || !sheet || sheet._swipeBound) return;
    sheet._swipeBound = true;

    let dragging = false;
    let startY = 0;
    let startTime = 0;
    let currentDy = 0;

    function canStartDrag(target) {
      if (target.closest('.sheet-handle, .sheet-header')) return true;
      const body = sheet.querySelector('.sheet-body');
      return body && body.scrollTop <= 0 && !target.closest('input, select, textarea, button, a, label');
    }

    function onStart(clientY, target) {
      if (!canStartDrag(target)) return;
      dragging = true;
      startY = clientY;
      startTime = performance.now();
      currentDy = 0;
      sheet.classList.add('is-dragging');
      backdrop.classList.add('is-dragging');
    }

    function onMove(clientY) {
      if (!dragging) return;
      const raw = clientY - startY;
      // 向下 1:1 跟手；向上给予苹果式轻微橡皮筋阻尼
      const dy = raw >= 0 ? raw : -Math.pow(Math.abs(raw), 0.62);
      currentDy = dy;
      sheet.style.transform = `translate3d(0, ${dy.toFixed(1)}px, 0)`;
      const fade = Math.max(0, Math.min(1, 1 - Math.max(0, dy) / 360));
      backdrop.style.setProperty('--backdrop-alpha', fade.toFixed(3));
    }

    function onEnd() {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('is-dragging');
      backdrop.classList.remove('is-dragging');
      backdrop.style.removeProperty('--backdrop-alpha');

      const dt = Math.max(16, performance.now() - startTime);
      const velocity = currentDy / dt; // px/ms

      if (currentDy > 95 || (currentDy > 36 && velocity > 0.45)) {
        sheet.style.transform = '';
        onDismiss();
      } else {
        sheet.style.transform = '';
      }
    }

    sheet.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) onStart(e.touches[0].clientY, e.target);
    }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
      if (dragging && e.touches.length === 1) onMove(e.touches[0].clientY);
    }, { passive: true });
    sheet.addEventListener('touchend', onEnd, { passive: true });
    sheet.addEventListener('touchcancel', onEnd, { passive: true });

    // 桌面端同样支持鼠标拖动手柄下滑关闭
    sheet.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button === 0 && e.target.closest('.sheet-handle, .sheet-header')) {
        onStart(e.clientY, e.target);
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (dragging && e.pointerType === 'mouse') onMove(e.clientY);
    });
    window.addEventListener('pointerup', (e) => {
      if (dragging && e.pointerType === 'mouse') onEnd();
    });
  }

  /**
   * 刷新按钮完成瞬间平滑过渡为「✓」确认勾，再柔和恢复刷新图标
   */
  const REFRESH_SVG =
    '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>';
  const CHECK_SVG =
    '<path class="check-draw" d="M5 12.5l4.5 4.5L19 7.5"/>';

  function flashRefreshSuccess(btn) {
    if (!btn) return;
    const svg = btn.querySelector('svg');
    if (!svg) return;
    clearTimeout(btn._checkTimer);
    btn.classList.remove('spinning');
    btn.classList.add('is-done');
    svg.innerHTML = CHECK_SVG;

    btn._checkTimer = setTimeout(() => {
      btn.classList.remove('is-done');
      svg.innerHTML = REFRESH_SVG;
    }, 850);
  }

  /**
   * 主题切换柔和过渡，结束后自动卸载过渡类，不污染交互动画
   */
  let themeTimer = null;
  function withThemeTransition(applyFn) {
    if (prefersReduced()) {
      applyFn();
      return;
    }
    const root = document.documentElement;
    root.classList.add('theme-transitioning');
    applyFn();
    clearTimeout(themeTimer);
    themeTimer = setTimeout(() => root.classList.remove('theme-transitioning'), 280);
  }

  /**
   * rAF 合并节流器：确保高频拖动/滑动每帧最多绘制一次
   */
  function rafThrottle(fn) {
    let scheduled = false;
    let lastArgs = null;
    return function (...args) {
      lastArgs = args;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        fn.apply(this, lastArgs);
      });
    };
  }

  global.DividendMotion = {
    prefersReduced,
    easeSpring,
    tween,
    cancelTween,
    syncSegmentedThumb,
    syncTabIndicator,
    bindSheetSwipe,
    flashRefreshSuccess,
    withThemeTransition,
    rafThrottle,
  };
})(window);
