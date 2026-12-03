/* One video or audio at a time, for the listening quiz pages.
 *
 * Each page has one player: its own audio (<audio> in .aud) or a YouTube video. When it starts playing,
 * the player on any other quiz page open on this device (another tab or window) is paused, so only one
 * recording plays at a time. Audio and video pages share the same channel, so they pause each other too.
 *
 * How: the player's iframe needs ?enablejsapi=1. The page asks the player for its events (YouTube's
 * postMessage protocol, the one its IFrame API uses) and tells other pages through a BroadcastChannel
 * (localStorage on older browsers). If a player never answers, clicking into it counts as playing, and
 * the other page stops its video by reloading the player.
 */
(function () {
  'use strict';
  var me = Math.random().toString(36).slice(2);

  // Pages with their own audio player (<audio> in .aud): when it plays, tell the other pages;
  // when another page plays, pause it.
  var au = document.querySelector('.aud audio');
  if (au) {
    var abc = null;
    try { abc = new BroadcastChannel('quiz-video'); } catch (e) {}
    au.addEventListener('play', function () {
      var m = { from: me, at: Date.now() };
      if (abc) abc.postMessage(m);
      else { try { localStorage.setItem('quiz-video', JSON.stringify(m)); } catch (e) {} }
    });
    var other = function (m) { if (m && m.from !== me && !au.paused) au.pause(); };
    if (abc) abc.onmessage = function (e) { other(e.data); };
    else window.addEventListener('storage', function (e) {
      if (e.key !== 'quiz-video' || !e.newValue) return;
      try { other(JSON.parse(e.newValue)); } catch (x) {}
    });
    return;
  }

  var fr = document.querySelector('.vid iframe');
  if (!fr) return;
  var api = false;      // the player answers, so it can be paused
  var touched = false;  // the student has used this player

  function post(o) { try { fr.contentWindow.postMessage(JSON.stringify(o), '*'); } catch (e) {} }
  function listen() { post({ event: 'listening', id: 1, channel: 'widget' }); }
  function hello() {
    var n = 0;
    listen();
    var t = setInterval(function () { if (api || ++n > 40) clearInterval(t); else listen(); }, 250);
  }
  fr.addEventListener('load', hello);
  hello();

  window.addEventListener('message', function (e) {
    if (e.source !== fr.contentWindow) return;
    var d;
    try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (x) { return; }
    if (!d || typeof d.event !== 'string') return;
    api = true;
    var st = d.event === 'onStateChange' ? d.info
           : (d.event === 'infoDelivery' && d.info && typeof d.info.playerState === 'number') ? d.info.playerState : null;
    if (st === 1) { touched = true; announce(); }   // 1 = playing
  });

  // Backstop: a click into the player moves focus into it.
  window.addEventListener('blur', function () {
    setTimeout(function () { if (document.activeElement === fr) { touched = true; announce(); } }, 0);
  });

  var bc = null;
  try { bc = new BroadcastChannel('quiz-video'); } catch (e) {}
  var last = 0;
  function announce() {
    var now = Date.now();
    if (now - last < 400) return;
    last = now;
    var m = { from: me, at: now };
    if (bc) bc.postMessage(m);
    else { try { localStorage.setItem('quiz-video', JSON.stringify(m)); } catch (e) {} }
  }
  function stop() {
    if (api) post({ event: 'command', func: 'pauseVideo', args: [], id: 1, channel: 'widget' });
    else if (touched) { touched = false; fr.src = fr.src; }   // no answer from the player: reload it to stop it
  }
  function onOther(m) { if (m && m.from !== me) stop(); }
  if (bc) bc.onmessage = function (e) { onOther(e.data); };
  else window.addEventListener('storage', function (e) {
    if (e.key !== 'quiz-video' || !e.newValue) return;
    try { onOther(JSON.parse(e.newValue)); } catch (x) {}
  });
})();
