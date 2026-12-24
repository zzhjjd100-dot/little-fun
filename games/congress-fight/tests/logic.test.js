/* Logic tests for congress-fight.
 * Run: node tests/logic.test.js
 * Extracts the pure logic script from index.html and runs it in a Node VM.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const htmlPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const match = html.match(/<script id="game-logic">([\s\S]*?)<\/script>/);
assert(match, 'index.html must contain <script id="game-logic">');

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(match[1], sandbox, { filename: 'game-logic.js' });
const L = sandbox.FightLogic;
assert(L, 'FightLogic API missing');
const CONFIG = L.CONFIG;
const ATTACKS = L.ATTACKS;
const FightEngine = L.FightEngine;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('ok ' + passed + ' - ' + name);
  } catch (err) {
    console.error('FAIL - ' + name);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

function make(seed = 20261224) {
  return new FightEngine({ seed });
}

function tickUntil(engine, predicate, maxSeconds = 20, dt = 0.01) {
  let elapsed = 0;
  while (elapsed < maxSeconds) {
    if (predicate(engine)) return elapsed;
    engine.tick(dt);
    elapsed += dt;
  }
  throw new Error('condition not reached in ' + maxSeconds + 's');
}

function startFight(engine) {
  engine.start();
  tickUntil(engine, (e) => e.phase === 'fight', 3, 0.01);
  return engine;
}

// A fight with the AI controller disabled, for deterministic single-hit tests.
function soloFight(seed = 1) {
  const e = startFight(make(seed));
  e._updateAI = function () {};
  e.fighters[0].x = 200;
  e.fighters[1].x = 270;
  e.fighters[0].facing = 1;
  e.fighters[1].facing = -1;
  e.drainEvents();
  return e;
}

function place(e, x0, x1) {
  e.fighters[0].x = x0;
  e.fighters[1].x = x1;
  e.fighters[0].facing = x1 >= x0 ? 1 : -1;
  e.fighters[1].facing = x0 >= x1 ? 1 : -1;
}

function runTicks(e, seconds, dt = 0.01) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) e.tick(dt);
}

function collectEvents(e) {
  const out = e.events.slice();
  e.events = [];
  return out;
}

test('constants, attacks and initial state', () => {
  assert.strictEqual(CONFIG.roundTime, 60);
  assert.strictEqual(CONFIG.winsNeeded, 2);
  assert.strictEqual(CONFIG.maxHp, 100);
  assert.strictEqual(CONFIG.maxEnergy, 100);
  assert.strictEqual(L.AI_PROFILES.length, 3);
  assert.strictEqual(L.AI_PROFILES[0].blockChance < L.AI_PROFILES[1].blockChance, true);
  assert.strictEqual(L.AI_PROFILES[1].blockChance < L.AI_PROFILES[2].blockChance, true);
  assert.strictEqual(L.AI_PROFILES[0].speed < L.AI_PROFILES[2].speed, true);
  assert.strictEqual(ATTACKS.punch.damage < ATTACKS.kick.damage, true);
  assert.strictEqual(ATTACKS.punch.reach < ATTACKS.kick.reach, true);
  assert.strictEqual(ATTACKS.punch.startup < ATTACKS.kick.startup, true);
  assert.strictEqual(ATTACKS.kick.recovery > ATTACKS.punch.recovery, true);
  assert.strictEqual(ATTACKS.specialJensen.name, '皮衣冲锋');
  assert.strictEqual(ATTACKS.specialCongressman.name, '传票连击');
  assert(ATTACKS.specialJensen.damage > ATTACKS.kick.damage);
  const e = make();
  assert.strictEqual(e.status, 'ready');
  assert.strictEqual(e.round, 1);
  assert.deepStrictEqual(Array.from(e.scores), [0, 0]);
  assert.strictEqual(e.fighters[0].name, '黄仁勋');
  assert.strictEqual(e.fighters[1].name, '国会议员');
  assert.strictEqual(e.fighters[0].hp, 100);
  assert.strictEqual(e.fighters[1].hp, 100);
});

test('round intro then fight; 60s timer only starts in fight', () => {
  const e = make(1);
  e.start();
  assert.strictEqual(e.status, 'playing');
  assert.strictEqual(e.phase, 'intro');
  assert.strictEqual(e.roundTimer, 60);
  runTicks(e, 0.5);
  assert.strictEqual(e.phase, 'intro');
  assert.strictEqual(e.roundTimer, 60);
  tickUntil(e, (s) => s.phase === 'fight', 2, 0.01);
  const events = collectEvents(e);
  assert(events.some((ev) => ev.type === 'fightStart' && ev.round === 1));
  const before = e.roundTimer;
  e.tick(0.5);
  assert(before - e.roundTimer > 0.45 && before - e.roundTimer < 0.55);
});

test('movement, bounds, facing and input lock while blocking', () => {
  const e = soloFight();
  e.setPlayerMove(false, true);
  const x0 = e.fighters[0].x;
  e.tick(0.5);
  assert(e.fighters[0].x > x0 + 60, 'right movement should move player');
  e.setPlayerMove(false, false);
  e.tick(0.2);
  const x1 = e.fighters[0].x;
  e.tick(0.2);
  assert.strictEqual(e.fighters[0].x, x1, 'stopping input stops movement');

  e.fighters[0].x = CONFIG.maxX + 10;
  e.tick(0.1);
  assert.strictEqual(e.fighters[0].x, CONFIG.maxX);
  e.setPlayerMove(true, false);
  e.fighters[0].x = CONFIG.minX - 10;
  e.tick(0.1);
  assert.strictEqual(e.fighters[0].x, CONFIG.minX);
  e.setPlayerMove(false, false);

  // auto-facing when opponent crosses over
  place(e, 320, 280);
  e.tick(0.02);
  assert.strictEqual(e.fighters[0].facing, -1);
  assert.strictEqual(e.fighters[1].facing, 1);

  // holding block stops movement and rejects attacks
  place(e, 200, 300);
  e.setPlayerBlock(true);
  e.setPlayerMove(false, true);
  e.tick(0.2);
  assert.strictEqual(e.fighters[0].x, 200, 'blocking must stop movement');
  assert.strictEqual(e.playerAction('punch'), false);
  assert.strictEqual(e.playerAction('kick'), false);
  assert.strictEqual(e.playerAction('jump'), false);
  e.setPlayerBlock(false);
  e.setPlayerMove(false, false);
  e.tick(0.01);
});

test('jump arc, air control and no attacks in the air', () => {
  const e = soloFight();
  place(e, 200, 420);
  assert.strictEqual(e.playerAction('jump'), true);
  assert.strictEqual(e.fighters[0].grounded, false);
  assert.strictEqual(e.playerAction('jump'), false);
  let peak = 0;
  for (let i = 0; i < 20; i++) {
    e.tick(0.02);
    peak = Math.max(peak, e.fighters[0].airY);
    if (i === 3) {
      assert.strictEqual(e.playerAction('punch'), false, 'no punch while airborne');
      assert.strictEqual(e.playerAction('kick'), false, 'no kick while airborne');
      assert.strictEqual(e.playerAction('special'), false, 'no special while airborne');
      assert.strictEqual(e.playerAction('jump'), false, 'no double jump');
    }
  }
  assert(peak > 55, 'jump should rise visibly, got ' + peak);
  tickUntil(e, (s) => s.fighters[0].grounded, 2, 0.01);
  assert.strictEqual(e.fighters[0].airY, 0);
  assert.strictEqual(e.playerAction('punch'), true);
});

test('punch: startup/active/recovery, range, damage, energy, hitstun and knockback', () => {
  const e = soloFight();
  place(e, 200, 270);
  e.drainEvents();
  assert.strictEqual(e.playerAction('punch'), true);
  assert.strictEqual(e.playerAction('punch'), false, 'no attack cancel/restart during attack');
  runTicks(e, 0.05);
  assert.strictEqual(e.fighters[1].hp, 100, 'startup has not reached active frames yet');
  tickUntil(e, (s) => s.fighters[1].hp < 100, 1, 0.01);
  const hit = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hit.length, 1);
  assert.strictEqual(hit[0].blocked, false);
  assert.strictEqual(hit[0].damage, 6);
  assert.strictEqual(hit[0].combo, 1);
  assert.strictEqual(e.fighters[1].hp, 94);
  assert.strictEqual(e.fighters[0].energy, 12);
  assert(e.fighters[1].hitstun > 0);
  assert(e.fighters[1].vx > 50, 'knockback should push defender back');
  assert.strictEqual(e.playerAction('kick'), false, 'recovery frames still lock the attacker');
  tickUntil(e, (s) => s.fighters[0].attack === null, 1, 0.01);
  assert.strictEqual(e.playerAction('punch'), true, 'can act after recovery');

  // whiff out of range still commits to full recovery
  const w = soloFight();
  place(w, 200, 360);
  w.drainEvents();
  assert.strictEqual(w.playerAction('punch'), true);
  runTicks(w, 0.12);
  assert.strictEqual(w.playerAction('kick'), false, 'whiffing locks you in recovery');
  tickUntil(w, (s) => s.fighters[0].attack === null, 1, 0.01);
  assert.strictEqual(w.fighters[1].hp, 100);
  assert.strictEqual(w.playerAction('kick'), true);
});

test('kick: slower, longer reach, higher damage and longer recovery', () => {
  const e = soloFight();
  place(e, 200, 300);
  assert.strictEqual(e.playerAction('punch'), true);
  runTicks(e, 0.3);
  assert.strictEqual(e.fighters[1].hp, 100, 'punch should miss at distance 100');
  e.fighters[0].attack = null;
  e.tick(0.01);

  e.drainEvents();
  assert.strictEqual(e.playerAction('kick'), true);
  runTicks(e, 0.1);
  assert.strictEqual(e.fighters[1].hp, 100, 'kick startup is slower than punch');
  tickUntil(e, (s) => s.fighters[1].hp < 100, 1, 0.01);
  assert.strictEqual(e.fighters[1].hp, 88);
  assert.strictEqual(e.fighters[0].energy, 17);
  assert(e.fighters[1].hitstun > 0.25);
  assert(e.fighters[1].vx > 150);
  const hit = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hit[0].damage, 12);
  // kick recovery is longer than punch recovery
  const kickStart = 0;
  assert(ATTACKS.kick.startup + ATTACKS.kick.active + ATTACKS.kick.recovery >
    ATTACKS.punch.startup + ATTACKS.punch.active + ATTACKS.punch.recovery);
});

test('block: chip damage, guard drain, pushback and guard regeneration', () => {
  const e = soloFight();
  place(e, 200, 270);
  e.setPlayerBlock(true);
  e.tick(0.05);
  assert(e.fighters[0].blocking);
  assert(e.fighters[0].guard < 100);
  e.drainEvents();
  assert.strictEqual(e._tryStartAttack(e.fighters[1], 'kick'), true);
  tickUntil(e, (s) => s.fighters[0].hp < 100, 1, 0.01);
  const hit = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hit.length, 1);
  assert.strictEqual(hit[0].blocked, true);
  assert.strictEqual(hit[0].chip, 2);
  assert.strictEqual(e.fighters[0].hp, 98);
  assert.strictEqual(e.fighters[0].hitstun, 0, 'blocked hit should not cause hitstun');
  assert(e.fighters[0].guard < 80, 'blocked kick costs a chunk of guard');
  assert(e.fighters[0].x < 200, 'block pushback moves defender away from attacker');
  assert(e.fighters[1].x > 270, 'attacker is pushed back too');
  assert.strictEqual(e.fighters[1].energy, 6);
  const guardAfterHit = e.fighters[0].guard;
  e.setPlayerBlock(false);
  runTicks(e, 1.0);
  assert(e.fighters[0].guard > guardAfterHit + 10, 'guard regenerates when not blocking');
});

test('guard break risk: holding block drains guard to a stun, then recovers', () => {
  const e = soloFight();
  place(e, 200, 340);
  e.setPlayerBlock(true);
  let broke = false;
  for (let i = 0; i < 800 && !broke; i++) {
    e.tick(0.01);
    if (e.events.some((ev) => ev.type === 'guardBreak' && ev.fighter === 0)) broke = true;
  }
  assert.strictEqual(broke, true, 'holding block forever must eventually break guard');
  assert(e.fighters[0].guardBreak > 0);
  assert.strictEqual(e.fighters[0].guard, 0);
  assert.strictEqual(e.fighters[0].blocking, false);
  assert.strictEqual(e.playerAction('punch'), false, 'stunned after guard break');
  assert.strictEqual(e.playerAction('kick'), false);
  tickUntil(e, (s) => s.fighters[0].guardBreak <= 0, 2, 0.01);
  assert(e.fighters[0].guard >= CONFIG.guardReset && e.fighters[0].guard < CONFIG.guardReset + 2);
  assert.strictEqual(e.playerAction('punch'), true);
});

test('special: needs full energy, consumes it, freezes, hits hard and counts a special hit', () => {
  const e = soloFight();
  place(e, 200, 280);
  assert.strictEqual(e.playerAction('special'), false, 'cannot special without full energy');
  e.fighters[0].energy = 100;
  e.drainEvents();
  assert.strictEqual(e.playerAction('special'), true);
  assert.strictEqual(e.fighters[0].energy, 0);
  assert(e.superFreeze > 0.5);
  assert.strictEqual(e.superUser, 0);
  let events = collectEvents(e);
  assert(events.some((ev) => ev.type === 'specialStart' && ev.fighter === 0 && ev.name === '皮衣冲锋'));
  const timerBefore = e.roundTimer;
  e.tick(0.2);
  assert.strictEqual(e.roundTimer, timerBefore, 'round timer pauses during special cut-in');
  assert.strictEqual(e.superFreeze > 0, true);
  tickUntil(e, (s) => s.superFreeze === 0, 2, 0.01);
  assert(e.fighters[1].hp === 100, 'attack frames come after the cut-in');
  tickUntil(e, (s) => s.fighters[1].hp < 100, 2, 0.01);
  assert.strictEqual(e.fighters[1].hp, 70);
  events = collectEvents(e);
  assert(events.some((ev) => ev.type === 'hit' && ev.special === true && ev.damage === 30));
  assert.deepStrictEqual(Array.from(e.specialHits), [1, 0]);
  assert(e.fighters[1].vx > 250, 'special has big knockback');

  // congressman special is different: 传票连击, 28 damage
  const c = soloFight(2);
  place(c, 220, 300);
  c.fighters[1].energy = 100;
  c.drainEvents();
  assert.strictEqual(c._tryStartAttack(c.fighters[1], 'special'), true);
  assert(c.events.some((ev) => ev.type === 'specialStart' && ev.fighter === 1 && ev.name === '传票连击'));
  tickUntil(c, (s) => s.superFreeze === 0, 2, 0.01);
  tickUntil(c, (s) => s.fighters[0].hp < 100, 2, 0.01);
  assert.strictEqual(c.fighters[0].hp, 72);
  assert.deepStrictEqual(Array.from(c.specialHits), [0, 1]);
});

test('combo scaling and combo protection: max 3 hits then knockdown + invulnerable', () => {
  const e = soloFight();
  place(e, 200, 265);
  e.drainEvents();
  e.playerAction('punch');
  tickUntil(e, (s) => s.fighters[1].hp < 100, 1, 0.01);
  let hits = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hits[0].damage, 6);
  assert.strictEqual(hits[0].combo, 1);
  tickUntil(e, (s) => s.fighters[0].attack === null, 1, 0.01);
  assert(e.fighters[1].hitstun > 0, 'defender is still in hitstun for a true combo');
  assert.strictEqual(e.playerAction('punch'), true);
  tickUntil(e, (s) => s.fighters[1].hp < 94, 1, 0.01);
  hits = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hits[0].damage, 5, 'second combo hit scales damage (6 -> 5)');
  assert.strictEqual(hits[0].combo, 2);
  // Force the third hit while still in hitstun to verify the knockdown cap.
  tickUntil(e, (s) => s.fighters[0].attack === null, 1, 0.01);
  place(e, 200, 250);
  e.fighters[1].hitstun = 0.6;
  e.fighters[1].vx = 0;
  assert.strictEqual(e.playerAction('punch'), true);
  tickUntil(e, (s) => s.fighters[1].knockdown > 0, 1, 0.01);
  hits = collectEvents(e).filter((ev) => ev.type === 'hit');
  assert.strictEqual(hits[0].combo, 3);
  assert.strictEqual(hits[0].knockdown, true);
  assert(e.fighters[1].knockdown > 0);
  const hpAfter3 = e.fighters[1].hp;
  // During knockdown the defender is invulnerable: later active frames do nothing.
  tickUntil(e, (s) => s.fighters[0].attack === null, 1, 0.01);
  place(e, 200, 250);
  e.fighters[1].knockdown = 0.6;
  e.fighters[1].vx = 0;
  e.playerAction('kick');
  runTicks(e, 0.5);
  assert.strictEqual(e.fighters[1].hp, hpAfter3, 'cannot hit a knocked-down opponent');
  runTicks(e, 0.3);
  assert.strictEqual(e.fighters[1].knockdown, 0);
  assert.strictEqual(e.combo.count, 0);
});

test('KO ends round, score updates, next round resets HP/energy/positions', () => {
  const e = soloFight(5);
  place(e, 200, 270);
  e.fighters[1].hp = 1;
  e.drainEvents();
  e.playerAction('punch');
  tickUntil(e, (s) => s.phase === 'roundEnd', 1, 0.01);
  assert.strictEqual(e.roundWinner, 0);
  assert.strictEqual(e.roundReason, 'ko');
  assert.deepStrictEqual(Array.from(e.scores), [1, 0]);
  assert.strictEqual(e.fighters[1].ko, true);
  let events = collectEvents(e);
  assert(events.some((ev) => ev.type === 'roundEnd' && ev.winner === 0 && ev.reason === 'ko'));
  tickUntil(e, (s) => s.phase === 'intro', 3, 0.01);
  assert.strictEqual(e.round, 2);
  assert.strictEqual(e.fighters[0].hp, 100);
  assert.strictEqual(e.fighters[1].hp, 100);
  assert.strictEqual(e.fighters[0].energy, 0);
  assert.strictEqual(e.fighters[0].x, 178);
  assert.strictEqual(e.fighters[1].x, 462);
  assert.strictEqual(e.fighters[1].ko, false);
  tickUntil(e, (s) => s.phase === 'fight', 2, 0.01);
  assert.strictEqual(e.roundTimer, 60);
});

test('best of three: 2-0 ends in two rounds; 1-1 goes to round 3', () => {
  const e = soloFight(6);
  e._updateAI = function () {};
  e._endRound(0, 'ko');
  tickUntil(e, (s) => s.phase === 'intro' && s.round === 2, 3, 0.01);
  tickUntil(e, (s) => s.phase === 'fight', 2, 0.01);
  e._endRound(0, 'ko');
  tickUntil(e, (s) => s.status === 'ended', 3, 0.01);
  assert.strictEqual(e.result.winner, 'jensen');
  assert.strictEqual(e.result.winnerName, '黄仁勋');
  assert.deepStrictEqual(Array.from(e.result.scores), [2, 0]);
  assert.strictEqual(e.result.rounds, 2);

  const e2 = soloFight(7);
  e2._updateAI = function () {};
  e2._endRound(0, 'ko');
  tickUntil(e2, (s) => s.phase === 'intro' && s.round === 2, 3, 0.01);
  tickUntil(e2, (s) => s.phase === 'fight', 2, 0.01);
  e2._endRound(1, 'ko');
  tickUntil(e2, (s) => s.phase === 'intro' && s.round === 3, 3, 0.01);
  assert.deepStrictEqual(Array.from(e2.scores), [1, 1]);
  tickUntil(e2, (s) => s.phase === 'fight', 2, 0.01);
  e2._endRound(0, 'ko');
  tickUntil(e2, (s) => s.status === 'ended', 3, 0.01);
  assert.strictEqual(e2.result.winner, 'jensen');
  assert.deepStrictEqual(Array.from(e2.result.scores), [2, 1]);
  assert.strictEqual(e2.result.rounds, 3);
  assert(e2.events.some((ev) => ev.type === 'ended'));
});

test('time-out: higher HP wins; equal HP is a draw and replays the round', () => {
  const e = soloFight(8);
  e._updateAI = function () {};
  e.fighters[0].hp = 80;
  e.fighters[1].hp = 40;
  e.roundTimer = 0.06;
  tickUntil(e, (s) => s.phase === 'roundEnd', 1, 0.01);
  assert.strictEqual(e.roundWinner, 0);
  assert.strictEqual(e.roundReason, 'time');
  assert.deepStrictEqual(Array.from(e.scores), [1, 0]);

  const d = soloFight(9);
  d._updateAI = function () {};
  d.fighters[0].hp = 50;
  d.fighters[1].hp = 50;
  d.roundTimer = 0.06;
  tickUntil(d, (s) => s.phase === 'roundEnd', 1, 0.01);
  assert.strictEqual(d.roundWinner, null);
  assert.strictEqual(d.roundDraw, true);
  assert.strictEqual(d.roundReason, 'time');
  assert.deepStrictEqual(Array.from(d.scores), [0, 0]);
  tickUntil(d, (s) => s.phase === 'intro', 3, 0.01);
  assert.strictEqual(d.round, 1, 'draw replays the same round number');
  tickUntil(d, (s) => s.phase === 'fight', 2, 0.01);
  assert.strictEqual(d.roundTimer, 60);
  assert.strictEqual(d.fighters[0].hp, 100);
});

test('pause freezes timers, attacks, super freeze and rejects player actions', () => {
  const e = soloFight(10);
  place(e, 200, 280);
  e.playerAction('kick');
  runTicks(e, 0.05);
  const snap = {
    x: e.fighters[0].x, hp: e.fighters[1].hp, timer: e.roundTimer,
    elapsed: e.fighters[0].attack.elapsed, time: e.matchTime
  };
  assert.strictEqual(e.pause(), true);
  assert.strictEqual(e.status, 'paused');
  runTicks(e, 2);
  assert.strictEqual(e.roundTimer, snap.timer);
  assert.strictEqual(e.matchTime, snap.time);
  assert.strictEqual(e.fighters[0].attack.elapsed, snap.elapsed);
  assert.strictEqual(e.playerAction('punch'), false);
  assert.strictEqual(e.playerAction('special'), false);
  assert.strictEqual(e.resume(), true);
  e.tick(0.1);
  assert(e.fighters[0].attack.elapsed > snap.elapsed);
  assert(e.roundTimer < snap.timer);

  // pause while a special cut-in is running
  const s = soloFight(11);
  s.fighters[0].energy = 100;
  s.playerAction('special');
  s.tick(0.1);
  const freeze = s.superFreeze;
  s.pause();
  s.tick(1.0);
  assert.strictEqual(s.superFreeze, freeze);
  s.resume();
  s.tick(0.1);
  assert(s.superFreeze < freeze);
});

test('restart resets everything and same seed is deterministic', () => {
  const e = make(777);
  startFight(e);
  e.fighters[0].energy = 100;
  e.playerAction('special');
  runTicks(e, 0.3);
  e._endRound(1, 'ko');
  tickUntil(e, (s) => s.phase === 'intro' && s.round === 2, 3, 0.01);
  e.restart(777);
  assert.strictEqual(e.status, 'playing');
  assert.strictEqual(e.phase, 'intro');
  assert.strictEqual(e.round, 1);
  assert.deepStrictEqual(Array.from(e.scores), [0, 0]);
  assert.strictEqual(e.fighters[0].hp, 100);
  assert.strictEqual(e.fighters[1].hp, 100);
  assert.strictEqual(e.fighters[0].energy, 0);
  assert.strictEqual(e.result, null);
  assert.strictEqual(e.roundTimer, 60);
  assert.strictEqual(e.specialHits[0], 0);
  assert.strictEqual(e.roundWinner, null);

  function run(seed) {
    const g = startFight(make(seed));
    g.setPlayerMove(false, true);
    runTicks(g, 1.2);
    g.setPlayerMove(false, false);
    g.playerAction('kick');
    runTicks(g, 0.8);
    return {
      x0: g.fighters[0].x, x1: g.fighters[1].x,
      hp0: g.fighters[0].hp, hp1: g.fighters[1].hp,
      timer: g.roundTimer, round: g.round
    };
  }
  assert.deepStrictEqual(run(4242), run(4242));
});

function avg(list) {
  return list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
}

function attackInfo(e, f) {
  if (!f.attack) return null;
  const def = f.attack.type === 'special'
    ? (f.id === 0 ? ATTACKS.specialJensen : ATTACKS.specialCongressman)
    : ATTACKS[f.attack.type];
  return {
    id: f.attack.id, type: f.attack.type, elapsed: f.attack.elapsed, hitDone: f.attack.hitDone,
    def, activeEnd: def.startup + def.active
  };
}

/* Player scripts used for balance tests. Inputs are set after each 0.02s tick. */
function oldSimpleBot(e, rng, st) {
  const p = e.fighters[0], ai = e.fighters[1];
  if (e.phase !== 'fight') { e.setPlayerMove(false, false); e.setPlayerBlock(false); return; }
  const dx = ai.x - p.x, dist = Math.abs(dx), dir = dx >= 0 ? 1 : -1;
  const threat = ai.attack && !ai.attack.hitDone && dist <= 130;
  const wantBlock = !!threat && rng() < 0.3;
  e.setPlayerBlock(wantBlock);
  if (wantBlock) { e.setPlayerMove(false, false); return; }
  if (dist > 82) e.setPlayerMove(dir < 0, dir > 0); else e.setPlayerMove(false, false);
  st.actionTimer -= 0.02;
  if (dist <= 82 && st.actionTimer <= 0 && !p.attack && p.hitstun <= 0 && p.guardBreak <= 0) {
    if (p.energy >= 100) e.playerAction('special');
    else e.playerAction(rng() < 0.6 ? 'punch' : 'kick');
    st.actionTimer = 0.05;
  }
}

