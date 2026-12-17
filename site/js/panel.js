/*
 * Draws one panel on a canvas. From top to bottom it shows
 *
 *   1. the curve p_t: the distribution at the chosen time,
 *   2. samples from it, as dots (only where they are wanted),
 *   3. the curves of all times stacked downwards: the probability path.
 *
 * All parts share the horizontal axis x, so one column is one position throughout.
 * Time runs down, so in panels placed side by side the same height is the same time.
 */
const PANEL_WINDOW = 6; // every panel shows positions from -6 to 6

// Numbers as text, with a real minus sign. Rounding first avoids "−0.00".
const signed = (value, digits = 2) => {
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits + 0;
  return rounded.toFixed(digits).replace("-", "−");
};
const withSign = (value) => {
  const text = signed(value);
  return Number(value.toFixed(2)) > 0 ? `+${text}` : text;
};

class Panel {
  /*
   * onDrag       called with { t, x } when the stacked picture is clicked or dragged;
   *              without it the pointer changes nothing
   * stripHeight  room between the curve and the stacked picture in pixels, for the dots
   * curveShare   how much of the height the curve gets; with 0 there is no curve
   * pathOpacity  less than 1 fades the stacked picture, to draw something on top of it
   * bare         only the stacked picture, without labels and margins, for the small pictures
   */
  constructor(canvas, {
    onDrag = null, stripHeight = 0, curveShare = 0.46, pathOpacity = 1, bare = false,
  }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onDrag = onDrag;
    this.stripHeight = stripHeight;
    this.curveShare = bare ? 0 : curveShare;
    this.bare = bare;
    this.pathOpacity = pathOpacity;
    this.scene = null;
    this.pointer = null;

    // The colors come from the style sheet, where the legend uses them too.
    const css = getComputedStyle(document.documentElement);
    const read = (name) => css.getPropertyValue(name).trim();
    const rgb = (name) => read(name).match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16));
    this.color = {
      ink: read("--ink"),
      soft: read("--soft"),
      line: read("--line"),
      paper: rgb("--paper"),
      left: rgb("--left"),
      right: rgb("--right"),
      unsure: rgb("--unsure"),
    };
    this.timeLine = { color: this.color.ink, width: 2 };
    this.font = (size, weight = 400) => `${weight} ${size}px ${read("--font")}`;

    this.tip = document.createElement("div");
    this.tip.className = "tip";
    this.tip.hidden = true;
    canvas.parentElement.append(this.tip);

    new ResizeObserver(() => this.redraw()).observe(canvas);
    this.listen();
  }

  /*
   * scene = { data, path, t, curveMax, dots, picked }
   *   path    one of DiffusionMath.PATHS, or the result of towardsLinear. That one has
   *           another time, but the labels still tell the path's own time
   *   t       the chosen time; without it the stacked picture has no line for it
   *   axis    the name of the x axis if it is not x
   *   dots    [{ x, isLeft, lift }], lift in [0, 1] spreads them vertically
   *   picked  one dot to emphasize, or null
   */
  draw(scene) {
    this.scene = { axis: "x", ...scene };
    this.redraw();
  }

  // The time of the path itself at this height of the stacked picture.
  ownTime(t) {
    const { path } = this.scene;
    return path.ownTime ? path.ownTime(t) : t;
  }

  // ---------------------------------------------------------------- geometry

  layout() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const left = this.bare ? 0 : 52;
    const right = this.bare ? width : width - 10;
    const curveTop = 10;
    const pathBottom = this.bare ? height : height - 26; // the labels of the x axis go below
    const gap = !this.curveShare ? 0 : this.stripHeight ? this.stripHeight + 12 : 18;
    const curveBottom = Math.round(curveTop + (pathBottom - curveTop - gap) * this.curveShare);
    const pathTop = curveBottom + gap;
    return {
      width, height, left, right, curveTop, curveBottom, pathTop, pathBottom,
      toX: (x) => left + ((x + PANEL_WINDOW) / (2 * PANEL_WINDOW)) * (right - left),
      fromX: (px) => ((px - left) / (right - left)) * 2 * PANEL_WINDOW - PANEL_WINDOW,
      toTime: (t) => pathTop + t * (pathBottom - pathTop),
      fromTime: (py) => (py - pathTop) / (pathBottom - pathTop),
    };
  }

  // ---------------------------------------------------------------- color

  static mix(a, b, amount) {
    return a.map((v, i) => Math.round(v + (b[i] - v) * amount));
  }

  // Blue where points come from the left cluster, orange where they come from the
  // right one, fading to gray where either is equally likely.
  originColor(fromLeft) {
    const certainty = Math.abs(2 * fromLeft - 1);
    const cluster = fromLeft > 0.5 ? this.color.left : this.color.right;
    return Panel.mix(this.color.unsure, cluster, certainty);
  }

  // ---------------------------------------------------------------- drawing

  redraw() {
    if (!this.scene || !this.canvas.clientWidth) return;
    const { canvas, ctx } = this;
    const box = this.layout();
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(box.width * scale);
    canvas.height = Math.round(box.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const { data, path, t } = this.scene;
    if (this.curveShare) this.drawCurve(box, DiffusionMath.distributionAt(data, path, t));
    this.drawDots(box);
    this.drawPath(box);
    this.drawAxis(box);
    this.drawNames(box);
    this.drawOverlay(box);
  }

  // The height of the density p on the screen.
  toCurveY(box, p) {
    return box.curveBottom - (p / this.scene.curveMax) * (box.curveBottom - box.curveTop);
  }

  drawCurve(box, now) {
    const { ctx } = this;
    const { curveMax } = this.scene;
    const toY = (p) => this.toCurveY(box, p);

    ctx.font = this.font(13);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 1;
    for (let p = 0; p < curveMax; p += 0.2) {
      const y = Math.round(toY(p)) + 0.5;
      ctx.strokeStyle = this.color.line;
      ctx.beginPath();
      ctx.moveTo(box.left, y);
      ctx.lineTo(box.right, y);
      ctx.stroke();
      ctx.fillStyle = this.color.soft;
      ctx.fillText(p.toFixed(1), box.left - 8, y);
    }

    const outline = new Path2D();
    for (let px = box.left; px <= box.right; px++) {
      const y = toY(DiffusionMath.density(now, box.fromX(px)));
      if (px === box.left) outline.moveTo(px, y);
      else outline.lineTo(px, y);
    }
    this.fillCurve(box, now, outline);
    ctx.strokeStyle = this.color.ink;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke(outline);
  }

  // The area under the curve, in the colors of the clusters.
  fillCurve(box, now, outline) {
    const { ctx } = this;
    const fill = ctx.createLinearGradient(box.left, 0, box.right, 0);
    const stops = 96;
    for (let i = 0; i <= stops; i++) {
      const x = -PANEL_WINDOW + (2 * PANEL_WINDOW * i) / stops;
      const color = this.originColor(DiffusionMath.probabilityFromLeft(now, x));
      fill.addColorStop(i / stops, `rgb(${Panel.mix(this.color.paper, color, 0.55)})`);
    }
    const area = new Path2D(outline);
    area.lineTo(box.right, box.curveBottom);
    area.lineTo(box.left, box.curveBottom);
    ctx.fillStyle = fill;
    ctx.fill(area);
  }

  drawDots(box) {
    const { dots, picked } = this.scene;
    if (!dots) return;
    const { ctx } = this;
    const top = box.curveBottom + 9;
    const room = this.stripHeight - 8;
    const place = (dot) => [box.toX(dot.x), top + dot.lift * room];
    const fillFor = (dot) => `rgb(${dot.isLeft ? this.color.left : this.color.right})`;

    for (const dot of dots) {
      if (dot === picked || Math.abs(dot.x) > PANEL_WINDOW) continue;
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = fillFor(dot);
      ctx.beginPath();
      ctx.arc(...place(dot), 2.75, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (picked && Math.abs(picked.x) <= PANEL_WINDOW) this.ring(...place(picked), fillFor(picked));
  }

  // The mark of a chosen point.
  ring(x, y, color) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, 2 * Math.PI);
    ctx.fillStyle = `rgb(${this.color.paper})`;
    ctx.fill();
    ctx.strokeStyle = this.color.ink;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // An arrow with a head of the given length, or a shorter one if the arrow is shorter.
  // The halo keeps the head apart from a line of the same color.
  arrow(from, to, { head = 15, width = 2, halo = true } = {}) {
    const { ctx } = this;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const size = Math.min(head, Math.hypot(to.x - from.x, to.y - from.y));
    const corner = (turn) =>
      [to.x - size * Math.cos(angle + turn), to.y - size * Math.sin(angle + turn)];
    ctx.strokeStyle = this.color.ink;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x - 0.9 * size * Math.cos(angle), to.y - 0.9 * size * Math.sin(angle));
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(...corner(0.42));
    ctx.lineTo(...corner(-0.42));
    ctx.closePath();
    if (halo) {
      ctx.lineJoin = "round";
      ctx.strokeStyle = `rgb(${this.color.paper})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.fillStyle = this.color.ink;
    ctx.fill();
  }

  // Text beside a mark at x. It goes to the wanted side unless there is no room for it.
  label(box, text, x, y, onRight = true, gap = 12) {
    const { ctx } = this;
    ctx.font = this.font(14, 650);
    const width = ctx.measureText(text).width + gap;
    const fitsRight = x + width <= box.right;
    const fitsLeft = x - width >= box.left;
    const right = onRight ? fitsRight || !fitsLeft : !fitsLeft && fitsRight;
    ctx.textAlign = right ? "left" : "right";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 4;
    ctx.strokeStyle = `rgb(${this.color.paper})`;
    const at = x + (right ? gap : -gap);
    ctx.strokeText(text, at, y);
    ctx.fillStyle = this.color.ink;
    ctx.fillText(text, at, y);
  }

  // The stacked picture depends only on the data and the path. It is painted once for
  // each path, shared by all panels, and then copied to the screen while time moves.
  static pictures = new WeakMap(); // path -> { data, canvas }

  pathPicture() {
    const { data, path } = this.scene;
    const known = Panel.pictures.get(path);
    if (known && known.data === data) return known.canvas;

    const canvas = document.createElement("canvas");
    const columns = (canvas.width = 240);
    const rows = (canvas.height = 120);
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(columns, rows);
    const xs = Array.from({ length: columns }, (_, c) =>
      ((c + 0.5) / columns) * 2 * PANEL_WINDOW - PANEL_WINDOW);

    for (let row = 0; row < rows; row++) {
      const dist = DiffusionMath.distributionAt(data, path, (row + 0.5) / rows);
      const heights = xs.map((x) => DiffusionMath.density(dist, x));
      // Shading is relative to the tallest point of its own row. With one scale for
      // all rows, a very wide distribution would be too pale to see.
      const tallest = Math.max(...heights);
      xs.forEach((x, c) => {
        const color = this.originColor(DiffusionMath.probabilityFromLeft(dist, x));
        const shade = 0.85 * (heights[c] / tallest) ** 0.8;
        image.data.set([...Panel.mix(this.color.paper, color, shade), 255], 4 * (row * columns + c));
      });
    }
    ctx.putImageData(image, 0, 0);
    Panel.pictures.set(path, { data, canvas });
    return canvas;
  }

  drawPath(box) {
    const { ctx } = this;
    const { t } = this.scene;
    const height = box.pathBottom - box.pathTop;
    ctx.globalAlpha = this.pathOpacity;
    ctx.drawImage(this.pathPicture(), box.left, box.pathTop, box.right - box.left, height);
    ctx.globalAlpha = 1;
    if (this.bare) return;

    // Time labels on the left. The moving one hides an end label it would touch.
    const top = box.pathTop + 6;
    const bottom = box.pathBottom - 6;
    const y = t === undefined ? null : box.toTime(t);
    const labelY = y === null ? null : Math.min(Math.max(y, top), bottom);
    const isFree = (place) => labelY === null || Math.abs(place - labelY) > 16;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.font = this.font(13);
    ctx.fillStyle = this.color.soft;
    if (isFree(top)) ctx.fillText("Data", box.left - 8, top);
    if (isFree(bottom)) ctx.fillText("Noise", box.left - 8, bottom);
    if (y === null) return;

    ctx.font = this.font(13, 650);
    ctx.fillStyle = this.color.ink;
    ctx.fillText(`t = ${this.ownTime(t).toFixed(2)}`, box.left - 6, labelY);
    ctx.strokeStyle = this.timeLine.color;
    ctx.lineWidth = this.timeLine.width;
    ctx.beginPath();
    ctx.moveTo(box.left, y);
    ctx.lineTo(box.right, y);
    ctx.stroke();
  }

  drawAxis(box) {
    if (this.bare) return;
    const { ctx } = this;
    ctx.font = this.font(13);
    ctx.fillStyle = this.color.soft;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (let x = -4; x <= 4; x += 2)
      ctx.fillText(String(x).replace("-", "−"), box.toX(x), box.height - 8);
    ctx.textAlign = "right";
    ctx.fillText(this.scene.axis, box.right, box.height - 8);
  }

  // Names for the three parts, in the empty corner on the right of a wide panel.
  drawNames(box) {
    if (!this.scene.dots || box.width < 560) return;
    const { ctx } = this;
    ctx.font = this.font(14);
    ctx.fillStyle = this.color.soft;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.fillText("distribution now", box.right, box.curveTop);
    ctx.fillText(`${this.scene.dots.length} points`, box.right, box.curveBottom + 9);
    ctx.fillText("distribution at all times", box.right, box.pathTop + 4);
  }

  // What lies on top of everything else. Here it is the line under the pointer.
  drawOverlay(box) {
    if (!this.pointer) return;
    const { ctx } = this;
    const px = Math.round(box.toX(this.pointer.x)) + 0.5;
    ctx.strokeStyle = this.color.soft;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, box.curveTop);
    ctx.lineTo(px, box.pathBottom);
    ctx.stroke();
  }

  // ---------------------------------------------------------------- pointer

  // Where the pointer is, in pixels and as a position x and a time t.
  locate(event) {
    const frame = this.canvas.getBoundingClientRect();
    const box = this.layout();
    const px = event.clientX - frame.left;
    const py = event.clientY - frame.top;
    const inColumns = px >= box.left && px <= box.right;
    return {
      box, px, py,
      inside: inColumns && py >= box.curveTop && py <= box.pathBottom,
      overPath: inColumns && py >= box.pathTop && py <= box.pathBottom,
      x: box.fromX(px),
      t: Math.min(1, Math.max(0, box.fromTime(py))),
    };
  }

  listen() {
    const { canvas } = this;
    let dragging = false;

    // On a touch screen a swipe belongs to the page, so only a tap counts there.
    canvas.addEventListener("click", (event) => {
      const place = this.locate(event);
      if (place.overPath) this.onDrag?.(place);
    });
    canvas.addEventListener("pointerdown", (event) => {
      const place = this.locate(event);
      if (event.pointerType === "touch" || !place.overPath || !this.onDrag) return;
      this.onDrag(place);
      dragging = true;
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch") return;
      const place = this.locate(event);
      if (dragging) this.onDrag(place);
      this.hover(place, dragging);
    });
    canvas.addEventListener("pointerup", () => (dragging = false));
    canvas.addEventListener("pointercancel", () => (dragging = false));
    canvas.addEventListener("pointerleave", () => this.stopHover());
  }

  // Over the curve the pointer reads the chosen time. Over the stacked picture it reads
  // the time it points at.
  hover(place, dragging) {
    this.showCursor(place, dragging);
    if (!place.inside) return this.stopHover();
    this.pointer = { x: place.x };
    this.redraw();
    this.showTip(place, place.overPath && !dragging ? place.t : this.scene.t);
  }

  showCursor(place, dragging) {
    this.canvas.style.cursor = this.onDrag && (place.overPath || dragging) ? "ns-resize" : "";
  }

  stopHover() {
    this.pointer = null;
    this.tip.hidden = true;
    this.redraw();
  }

  // What is known at the pointer: lines in bold, then lines in normal type.
  describe(x, t) {
    const { data, path } = this.scene;
    const dist = DiffusionMath.distributionAt(data, path, t);
    const fromLeft = Math.round(100 * DiffusionMath.probabilityFromLeft(dist, x));
    return {
      bold: [`${fromLeft}% from the left cluster`, `${100 - fromLeft}% from the right cluster`],
      normal: [`density ${DiffusionMath.density(dist, x).toFixed(3)}`],
    };
  }

  showTip({ box, px, py, x }, t) {
    const line = (tag) => (text) => {
      const element = document.createElement(tag);
      element.textContent = text;
      return element;
    };
    const { bold, normal } = this.describe(x, t);
    this.tip.replaceChildren(
      ...bold.map(line("strong")),
      ...normal.map(line("div")),
      line("div")(`${this.scene.axis} = ${signed(x)}, t = ${this.ownTime(t).toFixed(2)}`)
    );
    this.tip.hidden = false;
    const wide = this.tip.offsetWidth;
    const flip = px + 16 + wide > box.width;
    this.tip.style.left = `${this.canvas.offsetLeft + (flip ? px - 16 - wide : px + 16)}px`;
    this.tip.style.top = `${this.canvas.offsetTop + Math.max(0, py - 30)}px`;
  }
}
