// run.mjs — entry point
//   node run.mjs            one auto tick (minute math decides lease vs cycle)
//   node run.mjs lease      renew the activity lease only
//   node run.mjs cycle      force one suspend/resume cycle
//   node run.mjs loop       run forever, one tick every TICK_SECONDS (default 60)

import { tick } from './keeper.mjs';

const arg = (process.argv[2] || 'auto').toLowerCase();

function describe(e) {
  const parts = [e.message];
  let c = e.cause;
  while (c) { parts.push([c.code, c.message].filter(Boolean).join(' ') || String(c)); c = c.cause; }
  return parts.join(' <- ');
}

if (arg === 'loop') {
  const everyMs = Math.max(15, Number(process.env.TICK_SECONDS || 60)) * 1000;
  console.log('keeper loop every ' + everyMs / 1000 + 's');
  const step = async () => {
    try { await tick(process.env); } catch (e) { console.error('tick failed: ' + e.message); }
    setTimeout(step, everyMs);
  };
  step();
} else {
  try {
    await tick(process.env, console.log, arg);
    process.exit(0);
  } catch (e) {
    console.error('tick failed: ' + describe(e));
    process.exit(1);
  }
}