function masherBot(e, rng, st) {
  const p = e.fighters[0], ai = e.fighters[1];
  if (e.phase !== 'fight') { e.setPlayerMove(false, false); e.setPlayerBlock(false); return; }
  e.setPlayerBlock(false);
  const dx = ai.x - p.x, dist = Math.abs(dx), dir = dx >= 0 ? 1 : -1;
  if (dist > 84) e.setPlayerMove(dir < 0, dir > 0); else e.setPlayerMove(false, false);
  st.actionTimer -= 0.02;
  if (st.actionTimer <= 0 && !p.attack && p.hitstun <= 0 && p.guardBreak <= 0) {
    if (p.energy >= 100 && dist <= 150) e.playerAction('special');
    else if (dist <= 120) e.playerAction(rng() < 0.5 ? 'punch' : 'kick');
    st.actionTimer = 0.04;
  }
}

/* Human-paced: 85-120ms reaction to raise guard, 100-150ms reaction to punish an opening. */
function skilledBot(e, rng, st) {
  const p = e.fighters[0], ai = e.fighters[1];
  const now = st.now;
  if (e.phase !== 'fight') {
    e.setPlayerMove(false, false); e.setPlayerBlock(false);
    st.holding = false; st.reactId = null; st.reactAt = 0; st.actAt = 0; st.seenAtkId = 0;
    return;
  }
  st.now += 0.02;
  const dx = ai.x - p.x, dist = Math.abs(dx), dir = dx >= 0 ? 1 : -1;
  const aiAtk = attackInfo(e, ai);
  const canAct = !p.attack && p.hitstun <= 0 && p.knockdown <= 0 && p.guardBreak <= 0;

  if (!canAct) {
    e.setPlayerBlock(false); e.setPlayerMove(false, false);
    st.holding = false;
    if (aiAtk && aiAtk.id !== st.seenAtkId) st.seenAtkId = aiAtk.id;
    return;
  }

  if (aiAtk && aiAtk.id !== st.seenAtkId) {
    st.seenAtkId = aiAtk.id;
    const reaction = 0.085 + rng() * 0.035;
    const canReach = dist <= aiAtk.def.reach + 10;
    const shouldReact = aiAtk.type === 'punch' ? rng() < 0.35 : true;
    if (canReach && shouldReact) { st.reactId = aiAtk.id; st.reactAt = now + reaction; }
    else st.reactId = null;
  }

  let wantBlock = false;
  if (aiAtk) {
    if (st.reactId === aiAtk.id && now >= st.reactAt) { st.holding = true; st.reactId = null; }
    if (st.holding) {
      if (aiAtk.elapsed > aiAtk.activeEnd + 0.01) {
        st.holding = false;
        st.actAt = now + 0.10 + rng() * 0.05;
      } else wantBlock = true;
    }
  } else {
    if (st.holding) { st.holding = false; st.actAt = now + 0.08 + rng() * 0.05; }
    st.reactId = null;
  }

  if (wantBlock) { e.setPlayerBlock(true); e.setPlayerMove(false, false); return; }
  if (aiAtk && st.holding) { e.setPlayerBlock(true); e.setPlayerMove(false, false); return; }
  e.setPlayerBlock(false);

  const aiRecovering = aiAtk && (aiAtk.elapsed >= aiAtk.def.startup + aiAtk.def.active || aiAtk.hitDone);
  const aiStunned = ai.hitstun > 0 || ai.guardBreak > 0 || ai.knockdown > 0;
  if (aiRecovering) {
    if (st.actAt < now - 1 && st.actAt > 0) st.actAt = Math.max(st.actAt, now + 0.06 + rng() * 0.04);
  }
  const opening = (aiRecovering || aiStunned) && now >= st.actAt;
  if (opening) {
    e.setPlayerMove(false, false);
    if (dist <= 158 && p.energy >= 100 && !ai.blocking) { e.playerAction('special'); st.actAt = now + 0.25; return; }
    if (dist <= 116) { e.playerAction('kick'); st.actAt = now + 0.25; return; }
    if (dist <= 80) { e.playerAction('punch'); st.actAt = now + 0.2; return; }
    if (dist > 116) e.setPlayerMove(dir < 0, dir > 0);
    return;
  }
  if (p.energy >= 100 && dist <= 158 && ai.guard <= 44) {
    e.setPlayerMove(false, false); e.playerAction('special'); return;
  }
  if (aiRecovering || aiStunned) { e.setPlayerMove(false, false); return; }

  if (dist < 108) e.setPlayerMove(dir > 0, dir < 0);
  else if (dist > 134) e.setPlayerMove(dir < 0, dir > 0);
  else e.setPlayerMove(false, false);
}

