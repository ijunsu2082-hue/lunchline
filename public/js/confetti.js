// confetti drawn on a see-through canvas over the page. it cleans up after itself
import { reducedMotion } from "./util.js";

const COLORS = ["#FF5A1F", "#FFC233", "#2FB67C", "#3E8BFF", "#FF6FA5", "#8B5CF6"];
let canvas, ctx, bits = [], frame = 0, last = 0;

function heart(c, s) {
  c.beginPath();
  c.moveTo(0, s * .35);
  c.bezierCurveTo(-s * .9, -s * .25, -s * .45, -s * .85, 0, -s * .35);
  c.bezierCurveTo(s * .45, -s * .85, s * .9, -s * .25, 0, s * .35);
  c.fill();
}

function resize() {
  const d = Math.min(devicePixelRatio || 1, 2);
  canvas.width = innerWidth * d; canvas.height = innerHeight * d;
  ctx.setTransform(d, 0, 0, d, 0, 0);
}

function open() {
  if (canvas) return;
  canvas = document.createElement("canvas");
  canvas.className = "confetti"; canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  ctx = canvas.getContext("2d");
  resize(); addEventListener("resize", resize);
}
function close() {
  cancelAnimationFrame(frame); removeEventListener("resize", resize);
  canvas?.remove(); canvas = ctx = null; bits = []; frame = 0;
}

// throw n pieces from a spot. angle is in degrees, 90 is straight up
function burst(x, y, n, { angle = 90, spread = 70, power = 900, hearts = .3 } = {}) {
  for (let i = 0; i < n; i++) {
    const a = ((angle + (Math.random() - .5) * spread) * Math.PI) / 180, v = power * (.45 + Math.random() * .65);
    const kind = Math.random() < hearts ? "heart" : Math.random() < .25 ? "dot" : "paper";
    bits.push({
      x, y, vx: Math.cos(a) * v, vy: -Math.sin(a) * v, kind, color: COLORS[Math.floor(Math.random() * COLORS.length)],
      size: kind === "heart" ? 11 + Math.random() * 9 : 6 + Math.random() * 6,
      turn: Math.random() * 6.3, spin: (Math.random() - .5) * 9, flip: Math.random() * 6.3, flipSpeed: 5 + Math.random() * 9,
      sway: 20 + Math.random() * 45, age: 0, life: 2.2 + Math.random() * 1.3,
    });
  }
}

function draw(now) {
  const dt = Math.min(.033, (now - last) / 1000); last = now;
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  bits = bits.filter(b => b.age < b.life && b.y < innerHeight + 40);
  for (const b of bits) {
    b.age += dt;
    const drag = Math.exp(-1.9 * dt); // fast out of the gate, then it floats down
    b.vx *= drag; b.vy = b.vy * drag + 620 * dt;
    b.x += (b.vx + Math.sin(b.flip) * b.sway) * dt; b.y += b.vy * dt;
    b.turn += b.spin * dt; b.flip += b.flipSpeed * dt;
    ctx.save();
    ctx.globalAlpha = Math.min(1, (b.life - b.age) / .5);
    ctx.translate(b.x, b.y);
    ctx.fillStyle = b.color;
    if (b.kind === "heart") { ctx.rotate(Math.sin(b.flip * .5) * .5); heart(ctx, b.size); }
    else if (b.kind === "dot") { ctx.beginPath(); ctx.arc(0, 0, b.size * .42, 0, 6.3); ctx.fill(); }
    else { ctx.rotate(b.turn); ctx.scale(1, Math.cos(b.flip)); ctx.fillRect(-b.size / 2, -b.size * .3, b.size, b.size * .6); }
    ctx.restore();
  }
  if (bits.length) frame = requestAnimationFrame(draw); else close();
}

// a pop from the button, then one from each side of the screen
export function celebrate(el) {
  if (reducedMotion()) return;
  open();
  const r = el.getBoundingClientRect(), wide = innerWidth > 700;
  burst(r.left + r.width / 2, r.top + r.height / 2, wide ? 90 : 60, { spread: 130, power: 850, hearts: .45 });
  setTimeout(() => {
    if (!canvas) return;
    const y = innerHeight * .8, power = Math.min(1500, 700 + innerWidth * .6);
    burst(-10, y, wide ? 70 : 40, { angle: 62, spread: 38, power });
    burst(innerWidth + 10, y, wide ? 70 : 40, { angle: 118, spread: 38, power });
  }, 180);
  if (!frame) { last = performance.now(); frame = requestAnimationFrame(draw); }
}
