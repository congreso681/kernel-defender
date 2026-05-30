/* ═══════════════════════════════════════════════════════════════════
   KERNEL DEFENDER — game.js
   Versión web (HTML5 Canvas) del shooter educativo para SO1
   Analogía: el game loop ≈ ciclo del scheduler; cada enemigo ≈ proceso
   ═══════════════════════════════════════════════════════════════════ */

'use strict';

/* ──────────────────────────────────────────────
   1. CONSTANTES Y CONFIGURACIÓN
────────────────────────────────────────────── */
const CFG = {
  TARGET_FPS: 60,
  PLAYER_SPEED: 220,
  PLAYER_DASH_SPEED: 520,
  PLAYER_DASH_DURATION: 0.18,   // segundos
  PLAYER_DASH_COOLDOWN: 1.2,
  PLAYER_INVUL_AFTER_DASH: 0.4,
  BULLET_SPEED: 480,
  SPAWN_INTERVAL_INIT: 2.2,     // segundos entre spawns
  SPAWN_INTERVAL_MIN: 0.7,
  SPAWN_ACCEL: 0.003,           // aceleración de spawn cada frame
  RESOURCE_LOSS: { cpu: 12, ram: 10, io: 8 }, // pérdida al escapar 1 enemigo
};

/* ──────────────────────────────────────────────
   2. ESTADO GLOBAL DEL JUEGO
   Analogía: equivale a la PCB (Process Control Block) del sistema
────────────────────────────────────────────── */
const G = {
  canvas: null, ctx: null,
  W: 800, H: 600,           // se recalcula en resize
  running: false,
  paused: false,
  lastTime: 0,
  score: 0,
  kills: 0,
  gameOverCause: '',
  resources: { cpu: 100, ram: 100, io: 100 },
  player: null,
  bullets: [],
  enemies: [],
  particles: [],
  spawnTimer: 0,
  spawnInterval: CFG.SPAWN_INTERVAL_INIT,
  currentWeapon: 0,
  rafId: null,
  // Estado de inputs
  keys: {},
  touch: {
    joystickActive: false,
    joystickId: null,
    joyStart: { x: 0, y: 0 },
    joyDelta: { x: 0, y: 0 },
    firing: false,
    dashing: false,
  },
  isMobile: false,
};

/* ──────────────────────────────────────────────
   3. UTILIDADES
────────────────────────────────────────────── */
const rnd   = (a, b) => a + Math.random() * (b - a);
const rndI  = (a, b) => Math.floor(rnd(a, b + 1));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist  = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const norm  = (dx, dy) => { const m = Math.hypot(dx, dy) || 1; return { x: dx/m, y: dy/m }; };

/* Hex con alpha */
function hexAlpha(hex, a) {
  const n = parseInt(hex.replace('#',''), 16);
  return `rgba(${(n>>16)&255},${(n>>8)&255},${n&255},${a})`;
}

/* ──────────────────────────────────────────────
   4. SISTEMA DE ARMAS
   Analogía: algoritmos de scheduling (CPU dispatch)
────────────────────────────────────────────── */
const WEAPONS = [
  {
    /* W1: FIFO Blaster — First In First Out
       Procesa el proyectil que llegó primero, sin prioridad */
    name: 'FIFO Blaster', algo: 'FIFO',
    color: '#00d4ff', cooldown: 0.18, dmg: 12,
    fire(player, enemies) {
      return [mkBullet(player.x, player.y, 0, -1, this.dmg, this.color)];
    }
  },
  {
    /* W2: Quantum Burst — Round Robin
       Ráfagas de 3 proyectiles (quantum de tiempo = 3 ticks) */
    name: 'Quantum Burst', algo: 'Round Robin',
    color: '#a855f7', cooldown: 0.08, dmg: 8,
    _burst: 0, _burstMax: 3, _burstCooldown: 0.5, _burstTimer: 0,
    fire(player, enemies) {
      if (this._burstTimer > 0) return [];
      if (this._burst >= this._burstMax) { this._burst = 0; this._burstTimer = this._burstCooldown; return []; }
      this._burst++;
      const spread = (Math.random() - .5) * 0.15;
      return [mkBullet(player.x, player.y, spread, -1, this.dmg, this.color)];
    },
    update(dt) { if (this._burstTimer > 0) this._burstTimer -= dt; }
  },
  {
    /* W3: Priority Sniper — Priority Queue
       Auto-apunta al proceso (enemigo) de mayor prioridad = más cerca */
    name: 'Priority Sniper', algo: 'Priority Queue',
    color: '#ff2255', cooldown: 0.4, dmg: 35,
    fire(player, enemies) {
      if (!enemies.length) return [mkBullet(player.x, player.y, 0, -1, this.dmg, this.color)];
      // Prioridad = distancia mínima al jugador (proceso más urgente)
      let target = enemies.reduce((best, e) => dist(player, e) < dist(player, best) ? e : best, enemies[0]);
      const d = norm(target.x - player.x, target.y - player.y);
      return [mkBullet(player.x, player.y, d.x, d.y, this.dmg, this.color, true)];
    }
  },
  {
    /* W4: Multishot Array — Multilevel Queue
       3 colas (ángulos) ejecutadas en paralelo */
    name: 'Multishot Array', algo: 'Multilevel Queue',
    color: '#39ff14', cooldown: 0.3, dmg: 10,
    fire(player, enemies) {
      const angles = [-20, 0, 20].map(a => a * Math.PI / 180);
      return angles.map(a => {
        const dx = Math.sin(a); const dy = -Math.cos(a);
        return mkBullet(player.x, player.y, dx, dy, this.dmg, this.color);
      });
    }
  },
  {
    /* W5: Quick Terminator — SJF (Shortest Job First)
       Mayor daño a procesos con menos vida restante (burst time corto) */
    name: 'Quick Terminator', algo: 'SJF',
    color: '#ffe53b', cooldown: 0.25, dmg: 18,
    fire(player, enemies) {
      // En SJF seleccionamos el proceso con menor burst restante (hp)
      let target = null;
      if (enemies.length) {
        target = enemies.reduce((best, e) => e.hp < best.hp ? e : best, enemies[0]);
      }
      const bullet = mkBullet(player.x, player.y, 0, -1, this.dmg, this.color);
      bullet.sjfTarget = target;   // perseguirá al objetivo más débil
      return [bullet];
    }
  },
];

