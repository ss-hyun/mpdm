/*
 * The panel of panel.js with one chosen spot (x, t) and what can be said about it:
 *
 *   thin lines   points that pass through the spot. Each starts at its data point x_0 at
 *                the top. On the VP and the linear path it ends at its noise eps at the
 *                bottom, because at t = 1 these paths have nothing but noise left. The VE
 *                path keeps the signal, so there it ends at x_0 + 50 eps, mostly far outside
 *                the picture.
 *   thick line   the average of all such points. Its slope at the spot is the ideal
 *                velocity. Where lines end at their noise, its lower end is the ideal noise
 *                prediction.
 *   on the curve the slope at x, which gives the score.
 *
 * Dragging in the stacked picture moves the spot: x across, t down.
 */

// Whether a point is where its noise is at t = 1: no signal left, and noise of size 1.
const endsAtNoise = (path) => path.alpha(1) < 0.01 && Math.abs(path.sigma(1) - 1) < 0.01;

// Numbers as text like signed and withSign, but a small number keeps two digits that count
// (in at most five decimals). On the VE path the noise grows to 50, and a score is then a
// thousandth or less: "0.00" would hide what the other two predictions still show.
const precise = (value, plus = false) => {
  const size = Math.abs(value);
  const digits = size >= 0.0995 || size < 5e-6 ? 2 : Math.min(5, 1 - Math.floor(Math.log10(size)));
  const text = signed(value, digits);
  return plus && Number(value.toFixed(digits)) > 0 ? `+${text}` : text;
};
const preciseWithSign = (value) => precise(value, true);

class SpotPanel extends Panel {
  constructor(canvas, onDrag) {
    super(canvas, { onDrag, stripHeight: 16, curveShare: 0.34, pathOpacity: 0.4 });
    this.timeLine = { color: this.color.soft, width: 1 }; // the thick line should stand out
  }

  /*
   * scene = { data, path, t, curveMax, x, ideal, points }
   *   ideal    { origin, noise, score, velocity }, the ideal predictions at (x, t)
   *   points   [{ isLeft, x0, eps }], points that pass through (x, t)
   */
  drawOverlay(box) {
    const { ctx } = this;
    const { x, t, ideal, points } = this.scene;
    const spot = { x: box.toX(x), y: box.toTime(t) };
    const average = this.lineOf(box, { x0: ideal.origin, eps: ideal.noise });

    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.pathTop, box.right - box.left, box.pathBottom - box.pathTop);
    ctx.clip();
    ctx.lineWidth = 1.25;
    ctx.globalAlpha = 0.6;
    for (const point of points) {
      ctx.strokeStyle = `rgb(${point.isLeft ? this.color.left : this.color.right})`;
      ctx.stroke(this.lineOf(box, point));
    }
    ctx.globalAlpha = 1;
    ctx.lineJoin = "round";
    ctx.strokeStyle = `rgb(${this.color.paper})`;
    ctx.lineWidth = 7;
    ctx.stroke(average);
    ctx.strokeStyle = this.color.ink;
    ctx.lineWidth = 4;
    ctx.stroke(average);
    ctx.restore();

    this.drawScore(box, spot);

    // The velocity: where the thick line is heading at the spot. Close to the end of the
    // path the arrow gets shorter, and at last there is no room for it. A fast line would
    // carry the arrow far across the picture or out of it (the VE path has such lines), so
    // there the arrow looks less far ahead.
    const farthest = Math.min(0.17, 0.8 * (1 - t));
    if (farthest > 0.06) {
      const room = ideal.velocity > 0 ? PANEL_WINDOW - x : PANEL_WINDOW + x;
      const across = Math.min(2.2, room - 0.2); // how far the arrow may reach to the side
      const ahead = Math.min(farthest, across / Math.abs(ideal.velocity));
      this.arrow(spot, { x: box.toX(x + ideal.velocity * ahead), y: box.toTime(t + ahead) });
    }
    this.ring(spot.x, spot.y, this.spotColor());