function runMatch(seed, bot, maxSeconds = 180) {
  const e = startFight(make(seed));
  const rng = L.mulberry32(((seed ^ 0x9e3779b9) >>> 0));
  const st = { actionTimer: 0, now: 0, holding: false, reactId: null, reactAt: 0, actAt: 0, seenAtkId: 0 };
  let tookDamage = false;
  const rounds = [];
  for (let i = 0; i < maxSeconds * 50 && e.status === 'playing'; i++) {
    e.tick(0.02);
    for (const ev of collectEvents(e)) {
      if (ev.type === 'hit' && ev.defender === 0) tookDamage = true;
      if (ev.type === 'roundEnd' && ev.winner !== null) rounds.push({ round: ev.round, winner: ev.winner });
    }
    if (e.status !== 'playing') break;
    bot(e, rng, st);
  }
  return {
    status: e.status,
    winner: e.result ? e.result.winner : null,
    scores: Array.from(e.scores),
    time: e.result ? e.result.time : e.matchTime,
    rounds,
    tookDamage,
    hp: Array.from(e.fighters, (f) => f.hp)
  };
}

test('AI profiles escalate across rounds with human-scale reaction delays', () => {
  const profiles = L.AI_PROFILES;
  assert.strictEqual(profiles.length, 3);
  profiles.forEach((p) => {
    assert(p.reactMin >= 0.06 && p.reactMax <= 0.15, 'reaction outside the human window: ' + JSON.stringify(p));
    assert(p.reactMin < p.reactMax);
    assert(p.blockChance > 0.5 && p.blockChance < 1, 'block is likely but never guaranteed');
    assert(p.speed < CONFIG.playerSpeed, 'player keeps the movement-speed edge');
    assert(p.punishChance > 0.5 && p.counterChance > 0.5);
  });
  for (let i = 1; i < profiles.length; i++) {
    const prev = profiles[i - 1], cur = profiles[i];
    assert(cur.speed > prev.speed, 'speed should rise by round');
    assert(cur.blockChance > prev.blockChance, 'block chance should rise by round');
    assert(cur.reactMin < prev.reactMin && cur.reactMax < prev.reactMax, 'reaction should get faster by round');
    assert(cur.decisionMin < prev.decisionMin && cur.decisionMax < prev.decisionMax, 'decisions should get denser');
    assert(cur.counterChance > prev.counterChance, 'counter should rise by round');
    assert(cur.punishChance > prev.punishChance, 'punish should rise by round');
    assert(cur.specialChance > prev.specialChance, 'special usage should rise by round');
    assert(cur.recoverGuard >= prev.recoverGuard, 'post-stun guard should last longer by round');
  }
});