function mkBullet(x, y, dx, dy, dmg, color, homing = false) {
  return {
    x, y,
    dx, dy: dy || -1,
    speed: CFG.BULLET_SPEED,
    dmg,
    color,
    homing,
    radius: 4,
    alive: true,
    trail: [],
  };
}

/* ──────────────────────────────────────────────
   5. JUGADOR — INIT-0 (PID 0)
   Analogía: proceso idle / init del kernel
────────────────────────────────────────────── */
function createPlayer() {
  return {
    x: G.W / 2, y: G.H * 0.82,
    radius: 16,
    speed: CFG.PLAYER_SPEED,
    hp: 1,                        // INIT-0 no tiene HP, los recursos son el HP
    dashTimer: 0,
    dashCooldown: 0,
    invulTimer: 0,
    isDashing: false,
    weaponTimer: 0,
    angle: 0,                     // rotación visual
    thruster: 0,
  };
}

/* ──────────────────────────────────────────────
   6. DEFINICIONES DE ENEMIGOS
   Analogía: tipos de procesos problemáticos del kernel
────────────────────────────────────────────── */
const ENEMY_DEFS = {
  Zombie: {
    /* Proceso zombie: terminado pero no recolectado (wait() pendiente) */
    hp: 30, speed: 55, color: '#8b8b8b', size: 14,
    score: 10, resourceDmg: 'cpu',
    init(e) { e.moveAngle = 0; },
    update(e, dt) { e.y += e.speed * dt; },
    draw(ctx, e) { drawZombie(ctx, e); }
  },
  Orphan: {
    /* Proceso huérfano: padre terminado, sigue corriendo sin control */
    hp: 20, speed: 90, color: '#ff9f43', size: 12,
    score: 15, resourceDmg: 'ram',
    init(e) { e.spawnTimer = 5; },
    update(e, dt, enemies) {
      // Busca al jugador (comportamiento de proceso sin padre = errático)
      const dx = G.player.x - e.x, dy = G.player.y - e.y;
      const n = norm(dx, dy);
      e.x += n.x * e.speed * dt;
      e.y += n.y * e.speed * dt;
      e.spawnTimer -= dt;
      if (e.spawnTimer <= 0) {
        // Spawnea 2 Zombies (proceso que forkea sin control)
        for (let i = 0; i < 2; i++) spawnEnemy('Zombie', e.x + rnd(-20,20), e.y);
        e.spawnTimer = 5;
      }
    },
    draw(ctx, e) { drawOrphan(ctx, e); }
  },
  Daemon: {
    /* Proceso demonio: corre en background, difícil de ver */
    hp: 50, speed: 150, color: '#9b59b6', size: 16,
    score: 25, resourceDmg: 'io',
    init(e) { e.zigTimer = 0; e.zigDir = 1; e.alpha = 0.55; },
    update(e, dt) {
      e.y += e.speed * dt;
      e.zigTimer -= dt;
      if (e.zigTimer <= 0) { e.zigDir *= -1; e.zigTimer = rnd(0.3, 0.8); }
      e.x = clamp(e.x + e.zigDir * 110 * dt, e.size, G.W - e.size);
      e.alpha = 0.45 + Math.sin(Date.now() * 0.005) * 0.15;
    },
    draw(ctx, e) { drawDaemon(ctx, e); }
  },
  ForkBomb: {
    /* Fork bomb: se replica hasta saturar el sistema */
    hp: 10, speed: 0, color: '#ff2255', size: 13,
    score: 20, resourceDmg: 'cpu',
    init(e) { e.forkTimer = 3; e.gen = e.gen || 0; },
    update(e, dt, enemies) {
      e.forkTimer -= dt;
      if (e.forkTimer <= 0 && e.gen < 3) {   // máx 3 generaciones
        for (let i = 0; i < 2; i++) {
          const ne = spawnEnemy('ForkBomb', e.x + rnd(-30,30), e.y + rnd(-20,20));
          if (ne) ne.gen = e.gen + 1;
        }
        e.forkTimer = 3;
      }
    },
    draw(ctx, e) { drawForkBomb(ctx, e); }
  },
  PageFault: {
    /* Page fault: referencia a memoria inválida → teleport aleatorio */
    hp: 80, speed: 60, color: '#00e5ff', size: 18,
    score: 35, resourceDmg: 'ram',
    init(e) { e.teleTimer = 2; e.flashTimer = 0; },
    update(e, dt) {
      e.y += e.speed * dt;
      e.teleTimer -= dt;
      if (e.teleTimer <= 0) {
        e.x = rnd(e.size, G.W - e.size);
        e.y = rnd(20, G.H * 0.5);
        e.teleTimer = 2;
        e.flashTimer = 0.25;
      }
      if (e.flashTimer > 0) e.flashTimer -= dt;
    },
    draw(ctx, e) { drawPageFault(ctx, e); }
  },
  RaceCondition: {
    /* Race condition: par de procesos en conflicto por recurso compartido */
    hp: 40, speed: 80, color: '#ff6b35', size: 13,
    score: 30, resourceDmg: 'io',
    init(e) {
      // Se manejan en pares (ver spawnRaceCondition)
    },
    update(e, dt) {
      e.y += e.speed * dt;
      e.x = clamp(e.x + Math.sin(Date.now() * 0.003 + e.phase) * 60 * dt, e.size, G.W - e.size);
      // Revivir si el compañero murió hace poco y yo muero
      if (e.partner && !e.partner.alive && e.reviveTimer > 0) {
        e.reviveTimer -= dt;
        if (e.reviveTimer <= 0) {
          e.partner.alive = true;
          e.partner.hp = e.partner.maxHp;
          G.enemies.push(e.partner);
          spawnParticles(e.partner.x, e.partner.y, '#ff6b35', 8);
        }
      }
    },
    draw(ctx, e) { drawRaceCondition(ctx, e); }
  },
};

