const mix = (from, to, t) => from + (to - from) * t;
const easing = {
  in: (t) => t * t,
  out: (t) => 1 - (1 - t) ** 2,
  inOut: (t) => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2,
};

export function compileEncounter({ assets, choreography: { sequence } }) {
  const asset = assets[0];
  return {
    asset: asset && {
      ...asset,
      shapes: asset.shapes.map((shape) => ({ ...shape, outline: new Path2D(shape.path) })),
    },
    duration: sequence.at(-1).at,
    keys: sequence.filter((step) => step.asset),
    cues: sequence.filter((step) => step.cat),
  };
}

export function sampleEncounter(scene, age, pose) {
  if (age >= scene.duration) return null;
  const next = scene.keys.findIndex((key) => key.at > age);
  const before = next === -1 ? scene.keys.at(-1) : scene.keys[next - 1];
  const after = next > 0 ? scene.keys[next] : before;
  let drawing = null;
  if (before && after) {
    const phase = before === after ? 0 : (age - before.at) / (after.at - before.at);
    const t = easing[after.ease]?.(phase) ?? phase;
    drawing = {
      asset: scene.asset,
      x: mix(before.x, after.x, t),
      y: mix(before.y, after.y, t),
      opacity: mix(before.opacity ?? 1, after.opacity ?? 1, t),
      rotation: mix(before.rotation ?? 0, after.rotation ?? 0, t),
    };
  }
  const cue = scene.cues.findLast((step) => step.at <= age);
  if (!cue || cue.cat === "release" || pose.hunt > 0.35 || pose.squint > 0.4) return drawing;
  if (drawing && cue.cat !== "doze") pose.gaze = { x: drawing.x, y: drawing.y };
  if (cue.cat === "attend") {
    pose.alert = 1;
    pose.eyeOpen = Math.max(pose.eyeOpen, 0.85);
    pose.brace = Math.max(pose.brace, cue.level * 0.3);
  } else {
    pose.alert = 0;
    pose.eyeOpen = cue.cat === "peek" ? 0.45 : 0;
  }
  return drawing;
}

export function drawEncounter(ctx, { asset, x, y, rotation, opacity }) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.translate(-asset.width / 2, -asset.height / 2);
  ctx.globalAlpha = opacity;
  for (const shape of asset.shapes) {
    if (shape.fill) {
      ctx.fillStyle = shape.fill;
      ctx.fill(shape.outline);
    }
    if (shape.stroke && shape.lineWidth !== 0) {
      ctx.strokeStyle = shape.stroke;
      ctx.lineWidth = shape.lineWidth ?? 1;
      ctx.stroke(shape.outline);
    }
  }
  ctx.restore();
}