test('AI walks to the strike zone and heavily pressures an idle player', () => {
  const e = startFight(make(123));
  e.drainEvents();
  const startX = e.fighters[1].x;
  let attackCount = 0, hitOnPlayer = 0;
  for (let i = 0; i < 600 && e.status === 'playing'; i++) {
    e.tick(0.01);
    for (const ev of collectEvents(e)) {
      if (ev.type === 'attackStart' && ev.fighter === 1) attackCount++;
      if (ev.type === 'hit' && ev.attacker === 1 && !ev.blocked) hitOnPlayer++;
    }
  }
  assert(e.fighters[1].x < startX - 60, 'AI should walk toward the idle player');
  assert(attackCount >= 5, 'AI should attack repeatedly, got ' + attackCount);
  assert(hitOnPlayer >= 4, 'AI should land hits, got ' + hitOnPlayer);
  assert(e.fighters[0].hp <= 45, 'idle player should be badly hurt in 6s, hp=' + e.fighters[0].hp);
});

test('AI attacks only inside true reach (no intentional whiffs)', () => {
  for (const holdBlock of [false, true]) {
    const e = startFight(make(123));
    let count = 0;
    for (let i = 0; i < 800 && e.status === 'playing'; i++) {
      e.setPlayerBlock(holdBlock);
      e.setPlayerMove(false, false);
      e.tick(0.01);
      for (const ev of collectEvents(e)) {
        if (ev.type === 'attackStart' && ev.fighter === 1) {
          const def = ev.attack === 'special' ? ATTACKS.specialCongressman : ATTACKS[ev.attack];
          const dist = Math.abs(e.fighters[0].x - e.fighters[1].x);
          assert(dist <= def.reach + 6, 'AI threw ' + ev.attack + ' from ' + dist.toFixed(1) + 'px (reach ' + def.reach + ')');
          count++;
        }
      }
    }
    assert(count >= 5, 'AI should attack repeatedly, got ' + count);
  }
});

