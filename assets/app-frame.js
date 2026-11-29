/* App 页面公共脚本：
   0) 入场门槛：没有通过 Discord 服务器验证就把页面退回 gate.html
   1) 暗黑模式：在 <head> 里就同步到 <html>，避免「先白后黑」闪一下
   2) 注入与主屏幕完全一致的字体 SiteFont
   3) 全局手机边框（与主屏幕共用 localStorage 的同一个开关 ios_phone_frame）
   4) 返回主屏幕的淡出过渡（与主屏幕的图标放大动画衔接） */
(function(){
  /* ---- 0. 入场门槛：App 页面同样要求已验证（gate.html 自己跳过） ---- */
  try{
    var _page = (location.pathname.split('/').pop() || '').toLowerCase();
    if (_page !== 'gate.html'){
      var SERVER_ID = '1523537256126746735';   /* 必须和 gate.html 的 GUILD_ID、index.html 的 SERVER_ID 一致 */
      var _gp = JSON.parse(localStorage.getItem('ios_gate_pass_v1') || 'null');
      var _ok = !!(_gp && _gp.t && _gp.t > Date.now() && _gp.guild === SERVER_ID);
      /* 服务端（Cloudflare Worker）模式下真正的门禁在 Worker，这里认它的 ios_gate Cookie */
      if (!_ok && document.cookie.indexOf('ios_gate=1') < 0){
        location.replace('../gate.html');
      }
    }
  }catch(e){}   /* localStorage 不可用时放行，避免把自己锁死在门外 */

  /* ---- 0.5 暗黑模式：尽量早，避免白屏闪烁 ---- */
  function isDark(){ try{ return localStorage.getItem('ios_dark_mode') === '1'; }catch(e){ return false; } }
  function syncDark(){
    var dk = isDark();
    try{
      document.documentElement.classList.toggle('dark', dk);
      document.documentElement.style.colorScheme = dk ? 'dark' : 'light';
      var tc = document.querySelector('meta[name="theme-color"]');
      if (tc) tc.setAttribute('content', dk ? '#000000' : '#ffffff');
    }catch(e){}
  }
  syncDark();
  /* 从别的页面切回来（含 bfcache 恢复）时再对一次，保证和主屏幕开关一致 */
  window.addEventListener('pageshow', syncDark);
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) syncDark(); });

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

  /* ---- 2. 返回主屏幕：先淡出再跳转（替代生硬的瞬间切换） ---- */
  function goHome(href){
    var reduce = false;
    try{ reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }catch(e){}
    if (reduce){ location.replace(href); return; }
    try{ document.documentElement.classList.add('leaving'); }catch(e){}
    setTimeout(function(){ location.replace(href); }, 200);
  }
  document.addEventListener('click', function(e){
    var t = e.target;
    var a = (t && t.closest) ? t.closest('a.back, a.homebar') : null;
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    goHome(a.getAttribute('href') || '../index.html');
  }, true);

  /* ---- 3. 手机边框 ---- */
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
      /* body 还没就绪时（head 里首次执行）直接读 CSS 里的 env 探测值，
         不依赖 DOM，避免“要刷新一下才出现刘海” */
      var probe = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--frm-st')) || 0;
      if (probe > 0){
        safeTop = Math.round(probe);
      } else if (document.body){
        var p = document.createElement('div');
        p.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;padding-top:env(safe-area-inset-top)';
        document.body.appendChild(p);
        safeTop = Math.round(parseFloat(getComputedStyle(p).paddingTop) || 0);
        p.remove();
      }
    }catch(e){}

    /* 刘海检测：有刘海时把顶部边框带加高为「刘海 + 34k」，
       让听筒/摄像头下移到刘海下方可见位置，而不是隐藏掉 */
    var notch = safeTop > 0;
    var fTop = notch ? (safeTop + 34 * k) : (58 * k);
    if (fTop < 58 * k) fTop = 58 * k;
    if (document.body) document.body.classList.remove('no-notch-hw');   /* 硬件始终显示 */

    var rs = root.style;
    rs.setProperty('--frm-k', k.toFixed(4) + 'px');
    rs.setProperty('--frm-top', fTop.toFixed(1) + 'px');
    rs.setProperty('--frm-side', (17 * k).toFixed(1) + 'px');
    rs.setProperty('--frm-bottom', (BOT * k).toFixed(1) + 'px');
    rs.setProperty('--frm-radius', '0px');   /* 直角 */
    root.classList.add('frame');

    /* 硬件 DOM：必须等 body 存在。之前在 <head> 里直接 appendChild 会报错，
       导致听筒/摄像头（刘海屏硬件）要等 resize 或 pageshow 才出现。 */
    injectDevice();
  }

  function injectDevice(){
    try{
      if (!document.body) return false;
      if (document.getElementById('device')) return true;
      var d = document.createElement('div');
      d.id = 'device';
      d.setAttribute('aria-hidden','true');
      d.innerHTML = '<div class="dev-bezel"></div><div class="dev-ear"></div><div class="dev-cam"></div><div class="dev-dot"></div><div class="dev-home"><i></i></div>';
      document.body.appendChild(d);
      return true;
    }catch(e){ return false; }
  }

  /* 立即跑一次（CSS 变量在 head 就能算，所以边框不会闪） */
  build();
  /* body 就绪后补插硬件，并把边框尺寸按最终视口再校一次 */
  if (document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', build, { once: true });
  }
  window.addEventListener('load', build);
  window.addEventListener('resize', build);
  window.addEventListener('orientationchange', function(){ setTimeout(build, 120); });
  /* 其它页面切换开关后，回到本页（含从 bfcache 返回）时同步一次 */
  window.addEventListener('pageshow', build);
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) build(); });
})();