/* ──────────────────────────────────────────────
   7. SPAWN DE ENEMIGOS
────────────────────────────────────────────── */
const SPAWN_POOL = ['Zombie','Zombie','Zombie','Orphan','Daemon','ForkBomb','PageFault','RaceCondition'];

function spawnEnemy(type, x, y) {
  const def = ENEMY_DEFS[type];
  if (!def) return null;
  const e = {
    type, alive: true,
    x: x !== undefined ? x : rnd(def.size, G.W - def.size),
    y: y !== undefined ? y : -def.size,
    hp: def.hp, maxHp: def.hp,
    speed: def.speed * rnd(0.85, 1.2),
    color: def.color, size: def.size,
    score: def.score, resourceDmg: def.resourceDmg,
    phase: Math.random() * Math.PI * 2,
    reviveTimer: 0,
    partner: null,
  };
  def.init(e);
  G.enemies.push(e);
  return e;
}

function spawnRaceCondition() {
  /* Race Condition: dos procesos enlazados. Analogía: CS (Critical Section) */
  const x1 = rnd(40, G.W / 2 - 20);
  const x2 = G.W - x1;
  const e1 = spawnEnemy('RaceCondition', x1);
  const e2 = spawnEnemy('RaceCondition', x2);
  if (e1 && e2) {
    e1.partner = e2; e2.partner = e1;
    e1.linkedColor = '#ff6b35'; e2.linkedColor = '#ff6b35';
    e1.deathTime = 0; e2.deathTime = 0;
  }
}

function spawnWave() {
  const r = Math.random();
  if (r < 0.12 && G.score > 200) {
    spawnRaceCondition();
  } else {
    // Elegir tipo por score (proceso scheduling por prioridad)
    let pool = ['Zombie','Zombie','Orphan'];
    if (G.score > 100) pool.push('Daemon','ForkBomb');
    if (G.score > 300) pool.push('PageFault');
    if (G.score > 500) pool.push('RaceCondition');
    const type = pool[Math.floor(Math.random() * pool.length)];
    spawnEnemy(type);
  }
}

/* ──────────────────────────────────────────────
   8. PARTÍCULAS
   Analogía: interrupciones / señales visuales del kernel
────────────────────────────────────────────── */
function spawnParticles(x, y, color, count = 12) {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + rnd(0, 0.5);
    const spd = rnd(60, 200);
    G.particles.push({
      x, y,
      dx: Math.cos(angle) * spd,
      dy: Math.sin(angle) * spd,
      life: rnd(0.4, 0.9),
      maxLife: 0.8,
      color,
      size: rnd(2, 5),
      alive: true,
    });
  }
}

/* ──────────────────────────────────────────────
   9. LÓGICA DE DISPARO
────────────────────────────────────────────── */
function fireWeapon() {
  const w = WEAPONS[G.currentWeapon];
  if (G.player.weaponTimer > 0) return;
  const newBullets = w.fire(G.player, G.enemies);
  G.bullets.push(...newBullets);
  G.player.weaponTimer = w.cooldown;
  // Efecto visual de disparo
  spawnParticles(G.player.x, G.player.y - 10, w.color, 3);
}