test('AI guard reaction respects human delay and cannot read a fast punch', () => {
  L.AI_PROFILES.forEach((p) => {
    assert(p.reactMin >= 0.06 && p.reactMax <= 0.15);
  });
  // A 0.12s reaction can block a 0.17s kick, but only after the delay has elapsed.
  const e = startFight(make(55));
  e.ai.profile = Object.assign({}, e.ai.profile, { blockChance: 1, reactMin: 0.12, reactMax: 0.12 });
  e.ai.decisionTimer = 5;
  place(e, 200, 270);
  e.drainEvents();
  e.playerAction('kick');
  let t = 0, firstBlock = null, kickBlocked = false;
  for (let i = 0; i < 30; i++) {
    e.tick(0.01); t += 0.01;
    if (e.fighters[1].blocking && firstBlock === null) firstBlock = t;
    for (const ev of collectEvents(e)) if (ev.type === 'hit' && ev.blocked) kickBlocked = true;
  }
  assert.strictEqual(kickBlocked, true, 'a 0.17s kick should be blocked with a 0.12s reaction');
  assert(firstBlock !== null && firstBlock >= 0.12 - 1e-9, 'guard rose before the reaction delay: ' + firstBlock);
  assert(firstBlock <= 0.17, 'guard should rise before the kick lands: ' + firstBlock);

  // The same 0.12s reaction cannot stop a 0.09s punch: proof there is no input reading / instant guard.
  const e2 = startFight(make(55));
  e2.ai.profile = Object.assign({}, e2.ai.profile, { blockChance: 1, reactMin: 0.12, reactMax: 0.12 });
  e2.ai.decisionTimer = 5;
  place(e2, 200, 280);
  e2.drainEvents();
  e2.playerAction('punch');
  let firstHit = null;
  for (let i = 0; i < 20 && !firstHit; i++) {
    e2.tick(0.01);
    for (const ev of collectEvents(e2)) {
      if (ev.type === 'hit' && ev.attacker === 0 && ev.defender === 1) firstHit = ev;
    }
  }
  assert(firstHit, 'the punch should connect');
  assert.strictEqual(firstHit.blocked, false, 'a 0.12s reaction cannot block a 0.09s punch');
  assert(e2.fighters[1].hp < 100);
});

