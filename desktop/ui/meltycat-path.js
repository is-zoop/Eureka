// Coordinates are transformed individually for the MeltyCat's face and tail.
const arities = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, Z: 0 };

export function parseMeltycatPath(source) {
  const tokens = source.match(/[MHLVCQZmlhvcqz]|[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/g) ?? [];
  const commands = [];
  let x = 0, y = 0, startX = 0, startY = 0;
  let active = "";
  for (let i = 0; i < tokens.length;) {
    if (/^[A-Za-z]$/.test(tokens[i])) active = tokens[i++];
    const kind = active.toUpperCase();
    const count = arities[kind];
    if (count === undefined || i + count > tokens.length) throw new Error("Invalid skin path");
    if (kind === "Z") {
      commands.push(["Z"]);
      x = startX;
      y = startY;
      active = "";
      continue;
    }
    const values = tokens.slice(i, i + count).map(Number);
    if (values.some((value) => !Number.isFinite(value))) throw new Error("Invalid skin path coordinate");
    i += count;
    const relative = active !== kind;
    if (kind === "H") values.splice(0, 1, values[0] + (relative ? x : 0), y);
    else if (kind === "V") values.splice(0, 1, x, values[0] + (relative ? y : 0));
    else if (relative) {
      for (let j = 0; j < values.length; j += 2) {
        values[j] += x;
        values[j + 1] += y;
      }
    }
    x = values.at(-2);
    y = values.at(-1);
    if (kind === "M") {
      startX = x;
      startY = y;
      active = relative ? "l" : "L";
    }
    commands.push([kind === "H" || kind === "V" ? "L" : kind, ...values]);
  }
  return commands;
}

export function compileMark(mark) {
  return {
    ...mark,
    shape: new Path2D(mark.path),
    main: parseMeltycatPath(mark.path),
    sleep: mark.asleep && parseMeltycatPath(mark.asleep),
    brace: mark.braced && parseMeltycatPath(mark.braced),
  };
}

const methods = { M: "moveTo", L: "lineTo", Q: "quadraticCurveTo", C: "bezierCurveTo", Z: "closePath" };

export function mappedMark(mark, map, mirrored, settle, brace) {
  if (!map && !mirrored && !(mark.sleep && settle) && !(mark.brace && brace)) return mark.shape;
  const path = new Path2D();
  mark.main.forEach(([kind, ...points], i) => {
    const xy = [];
    for (let j = 0; j < points.length; j += 2) {
      let x = points[j], y = points[j + 1];
      if (mark.sleep && settle) {
        x += (mark.sleep[i][j + 1] - points[j]) * settle;
        y += (mark.sleep[i][j + 2] - points[j + 1]) * settle;
      }
      if (mark.brace && brace) {
        x += (mark.brace[i][j + 1] - points[j]) * brace;
        y += (mark.brace[i][j + 2] - points[j + 1]) * brace;
      }
      if (mirrored) x = -x;
      xy.push(...(map ? map(x, y, mark) : [x, y]));
    }
    path[methods[kind]](...xy);
  });
  return path;
}
