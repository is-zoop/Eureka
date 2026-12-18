// Drawing adapted from MeltyCat's cat.cpp (viztopia, MIT).
// See public/third-party/meltycat-license.txt.
import { FACE, PET_HEIGHT, PET_WIDTH } from "./meltycat-motion.js";
import orangeTabby from "./orange-tabby.js";
import { longhairBody, longhairEar, longhairHead, longhairRuff, sleepingCheek } from "./meltycat-longhair.js";
import { compileMark, mappedMark } from "./meltycat-path.js";
import { drawPetEffects } from "./meltycat-effects.js";

const tailSegments = 24;
function stroke(ctx, path, color, width) {
    if (!color) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(path);
}
function fill(ctx, path, color) {
    ctx.fillStyle = color;
    ctx.fill(path);
}
function ellipse(ctx, x, y, rx, ry, color) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
}
function drawTail(ctx, pose, folded, skin, palette, marks, accessories) {
    const longhair = skin.body === "longhair";
    const points = [longhair ? { x: 152, y: 100 } : { x: 154, y: 122 }];
    for (let i = 1; i <= tailSegments; i++) {
        const previous = points[i - 1];
        const u = (i - 0.5) / tailSegments;
        const blend = Math.min(1, 5.5 * u);
        const tip = Math.max(0, (u - 0.65) / 0.35);
        const rest = (folded ? 0.86 : 0.22) * pose.tailMotion + pose.swing * (0.32 + 0.77 * u) + 7.3 * pose.curl * u * Math.sqrt(u);
        const raised = 1.77 - 0.22 * (1 - blend);
        const turn = u * u * (3 - 2 * u);
        const curl = 0.07 + 0.49 * turn + (0.55 + 1.85 * turn) * pose.tailMotion
            + pose.swing * (0.28 + 0.36 * u) + 1.3 * pose.curl * u;
        const angle = blend * (longhair ? curl : rest) * (1 - pose.brace)
            + (raised + (longhair ? 0.53 * turn : 0)) * pose.brace + pose.tailTwitch * tip * tip;
        const step = (longhair ? 68 : 59) / tailSegments;
        points.push({ x: previous.x + (folded ? -1 : 1) * step * Math.sin(angle), y: previous.y + step * Math.cos(angle) });
    }
    function drawBand(from, to, color) {
        const path = new Path2D();
        path.moveTo(points[from].x, points[from].y);
        for (let i = from + 1; i <= to; i++)
            path.lineTo(points[i].x, points[i].y);
        stroke(ctx, path, color, 9.2);
    }
    function drawAccessories(front) {
        for (const mark of accessories) {
            if ((mark.layer !== "back") !== front) continue;
            const index = Math.round(mark.at ?? 20);
            const before = points[Math.max(0, index - 1)], after = points[Math.min(tailSegments, index + 1)];
            ctx.save();
            ctx.translate(points[index].x, points[index].y);
            ctx.rotate(Math.atan2(after.y - before.y, after.x - before.x));
            fill(ctx, mappedMark(mark, null, false, 0, pose.brace), mark.color);
            ctx.restore();
        }
    }
    drawAccessories(false);
    if (longhair) {
        drawPlume(ctx, points, folded, palette, marks, pose.brace);
    } else {
        drawBand(0, tailSegments, palette.tail);
        ctx.lineCap = "butt";
        const bands = skin.tailBands ?? [];
        for (const { span: [from, to], color } of bands) drawBand(from, to, color);
        const tip = points[tailSegments];
        ellipse(ctx, tip.x, tip.y, 4.6, 4.6, bands.findLast((band) => band.span[1] === tailSegments)?.color ?? palette.tail);
        ctx.lineCap = "round";
    }
    drawAccessories(true);
}

