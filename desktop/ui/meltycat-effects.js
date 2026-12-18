import { compileEncounter, drawEncounter, sampleEncounter } from "./meltycat-encounters.js";

// Paper-ball shapes and trajectory adapted from MeltyCat's built-in encounter (MIT).
const paperShapes = [{"path":"M3 6 L7 2 L12 3 L16 6 L17 11 L14 16 L9 17 L4 15 L1 11 Z","fill":"#F4F1E8"},{"path":"M14 16 L9 17 L4 15 L8 14 L13 13 Z","fill":"#DCD6C8"},{"path":"M7 2 L9 7 L5 10 M9 7 L14 9 L13 13 M5 10 L8 14","stroke":"#A8A090","lineWidth":0.8},{"path":"M3 6 L7 2 L12 3 L16 6 L17 11 L14 16 L9 17 L4 15 L1 11 Z","stroke":"#8F8878","lineWidth":1}];
const paperTrack = [[0,56,-150,0,1],[0.55,56,17,120,1],[0.6,51.333333,8.138889,105,1],[0.65,46.666667,0.888889,90,1],[0.7,42,-4.75,75,1],[0.75,37.333333,-8.777778,60,1],[0.8,32.666667,-11.194444,45,1],[0.85,28,-12,30,1],[0.9,22.75,-10.828125,18.75,1],[0.95,17.5,-7.3125,7.5,1],[1,12.25,-1.453125,-3.75,1],[1.05,7,6.75,-15,1],[1.1,1.75,17.296875,-26.25,1],[1.15,-3.5,30.1875,-37.5,1],[1.2,-8.75,45.421875,-48.75,1],[1.25,-14,63,-60,1],[2.4,-110,63,-707,1],[2.8,-140,63,-909,0]];
const clamp = (n) => Math.min(1, Math.max(0, n));
const mix = (a, b, t) => a + (b - a) * t;

export class PetEffects {
  preferences = { poof: "quiet", crab: false, paperBall: false };
  lastPerch = -Infinity;
  smokeStarted = -Infinity;
  paperStarted = -Infinity;
  encounters = new Map();
  nextEncounter = 0;
  customRun = null;
  crabDue = Infinity;
  crabStarted = -Infinity;
  eligible = false;

  configure(preferences) {
    this.preferences = preferences;
    this.encounters.clear();
    for (const { encounter, enabled } of preferences.encounters ?? []) {
      this.encounters.set(encounter.id, { scene: compileEncounter(encounter), enabled });
    }
    if (this.customRun && !this.encounters.get(this.customRun.id)?.enabled) this.customRun = null;
    if (!preferences.crab) this.leaveCrab();
    if (!preferences.paperBall) this.paperStarted = -Infinity;
    if (preferences.poof === "off") this.smokeStarted = -Infinity;
  }

  perch(visible, now) {
    const { poof } = this.preferences;
    if (visible && (poof === "always" || (poof === "quiet" && now - this.lastPerch >= 60_000))) {
      this.smokeStarted = now;
    }
    if (!visible) {
      this.smokeStarted = this.paperStarted = -Infinity;
      this.customRun = null;
      this.leaveCrab();
    }
    this.lastPerch = now;
  }

  playEncounter(now, id) {
    if (id === "paper-ball") {
      this.customRun = null;
      this.paperStarted = now;
      return;
    }
    const encounter = this.encounters.get(id);
    if (encounter) {
      this.paperStarted = -Infinity;
      this.customRun = { id, scene: encounter.scene, started: now };
    }
  }

  onTrash(now) {
    if (this.customRun || now - this.paperStarted < 2800) return;
    const choices = [...this.encounters].filter(([, { enabled }]) => enabled).map(([id]) => id);
    if (this.preferences.paperBall) choices.unshift("paper-ball");
    if (choices.length) this.playEncounter(now, choices[this.nextEncounter++ % choices.length]);
  }

  leaveCrab() {
    this.eligible = false;
    this.crabDue = Infinity;
    this.crabStarted = -Infinity;
  }

