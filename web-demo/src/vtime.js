/**
 * CM-TTer 网页版虚拟时间脚本（浏览器端绕过防沉迷限制）
 * 默认锁定在「下一个周日 20:30」并随真实时间自然流动。
 */
(function () {
  if (window.__CM_VTIME__) return;
  const OriginalDate = Date;

  function getNextSunday2030() {
    const now = new OriginalDate();
    const day = now.getDay();
    const hour = now.getHours();
    const min = now.getMinutes();
    let days;
    if (day === 0) {
      days = (hour < 20 || (hour === 20 && min < 30)) ? 0 : 7;
    } else {
      days = 7 - day;
    }
    return new OriginalDate(now.getFullYear(), now.getMonth(), now.getDate() + days, 20, 30, 0, 0).getTime();
  }

  const fakeTimestamp = getNextSunday2030();
  const baseTime = OriginalDate.now();
  const timeDifference = fakeTimestamp - baseTime;

  function FakeDate(...args) {
    if (args.length === 0) {
      return new OriginalDate(OriginalDate.now() + timeDifference);
    }
    return new OriginalDate(...args);
  }
  FakeDate.now = function () { return OriginalDate.now() + timeDifference; };
  FakeDate.parse = OriginalDate.parse;
  FakeDate.UTC = OriginalDate.UTC;
  FakeDate.prototype = OriginalDate.prototype;
  FakeDate.toString = function () { return OriginalDate.toString(); };
  FakeDate[Symbol.species] = OriginalDate;

  window.Date = FakeDate;
  try { globalThis.Date = FakeDate; } catch (e) {}

  if (window.performance && window.performance.now) {
    const originalNow = window.performance.now.bind(window.performance);
    const perfTimeOrigin = performance.timeOrigin || 0;
    window.performance.now = function () { return originalNow() + timeDifference; };
    if ('timeOrigin' in window.performance) {
      try {
        Object.defineProperty(window.performance, 'timeOrigin', {
          get: function () { return perfTimeOrigin + timeDifference; },
          configurable: true,
        });
      } catch (e) {}
    }
  }

  window.__CM_VTIME__ = {
    enabled: true,
    timeDifference,
    current: () => new OriginalDate(OriginalDate.now() + timeDifference),
  };
})();
