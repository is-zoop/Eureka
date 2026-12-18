// Longhair outlines and cheek deformation from MeltyCat's cat.cpp (viztopia, MIT).
// The points are grouped as cubic Bézier controls after the initial point.
const roundFace = [
  [0,-28], [18,-28], [31,-18], [35,-5], [36,-2], [37,1],
  [39,3], [37,3], [36,3], [35,2], [37,7], [38,11],
  [38,14], [36,13], [35,13], [33,12], [30,23], [15,28],
  [0,28], [-15,28], [-30,23], [-33,12], [-35,13], [-36,13],
  [-38,14], [-38,11], [-37,7], [-35,2], [-36,3], [-37,3],
  [-39,3], [-37,1], [-36,-2], [-35,-5], [-31,-18], [-18,-28], [0,-28],
];
const fluffyFace = [
  [-33,-9], [-29,-21], [-15,-28],
  [-2,-28], [14,-29], [27,-22], [32,-14], [35,-10], [36,-7],
  [39,-5], [38,-5], [36,-5], [35,-5], [38,-2], [39,4],
  [42,9], [40,10], [37,9], [35,8], [38,15], [35,21],
  [32,24], [32,21], [31,19], [30,18], [27,22.5], [22,26],
  [14,27.3], [9,28.1], [4.5,28.4], [0,28.4], [-8,28.4], [-21,26],
  [-28,19], [-29,20], [-30,21], [-30,23], [-35,21], [-38,16],
  [-37,10], [-38,11], [-40,12], [-42,12], [-42,6], [-39,0],
  [-36,-4], [-37,-4], [-38,-4], [-39,-4], [-37,-5], [-34,-7],
  [-33,-9],
];
const tuftedEar = [
  [10,-20], [14,-27], [23,-35], [26,-39], [27,-41], [28,-43],
  [28,-45], [29,-44], [29,-42], [29,-41], [31,-43], [32,-46],
  [32,-47], [33,-42], [31,-39], [31,-36], [32,-29], [32,-21],
  [29,-13], [23,-14], [16,-18], [10,-20],
];
const plainEar = [
  [10,-20], [14,-27], [24,-39],
  [28,-39], [32,-38], [32,-24], [29,-13], [23,-14], [16,-18],
  [10,-20],
];
const ruff = [
  [28,62], [31,49], [61,35], [80,42], [94,44], [98,55],
  [106,62], [104,62], [102,62], [101,62], [106,68], [108,74],
  [107,80], [106,78], [104,76], [102,76], [101,84], [94,90],
  [87,92], [88,90], [88,88], [87,87], [86,91], [82,94],
  [78,96], [77,92], [74,88], [71,86], [65,85], [60,84],
  [56,81], [57,81], [58,80], [58,80], [42,83], [30,74],
  [28,62],
];

function outline(points) {
  const shape = new Path2D();
  shape.moveTo(...points[0]);
  for (let i = 1; i + 2 < points.length; i += 3) {
    shape.bezierCurveTo(...points[i], ...points[i + 1], ...points[i + 2]);
  }
  shape.closePath();
  return shape;
}

export function sleepingCheek(x, y, settle) {
  const contact = Math.max(y, 0) * settle;
  const sx = x - contact * 0.08;
  const sy = y - contact * 0.19;
  if (settle <= 0 || x >= -8) return [sx, sy];
  const droop = Math.sqrt(settle);
  const tilt = -17 * droop * Math.PI / 180;
  const cosine = Math.cos(tilt), sine = Math.sin(tilt);
  let uprightX = cosine * sx - sine * sy;
  let uprightY = sine * sx + cosine * sy;
  const below = uprightY - (-28 * sine + 14 * cosine);
  if (below <= 0) return [sx, sy];
  const t = Math.max(0, Math.min(1, (-x - 8) / 14));
  const press = 0.85 * below * droop * t * t * (3 - 2 * t);
  uprightX -= 0.6 * press;
  uprightY -= press;
  return [cosine * uprightX + sine * uprightY, -sine * uprightX + cosine * uprightY];
}

export function longhairHead(round, settle) {
  return outline((round ? roundFace : fluffyFace).map(([x, y]) => sleepingCheek(x, y, settle)));
}

export function longhairEar(side, tufted) {
  return outline((tufted ? tuftedEar : plainEar).map(([x, y]) => [side * x, y]));
}

export function longhairRuff(brace) {
  return outline(ruff.map(([x, y]) => [x, y - 22 * brace * Math.max(0, Math.min(1, (100 - y) / 54))]));
}

export function longhairBody(b) {
  return new Path2D(`M56 ${60 - 19 * b} C66 ${36 - 20 * b} 103 ${33 - 9 * b} 125 39
    C143 43 155 54 161 68 C160 68 159 68 158 68 C164 77 167 88 165 100
    C164 98 163 97 162 96 C162 106 158 113 151 117 C151 115 150 114 149 113
    C145 114 139 110 136 104 C131 92 127 83 113 ${84 + 3 * b}
    C95 ${86 + 2 * b} 72 91 58 ${78 - 5 * b}
    C54 ${74 - 11 * b} 53 ${65 - 15 * b} 56 ${60 - 19 * b} Z`);
}
