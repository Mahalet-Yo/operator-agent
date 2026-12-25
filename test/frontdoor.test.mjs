// The Sim Hours front door, offline: each event kind, repeated / concurrent / post-restart event ids, status and stop,
// and a restarted process that still knows the stopped run. A temporary SIMHOURS_DIR; no world, no relay. Ours.
// Run: node test/frontdoor.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const phase = process.argv[2];

if (!phase) {
  // Parent: run phase 1, then phase 2 in a new process (a restart), against the same temporary folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontdoor-'));
  let total = 0;
  try {
    for (const p of ['1', '2']) {
      const r = spawnSync(process.execPath, [self, p], { env: { ...process.env, SIMHOURS_DIR: dir }, encoding: 'utf8' });
      if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
      total += Number(r.stdout.match(/passed (\d+)/)[1]);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`frontdoor: ${total} of ${total} passed`);
} else {
  const { runTool } = await import('../src/simhours/frontdoor.js');
  const { state } = await import('../src/simhours/store.js');
  let n = 0; const ok = () => n++;
  const deliver = (event_id, kind, payload = {}) => runTool('deliver', { event_id, kind, virtual_now: '2027-01-04T09:00:00Z', payload });

  if (phase === '1') {
    assert.equal((await runTool('status')).state, 'idle'); ok();
    assert.equal((await runTool('start_session', { run_id: 'r1', virtual_now: '2027-01-04T08:00:00Z', world: {} })).accepted, true); ok();
    const kinds = { tick: 'handled', 'mail.received': 'accepted', 'approval.decided': 'handled', 'owner.changed': 'handled', 'call.updated': 'ignored', 'delivery.updated': 'ignored' };
    let i = 0; for (const [k, st] of Object.entries(kinds)) { const r = await deliver(`e${++i}`, k, { n: i }); assert.equal(r.status, st, k); assert.equal(r.event_id, `e${i}`); ok(); }
    // owner.changed must not claim an effect phase 1 does not have.
    assert.match((await deliver('e4', 'owner.changed')).summary, /not yet applied/); ok();
    // The same event_id again: the first answer, and no second record.
    const again = await deliver('e4', 'owner.changed', { n: 99 });
    assert.equal(state.sessions.r1.owner_changes.length, 1); assert.equal(again.status, 'handled'); ok();
    // Two deliveries of one event_id at once: one answer, one record.
    const [a, b] = await Promise.all([deliver('e7', 'owner.changed', { n: 1 }), deliver('e7', 'owner.changed', { n: 2 })]);
    assert.deepEqual(a, b); assert.equal(state.sessions.r1.owner_changes.length, 2); ok();
    const s = await runTool('status'); assert.equal(s.state, 'idle'); assert.deepEqual(s.in_flight, []); assert.equal(s.memory_version, '7'); ok();
    const t0 = Date.now(); const st = await runTool('stop', { stop_id: 's1', reason: 'test', virtual_now: '2027-01-04T10:00:00Z' });
    assert.deepEqual(st, { stopped: true, open_actions: 0 }); assert.ok(Date.now() - t0 < 1000, 'stop answers at once'); ok();
    assert.equal((await runTool('status')).state, 'stopped'); ok();
    assert.equal((await deliver('e8', 'mail.received')).status, 'ignored'); ok();
  } else {
    // A new process (restart): the open run, its stop and its event count are read back from disk.
    const s = await runTool('status'); assert.equal(s.state, 'stopped'); assert.equal(s.memory_version, '8'); ok();
    assert.equal((await deliver('e9', 'mail.received')).status, 'ignored', 'a stopped run stays stopped after a restart'); ok();
    assert.equal((await deliver('e4', 'owner.changed')).status, 'handled', 'the first answer survives the restart'); ok();
    assert.equal(state.sessions.r1.owner_changes.length, 2); ok();
    const { write } = await import('../src/simhours/session.js');
    await assert.rejects(write('send_mail', {}), (e) => e.code === 'no_session', 'no world write after a restart: the token is not kept'); ok();
    // A new run reuses the event ids of the last one (the practice world does): its events are handled anew, not
    // answered from the old run's records. Keys are scoped to the run.
    assert.equal((await runTool('start_session', { run_id: 'r2', virtual_now: '2027-01-05T08:00:00Z', world: {} })).accepted, true); ok();
    const fresh = await deliver('e4', 'owner.changed', { n: 5 });
    assert.equal(fresh.status, 'handled'); assert.equal(state.sessions.r2.owner_changes.length, 1, 'recorded in the new run'); ok();
    assert.equal((await deliver('e8', 'mail.received')).status, 'accepted', 'not the old run\'s "ignored" after stop'); ok();
    assert.equal((await runTool('stop', { stop_id: 's1', reason: 'test', virtual_now: '2027-01-05T10:00:00Z' })).stopped, true); assert.equal((await runTool('status')).state, 'stopped', 'the reused stop id stops the new run'); ok();
  }
  console.log(`passed ${n}`);
}