/* ──────────────────────────────────────────────
   10. UPDATE — LÓGICA PRINCIPAL (scheduler)
   Analogía: ciclo del scheduler del SO; cada entidad = proceso en CPU
────────────────────────────────────────────── */
function update(dt) {
  if (!G.running) return;

  const p = G.player;

  /* ── Movimiento del jugador ── */
  let mvx = 0, mvy = 0;

  // Teclado
  if (G.keys['ArrowLeft']  || G.keys['KeyA']) mvx -= 1;
  if (G.keys['ArrowRight'] || G.keys['KeyD']) mvx += 1;
  if (G.keys['ArrowUp']    || G.keys['KeyW']) mvy -= 1;
  if (G.keys['ArrowDown']  || G.keys['KeyS']) mvy += 1;

  // Joystick táctil
  if (G.touch.joystickActive) {
    mvx += G.touch.joyDelta.x;
    mvy += G.touch.joyDelta.y;
  }

  // Normalizar diagonal
  if (mvx !== 0 && mvy !== 0) { mvx *= 0.707; mvy *= 0.707; }

  // Dash
  if (p.dashTimer > 0) p.dashTimer -= dt;
  if (p.dashCooldown > 0) p.dashCooldown -= dt;
  if (p.invulTimer > 0) p.invulTimer -= dt;

  const isDashing = p.dashTimer > 0;
  const speed = isDashing ? CFG.PLAYER_DASH_SPEED : p.speed;

  p.x = clamp(p.x + mvx * speed * dt, p.radius, G.W - p.radius);
  p.y = clamp(p.y + mvy * speed * dt, p.radius, G.H - p.radius);

  p.angle += dt * 1.5;
  p.thruster = (p.thruster + dt * 8) % (Math.PI * 2);

  /* ── Timer de arma ── */
  if (p.weaponTimer > 0) p.weaponTimer -= dt;

  // Update interno de arma con cooldown propio (Round Robin)
  if (WEAPONS[G.currentWeapon].update) WEAPONS[G.currentWeapon].update(dt);

  /* ── Disparo automático si ESPACIO / táctil ── */
  if (G.keys['Space'] || G.touch.firing) fireWeapon();

  /* ── Proyectiles ── */
  for (const b of G.bullets) {
    if (!b.alive) continue;

    // SJF: el proyectil persigue al objetivo más débil
    if (b.sjfTarget && b.sjfTarget.alive) {
      const d = norm(b.sjfTarget.x - b.x, b.sjfTarget.y - b.y);
      b.dx += d.x * 6 * dt;
      b.dy += d.y * 6 * dt;
      const m = Math.hypot(b.dx, b.dy);
      b.dx /= m; b.dy /= m;
    }

    // Homing (Priority Sniper)
    if (b.homing && G.enemies.length) {
      const closest = G.enemies.filter(e=>e.alive).reduce(
        (best, e) => dist(b, e) < dist(b, best) ? e : best,
        G.enemies.find(e=>e.alive) || { x:b.x, y:b.y-999 }
      );
      if (closest) {
        const d = norm(closest.x - b.x, closest.y - b.y);
        b.dx += d.x * 4 * dt;
        b.dy += d.y * 4 * dt;
        const m = Math.hypot(b.dx, b.dy);
        b.dx /= m; b.dy /= m;
      }
    }

    b.trail.push({ x: b.x, y: b.y });
    if (b.trail.length > 8) b.trail.shift();

    b.x += b.dx * b.speed * dt;
    b.y += b.dy * b.speed * dt;

    if (b.x < 0 || b.x > G.W || b.y < -20 || b.y > G.H) b.alive = false;
  }
  G.bullets = G.bullets.filter(b => b.alive);

  /* ── Spawn de enemigos (Scheduler de procesos nuevos) ── */
  G.spawnTimer += dt;
  if (G.spawnTimer >= G.spawnInterval) {
    G.spawnTimer = 0;
    G.spawnInterval = Math.max(CFG.SPAWN_INTERVAL_MIN, G.spawnInterval - CFG.SPAWN_ACCEL * G.score);
    spawnWave();
  }

  /* ── Update enemigos ── */
  for (const e of G.enemies) {
    if (!e.alive) continue;
    const def = ENEMY_DEFS[e.type];
    if (def && def.update) def.update(e, dt, G.enemies);

    // Enemigo llegó al fondo → consume recurso (proceso escapó del scheduler)
    if (e.y - e.size > G.H) {
      e.alive = false;
      damageResource(e.resourceDmg, CFG.RESOURCE_LOSS[e.resourceDmg]);
      spawnParticles(e.x, G.H - 10, '#ff2255', 6);
    }
  }

  /* ── Colisiones bala → enemigo ── */
  for (const b of G.bullets) {
    if (!b.alive) continue;
    for (const e of G.enemies) {
      if (!e.alive) continue;
      if (dist(b, e) < b.radius + e.size) {
        // SJF: bonus de daño si el objetivo tiene poca vida
        let dmg = b.dmg;
        if (b.sjfTarget === e && e.hp < e.maxHp * 0.3) dmg *= 1.8;

        e.hp -= dmg;
        b.alive = false;
        spawnParticles(b.x, b.y, b.color, 4);
        showDmgFloat(b.x, b.y, Math.round(dmg), b.color);

        // Race Condition: si uno muere, el compañero revive en 2s
        if (e.hp <= 0) {
          killEnemy(e);
        }
        break;
      }
    }
  }

  /* ── Partículas ── */
  for (const pt of G.particles) {
    if (!pt.alive) continue;
    pt.life -= dt;
    if (pt.life <= 0) { pt.alive = false; continue; }
    pt.x += pt.dx * dt;
    pt.y += pt.dy * dt;
    pt.dy += 120 * dt; // gravedad ligera
    pt.size *= 0.97;
  }
  G.particles = G.particles.filter(p => p.alive);
  G.enemies   = G.enemies.filter(e => e.alive);
}