    const top = { x: box.toX(ideal.origin), y: box.pathTop };
    this.endMark(top);
    this.label(box, `average origin ${signed(ideal.origin)}`, top.x, box.pathTop - 12, spot.x <= top.x);
    this.drawNoise(box, spot);
    // Just above the time line, or below it where the picture begins. Never on the noise label.
    const above = Math.min(spot.y - 14, box.pathBottom - 34);
    const height = above > box.pathTop + 8 ? above : spot.y + 15;
    this.label(box, `velocity ${preciseWithSign(ideal.velocity)}`, spot.x, height, true, 16);
  }

  // The noise of the thick line. Where lines end at their noise, a mark at the lower end
  // of the thick line shows it. On the VE path the thick line ends at x_0 + 50 eps. Mostly it
  // has left the picture long before, and then the label goes where it leaves.
  drawNoise(box, spot) {
    const { path, t, ideal } = this.scene;
    const noise = `noise ${preciseWithSign(ideal.noise)}`;
    if (endsAtNoise(path)) {
      const bottom = { x: box.toX(ideal.noise), y: box.pathBottom };
      this.endMark(bottom);
      this.label(box, noise, bottom.x, box.pathBottom - 12);
      return;
    }

    // The end is given roughly: the numbers on screen are rounded, and x_0 + 50 eps makes
    // much of that.
    const at = (time) => DiffusionMath.positionAt(path, time, ideal.origin, ideal.noise);
    const isInside = (time) => Math.abs(at(time)) <= PANEL_WINDOW;
    const text = `${noise}, ends at x ≈ ${signed(at(1), 0)}`;
    if (isInside(1)) {
      const bottom = { x: box.toX(at(1)), y: box.pathBottom };
      this.endMark(bottom);
      this.label(box, text, bottom.x, box.pathBottom - 12);
      return;
    }
    // The line moves away from its start all the time, so it leaves the picture only once.
    let [inside, outside] = [t, 1];
    for (let i = 0; i < 30; i++) {
      const middle = (inside + outside) / 2;
      if (isInside(middle)) inside = middle;
      else outside = middle;
    }
    // Just below the place where it leaves: the thick line comes from above. And below the
    // spot, so that it keeps clear of the label of the velocity.
    const height = Math.min(Math.max(box.toTime(inside) + 14, spot.y + 20), box.pathBottom - 12);
    this.label(box, text, box.toX(at(inside)), height, at(inside) < 0, 8);
  }

  distributionNow() {
    const { data, path, t } = this.scene;
    return DiffusionMath.distributionAt(data, path, t);
  }

  spotColor() {
    const fromLeft = DiffusionMath.probabilityFromLeft(this.distributionNow(), this.scene.x);
    return `rgb(${this.originColor(fromLeft)})`;
  }

  // Where one point is at every time, if its data point and its noise stay the same.
  lineOf(box, { x0, eps }) {
    const line = new Path2D();
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      line.lineTo(box.toX(DiffusionMath.positionAt(this.scene.path, t, x0, eps)), box.toTime(t));
    }
    return line;
  }

  // The curve at x with its slope. The arrow points uphill.
  drawScore(box, spot) {
    const { ctx } = this;
    const { x, ideal } = this.scene;
    const p = DiffusionMath.density(this.distributionNow(), x);
    const y = this.toCurveY(box, p);

    ctx.strokeStyle = this.color.soft;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(spot.x, y);
    ctx.lineTo(spot.x, spot.y);
    ctx.stroke();

    // The score is the slope of the curve divided by its height p, so the slope is p times
    // the score. Both directions are then measured in pixels.
    const rise = this.toCurveY(box, p * ideal.score) - box.curveBottom;
    const run = box.toX(1) - box.toX(0);
    const length = Math.hypot(run, rise);
    const uphill = Math.sign(ideal.score);
    const reach = 34;
    const step = { x: (uphill * reach * run) / length, y: (uphill * reach * rise) / length };
    if (Math.abs(ideal.score) >= 0.005)
      this.arrow({ x: spot.x - step.x, y: y - step.y }, { x: spot.x + step.x, y: y + step.y });
    this.ring(spot.x, y, this.spotColor());
    this.label(box, `score ${preciseWithSign(ideal.score)}`, spot.x, y - 16, uphill <= 0, 16);
  }

  // ---------------------------------------------------------------- marks

  endMark({ x, y }) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = this.color.ink;
    ctx.fill();
  }

  // ---------------------------------------------------------------- pointer

  hover(place, dragging) {
    this.canvas.style.cursor = place.overPath || dragging ? "move" : "";
  }

  stopHover() {}
}