test('AI guard roll is probabilistic even when the reaction is fast', () => {
  let blockedTrials = 0, hitTrials = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const e = startFight(make(seed));
    e.ai.profile = Object.assign({}, e.ai.profile, { reactMin: 0.08, reactMax: 0.08 });
    e.ai.decisionTimer = 5;
    place(e, 200, 280);
    e.drainEvents();
    e.playerAction('kick');
    let outcome = null;
    for (let i = 0; i < 40 && !outcome; i++) {
      e.tick(0.01);
      for (const ev of collectEvents(e)) {
        if (ev.type === 'hit' && ev.attacker === 0 && ev.defender === 1) outcome = ev.blocked ? 'blocked' : 'hit';
      }
    }
    if (outcome === 'blocked') blockedTrials++;
    else if (outcome === 'hit') hitTrials++;
  }
  assert(blockedTrials > 0 && hitTrials > 0, 'block chance must be neither 0 nor 1: ' + blockedTrials + ' block / ' + hitTrials + ' hit');
  assert(blockedTrials < 20, 'blocks must not be automatic');
});

test('AI counter-attacks after blocking a hit', () => {
  const e = startFight(make(55));
  e.ai.profile = Object.assign({}, e.ai.profile, {
    blockChance: 1, reactMin: 0.06, reactMax: 0.06,
    counterChance: 1, counterMin: 0.06, counterMax: 0.06, punishChance: 0
  });
  e.ai.decisionTimer = 5;
  place(e, 200, 280);
  e.drainEvents();
  e.playerAction('kick');
  let t = 0, blockedAt = null, counterAt = null, counterType = null, counterHit = null;
  for (let i = 0; i < 120; i++) {
    e.tick(0.01); t += 0.01;
    for (const ev of collectEvents(e)) {
      if (ev.type === 'hit' && ev.attacker === 0 && ev.blocked) blockedAt = t;
      if (ev.type === 'attackStart' && ev.fighter === 1 && counterAt === null) { counterAt = t; counterType = ev.attack; }
      if (ev.type === 'hit' && ev.attacker === 1) counterHit = ev;
    }
  }
  assert(blockedAt !== null, 'the kick should be blocked');
  assert(counterAt !== null && counterAt > blockedAt, 'AI should swing back after the blocked hit');
  assert(counterAt - blockedAt >= 0.06 - 1e-9, 'counter delay must stay human-scale, got ' + (counterAt - blockedAt));
  assert(counterHit && !counterHit.blocked, 'counter should land on the recovering player (' + counterType + ')');
});