function drawPlume(ctx, spine, folded, palette, marks, brace) {
    const outer = [], inner = [];
    for (let i = 0; i <= tailSegments; i++) {
        const previous = spine[Math.max(0, i - 1)], next = spine[Math.min(tailSegments, i + 1)];
        const dx = next.x - previous.x, dy = next.y - previous.y;
        const length = Math.hypot(dx, dy);
        const nx = -dy / length, ny = dx / length;
        const t = i / tailSegments;
        const radius = (1 - t) * 6.5 + 12.8 * Math.sin(Math.PI * t);
        const outerLock = Math.max(0, 1 - Math.abs(i - 16) / (i < 16 ? 5 : 1));
        const innerLock = Math.max(0, 1 - Math.abs(i - 19) / (i < 19 ? 5 : 1));
        const a = radius * (1 + 0.14 * t) + 1.8 * outerLock;
        const b = radius * (1 - 0.18 * t) + 1.5 * innerLock;
        outer.push({ x: spine[i].x + a * nx, y: spine[i].y + a * ny });
        inner.push({ x: spine[i].x - b * nx, y: spine[i].y - b * ny });
    }
    const outline = [...outer, ...[...inner].reverse()];
    const plume = new Path2D();
    plume.moveTo(outline[0].x, outline[0].y);
    for (let i = 1; i < outline.length; i++) plume.lineTo(outline[i].x, outline[i].y);
    plume.closePath();
    const blend = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const tuft = (x, y) => {
        const distance = Math.min(tailSegments, Math.max(0, x));
        const index = Math.min(tailSegments - 1, Math.floor(distance));
        const fraction = distance - index;
        const edge = y >= 0 ? outer : inner;
        const point = blend(blend(spine[index], spine[index + 1], fraction), blend(edge[index], edge[index + 1], fraction), Math.abs(y));
        return [point.x, point.y];
    };
    ctx.save();
    if (folded) ctx.translate(-Math.max(0, Math.max(...outline.map((point) => point.x)) - 165.5), 0);
    fill(ctx, plume, palette.tail);
    ctx.save();
    ctx.clip(plume);
    for (const mark of marks) fill(ctx, mappedMark(mark, tuft, false, 0, brace), mark.color);
    ctx.restore();
    stroke(ctx, plume, palette.outline, 1);
    ctx.restore();
}

