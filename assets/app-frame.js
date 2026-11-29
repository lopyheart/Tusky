/* App 页面公共脚本：
   1) 注入与主屏幕完全一致的字体 SiteFont
   2) 全局手机边框（与主屏幕共用 localStorage 的同一个开关 ios_phone_frame） */
(function(){
  /* ---- 1. 字体：与主屏幕同一个 @font-face 源 ---- */
  try{
    if (!document.getElementById('siteFontFace')){
      var u = 'https:' + '//' + 'img.baibai.cv' + '/f/ebnAsn/Fxye-%E5%BD%95%E7%9B%AE%E9%BB%91100.ttf';
      var css = '@font-face{font-family:"SiteFont";src:url("' + u + '") format("truetype");font-style:normal;font-weight:100 900;font-display:swap;}';
      var st = document.createElement('style');
      st.id = 'siteFontFace';
      st.textContent = css;
      document.head.appendChild(st);
    }
  }catch(e){}

  /* ---- 2. 手机边框 ---- */
  function frameOn(){ try{ return localStorage.getItem('ios_phone_frame') === '1'; }catch(e){ return false; } }

  function build(){
    var root = document.documentElement;
    if (!frameOn()){
      root.classList.remove('frame');
      var old = document.getElementById('device');
      if (old) old.remove();
      return;
    }
    var W = window.innerWidth  || 393;
    var H = window.innerHeight || 852;
    var BOT = 130;   /* 底部边框带（抬高 Home 键） */
    var k = Math.min(W / (440 + 34), H / (956 + 58 + BOT), 1);
    k = Math.max(0.5, Math.round(k * 10000) / 10000);

    /* 真机刘海高度（探测） */
    var safeTop = 0;
    try{
      var p = document.createElement('div');
      p.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;padding-top:env(safe-area-inset-top)';
      document.body.appendChild(p);
      safeTop = Math.round(parseFloat(getComputedStyle(p).paddingTop) || 0);
      p.remove();
    }catch(e){}

    /* 刘海检测：有刘海时把顶部边框带加高为「刘海 + 34k」，
       让听筒/摄像头下移到刘海下方可见位置，而不是隐藏掉 */
    var notch = safeTop > 0;
    var fTop = notch ? (safeTop + 34 * k) : (58 * k);
    if (fTop < 58 * k) fTop = 58 * k;
    document.body.classList.remove('no-notch-hw');   /* 硬件始终显示 */

    var rs = root.style;
    rs.setProperty('--frm-k', k.toFixed(4) + 'px');
    rs.setProperty('--frm-top', fTop.toFixed(1) + 'px');
    rs.setProperty('--frm-side', (17 * k).toFixed(1) + 'px');
    rs.setProperty('--frm-bottom', (BOT * k).toFixed(1) + 'px');
    rs.setProperty('--frm-radius', '0px');   /* 直角 */
    root.classList.add('frame');

    if (!document.getElementById('device')){
      var d = document.createElement('div');
      d.id = 'device';
      d.setAttribute('aria-hidden','true');
      d.innerHTML = '<div class="dev-bezel"></div><div class="dev-ear"></div><div class="dev-cam"></div><div class="dev-dot"></div><div class="dev-home"><i></i></div>';
      document.body.appendChild(d);
    }
  }

  build();
  window.addEventListener('resize', build);
  window.addEventListener('orientationchange', function(){ setTimeout(build, 120); });
  /* 其它页面切换开关后，回到本页（含从 bfcache 返回）时同步一次 */
  window.addEventListener('pageshow', build);
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) build(); });
})();