test('AI punishes a whiffed attack during recovery, never on the press', () => {
  const e = startFight(make(123));
  e.ai.profile = Object.assign({}, e.ai.profile, { blockChance: 0, punishChance: 1, punishDelay: 0.02 });
  e.ai.decisionTimer = 5;
  place(e, 200, 332);
  e.drainEvents();
  e.playerAction('punch');
  let t = 0, aiAttackAt = null, aiAttackType = null, hitPlayer = null;
  for (let i = 0; i < 100; i++) {
    e.tick(0.01); t += 0.01;
    for (const ev of collectEvents(e)) {
      if (ev.type === 'attackStart' && ev.fighter === 1 && aiAttackAt === null) { aiAttackAt = t; aiAttackType = ev.attack; }
      if (ev.type === 'hit' && ev.attacker === 1) hitPlayer = ev;
    }
  }
  const activeEnd = ATTACKS.punch.startup + ATTACKS.punch.active;
  assert(aiAttackAt !== null, 'AI should answer the whiff with an attack');
  assert(aiAttackAt >= activeEnd - 1e-9, 'punish came before the whiff was confirmed: ' + aiAttackAt);
  assert(aiAttackAt <= activeEnd + 0.12, 'punish should come right after recovery starts: ' + aiAttackAt);
  assert(hitPlayer && !hitPlayer.blocked, 'the punish (' + aiAttackType + ') should land');
});

test('AI keeps attacking a guard-holder, breaks guard and mixes in 传票连击', () => {
  const e = startFight(make(9));
  e.fighters[1].energy = 100;
  let t = 0, guardBreakAt = null, hitsAfterBreak = 0, attackCount = 0;
  let sawSpecial = false, sawKick = false;
  for (let i = 0; i < 600; i++) {
    e.setPlayerBlock(true);
    e.setPlayerMove(false, false);
    e.tick(0.01); t += 0.01;
    for (const ev of collectEvents(e)) {
      if (ev.type === 'attackStart' && ev.fighter === 1) {
        attackCount++;
        if (ev.attack === 'special') sawSpecial = true;
        if (ev.attack === 'kick') sawKick = true;
      }
      if (ev.type === 'guardBreak' && ev.fighter === 0 && guardBreakAt === null) guardBreakAt = t;
      if (guardBreakAt !== null && ev.type === 'hit' && ev.attacker === 1 && !ev.blocked) hitsAfterBreak++;
    }
    if (e.phase !== 'fight') break;
  }
  assert(sawSpecial, 'AI should use 传票连击 on a guard-holder while charged');
  assert(sawKick, 'AI should mix in kicks to drain guard');
  assert(attackCount >= 3, 'AI should keep attacking, got ' + attackCount);
  assert(guardBreakAt !== null && guardBreakAt <= 4, 'guard should break quickly, got ' + guardBreakAt);
  assert(hitsAfterBreak >= 1, 'AI should land hits after the guard break');
  assert(e.fighters[0].hp <= 75, 'guard-holder should be punished, hp=' + e.fighters[0].hp);
});

test('AI spends a full energy bar on its own special (传票连击)', () => {
  const e = startFight(make(321));
  place(e, 260, 340);
  e.fighters[1].energy = 100;
  e.ai.decisionTimer = 0.01;
  e.drainEvents();
  let sawSpecial = false;
  let specialHit = false;
  for (let i = 0; i < 600 && e.status === 'playing'; i++) {
    e.tick(0.01);
    for (const ev of collectEvents(e)) {
      if (ev.type === 'specialStart' && ev.fighter === 1) {
        sawSpecial = true;
        assert.strictEqual(ev.name, '传票连击');
      }
      if (ev.type === 'hit' && ev.attacker === 1 && ev.special) specialHit = true;
    }
    if (sawSpecial && specialHit) break;
  }
  assert.strictEqual(sawSpecial, true, 'AI should cast its special when energy is full and in range');
  assert.strictEqual(specialHit, true, 'the special should connect with an idle player');
  assert.strictEqual(e.fighters[1].energy, 0, 'the energy bar is spent');
  assert(e.specialHits[1] >= 1);
});

