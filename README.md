# KERNEL DEFENDER — README

```
██╗  ██╗███████╗██████╗ ███╗   ██╗███████╗██╗
██║ ██╔╝██╔════╝██╔══██╗████╗  ██║██╔════╝██║
█████╔╝ █████╗  ██████╔╝██╔██╗ ██║█████╗  ██║
██╔═██╗ ██╔══╝  ██╔══██╗██║╚██╗██║██╔══╝  ██║
██║  ██╗███████╗██║  ██║██║ ╚████║███████╗███████╗
╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝  ╚═══╝╚══════╝╚══════╝
     DEFENDER — Sistemas Operativos I
```

Shooter 2D educativo para la materia **Sistemas Operativos I**.  
Controlas a **INIT-0** (PID 0) del sistema NEXUS y debes eliminar procesos corruptos antes de que consuman todos los recursos del sistema.

---

## 🚀 Cómo ejecutar

### Opción 1 — Abre directo en el navegador
```bash
# Simplemente abre el archivo
open index.html       # macOS
start index.html      # Windows
xdg-open index.html   # Linux
```
> ⚠️ Algunos navegadores bloquean fuentes de Google si abres con `file://`.  
> Si no cargan las fuentes, usa la Opción 2.

### Opción 2 — Servidor local (recomendado)
```bash
# Python 3
python -m http.server 8080

# Node.js
npx serve .

# PHP
php -S localhost:8080
```
Luego abre: **http://localhost:8080**

---

## 📁 Estructura de archivos

```
kernel-defender/
├── index.html    — Estructura HTML (canvas, HUD, controles táctiles)
├── styles.css    — Estilos dark terminal + animaciones
├── game.js       — Toda la lógica del juego (game loop, entidades, colisiones)
└── README.md     — Este archivo
```

---

## 🎮 Controles

### ⌨️ Teclado (PC)
| Acción       | Tecla                     |
|-------------|---------------------------|
| Mover        | `WASD` o flechas `↑↓←→`  |
| Disparar     | `ESPACIO`                 |
| Dash         | `SHIFT`                   |
| Arma 1 FIFO  | `1`                       |
| Arma 2 RR    | `2`                       |
| Arma 3 Prio  | `3`                       |
| Arma 4 Multi | `4`                       |
| Arma 5 SJF   | `5`                       |

### 📱 Táctil (Celular / Tablet)
| Acción       | Control                        |
|-------------|--------------------------------|
| Mover        | Joystick circular (izq)        |
| Disparar     | Botón 🔥 FIRE (der)            |
| Dash         | Botón ⚡ DASH (der)            |
| Cambiar arma | Botones W1–W5 (centro-abajo)   |

---

## ⚔️ Armas — Algoritmos de Scheduling

| # | Nombre           | Algoritmo SO    | Comportamiento                                    |
|---|-----------------|-----------------|---------------------------------------------------|
| 1 | FIFO Blaster    | First In First Out | Disparo recto continuo, 1 proyectil              |
| 2 | Quantum Burst   | Round Robin     | Ráfaga de 3 proyectiles, luego cooldown 0.5s      |
| 3 | Priority Sniper | Priority Queue  | Auto-apunta al enemigo MÁS CERCANO al jugador     |
| 4 | Multishot Array | Multilevel Queue| 3 disparos en abanico (-20°, 0°, +20°)            |
| 5 | Quick Terminator| SJF             | Persigue al enemigo con MENOS vida, daño x1.8     |

---

## 👾 Enemigos — Procesos Corruptos

| Nombre          | HP | Vel.   | Color     | Comportamiento especial                                      |
|----------------|----|--------|-----------|--------------------------------------------------------------|
| Zombie          | 30 | Lenta  | Gris      | Baja recto. Proceso terminado no recolectado                 |
| Orphan          | 20 | Media  | Naranja   | Persigue al jugador. Cada 5s spawnea 2 Zombies               |
| Daemon          | 50 | Rápida | Violeta   | Zig-zag, semi-transparente (proceso background)              |
| Fork Bomb       | 10 | Estático | Rojo    | Se divide en 2 cada 3s (máx 3 generaciones)                  |
| Page Fault      | 80 | Media  | Cyan      | Se teletransporta a posición aleatoria cada 2s               |
| Race Condition  | 40 | Media  | Naranja   | Aparecen en pareja; si uno muere, el otro lo revive en 2s    |

### Mecánica Race Condition
> Si los dos mueren en **menos de 1 segundo**, no se activa el revive.  
> Analogía: zona crítica resuelta — ambos procesos finalizaron sin conflicto.

---

## 📊 Recursos del Sistema

| Recurso | Color | Se pierde cuando...              | Game Over si llega a 0 |
|--------|-------|----------------------------------|------------------------|
| CPU    | Azul  | Zombie o Fork Bomb escapa        | ✓                      |
| RAM    | Verde | Orphan o Page Fault escapa       | ✓                      |
| I/O    | Amarillo | Daemon o Race Condition escapa | ✓                      |

---

## 🧠 Conceptos de SO1 implementados

| Mecánica del juego        | Concepto de SO                      |
|--------------------------|-------------------------------------|
| Game loop + `requestAnimationFrame` | Ciclo del scheduler (tick del reloj) |
| Cada enemigo activo      | Proceso en estado RUNNING / READY   |
| `spawnWave()`            | Creación de procesos (fork/exec)    |
| Barras CPU/RAM/I/O       | Recursos del sistema                |
| SIGKILL (disparo)        | Terminación forzada de proceso      |
| SIGTERM (disparo suave)  | Señal de terminación elegante       |
| High Score → LocalStorage| Persistencia en filesystem          |
| Enemigos independientes  | Concurrencia (procesos concurrentes)|
| `spawnInterval` decreciente | Saturación del sistema (thrashing) |

---

## 🔧 Compatibilidad

- ✅ Chrome 80+
- ✅ Firefox 75+
- ✅ Edge 80+
- ✅ Safari 14+
- ✅ Android Chrome (táctil)
- ✅ iOS Safari (táctil)

---

## 📝 Notas para el profesor

El código está comentado con analogías directas a SO1. Buscar:
- `// Analogía:` — explica la relación con el concepto del SO
- Sección "SISTEMA DE ARMAS" → algoritmos de scheduling
- Función `update()` → ciclo del scheduler
- `ENEMY_DEFS` → definiciones de tipos de procesos (como una tabla de PCBs)