  sample(now, pose, running, reduced) {
    const eligible = this.preferences.crab && (running || pose.alert < 0.2);
    if (eligible && !this.eligible) {
      this.crabDue = now + (running ? 6500 : 9000);
    } else if (!eligible && this.eligible && now > this.crabStarted + 6500) {
      this.leaveCrab();
    }
    this.eligible = eligible;
    if (eligible && now >= this.crabDue) {
      this.crabStarted = now;
      this.crabDue = now + 28_000;
    }

    // The crab approaches, pauses by the paws, then scurries back along the top edge.
    const crabAge = (now - this.crabStarted) / 1000;
    const crab = !reduced && crabAge >= 0 && crabAge < 6.5 ? {
      x: crabAge < 4 ? mix(-13, 28, crabAge / 4) + Math.sin(crabAge * Math.PI * 2) * 1.2
        : crabAge < 5.1 ? 28 : mix(28, -15, clamp((crabAge - 5.1) / 1.4)),
      stride: crabAge < 4 || crabAge >= 5.1 ? Math.sin(crabAge * 21) : 0,
    } : null;
    if (crab && crabAge >= 3.9 && crabAge < 5.3) {
      pose.gaze = { x: crab.x, y: 66 };
      pose.alert = Math.max(pose.alert, 0.45);
      pose.eyeOpen = Math.max(pose.eyeOpen, 0.45);
    }

    const paperAge = (now - this.paperStarted) / 1000;
    if (!reduced && paperAge >= 0.55 && paperAge <= 0.9) {
      pose.alert = Math.max(pose.alert, 0.85);
      pose.eyeOpen = Math.max(pose.eyeOpen, 0.85);
      pose.headLift -= 5 * Math.sin(Math.PI * (paperAge - 0.55) / 0.35);
    }
    const smoke = clamp((now - this.smokeStarted) / 550);
    let encounter = null;
    if (this.customRun) {
      const { scene, started } = this.customRun;
      const age = (now - started) / 1000;
      if (age >= scene.duration || reduced) this.customRun = null;
      else encounter = sampleEncounter(scene, age, pose);
    }
    return {
      catAlpha: reduced ? 1 : mix(0.18, 1, clamp(smoke * 1.45)),
      smoke: reduced ? 1 : smoke,
      crab,
      paper: !reduced && paperAge < 2.8 ? paperAge : Infinity,
      encounter,
    };
  }
}

function drawSmoke(ctx, progress) {
  const billows = [[-40, -3, 28], [-24, -16, 29], [5, -19, 35], [33, -12, 28], [58, 4, 20], [-62, 11, 16], [18, 11, 28]];
  ctx.save();
  ctx.globalAlpha = 0.73 * Math.sin(Math.PI * progress) ** 0.8;
  ctx.fillStyle = "#eeeae4";
  ctx.strokeStyle = "#9b9691";
  ctx.lineWidth = 1.1;
  for (const [x, y, radius] of billows) {
    const expansion = 0.45 + progress * 0.8;
    ctx.beginPath();
    ctx.arc(100 + x * expansion, 65 + y * expansion - 11 * progress, radius * expansion, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawCrab(ctx, { x, stride }) {
  ctx.save();
  ctx.translate(x, 65 + Math.abs(stride) * 0.7);
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#b95b47";
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (let leg = 0; leg < 3; leg++) {
      ctx.moveTo(side * (4 + leg * 1.8), 1 + leg);
      ctx.quadraticCurveTo(side * (10 + leg * 2), 1 + leg, side * (10 + leg * 2 + stride), 6);
    }
    ctx.moveTo(side * 6, 0);
    ctx.quadraticCurveTo(side * 12, -6, side * (14 + stride), -6);
  }
  ctx.stroke();
  const claw = new Path2D("M0 2 C-4 0 -5-4 -2-6 L0-3 L2-6 C5-4 4 0 0 2 Z");
  ctx.fillStyle = "#f48264";
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * (14 + stride), -6);
    ctx.fill(claw);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.ellipse(0, 0, 8, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#36272a";
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(side * 3.1, -2.7, 0.95, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

let paper;

function drawPaper(ctx, age) {
  const next = paperTrack.findIndex(([time]) => time > age);
  if (next <= 0) return;
  const [start, x, y, angle, opacity] = paperTrack[next - 1];
  const [end, toX, toY, toAngle, toOpacity] = paperTrack[next];
  let t = clamp((age - start) / (end - start));
  if (next === 1) t *= t;
  ctx.save();
  ctx.translate(mix(x, toX, t), mix(y, toY, t));
  ctx.rotate(mix(angle, toAngle, t) * Math.PI / 180);
  ctx.translate(-9, -9);
  ctx.globalAlpha = mix(opacity, toOpacity, t);
  paper ??= paperShapes.map((shape) => ({ ...shape, outline: new Path2D(shape.path) }));
  for (const shape of paper) {
    if (shape.fill) { ctx.fillStyle = shape.fill; ctx.fill(shape.outline); }
    if (shape.stroke) { ctx.strokeStyle = shape.stroke; ctx.lineWidth = shape.lineWidth; ctx.stroke(shape.outline); }
  }
  ctx.restore();
}

export function drawPetEffects(ctx, effects) {
  if (effects.smoke < 1) drawSmoke(ctx, effects.smoke);
  if (effects.crab) drawCrab(ctx, effects.crab);
  if (effects.paper < Infinity) drawPaper(ctx, effects.paper);
  if (effects.encounter) drawEncounter(ctx, effects.encounter);
}
