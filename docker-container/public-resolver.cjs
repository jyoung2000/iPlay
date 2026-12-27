'use strict';

const { spawn } = require('node:child_process');
const { toolEnv } = require('./access.cjs');

// A single resident anonymous extractor saves cold process startup. No queue:
// a foreground click never waits behind unrelated work. The regular helper
// remains available on contention or when this process cannot start.
function createPublicResolver(run = spawn, timeout = 25000) {
  let child, active, retryAt = 0;
  function start() {
    if (child || Date.now() < retryAt) return;
    const proc = run('/opt/tools/bin/python3', ['/app/resolve-public.py'], {
      env: toolEnv(), stdio: ['pipe','pipe','ignore'],
    });
    child = proc;
    function lost() {
      if (child !== proc) return;
      retryAt = Date.now() + 30000;
      close();
    }
    proc.on('error', lost);
    proc.once('close', lost);
    proc.stdin.on('error', lost);
    proc.stdout.on('error', lost);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      if (child !== proc || !active) return;
      active.buffer += chunk;
      if (active.buffer.length > 65536) return lost();
      if (!active.buffer.endsWith('\n')) return;
      let item;
      try { item = JSON.parse(active.buffer); } catch { return lost(); }
      if (!item || (!item.error && typeof item.url !== 'string')) return lost();
      active.finish(item);
    });
  }
  function close() {
    const previous = child;
    child = null;
    previous?.kill();
    active?.finish(null);
  }
  function lookup(url, signal) {
    if (active || signal.aborted || !/^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url)) return null;
    start();
    if (!child) return null;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        active.finish({error:'timeout'});
        close();
      }, timeout);
      signal.addEventListener('abort', close, {once:true});
      active = {buffer:'', finish(item) {
        clearTimeout(timer);
        signal.removeEventListener('abort', close);
        active = null;
        resolve(item);
      }};
      child.stdin.write(url+'\n');
    });
  }
  return {start,lookup,close};
}

// When discovery is resolving a different row, a tap can still use a
// resident helper. Start the second process only on actual contention.
function resolverPool() {
  const primary = createPublicResolver();
  const spare = createPublicResolver();
  return {
    start: primary.start,
    lookup: (url, signal) => primary.lookup(url, signal) ?? spare.lookup(url, signal),
    close() { primary.close(); spare.close(); },
  };
}

module.exports = {createPublicResolver, resolverPool};
