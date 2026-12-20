// keeper.mjs — InstaBox keep-alive + run cycler (module; entry point is run.mjs)
//
// Two platform limits are in play on the free plan:
//   1. idle pause — 30 min with no use.  Beaten by an activity lease renewed from outside.
//   2. max run    — a run starts at 120 min and pauses when it ends.  Leases do NOT extend it.
//      Beaten by a MANUAL suspend/resume: the docs say the cooldown count "starts over when a
//      run ends with no cooldown owed (an idle pause, or you pause or stop the machine)".
//      A manual pause keeps memory and processes, so the bot never restarts.
//
// env: INSTABOX_API_KEY (ibk_...), MACHINE_ID (m_... or the machine name)
//      CYCLE_MIN=90  LEASE_TTL=1800  INSTABOX_API_URL=https://api.instabox.sh

const DEFAULT_API = 'https://api.instabox.sh';
let resolvedId = null;

function readConfig(env) {
  const apiKey = env.INSTABOX_API_KEY;
  const machine = env.MACHINE_ID;
  if (!apiKey || !machine) throw new Error('INSTABOX_API_KEY and MACHINE_ID are required');
  return {
    apiKey,
    machine,
    api: String(env.INSTABOX_API_URL || DEFAULT_API).replace(/\/+$/, ''),
    cycleMin: Math.max(5, Number(env.CYCLE_MIN || 90)),
    leaseTtl: Math.min(3600, Math.max(30, Number(env.LEASE_TTL || 1800))),
  };
}

async function api(cfg, method, path, body) {
  const res = await fetch(cfg.api + path, {
    method,
    headers: {
      'X-API-Key': cfg.apiKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function machineId(cfg) {
  if (resolvedId) return resolvedId;
  if (/^m_/.test(cfg.machine)) { resolvedId = cfg.machine; return resolvedId; }
  const r = await api(cfg, 'GET', '/v1/machines');
  const list = Array.isArray(r.data) ? r.data : r.data?.machines || r.data?.data || [];
  const hit = list.find((x) => String(x.name || '').toLowerCase() === cfg.machine.toLowerCase());
  if (!hit) throw new Error('machine not found: ' + cfg.machine);
  resolvedId = hit.id || hit.machineId || hit.sandboxId;
  if (!resolvedId) throw new Error('machine list has no id field: ' + JSON.stringify(hit).slice(0, 200));
  return resolvedId;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForState(cfg, id, want, timeoutMs, log) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await api(cfg, 'GET', '/v1/machines/' + id);
    if (r.data?.state === want) return want;
    await sleep(3000);
  }
  log('timeout waiting for ' + want);
  return null;
}

// mode: 'auto' (minute math) | 'lease' (never cycle) | 'cycle' (force one cycle)
export async function tick(env, log = console.log, mode = 'auto') {
  const cfg = readConfig(env);
  const id = await machineId(cfg);
  const minute = Math.floor(Date.now() / 60000);
  const cycleDue = mode === 'cycle' ? true : mode === 'lease' ? false : minute % cfg.cycleMin === 0;

  // a plain read never wakes the machine
  const info = await api(cfg, 'GET', '/v1/machines/' + id);
  if (info.status !== 200) throw new Error('get machine: ' + info.status + ' ' + JSON.stringify(info.data));
  const m = info.data;

  const cooldownUntil = m.cooldownUntil ? Date.parse(m.cooldownUntil) : 0;
  if (cooldownUntil > Date.now()) {
    log('cooldown until ' + m.cooldownUntil + ' — waiting it out');
    return { action: 'cooldown', until: m.cooldownUntil };
  }

  // paused by the cycle, by an idle pause, or by hand: bring it back
  if (m.state === 'suspended' || m.state === 'paused') {
    const r = await api(cfg, 'POST', '/v1/machines/' + id + '/resume');
    log('resume ' + r.status);
    return { action: 'resume', status: r.status };
  }

  if (m.state !== 'running') {
    log('state ' + m.state + ' — nothing to do');
    return { action: 'noop', state: m.state };
  }

  // keep the 30-minute idle timer from ever firing
  const lease = await api(cfg, 'PUT', '/v1/machines/' + id + '/activity-leases/keeper', {
    ttlSeconds: cfg.leaseTtl,
  });
  log('lease ' + lease.status + ' ttl=' + cfg.leaseTtl + 's');

  if (!cycleDue) return { action: 'lease', status: lease.status };

  // end the run by hand so no cooldown is owed, then start a fresh clock
  const pause = await api(cfg, 'POST', '/v1/machines/' + id + '/suspend');
  log('suspend ' + pause.status);
  await waitForState(cfg, id, 'suspended', 120000, log);

  const resume = await api(cfg, 'POST', '/v1/machines/' + id + '/resume');
  log('resume ' + resume.status);
  await waitForState(cfg, id, 'running', 120000, log);

  return { action: 'cycle', suspend: pause.status, resume: resume.status };
}
