'use strict';
(() => {
  const field = id => document.getElementById(id);
  const run = field('run'), stop = field('stop'), copy = field('copy');
  const result = field('result'), manual = field('manual');
  const seconds = n => n.toFixed(1) + ' s';
  const show = (id, text) => { field(id).textContent = text; };
  const playlist = '/apple-check/queue.m3u8';
  let test;

  const retry = field('retry');
  // Keep each stage in memory until acknowledged, including the final verdict.
  // Native playback never waits for the reporting request or its retry timer.
  function snapshot(t) {
    const ms = value => Math.min(37000, Math.max(0,Math.round((value || 0)*1000)));
    return {run:t.run,device:t.device,hiddenMs:Math.min(86400000,Math.round(t.wall*1000)),
      advancedMs:ms(t.advance),transitions:t.crossed,mediaError:t.error,clockMs:ms(t.audio.currentTime),
      ready:t.audio.readyState || 0,network:t.audio.networkState || 0};
  }

  async function send(t, entry) {
    const headers = {'Content-Type':'application/json','X-jPlay':'apple-check'};
    if (t.session) headers['X-jPlay-Page'] = t.session;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let deadline;
    const timeout = new Promise((_,reject) => {
      deadline = setTimeout(() => {
        reject(new Error('Timed out'));
        if (controller) controller.abort();
      },6000);
    });
    try {
      // A same-origin POST needs an Origin even on browsers that suppress
      // referrers. Do not follow a proxy redirect or send credentials off site.
      const upload = async () => {
        const res = await fetch('/apple-check/report',{method:'POST',credentials:'same-origin',
          referrerPolicy:'same-origin',redirect:'error',cache:'no-store',headers,body:entry.body,
          signal:controller ? controller.signal : undefined,keepalive:!!document.hidden});
        if (!res.ok) throw Object.assign(new Error(),{status:res.status});
        const {session} = await res.json();
        if (!session || (t.session && session!==t.session)) throw Object.assign(new Error(),{status:409});
        return session;
      };
      t.session = await Promise.race([upload(),timeout]);
    } finally { clearTimeout(deadline); }
  }

  async function flush(t) {
    if (t.sending || t.conflict || !t.pending.length) return;
    clearTimeout(t.timer);
    t.sending = true;
    try {
      while (t.pending.length) {
        const entry=t.pending[0];
        await send(t,entry);
        t.pending.shift();
        t.attempts=0;
        t.sentStage=entry.stage;
        t.delivery='recorded';
        if (t===test) {
          retry.hidden=true;
          show('report','Recorded in Admin logs · '+entry.stage);
        }
      }
    } catch (error) {
      t.delivery=error.status ? 'HTTP '+error.status : error.message==='Timed out' ? 'Timed out' : 'Network error';
      t.conflict=error.status===409 || error.status===401;
      if (t!==test) return;
      const transient=!error.status || error.status>=500 || error.status===429;
      const backoff=[900,2500,6000][t.attempts++];
      if (transient && backoff && !document.hidden) t.timer=setTimeout(()=>flush(t),backoff);
      retry.hidden=t.conflict;
      show('report','Could not send · '+t.delivery+'. '+(t.conflict
        ? 'Session changed. Copy the report or reload to start a new test.'
        : 'You can copy this report even when offline.'));
    } finally { t.sending=false; }
  }

  function report(t,stage) {
    if (t.sent.has(stage) || t.complete) return;
    t.sent.add(stage);
    t.stage=stage;
    if (!['started','playing','hidden','stalled'].includes(stage)) t.complete=true;
    t.pending.push({stage,body:JSON.stringify({stage,...snapshot(t)})});
    // Defer just the network work until after play() in the same tap.
    Promise.resolve().then(()=>flush(t));
  }
  function resend(){
    if (test && !document.hidden && test.pending.length && !test.conflict) {
      test.attempts=0;
      flush(test);
    }
  }
  retry.onclick=resend;
  window.addEventListener('online',resend);
  window.addEventListener('pageshow',resend);

  function paint(t) {
    const time = t.audio.currentTime || 0;
    show('clock', '0:' + String(Math.floor(time)).padStart(2, '0'));
    field('elapsed').value = time;
    show('wall', seconds(t.wall));
    show('advance', seconds(t.advance));
    show('crossed', t.crossed + ' of 2');
    show('samples', t.samples);
    show('interruptions', t.pauses + ' / ' + t.seeks);
    show('error', t.error || 'None');
    show('media', ['No data','Metadata','Current frame','Buffered','Ready'][t.audio.readyState||0]+
      ' · '+['Empty','Idle','Loading','No source'][t.audio.networkState||0]);
  }

  // Measure one uninterrupted interval. Never sum multiple short visits or
  // use a JavaScript timer as evidence that the media clock kept moving.
  function sample(t, update) {
    if (!t.start || t.returned) return;
    const time = t.audio.currentTime || 0;
    t.wall = Math.max(0, (Date.now() - t.start.at) / 1000);
    t.advance = Math.max(0, time - t.start.position);
    t.crossed = [12, 24].filter(s => t.start.position < s && time >= s).length;
    if (update && time > t.last) t.samples++;
    t.last = time;
  }

  function verdict(t) {
    if (t.failed || t.aborted) return;
    let stage = 'inconclusive';
    if (t.pauses || t.seeks) {
      stage = 'interrupted';
      result.textContent = 'Interrupted by a pause or seek. Run again without using the playback controls.';
    } else if (!t.start || t.wall < 20) {
      result.textContent = 'Inconclusive. Run again and lock the screen for 25 seconds as soon as the clock starts.';
    } else if (t.advance > t.wall + 1) {
      result.textContent = 'Inconclusive. The media clock jumped ahead of elapsed time.';
    } else if (t.advance >= 20 && t.crossed === 2) {
      stage = 'passed';
      result.textContent = t.samples
        ? 'Pass. The clock advanced across both transitions while the page was hidden.'
        : 'Pass based on the clock before and after hiding. Safari sent no advancing updates while hidden.';
    } else if (t.start.position >= 12) {
      result.textContent = 'Inconclusive. The first transition had already passed. Lock the screen earlier on the next run.';
    } else {
      stage = 'failed';
      result.textContent = 'The hidden clock check did not pass. You can copy the counts to share the result.';
    }
    if (t.returned || (t.finished && !document.hidden)) report(t,stage);
  }

  function visibility() {
    show('visibility', document.hidden ? 'Hidden' : 'Visible');
    const t = test;
    if (!t || t.returned || t.aborted || t.failed) return;
    if (document.hidden && !t.start && !t.finished) {
      t.last = t.audio.currentTime || 0;
      t.start = { at: Date.now(), position: t.last };
      report(t,'hidden');
    } else if (!document.hidden && t.start) {
      sample(t, false);
      t.returned = true;
      paint(t);
      verdict(t);
    }
  }
  document.addEventListener('visibilitychange', () => { visibility(); resend(); });
  window.addEventListener('pageshow', visibility);
  visibility();

  function release() {
    if (!test) return;
    const t = test;
    report(t,'stopped');
    t.aborted = true;
    t.audio.pause();
    t.audio.removeAttribute('src');
    t.audio.load();
    stop.disabled = true;
  }
  stop.onclick = () => {
    release();
    show('player', 'Stopped');
    if (!test.returned) result.textContent = 'Stopped before a result was available.';
  };

  run.onclick = () => {
    release();
    const audio = new Audio();
    const id = new Uint32Array(1);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(id);
    else id[0]=Math.floor(Math.random()*4294967296);
    const nav = window.navigator || {};
    const device = /iPad/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints>1)
      ? 'iPad' : /iPhone/.test(nav.userAgent) ? 'iPhone' : 'Other';
    const t = test = {audio, pauses:0, seeks:0, samples:0, wall:0, advance:0, crossed:0, error:0, blocked:0,
      sent:new Set(),pending:[],attempts:0,delivery:'pending',run:id[0].toString(16).padStart(8,'0'),device};
    show('code',t.run);
    retry.hidden=true;
    show('report','Sending test results to Admin logs…');
    const current = () => t === test && !t.aborted && !t.finished;
    const fail = error => {
      if (!current()) return;
      sample(t, false);
      t.failed = true;
      t.error = audio.error && audio.error.code || 0;
      t.blocked = Number(!!error && error.name === 'NotAllowedError');
      report(t,t.blocked?'blocked':'failed');
      t.finished = true;
      stop.disabled = true;
      paint(t);
      show('player', 'Unable to start or continue');
      result.textContent = t.blocked
        ? 'Safari blocked playback. Tap Run again to allow it.'
        : 'The playlist could not play. Try the direct playlist link below or run again.';
    };
    audio.preload = 'none';
    audio.setAttribute('playsinline', '');
    audio.onplaying = () => {
      if (!current()) return;
      show('player', 'Playing');
      report(t,'playing');
      if (!t.start) result.textContent = 'Lock the screen now for 25 seconds.';
    };
    audio.onwaiting = () => { if (current()) show('player', 'Buffering'); };
    audio.onpause = () => {
      if (!current() || audio.ended) return;
      t.pauses++;
      show('player', 'Paused');
      paint(t);
      verdict(t);
    };
    audio.onseeking = () => { if (current()) { t.seeks++; paint(t); verdict(t); } };
    audio.ontimeupdate = () => {
      if (!current()) return;
      if (document.hidden) sample(t, true);
      else if (t.start && !t.returned) visibility();
      paint(t);
    };
    audio.onended = () => {
      if (!current()) return;
      t.finished = true;
      stop.disabled = true;
      show('player', 'Finished');
      if (document.hidden) sample(t, false);
      else { visibility(); verdict(t); }
      paint(t);
    };
    audio.onerror = fail;
    manual.hidden = true;
    show('notice', '');
    paint(t);
    stop.disabled = copy.disabled = false;
    run.textContent = 'Run again';
    show('player', 'Starting');
    result.textContent = 'Wait for the clock to start.';
    // Start the native player in the tap, without awaiting any network calls.
    audio.src = playlist+'?run='+t.run;
    report(t,'started');
    try {
      const playback=audio.play();
      if(playback && playback.catch) playback.catch(fail);
    } catch (error) { fail(error); }
    setTimeout(() => {
      if (current() && !t.pauses && !(audio.currentTime>=1)) {
        report(t,'stalled');
        paint(t);
        show('player','Waiting for audio');
        result.textContent='The clock is still at 0:00. Keep this screen open and tap Copy report.';
      }
    },8000);
  };
  copy.onclick = async () => {
    const t = test;
    const text = JSON.stringify({
      ...snapshot(t),stage:t.stage,delivery:t.delivery,lastRecorded:t.sentStage||'none',
      hiddenUpdates:t.samples,pauses:t.pauses,seeks:t.seeks,failed:Number(!!t.failed),blocked:t.blocked,
    });
    try {
      await navigator.clipboard.writeText(text);
      if (test === t) show('notice', 'Copied');
    } catch {
      if (test !== t) return;
      manual.value = text;
      manual.hidden = false;
      manual.focus();
      manual.select();
      show('notice', 'Select and copy below.');
    }
  };
  const probe = new Audio();
  if (probe.canPlayType('application/vnd.apple.mpegurl') || probe.canPlayType('application/x-mpegURL')) {
    run.disabled = false;
    result.textContent = 'Waiting for the test to start.';
  } else {
    show('player', 'Native HLS unavailable');
    result.textContent = 'Open this test in Safari on your iPhone or iPad.';
  }
})();
