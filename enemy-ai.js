// Enemy movement and attack timing run on the same fixed step as the player.
const EnemyAI = (() => {
  // Encounter data uses the array index to identify the enemy type.
  const types = [
    {name: 'ROVER', hp: 2, w: 46, h: 38, speed: 75, patrol: 72, notice: 222, drop: 1, pattern: ['lunge']},
    {name: 'SAYAP', hp: 2, w: 52, h: 38, speed: 48, patrol: 74, notice: 320, drop: 1, air: 12, spacing: 155, pattern: ['pulse']},
    {name: 'TURRET', hp: 4, w: 49, h: 46, speed: 0, patrol: 0, notice: 330, drop: 2, mount: true, pattern: ['double']},
    {name: 'TAMBANG', hp: 3, w: 50, h: 40, speed: 70, patrol: 112, notice: 243, drop: 3, pattern: ['charge']},
    {name: 'PERISAI', hp: 5, w: 56, h: 49, speed: 34, patrol: 67, notice: 285, drop: 2, armor: 3, pattern: ['cover']},
    {name: 'LOBOT', hp: 3, w: 53, h: 45, speed: 20, patrol: 54, notice: 365, drop: 3, spacing: 240, pattern: ['lob']},
    {name: 'KILAT', hp: 3, w: 49, h: 33, speed: 81, patrol: 100, notice: 320, drop: 1, air: 19, spacing: 172, pattern: ['dart']},
    {name: 'KALAJENGKING', hp: 6, w: 62, h: 46, speed: 39, patrol: 82, notice: 298, drop: 3, pattern: ['sweep']},
    {name: 'SENTINEL', hp: 7, w: 63, h: 57, speed: 27, patrol: 74, notice: 366, drop: 2, pattern: ['fan', 'double']},
    {name: 'WALI-07', hp: 28, w: 126, h: 102, speed: 42, patrol: 125, notice: 440, drop: 3, boss: true, pattern: ['bossFan', 'bossLob']}
  ];

  const attacks = {
    lunge:   {range: 94,  tell: .36, duration: .40, recovery: .67, charge: 222},
    charge:  {range: 140, tell: .56, duration: .52, recovery: .80, charge: 267},
    pulse:   {range: 285, tell: .48, duration: .25, recovery: .91, speed: 171, volleys: [[0, [0]]]},
    double:  {range: 306, tell: .48, duration: .35, recovery: .98, speed: 190, volleys: [[0, [0]], [.20, [0]]]},
    cover:   {range: 229, tell: .57, duration: .27, recovery: 1.05, speed: 171, volleys: [[0, [-.09, .09]]]},
    lob:     {range: 338, tell: .72, duration: .29, recovery: 1.34, flight: 1.04, radius: 37},
    dart:    {range: 255, tell: .37, duration: .39, recovery: .91, speed: 208, volleys: [[0, [0]], [.14, [0]], [.28, [0]]]},
    sweep:   {range: 271, tell: .50, duration: .30, recovery: .95, speed: 224, lane: true, volleys: [[0, [0]], [.17, [0]]]},
    fan:     {range: 326, tell: .59, duration: .30, recovery: 1.06, speed: 175, volleys: [[0, [-.19, 0, .19]]]},
    bossFan: {range: 420, tell: .69, duration: .36, recovery: 1.00, speed: 184, volleys: [[0, [-.22, 0, .22]]]},
    bossLob: {range: 399, tell: .77, duration: .30, recovery: 1.09, flight: 1.10, radius: 48},
    bossBurst: {range: 420, tell: .54, duration: .58, recovery: .83, speed: 201, volleys: [[0, [-.25, 0, .25]], [.32, [-.12, .12]]]},
    bossSweep: {range: 392, tell: .62, duration: .58, recovery: .85, speed: 254, lane: true, volleys: [[0, [0]], [.23, [0]], [.46, [0]]]},
    shock:   {range: 72,  tell: .57, duration: .29, recovery: 1.03, radius: 82}
  };

  const secondPhase = ['bossBurst', 'bossSweep', 'bossLob'];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const committed = e => e.state === 'windup' || e.state === 'attack';

  function setState(e, state) {
    e.state = state;
    e.time = 0;
  }

  function findFloor(platforms, x, feet, floor) {
    for (const [left, width, top] of platforms) {
      if (x >= left && x <= left + width && feet <= top + 4) floor = Math.min(floor, top);
    }
    return floor;
  }

  function create(positions, world) {
    const enemies = positions.map(([x, y, type], id) => {
      const kind = types[type];
      const deck = kind.mount ? findFloor(world.platforms, x, 0, world.floor) : world.floor;
      const homeY = kind.air ? y - 7 : deck - Math.floor(kind.h / 2);
      return {
        id, type, kind, x, y: homeY, homeY,
        left: Math.max(kind.w / 2, x - kind.patrol),
        right: Math.min(world.end - kind.w / 2, x + kind.patrol),
        dir: -1, hp: kind.hp, armor: kind.armor || 0, phase: 1,
        state: 'patrol', time: 0, clock: id * .43, travel: 0,
        flash: 0, recoil: 0, nextPattern: 0, volley: 0, hitDuringCharge: false,
        attack: null, aimX: x, aimY: homeY, impactY: deck
      };
    });
    return {enemies, world, rest: 0, activeAttacks: 0, bossAttacking: false};
  }

  function move(e, velocity, dt) {
    const next = clamp(e.x + velocity * dt, e.left, e.right);
    e.travel += Math.abs(next - e.x);
    e.x = next;
  }

  function patrol(e, dt) {
    if (!e.kind.speed || e.kind.boss) return;
    move(e, e.dir * e.kind.speed * .54, dt);
    if (e.x <= e.left || e.x >= e.right) e.dir *= -1;
  }

  function muzzle(e) {
    return {
      x: e.x + e.dir * e.kind.w * .39,
      y: e.attack.lane ? e.homeY + e.kind.h * .27 : e.y - e.kind.h * .06
    };
  }

  function beginAttack(e, attack, b) {
    const {player, end, platforms, floor} = b.world;
    e.attack = attack;
    // Capture the target once, at the start of the visible warning.
    const shock = attack === attacks.shock;
    e.aimX = shock ? e.x : clamp(player.x, 20, end - 20);
    e.aimY = player.y - (player.duck ? 16 : 26);
    e.impactY = shock ? floor : findFloor(platforms, e.aimX, player.y, floor);
    e.volley = 0;
    e.hitDuringCharge = false;
    if (!shock) e.nextPattern++;
    setState(e, 'windup');
    b.activeAttacks++;
    b.bossAttacking ||= !!e.kind.boss;
    b.rest = .29;
    b.world.sound(e.kind.boss ? 210 : 345, .12, 'triangle', .038);
  }

  function shoot(e, world, offsets) {
    const {x, y} = muzzle(e);
    const a = e.attack;
    const aimed = Math.atan2(e.aimY - y, Math.max(16, (e.aimX - x) * e.dir));
    const tilt = a.lane ? 0 : clamp(aimed, -1.05, 1.05);

    for (const offset of offsets) {
      const angle = tilt + offset;
      world.fire({
        x, y, vx: Math.cos(angle) * a.speed * e.dir, vy: Math.sin(angle) * a.speed,
        ttl: 2.8, player: false, kind: a.lane ? 'low' : 'pulse'
      });
    }
    e.recoil = .13;
    world.burst(x, y, '#ffe1a1', 4);
    world.sound(e.kind.boss ? 115 : 164, .10, 'triangle', .033);
  }

  function fireShell(e, world) {
    const {x, y} = muzzle(e);
    const {flight, radius} = e.attack;
    const grav = 400;
    const targetY = e.impactY - 3;
    world.fire({
      x, y, vx: (e.aimX - x) / flight, vy: (targetY - y) / flight - grav * flight / 2,
      grav, ttl: flight + .15, age: 0, flight, targetX: e.aimX, targetY, radius,
      player: false, kind: 'shell'
    });
    e.recoil = .17;
    world.burst(x, y, '#ffe2a3', 6);
    world.sound(142, .18, 'triangle', .042);
  }

  function doAttack(e, dt, world) {
    const a = e.attack;
    if (a === attacks.shock) {
      if (e.volley === 0) {
        impact(e.aimX, e.impactY - 3, a.radius, world);
        e.volley++;
      }
    } else if (a.charge) {
      move(e, e.dir * a.charge, dt);
      const {player} = world;
      const near = Math.abs(e.x - player.x) < e.kind.w * .38 + 8;
      const height = Math.abs((player.y - 20) - e.y);
      if (near && height < e.kind.h / 2 + 13 && !e.hitDuringCharge) {
        e.hitDuringCharge = true;
        world.hitPlayer(1, e.x);
      }
    } else if (a.flight) {
      if (e.volley === 0) {
        fireShell(e, world);
        e.volley++;
      }
    } else {
      while (e.volley < a.volleys.length && e.time >= a.volleys[e.volley][0]) {
        shoot(e, world, a.volleys[e.volley][1]);
        e.volley++;
      }
    }
    if (e.time >= a.duration) setState(e, 'recovery');
  }

  function updateEnemy(e, b, dt, cameraX) {
    e.time += dt;
    e.clock += dt;
    e.flash -= dt;
    e.recoil -= dt;
    if (e.hp <= 0) return;

    const {player, width} = b.world;
    const dx = player.x - e.x;
    const distance = Math.abs(dx);
    const onScreen = e.x > cameraX + 20 && e.x < cameraX + width - 25;
    const alerted = onScreen && distance < e.kind.notice;
    const face = Math.sign(dx) || e.dir;
    if (e.kind.air) e.y = e.homeY + Math.sin(e.clock * (e.type === 6 ? 4.8 : 3.2)) * e.kind.air;

    switch (e.state) {
      case 'patrol':
        if (alerted) {
          e.dir = face;
          setState(e, 'alert');
        } else {
          patrol(e, dt);
        }
        return;

      case 'alert':
        if (!alerted) setState(e, 'patrol');
        else if (e.time > .21 + e.id % 3 * .065) setState(e, 'aim');
        return;

      case 'windup':
        if (!onScreen) {
          setState(e, 'recovery');
        } else if (e.time >= e.attack.tell) {
          setState(e, 'attack');
          doAttack(e, 0, b.world);
        }
        return;

      case 'attack':
        if (!onScreen) setState(e, 'recovery');
        else doAttack(e, dt, b.world);
        return;

      case 'recovery':
        if (e.time >= e.attack.recovery) setState(e, alerted ? 'aim' : 'patrol');
        return;

      case 'phaseChange':
        if (e.time >= .78) setState(e, alerted ? 'aim' : 'patrol');
        return;
    }

    if (!alerted) {
      setState(e, 'patrol');
      return;
    }
    if (distance > 9) e.dir = face;

    const pattern = e.phase === 2 ? secondPhase : e.kind.pattern;
    const closeToBoss = e.kind.boss && distance < attacks.shock.range && player.y > b.world.floor - 37;
    const a = closeToBoss ? attacks.shock : attacks[pattern[e.nextPattern % pattern.length]];
    const sameLevel = !a.charge || Math.abs(player.y - 20 - e.y) < 30;
    const canAttack = !b.bossAttacking && b.rest <= 0 && b.activeAttacks < (e.kind.boss ? 1 : 2);
    const chargeLimit = e.dir > 0 ? e.right : e.left;
    const chargeCanReach = !a.charge || (player.x - chargeLimit) * e.dir < e.kind.w * .38 + 8;
    if (distance <= a.range && sameLevel && canAttack && chargeCanReach) {
      beginAttack(e, a, b);
      return;
    }

    const speed = e.kind.speed * (e.phase === 2 ? 1.27 : 1);
    if (distance > a.range * .78 || (!sameLevel && distance > 38)) {
      move(e, face * speed, dt);
    } else if (distance < (e.kind.spacing || 0) * .72) {
      move(e, -face * speed * .65, dt);
    }
  }

  function update(b, dt, cameraX) {
    b.rest -= dt;
    b.activeAttacks = 0;
    b.bossAttacking = false;
    for (const e of b.enemies) {
      if (e.hp > 0 && committed(e)) {
        b.activeAttacks++;
        b.bossAttacking ||= !!e.kind.boss;
      }
    }
    for (const e of b.enemies) updateEnemy(e, b, dt, cameraX);
  }

  function guarding(e) {
    return e.armor > 0 && e.state !== 'attack' && e.state !== 'recovery';
  }

  function hit(e, damage, incomingSide, world) {
    if (e.hp <= 0) return;
    if (guarding(e) && incomingSide === e.dir) {
      e.armor = Math.max(0, e.armor - damage);
      world.burst(e.x + e.dir * e.kind.w * .36, e.y, '#ffeab0', e.armor ? 6 : 16);
      world.sound(e.armor ? 232 : 152, .14, 'triangle', .034);
      return;
    }

    e.hp = Math.max(0, e.hp - damage);
    e.flash = .15;
    world.burst(e.x, e.y - 2, '#addfdc', 7);
    if (e.hp === 0) {
      setState(e, 'wreck');
      world.burst(e.x, e.y, '#ffac6c', e.kind.boss ? 45 : 20);
      world.burst(e.x, e.y, '#89819a', e.kind.boss ? 25 : 9);
      world.sound(e.kind.boss ? 63 : 94, .27, 'sawtooth', .036);
      world.drop(e);
    } else if (e.kind.boss && e.phase === 1 && e.hp <= e.kind.hp / 2) {
      e.phase = 2;
      e.nextPattern = 0;
      setState(e, 'phaseChange');
      world.burst(e.x, e.y - 17, '#ffd580', 31);
      world.sound(85, .35, 'sawtooth', .047);
    } else {
      world.sound(183, .13, 'triangle', .026);
    }
  }

  function impact(x, y, radius, world) {
    world.burst(x, y - 4, '#ffb566', 18);
    world.burst(x, y - 4, '#cfc0ac', 10);
    world.sound(84, .19, 'sine', .05);
    if (Math.abs(world.player.x - x) < radius && Math.abs(world.player.y - y) < 33) {
      world.hitPlayer(1, x);
    }
  }

  return {create, update, hit, guarding, impact};
})();