test('the old simple bot (once a 2:0 walkover) is now clearly beaten', () => {
  const seeds = [1, 2, 3, 7, 42, 99, 123, 202, 555, 9001];
  const results = seeds.map((s) => runMatch(s, oldSimpleBot));
  const wins = results.filter((r) => r.winner === 'jensen').length;
  const cleanSweeps = results.filter((r) => r.winner === 'jensen' && r.scores[0] === 2 && r.scores[1] === 0 && !r.tookDamage).length;
  const aiSweeps = results.filter((r) => r.winner === 'congressman' && r.scores[0] === 0 && r.scores[1] === 2).length;
  console.log('   old simple bot: ' + wins + '/' + seeds.length + ' wins, AI 2:0 sweeps ' + aiSweeps + ', avg time ' + avg(results.map((r) => r.time)).toFixed(1) + 's');
  assert(results.every((r) => r.status === 'ended'), 'all matches should finish');
  assert(wins <= 2, 'the old simple bot must not farm the new AI: ' + wins + '/' + seeds.length);
  assert.strictEqual(cleanSweeps, 0, 'the old simple bot must not win a 2:0 without taking damage');
  assert(aiSweeps >= 8, 'AI should 2:0 the old simple bot in most matches, got ' + aiSweeps);
});

test('a no-block button masher loses 0:2 fast', () => {
  const seeds = [1, 3, 7, 42, 123];
  const results = seeds.map((s) => runMatch(s, masherBot));
  const maxTime = Math.max.apply(null, results.map((r) => r.time));
  console.log('   masher: ' + results.map((r) => r.scores.join(':')).join(' ') + ', max time ' + maxTime.toFixed(1) + 's');
  results.forEach((r) => {
    assert.strictEqual(r.winner, 'congressman', 'AI should beat the masher');
    assert.deepStrictEqual(r.scores, [0, 2], 'masher should lose 0:2');
    assert(r.time <= 40, 'masher should lose quickly, took ' + r.time.toFixed(1) + 's');
    assert(r.tookDamage, 'masher cannot avoid damage');
  });
});

test('a reasonable human-paced style (block, punish whiffs, special) can still win', () => {
  const seeds = [1, 2, 3, 7, 42, 99, 123, 202, 555, 9001];
  const results = seeds.map((s) => runMatch(s, skilledBot));
  const wins = results.filter((r) => r.winner === 'jensen').length;
  const losses = results.filter((r) => r.winner === 'congressman').length;
  console.log('   skilled human-paced bot: ' + wins + 'W ' + losses + 'L, avg AI rounds ' + avg(results.map((r) => r.scores[1])).toFixed(2) + ', avg time ' + avg(results.map((r) => r.time)).toFixed(1) + 's');
  assert(results.every((r) => r.status === 'ended'), 'all matches should finish');
  assert(wins >= 5, 'reasonable play must stay viable: ' + wins + '/' + seeds.length);
  assert(losses >= 1, 'the AI should remain a real threat');
});

test('result fields and share text', () => {
  const result = {
    winner: 'jensen', winnerName: '黄仁勋', scores: [2, 1], rounds: 3,
    time: 83.46, specialHits: { jensen: 2, congressman: 1 }, specialHitsTotal: 3
  };
  const share = L.buildShareText(result);
  assert(share.includes('黄仁勋 vs 美国国会议员'));
  assert(share.includes('黄仁勋 获胜  2 : 1'));
  assert(share.includes('01:23.5'));
  assert(share.includes('回合 3'));
  assert(share.includes('黄仁勋 2 次 / 国会议员 1 次'));
  assert(share.includes('同人恶搞 · 非官方 · 纯属虚构 · 非商业'));
  assert(!/https?:\/\//.test(share));
  assert.strictEqual(L.formatTime(0), '00:00.0');
  assert.strictEqual(L.formatTime(60), '01:00.0');
  assert.strictEqual(L.formatTime(83.46), '01:23.5');
});

test('HTML is self-contained, compliant and labels all controls', () => {
  assert(html.includes('黄仁勋'));
  assert(html.includes('国会议员'));
  assert(html.includes('美国国会议员'));
  assert(html.includes('同人恶搞 · 非官方 · 纯属虚构 · 非商业'));
  assert(html.includes('HEARING'));
  assert(html.includes('听证会'));
  assert(html.includes('皮衣冲锋'));
  assert(html.includes('传票连击'));
  assert(html.includes('A/D'));
  assert(html.includes('空格'));
  assert(html.includes('id="soundBtn"') && html.includes('音效开关'), 'sound toggle present');
  assert(html.includes('id="hpGhostLeft"') && html.includes('id="hpGhostRight"'), 'damage ghost bars present');
  ['ROUND 1', 'FIGHT!', 'POW!', 'BANG!', 'WHAM!!', 'K.O.!', 'CRACK!'].forEach((word) => {
    assert(html.includes(word), 'comic SFX word missing: ' + word);
  });
  ['DRAW!', 'TIME UP!', 'SUPER!', 'WINNER!', 'DEFEAT!'].forEach((word) => {
    assert(html.includes(word), 'comic banner word missing: ' + word);
  });
  assert(/\.ctrl-btn\.special\.ready/.test(html) && html.includes('hp-left'), 'comic HUD/controls styles present');
  assert(html.includes('AudioContext') && html.includes('playSfx'), 'synthesized sound hooks present');
  assert(!/NVIDIA/i.test(html));
  assert(!html.includes('英伟达'));
  assert(!/https?:\/\//i.test(html));
  assert(!/<img\b/i.test(html));
  assert(!/<audio\b/i.test(html));
  assert(!/<link\b/i.test(html));
  assert(!/<video\b/i.test(html));
  assert(!/\bfetch\s*\(/.test(html));
  assert(!/XMLHttpRequest/.test(html));
  assert(!/import\s*\(/.test(html));
  assert(!/[刀血尸死枪]/.test(html), 'no violent/weapon imagery words in game html');
  const logic = JSON.stringify({
    attacks: L.ATTACKS, profiles: L.AI_PROFILES
  });
  assert(!/[刀血尸死枪]/.test(logic));
});

console.log('\n' + passed + ' tests passed' + (process.exitCode ? ' (with failures)' : ''));