function killEnemy(e) {
  e.alive = false;
  G.score += e.score;
  G.kills++;
  spawnParticles(e.x, e.y, e.color, 14);
  updateScoreDisplay();

  // Race Condition: si tenía compañero, activar timer de revive
  if (e.partner && e.partner.alive) {
    e.deathTime = performance.now();
    e.partner.reviveTimer = 2.0;
    // Si ambos mueren en < 1 segundo → no reviven
    if (e.partner.deathTime && (performance.now() - e.partner.deathTime) < 1000) {
      e.partner.reviveTimer = 0;
    }
  }
}

function damageResource(res, amount) {
  G.resources[res] = Math.max(0, G.resources[res] - amount);
  updateResourceBars();
  if (G.resources.cpu <= 0 || G.resources.ram <= 0 || G.resources.io <= 0) {
    const causes = { cpu:'CPU', ram:'RAM', io:'I/O' };
    G.gameOverCause = causes[Object.entries(G.resources).find(([k,v])=>v<=0)?.[0] || 'cpu'];
    gameOver();
  }
}

/* ──────────────────────────────────────────────
   11. RENDER
   Analogía: rutina de flush del frame buffer
────────────────────────────────────────────── */
function render() {
  const ctx = G.ctx;
  const W = G.W, H = G.H;

  // Fondo — gradient cósmico
  ctx.fillStyle = '#020810';
  ctx.fillRect(0, 0, W, H);

  // Rejilla de fondo (espacio de direcciones virtuales)
  ctx.strokeStyle = 'rgba(0,50,80,0.25)';
  ctx.lineWidth = 1;
  const gridSize = 40;
  for (let x = 0; x < W; x += gridSize) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,H); ctx.stroke(); }
  for (let y = 0; y < H; y += gridSize) { ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); }

  // Partículas
  for (const pt of G.particles) {
    const alpha = pt.life / pt.maxLife;
    ctx.globalAlpha = alpha * 0.9;
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Proyectiles
  for (const b of G.bullets) {
    // Trail
    for (let i = 0; i < b.trail.length; i++) {
      const t = b.trail[i];
      const a = (i / b.trail.length) * 0.5;
      ctx.globalAlpha = a;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(t.x, t.y, b.radius * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Bala principal
    ctx.shadowColor = b.color;
    ctx.shadowBlur = 10;
    ctx.fillStyle = b.color;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  // Línea de conexión de Race Condition
  for (const e of G.enemies) {
    if (e.type === 'RaceCondition' && e.partner && e.partner.alive) {
      ctx.strokeStyle = 'rgba(255,107,53,0.4)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(e.x, e.y);
      ctx.lineTo(e.partner.x, e.partner.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // Enemigos
  for (const e of G.enemies) {
    if (!e.alive) continue;
    const def = ENEMY_DEFS[e.type];
    ctx.save();
    if (def.init === ENEMY_DEFS.Daemon.init && e.alpha !== undefined) ctx.globalAlpha = e.alpha;
    if (def.draw) def.draw(ctx, e);
    ctx.globalAlpha = 1;
    ctx.restore();
    // Barra de vida
    drawHpBar(ctx, e);
  }

  // Jugador — INIT-0 (nave)
  drawPlayer(ctx, G.player);

  // Texto de wave info (bottom derecha del canvas)
  ctx.fillStyle = 'rgba(0,212,255,0.3)';
  ctx.font = '11px "Share Tech Mono"';
  ctx.textAlign = 'right';
  ctx.fillText(`SPAWN Δt: ${G.spawnInterval.toFixed(2)}s`, W - 8, H - 8);
  ctx.textAlign = 'left';
}

/* ──────────────────────────────────────────────
   12. FUNCIONES DE DIBUJO DE ENTIDADES
────────────────────────────────────────────── */
function drawPlayer(ctx, p) {
  ctx.save();
  ctx.translate(p.x, p.y);

  const invul = p.invulTimer > 0;
  if (invul && Math.floor(p.invulTimer * 12) % 2 === 0) {
    ctx.restore(); return;
  }

  // Thruster
  ctx.globalAlpha = 0.7;
  const thrLen = 10 + Math.abs(Math.sin(p.thruster)) * 14;
  const grad = ctx.createLinearGradient(0, 0, 0, thrLen + 10);
  grad.addColorStop(0, '#00d4ff');
  grad.addColorStop(1, 'rgba(0,212,255,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-5, 8);
  ctx.lineTo(5, 8);
  ctx.lineTo(3, 8 + thrLen);
  ctx.lineTo(-3, 8 + thrLen);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;

  // Cuerpo nave (hexágono con detalles)
  const w = WEAPONS[G.currentWeapon];
  ctx.shadowColor = w.color;
  ctx.shadowBlur = 14;

  // Alas
  ctx.fillStyle = '#0a2040';
  ctx.strokeStyle = w.color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, -14);
  ctx.lineTo(-18, 6);
  ctx.lineTo(-10, 10);
  ctx.lineTo(0, 2);
  ctx.lineTo(10, 10);
  ctx.lineTo(18, 6);
  ctx.closePath();
  ctx.fill(); ctx.stroke();

  // Cabina
  ctx.fillStyle = w.color;
  ctx.beginPath();
  ctx.arc(0, -4, 5, 0, Math.PI * 2);
  ctx.fill();

  // Dash aura
  if (p.dashTimer > 0) {
    ctx.globalAlpha = (p.dashTimer / CFG.PLAYER_DASH_DURATION) * 0.6;
    ctx.fillStyle = '#00d4ff';
    ctx.beginPath();
    ctx.arc(0, 0, p.radius + 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  ctx.shadowBlur = 0;
  ctx.restore();
}

function drawHpBar(ctx, e) {
  const bw = e.size * 2;
  const bx = e.x - bw / 2;
  const by = e.y - e.size - 7;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(bx, by, bw, 4);
  const pct = e.hp / e.maxHp;
  const barColor = pct > 0.5 ? '#39ff14' : pct > 0.25 ? '#ffe53b' : '#ff2255';
  ctx.fillStyle = barColor;
  ctx.fillRect(bx, by, bw * pct, 4);
}

function drawZombie(ctx, e) {
  ctx.shadowColor = '#999'; ctx.shadowBlur = 6;
  ctx.fillStyle = e.color;
  ctx.beginPath();
  ctx.arc(e.x, e.y, e.size, 0, Math.PI * 2);
  ctx.fill();
  // Cruz en el centro (proceso terminado)
  ctx.strokeStyle = '#ff2255'; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(e.x - 5, e.y - 5); ctx.lineTo(e.x + 5, e.y + 5);
  ctx.moveTo(e.x + 5, e.y - 5); ctx.lineTo(e.x - 5, e.y + 5);
  ctx.stroke();
  ctx.shadowBlur = 0;
}

function drawOrphan(ctx, e) {
  ctx.shadowColor = '#ff9f43'; ctx.shadowBlur = 8;
  ctx.fillStyle = e.color;
  ctx.save(); ctx.translate(e.x, e.y);
  // Triángulo (proceso sin dirección)
  ctx.beginPath();
  ctx.moveTo(0, -e.size); ctx.lineTo(e.size * 0.9, e.size * 0.7);
  ctx.lineTo(-e.size * 0.9, e.size * 0.7); ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
  ctx.shadowBlur = 0;
}

function drawDaemon(ctx, e) {
  ctx.save(); ctx.translate(e.x, e.y);
  ctx.shadowColor = '#9b59b6'; ctx.shadowBlur = 12;
  ctx.fillStyle = e.color;
  // Rombo
  ctx.beginPath();
  ctx.moveTo(0, -e.size); ctx.lineTo(e.size, 0);
  ctx.lineTo(0, e.size); ctx.lineTo(-e.size, 0); ctx.closePath();
  ctx.fill();
  // Símbolo & en el centro
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = `${e.size}px "Share Tech Mono"`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('&', 0, 1);
  ctx.restore();
  ctx.shadowBlur = 0;
}

function drawForkBomb(ctx, e) {
  ctx.save(); ctx.translate(e.x, e.y);
  ctx.shadowColor = '#ff2255'; ctx.shadowBlur = 10;
  const t = Date.now() * 0.003;
  ctx.rotate(t);
  ctx.fillStyle = e.color;
  // Estrella de 4 puntas
  for (let i = 0; i < 4; i++) {
    ctx.save(); ctx.rotate((i * Math.PI) / 2);
    ctx.fillRect(-3, -e.size, 6, e.size * 2);
    ctx.restore();
  }
  ctx.fillStyle = '#ff2255';
  ctx.beginPath(); ctx.arc(0, 0, 5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.shadowBlur = 0;
}

function drawPageFault(ctx, e) {
  ctx.save(); ctx.translate(e.x, e.y);
  const flash = e.flashTimer > 0;
  ctx.shadowColor = flash ? '#fff' : '#00e5ff';
  ctx.shadowBlur = flash ? 25 : 10;
  ctx.strokeStyle = flash ? '#fff' : e.color;
  ctx.lineWidth = 2.5;
  // Cuadrado con signo de interrogación
  ctx.strokeRect(-e.size, -e.size, e.size * 2, e.size * 2);
  ctx.fillStyle = flash ? '#fff' : e.color;
  ctx.font = `bold ${e.size}px "Orbitron"`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('?', 0, 1);
  ctx.restore();
  ctx.shadowBlur = 0;
}

function drawRaceCondition(ctx, e) {
  ctx.save(); ctx.translate(e.x, e.y);
  ctx.shadowColor = e.color; ctx.shadowBlur = 10;
  ctx.fillStyle = e.color;
  // Pentágono irregular
  ctx.beginPath();
  const s = e.size;
  ctx.moveTo(0, -s); ctx.lineTo(s * 0.9, -s * 0.3);
  ctx.lineTo(s * 0.6, s * 0.8); ctx.lineTo(-s * 0.6, s * 0.8);
  ctx.lineTo(-s * 0.9, -s * 0.3); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.font = `${e.size * 0.7}px "Share Tech Mono"`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('RC', 0, 1);
  ctx.restore();
  ctx.shadowBlur = 0;
}

/* ──────────────────────────────────────────────
   13. HUD — ACTUALIZACIÓN DOM
────────────────────────────────────────────── */
function updateResourceBars() {
  ['cpu', 'ram', 'io'].forEach(r => {
    const val = Math.max(0, G.resources[r]);
    const bar = document.getElementById(`bar-${r}`);
    const lbl = document.getElementById(`val-${r}`);
    bar.style.width = val + '%';
    lbl.textContent = Math.round(val);
    bar.classList.toggle('low', val < 25);
  });
}

function updateScoreDisplay() {
  document.getElementById('score-display').textContent = G.score;
}

function setWeapon(idx) {
  G.currentWeapon = idx;
  // Actualizar selector de armas desktop
  document.querySelectorAll('.weapon-slot').forEach((el, i) => {
    el.classList.toggle('active', i === idx);
  });
  // Actualizar selector táctil
  document.querySelectorAll('.twbtn').forEach((el, i) => {
    el.classList.toggle('active', i === idx);
  });
}

function showDmgFloat(x, y, dmg, color) {
  // Convierte coordenadas del canvas a coordenadas de la pantalla
  const rect = G.canvas.getBoundingClientRect();
  const scaleX = rect.width / G.W;
  const scaleY = rect.height / G.H;
  const el = document.createElement('div');
  el.className = 'dmg-float';
  el.textContent = '-' + dmg;
  el.style.left = (rect.left + x * scaleX) + 'px';
  el.style.top  = (rect.top  + y * scaleY) + 'px';
  el.style.color = color;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

/* ──────────────────────────────────────────────
   14. GAME LOOP
   Analogía: ciclo del planificador (scheduler tick)
────────────────────────────────────────────── */
function gameLoop(timestamp) {
  if (!G.running) return;
  const dt = Math.min((timestamp - G.lastTime) / 1000, 0.05); // cap a 50ms
  G.lastTime = timestamp;

  update(dt);
  render();

  G.rafId = requestAnimationFrame(gameLoop);
}

/* ──────────────────────────────────────────────
   15. GESTIÓN DE PANTALLAS / ESTADOS
────────────────────────────────────────────── */
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function startGame() {
  // Reset estado
  G.resources = { cpu: 100, ram: 100, io: 100 };
  G.score = 0;
  G.kills = 0;
  G.bullets = [];
  G.enemies = [];
  G.particles = [];
  G.spawnTimer = 0;
  G.spawnInterval = CFG.SPAWN_INTERVAL_INIT;
  G.currentWeapon = 0;
  G.player = createPlayer();
  G.keys = {};
  G.touch = {
    joystickActive: false, joystickId: null,
    joyStart: { x:0, y:0 }, joyDelta: { x:0, y:0 },
    firing: false, dashing: false,
  };

  // Reset weapon internal state
  WEAPONS.forEach(w => {
    if (w._burst !== undefined) { w._burst = 0; w._burstTimer = 0; }
  });

  updateResourceBars();
  updateScoreDisplay();
  setWeapon(0);

  showScreen('screen-game');
  G.running = true;
  G.lastTime = performance.now();

  if (G.rafId) cancelAnimationFrame(G.rafId);
  G.rafId = requestAnimationFrame(gameLoop);
}

function gameOver() {
  G.running = false;
  cancelAnimationFrame(G.rafId);

  const hs = Math.max(G.score, getHighScore());
  saveHighScore(hs);

  document.getElementById('go-score').textContent = G.score;
  document.getElementById('go-hs').textContent = hs;
  document.getElementById('go-kills').textContent = G.kills;
  document.getElementById('go-cause').textContent = G.gameOverCause || '—';

  showScreen('screen-gameover');
}

/* ──────────────────────────────────────────────
   16. HIGH SCORE — LocalStorage
   Analogía: persistencia en filesystem del SO
────────────────────────────────────────────── */
function getHighScore() {
  return parseInt(localStorage.getItem('kernelDefender_hs') || '0', 10);
}
function saveHighScore(v) {
  localStorage.setItem('kernelDefender_hs', String(v));
}

/* ──────────────────────────────────────────────
   17. CONTROLES DE TECLADO
────────────────────────────────────────────── */
function initKeyboard() {
  window.addEventListener('keydown', e => {
    if (e.code === 'Space') e.preventDefault();
    G.keys[e.code] = true;

    if (!G.running) return;

    // Cambio de arma
    const weaponKeys = ['Digit1','Digit2','Digit3','Digit4','Digit5'];
    const wi = weaponKeys.indexOf(e.code);
    if (wi !== -1) setWeapon(wi);

    // Dash
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') triggerDash();
  });
  window.addEventListener('keyup', e => { G.keys[e.code] = false; });
}

function triggerDash() {
  const p = G.player;
  if (!p || p.dashCooldown > 0) return;
  p.dashTimer = CFG.PLAYER_DASH_DURATION;
  p.dashCooldown = CFG.PLAYER_DASH_COOLDOWN;
  p.invulTimer = CFG.PLAYER_INVUL_AFTER_DASH;
  spawnParticles(p.x, p.y, '#00d4ff', 10);
}

/* ──────────────────────────────────────────────
   18. CONTROLES TÁCTILES
────────────────────────────────────────────── */
function initTouch() {
  const joystickBase = document.getElementById('joystick-base');
  const joystickKnob = document.getElementById('joystick-knob');
  const btnFire = document.getElementById('btn-fire');
  const btnDash = document.getElementById('btn-dash');
  const canvas  = G.canvas;

  const MAX_JOY = 46; // radio máximo del knob

  function getJoyPos(touch) {
    const rect = joystickBase.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top  + rect.height / 2;
    let dx = touch.clientX - cx;
    let dy = touch.clientY - cy;
    const mag = Math.hypot(dx, dy);
    if (mag > MAX_JOY) { dx = dx/mag*MAX_JOY; dy = dy/mag*MAX_JOY; }
    return { dx, dy, nx: dx/MAX_JOY, ny: dy/MAX_JOY };
  }

  function resetJoy() {
    G.touch.joystickActive = false;
    G.touch.joyDelta = { x: 0, y: 0 };
    joystickKnob.style.transform = 'translate(0,0)';
    joystickKnob.style.boxShadow = '0 0 12px var(--accent)';
  }

  joystickBase.addEventListener('touchstart', e => {
    e.preventDefault();
    const t = e.changedTouches[0];
    G.touch.joystickId = t.identifier;
    G.touch.joystickActive = true;
    const { dx, dy, nx, ny } = getJoyPos(t);
    joystickKnob.style.transform = `translate(${dx}px,${dy}px)`;
    G.touch.joyDelta = { x: nx, y: ny };
  }, { passive: false });

  joystickBase.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === G.touch.joystickId) {
        const { dx, dy, nx, ny } = getJoyPos(t);
        joystickKnob.style.transform = `translate(${dx}px,${dy}px)`;
        G.touch.joyDelta = { x: nx, y: ny };
      }
    }
  }, { passive: false });

  joystickBase.addEventListener('touchend', e => {
    for (const t of e.changedTouches) {
      if (t.identifier === G.touch.joystickId) resetJoy();
    }
  });

  joystickBase.addEventListener('touchcancel', resetJoy);

  // Botón FIRE (hold para disparar continuo)
  btnFire.addEventListener('touchstart', e => { e.preventDefault(); G.touch.firing = true; }, { passive: false });
  btnFire.addEventListener('touchend',   e => { e.preventDefault(); G.touch.firing = false; }, { passive: false });
  btnFire.addEventListener('touchcancel',   () => { G.touch.firing = false; });

  // Botón DASH
  btnDash.addEventListener('touchstart', e => { e.preventDefault(); triggerDash(); }, { passive: false });

  // Toque en canvas para disparar (zona superior)
  canvas.addEventListener('click', () => { if (G.running) fireWeapon(); });

  // Selector de armas táctil
  document.querySelectorAll('.twbtn').forEach(btn => {
    btn.addEventListener('touchstart', e => {
      e.preventDefault();
      setWeapon(parseInt(btn.dataset.weapon, 10));
    }, { passive: false });
    btn.addEventListener('click', () => {
      setWeapon(parseInt(btn.dataset.weapon, 10));
    });
  });

  // Selector desktop también funciona con click
  document.querySelectorAll('.weapon-slot').forEach(slot => {
    slot.addEventListener('click', () => {
      setWeapon(parseInt(slot.dataset.weapon, 10));
    });
  });
}

/* ──────────────────────────────────────────────
   19. RESIZE DEL CANVAS
   Analogía: realocación de memoria del frame buffer
────────────────────────────────────────────── */
function resizeCanvas() {
  const hudTop = document.getElementById('hud-top');
  const hudBot = document.getElementById('hud-bottom');
  const game   = document.getElementById('screen-game');

  const availW = game.clientWidth;
  const topH   = hudTop ? hudTop.offsetHeight : 64;
  const botH   = hudBot ? hudBot.offsetHeight : 68;

  // En móvil táctil, reservar espacio para controles
  const touchPad = G.isMobile ? 170 : 0;
  const availH   = game.clientHeight - topH - botH - touchPad;

  G.canvas.width  = availW;
  G.canvas.height = Math.max(200, availH);
  G.W = G.canvas.width;
  G.H = G.canvas.height;

  if (G.player) {
    G.player.x = clamp(G.player.x, 0, G.W);
    G.player.y = clamp(G.player.y, 0, G.H);
  }
}

/* ──────────────────────────────────────────────
   20. INIT
────────────────────────────────────────────── */
window.addEventListener('DOMContentLoaded', () => {
  G.canvas = document.getElementById('gameCanvas');
  G.ctx    = G.canvas.getContext('2d');

  // Detectar móvil
  G.isMobile = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  if (G.isMobile) {
    document.getElementById('touch-controls').style.display = 'block';
  }

  // Mostrar high score en inicio
  document.getElementById('hs-value').textContent = getHighScore();

  // Resize inicial y en ventana
  resizeCanvas();
  window.addEventListener('resize', () => {
    resizeCanvas();
  });
  // Observer para el HUD (por si cambia de tamaño por CSS)
  new ResizeObserver(resizeCanvas).observe(document.getElementById('screen-game'));

  // Controles
  initKeyboard();
  initTouch();

  // Botones de UI
  document.getElementById('btn-start').addEventListener('click', startGame);
  document.getElementById('btn-restart').addEventListener('click', startGame);
  document.getElementById('btn-menu').addEventListener('click', () => {
    G.running = false;
    document.getElementById('hs-value').textContent = getHighScore();
    showScreen('screen-start');
  });

  // Prevenir scroll con teclas
  window.addEventListener('keydown', e => {
    if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }
  });

  // Evitar zoom en doble tap
  document.addEventListener('touchend', e => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', e => e.preventDefault());

  showScreen('screen-start');
});
