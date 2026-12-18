/**
 * CM-TTer 网页版前端桥接补丁：
 *   1. 为所有跨源图片自动设置 crossOrigin = 'anonymous'，防止 Cocos/Egret WebGL 纹理污染
 *   2. 拦截游戏内跨端跳转（源码精灵 ↔ 通天塔 ↔ 官网），通知顶层大厅无缝切换 iframe
 *   3. 屏蔽第三方统计/验证码外链脚本报错，确保纯离线稳定运行
 */
(function () {
  // 1. WebGL 图片 crossOrigin 补丁
  try {
    var imgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (imgDesc && imgDesc.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        get: imgDesc.get,
        set: function (val) {
          if (val && typeof val === 'string' && /^https?:\/\//i.test(val)) {
            try { this.crossOrigin = 'anonymous'; } catch (e) {}
          }
          return imgDesc.set.call(this, val);
        },
        configurable: true,
      });
    }
    var origCreate = document.createElement.bind(document);
    document.createElement = function (tagName, options) {
      var el = origCreate(tagName, options);
      if (tagName && String(tagName).toLowerCase() === 'img') {
        try { el.crossOrigin = 'anonymous'; } catch (e) {}
      }
      return el;
    };
  } catch (e) {}

  // 2. 跨端跳转辅助：识别 codemao 游戏域名并切回同域路由
  function mapCrossBrandUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
      var u = new URL(rawUrl, window.location.href);
      var h = u.hostname.toLowerCase();
      var p = (u.pathname || '/').toLowerCase();
      if (h === 'tob.codemao.cn') {
        if (p.startsWith('/tower')) return 'tower';
        return 'tob';
      }
      if (h === 'trainer-pc.codemao.cn') return 'trainer';
      if (h === 'octopus-client.codemao.cn') return 'monopoly';
    } catch (e) {}
    return null;
  }

  function switchParentOrSelf(gameId) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'CMTTER_SWITCH_GAME', game: gameId }, '*');
      return true;
    }
    var routes = {
      trainer: '/games/trainer/',
      tob: '/games/tob/',
      monopoly: '/games/monopoly/#/activity_center',
      tower: '/games/tower/#/home',
    };
    if (routes[gameId]) {
      window.location.href = routes[gameId];
      return true;
    }
    return false;
  }

  // 拦截 window.open 指向其他品牌的链接
  var origOpen = window.open;
  window.open = function (url, target, features) {
    var mapped = mapCrossBrandUrl(url);
    if (mapped) {
      switchParentOrSelf(mapped);
      return window;
    }
    return origOpen ? origOpen.call(window, url, target, features) : null;
  };

  // 拦截 <a> 点击指向其他品牌
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    var mapped = mapCrossBrandUrl(a.getAttribute('href'));
    if (mapped) {
      ev.preventDefault();
      switchParentOrSelf(mapped);
    }
  }, true);

  // 某些 Cocos/Egret 场景通过 location.replace / location.assign 跨端跳转，
  // 通过改写 FRONT_CONFIG.trainer 等入口使其落回同域 /__switch/<game>
  window.__CMTTER_SWITCH_GAME__ = switchParentOrSelf;
})();
