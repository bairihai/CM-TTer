/**
 * 游戏窗口的 preload 脚本
 *
 * 参考油猴脚本 Fake Date with Controls 的实现方式：
 *   1. 用 timeDifference（偏移量）而非固定时间戳，让时间持续流动
 *   2. 覆盖 performance.now() 和 performance.timeOrigin（防沉迷系统常用）
 *   3. 正确的 prototype 链 + Symbol.species
 *
 * 配置通过 process.env.CM_VTIME_* 传入：
 *   CM_VTIME_ENABLE  = '1' 或 '0'
 *   CM_VTIME_TARGET  = ISO 字符串（mode=fixed 时使用）
 *   CM_VTIME_MODE    = 'fixed' | 'next-sunday-2030'
 */

(function () {
  const enable = process.env.CM_VTIME_ENABLE === '1';
  if (!enable) {
    console.log('[cm-vtime] 未启用虚拟时间');
    return;
  }

  const mode = process.env.CM_VTIME_MODE || 'next-sunday-2030';
  const targetIso = process.env.CM_VTIME_TARGET || '';

  const OriginalDate = Date;

  // 计算目标时间戳
  function getFakeTimestamp() {
    if (mode === 'fixed' && targetIso) {
      return new OriginalDate(targetIso).getTime();
    }
    // next-sunday-2030: 永远是"下一个周日 20:30"
    const now = new OriginalDate();
    const day = now.getDay(); // 0=周日
    const hour = now.getHours();
    const min = now.getMinutes();
    let days;
    if (day === 0) {
      if (hour < 20 || (hour === 20 && min < 30)) days = 0;
      else days = 7;
    } else {
      days = 7 - day;
    }
    const target = new OriginalDate(now.getFullYear(), now.getMonth(), now.getDate() + days, 20, 30, 0, 0);
    return target.getTime();
  }

  const fakeTimestamp = getFakeTimestamp();
  const baseTime = OriginalDate.now(); // 脚本加载时的真实时间
  // 偏移量：之后每次 Date.now() = OriginalDate.now() + timeDifference
  const timeDifference = fakeTimestamp - baseTime;

  // --- 替换 Date 构造器（照抄油猴脚本） ---
  function FakeDate(...args) {
    if (args.length === 0) {
      return new OriginalDate(OriginalDate.now() + timeDifference);
    }
    return new OriginalDate(...args);
  }

  FakeDate.now = function () {
    return OriginalDate.now() + timeDifference;
  };
  FakeDate.parse = OriginalDate.parse;
  FakeDate.UTC = OriginalDate.UTC;
  FakeDate.prototype = OriginalDate.prototype;
  FakeDate.toString = function () { return OriginalDate.toString(); };
  FakeDate[Symbol.species] = OriginalDate;

  // 覆盖全局 Date
  window.Date = FakeDate;
  try { globalThis.Date = FakeDate; } catch (e) {}

  // --- 覆盖 performance.now() 和 timeOrigin（油猴脚本的关键，防沉迷系统常用） ---
  if (window.performance && window.performance.now) {
    const originalNow = window.performance.now.bind(window.performance);
    const perfTimeOrigin = performance.timeOrigin || 0;

    window.performance.now = function () {
      return originalNow() + timeDifference;
    };

    if ('timeOrigin' in window.performance) {
      Object.defineProperty(window.performance, 'timeOrigin', {
        get: function () {
          return perfTimeOrigin + timeDifference;
        },
        configurable: true,
      });
    }
  }

  // --- 暴露全局标记供 DevTools 验证 ---
  const previewTime = new OriginalDate(OriginalDate.now() + timeDifference);
  window.__CM_VTIME__ = {
    enabled: true,
    mode: mode,
    target: targetIso,
    timeDifference: timeDifference,
    preview: {
      timeStr: previewTime.toLocaleString('zh-CN'),
      timestamp: previewTime.getTime(),
    },
    current: function () { return new OriginalDate(OriginalDate.now() + timeDifference); },
  };

  console.log('[cm-vtime] 虚拟时间已启用');
  console.log('[cm-vtime] mode=' + mode + ', target=' + targetIso);
  console.log('[cm-vtime] timeDifference=' + timeDifference + 'ms (' + (timeDifference / 86400000).toFixed(2) + ' 天)');
  console.log('[cm-vtime] 当前虚拟时间: ' + previewTime.toLocaleString('zh-CN'));
  console.log('[cm-vtime] Date.now() = ' + Date.now());
  console.log('[cm-vtime] performance.now() = ' + (window.performance ? window.performance.now() : 'N/A'));
})();