function drawEye(ctx, pose, x, y, side, palette, skin) {
    const rx = 9.7 * (1 - side * x * 0.17);
    const ry = 9.1 * (1 - Math.abs(y) * 0.14);
    ctx.save();
    ctx.rotate((side * 3.4 + x * 2) * Math.PI / 180);
    if (pose.eyeOpen < 0.18) {
        const lid = rx * (0.77 + 0.23 * pose.alert);
        const curve = pose.celebrating ? -7 : 2.1 - 2.8 * pose.squint;
        stroke(ctx, new Path2D(`M ${-lid} 0 C ${-lid * 0.48} ${curve} ${lid * 0.43} ${curve} ${lid} 0`), palette.eyelid, 1.7);
    }
    else {
        ctx.scale(1, pose.eyeOpen);
        ellipse(ctx, 0, 0, rx, ry, palette.iris);
        const px = x * (2.1 - pose.hunt);
        const py = y * (1.65 - 0.72 * pose.hunt);
        const round = Math.min(rx, ry) - Math.hypot(px, py) - 1.65;
        const pupilX = rx * (skin.body === "longhair" ? 0.46 : 0.24) * (1 - pose.hunt) + round * pose.hunt;
        const pupilY = ry * 0.72 * (1 - pose.hunt) + round * pose.hunt;
        ellipse(ctx, px, py, pupilX, pupilY, palette.pupil);
        const shine = Math.max(skin.eyeShine ?? 0.3, pose.hunt);
        ellipse(ctx, px - 0.47 * pupilX, py - 0.56 * pupilY, 0.55 + 1.2 * shine, 0.7 + shine, "#fffff7");
    }
    ctx.restore();
}
function drawSymbols(ctx, pose, heart, sparkle, palette) {
    const opacity = ctx.globalAlpha;
    for (let i = 0; i < 3; i++) {
        const phase = (pose.dreamAge - i * 0.32) / 1.8;
        if (phase <= 0 || phase >= 1)
            continue;
        const x = 98 + 14 * i + 12 * phase;
        const y = 38 - 7 * i - 18 * phase;
        const size = 6.7 + 1.6 * i + 1.7 * phase;
        const letter = new Path2D(`M ${x} ${y} h ${size} l ${-size} ${size} h ${size}`);
        ctx.globalAlpha = opacity * Math.sin(Math.PI * phase);
        stroke(ctx, letter, palette.eyelid, 2.5);
        stroke(ctx, letter, palette.whisker, 1.35);
    }
    ctx.globalAlpha = opacity;
    for (let i = 0; i < 2; i++) {
        const phase = (pose.heartAge - i * 0.23) / 1.55;
        if (phase <= 0 || phase >= 1)
            continue;
        ctx.save();
        ctx.translate(102 + 13 * i + 9 * phase, 32 - 7 * i - 19 * phase);
        ctx.globalAlpha = opacity * Math.min(1, phase * 7, (1 - phase) * 2.6);
        fill(ctx, heart, "#ff97b8");
        stroke(ctx, heart, "#b95277", 0.85);
        ctx.restore();
    }
    if (pose.celebrating)
        stroke(ctx, sparkle, palette.eyelid, 1.8);
}
export function createMeltycatPainter(ctx, skin = orangeTabby) {
    const marks = (skin.marks ?? []).map(compileMark);
    const accessories = (skin.accessories ?? []).map((mark) => compileMark({ ...mark, accessory: true }));
    const longhair = skin.body === "longhair";
    const mainColor = skin.palette.coat;
    const palette = {
        face: mainColor, ear: mainColor, tail: mainColor, ruff: mainColor,
        pupil: "#19191d", eyelid: "#72553d", whisker: "#baab9c", crease: "#927a74",
        faceOutline: skin.palette.outline, ruffEdge: skin.palette.outline,
        ...skin.palette,
    };
    const head = new Path2D(`M -31 4 C -32 -5 -28 -12 -24 -17 C -25 -24 -24 -34 -22 -39
    C -21 -42 -18 -41 -16 -38 C -12 -33 -8.5 -26 -5.5 -22 C 0 -23.5 7 -23.8 12 -22
    C 16 -28 23 -35 28 -37 C 31 -38.4 33 -36.4 33 -33 C 33 -26 32 -20 30 -15
    C 35 -10 38 -3 38 5 C 38.5 14 33 21.5 25 24 C 10 28 -9 27 -20 22 C -27 19 -31 13 -31 4 Z`);
    const farPaw = new Path2D("M58 65 C65 59 77 62 80 70 C82 74 83 77 82 79 C81 85 76 90 70 90 C63 90 59 85 59 79 C59 75 55 70 58 65 Z");
    const nearPaw = new Path2D("M99 65 C108 61 119 65 121 75 C122 82 115 92 108 93 C101 95 95 90 95 84 C93 80 91 73 94 69 C95 67 97 66 99 65 Z");
    const toes = new Path2D("M-4.3-8 C-4.3-5.8-3.5-3.5-2.4-2.1 M1.6-8.5 C1.6-6.1 2.3-3.9 3.6-2.4");
    const heart = new Path2D("M0-1 C-4-6-9-1 0 5 C9-1 4-6 0-1 Z");
    const sparkle = new Path2D("M104 13v13 M98 19.5h12 M123 23v9 M118.5 27.5h9");
    const grouped = new Map();
    for (const mark of marks) {
        if (!grouped.has(mark.part)) grouped.set(mark.part, []);
        grouped.get(mark.part).push(mark);
    }
    const tailAccessories = accessories.filter((mark) => mark.part === "tail");
    function drawMarks(items, map, settle, brace, earSide) {
        for (const mark of items ?? []) {
            const side = mark.side === "left" ? -1 : 1;
            if (mark.mirror && (earSide === undefined || earSide === -1)) {
                fill(ctx, mappedMark(mark, map, true, settle, brace), mark.color);
            }
            if (earSide === undefined || earSide === side) {
                fill(ctx, mappedMark(mark, map, false, settle, brace), mark.color);
            }
        }
    }
    function drawAccessories(part, front, map, settle, brace) {
        drawMarks(accessories.filter((mark) => mark.part === part && (mark.layer !== "back") === front), map, settle, brace);
    }
    function drawPaw(shape, x, y, side, part) {
        fill(ctx, shape, palette.coat);
        ctx.save();
        ctx.clip(shape);
        const map = (px, py, mark) => mark.space === "foot" ? [x + side * px, y + py] : [px, py];
        drawMarks(grouped.get("paws"), map, 0, 0);
        drawMarks(grouped.get(part), map, 0, 0);
        ctx.translate(x, y);
        ctx.scale(side, 1);
        stroke(ctx, toes, palette.crease, 0.9);
        ctx.restore();
        stroke(ctx, shape, palette.outline, 0.8);
    }
    function drawBody(pose) {
        const b = pose.brace;
        const body = longhair ? longhairBody(b) : new Path2D(`M62 ${52 - 22 * b} C80 ${42 - 22 * b} 106 ${43 - 12 * b} 127 46
      C166.5 51.64 171 107 161.5 127 C158.65 133 149 133 143 127 C138 122 139 111 137 101
      C135 91 129 84 117 ${81 + 4 * b} C105 ${78 + 8 * b} 93 ${80 + 5 * b} 82 ${79 + 3 * b}
      C71 ${78 + b} 59 ${79 - 5 * b} 53 ${76 - 12 * b} C47 ${73 - 19 * b} 49 ${66 - 20 * b} 53 ${60 - 22 * b}
      C55 ${56 - 22 * b} 58 ${54 - 22 * b} 62 ${52 - 22 * b} Z`);
        drawAccessories("body", false, null, 0, b);
        fill(ctx, body, palette.coat);
        ctx.save();
        ctx.clip(body);
        drawMarks(grouped.get("body"), null, 0, b);
        ctx.restore();
        stroke(ctx, body, palette.outline, 0.8);
        drawAccessories("body", true, null, 0, b);
    }
    function drawRuff(brace) {
        const ruff = longhairRuff(brace);
        fill(ctx, ruff, palette.ruff);
        ctx.save();
        ctx.clip(ruff);
        drawMarks(grouped.get("ruff"), null, 0, brace);
        ctx.restore();
        stroke(ctx, ruff, palette.ruffEdge, 0.9);
    }
    function drawHead(pose) {
        const center = { x: FACE.x + pose.headLift * 0.12, y: FACE.y - pose.headLift };
        const dx = pose.gaze.x - center.x;
        const dy = pose.gaze.y - center.y;
        const length = Math.hypot(dx, dy, 80);
        const x = dx / length * pose.alert;
        const y = dy / length * pose.alert;
        const yaw = x * 0.31;
        const pitch = y * 0.25;
        const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
        const droop = 1 - pose.alert;
        const settle = droop * droop;
        const domeDepth = ([ox, oy], [rx, ry], height, x, y) => height * Math.sqrt(Math.max(0, 1 - ((x - ox) / rx) ** 2 - ((y - oy) / ry) ** 2));
        const project = (x, y, mark) => {
            if (mark.space === "skull") return sleepingCheek(x, y, settle);
            if (mark.space === "ear") return [x, y];
            const headDepth = (x, y) => domeDepth([0, 0], [32, 30], 16, x, y);
            const base = mark.depth ?? (mark.accessory ? headDepth(x, y) : 14);
            const yawDepth = mark.dome ? (mark.dome.base ?? base) + domeDepth(mark.dome.center, mark.dome.radius, mark.dome.height, x, y) : base;
            const pitchDepth = mark.dome ? mark.dome.base ?? mark.depth ?? headDepth(mark.dome.center[0], mark.dome.center[1] - mark.dome.radius[1]) : base;
            return [x * cy + yawDepth * sy, y * cp + (pitchDepth * cy - x * sy) * sp];
        };
        ctx.save();
        ctx.translate(center.x + x * 1.6 + settle * 5.5 + (pose.musicTilt ?? 0) * 1.2,
            center.y + y * 1.25 + droop * (longhair ? 8.8 : 5.8) + pose.breath + (pose.musicNod ?? 0) * 5);
        ctx.rotate((-4 * x - 17 * droop + 5 * (pose.musicTilt ?? 0)) * Math.PI / 180);
        drawAccessories("head", false, project, settle, 0);
        if (longhair) {
            for (const side of [-1, 1]) {
                const ear = longhairEar(side, skin.ears === "tufted");
                fill(ctx, ear, palette.ear);
                ctx.save();
                ctx.clip(ear);
                drawMarks(grouped.get("ear"), project, settle, 0, side);
                ctx.restore();
                stroke(ctx, ear, palette.outline, 1);
            }
        }
        const face = longhair ? longhairHead(skin.face === "round", settle) : head;
        fill(ctx, face, longhair ? palette.face : palette.coat);
        ctx.save();
        ctx.clip(face);
        drawMarks(grouped.get("head"), project, settle, 0);
        ctx.restore();
        stroke(ctx, face, longhair ? palette.faceOutline : palette.outline, longhair ? skin.faceOutlineWidth ?? 1 : 0.8);
        for (const side of [-1, 1]) {
            const localX = side * 13.6;
            ctx.save();
            ctx.translate(localX * cy + 15 * sy, -cp + (15 * cy - localX * sy) * sp);
            drawEye(ctx, pose, x, y, side, palette, skin);
            ctx.restore();
            const whiskers = new Path2D();
            for (let row = 0; row < (longhair ? 2 : 3); row++) {
                const whiskerY = 9 + row * 3.2;
                const lift = 2.2 - row * 2.25;
                whiskers.moveTo(side * (longhair ? 15 + row : 18.7), whiskerY);
                whiskers.bezierCurveTo(side * 22.2, whiskerY - lift * 0.6, side * 25.4, whiskerY - lift, side * ((longhair ? 32 : 29.1) - row * 0.4), whiskerY - lift);
            }
            ctx.save();
            ctx.transform(cy, -sy * sp, 0, cp, 11 * sy, 11 * cy * sp);
            stroke(ctx, whiskers, palette.whisker, longhair ? 0.65 : 0.85);
            ctx.restore();
        }
        drawAccessories("head", true, project, settle, 0);
        ctx.restore();
    }
    return (pose, folded, effects) => {
        const { width, height } = ctx.canvas;
        ctx.setTransform(width / PET_WIDTH, 0, 0, height / PET_HEIGHT, 0, 0);
        ctx.clearRect(0, 0, PET_WIDTH, PET_HEIGHT);
        ctx.lineJoin = ctx.lineCap = "round";
        ctx.save();
        ctx.globalAlpha = effects?.catAlpha ?? 1;
        drawTail(ctx, pose, folded, skin, palette, grouped.get("tail") ?? [], tailAccessories);
        if (!skin.missingFrontPaws?.includes("right")) drawPaw(farPaw, 70, 90, -1, "farPaw");
        drawBody(pose);
        if (!skin.missingFrontPaws?.includes("left")) drawPaw(nearPaw, 107, 93, 1, "nearPaw");
        if (longhair) drawRuff(pose.brace);
        drawHead(pose);
        drawSymbols(ctx, pose, heart, sparkle, palette);
        ctx.restore();
        if (effects) drawPetEffects(ctx, effects);
    };
}
