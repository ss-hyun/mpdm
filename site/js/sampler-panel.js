/*
 * The panel of panel.js for one sampler:
 *
 *   bars         where all generated points are now, under the exact curve p_t
 *   routes       the way some of them have come so far, from noise at the bottom up to the
 *                current time, in the color of the cluster where they will end
 *   thick route  the circled point, which has the same start in both panels
 *
 * A route is not a line of spot-panel.js. Those keep one data point and one noise value;
 * a route is a chain of steps, each in the direction that the model gives at that spot.
 */
class SamplerPanel extends Panel {
  constructor(canvas, { onDrag, curveShare, bare }) {
    super(canvas, { onDrag, curveShare, bare, pathOpacity: 0.35 });
  }

  /*
   * scene = { data, path, t, curveMax, rows, endsLeft, step, shown, circled, onlyInView }
   *   rows        rows[k][i] is the position of point i after k steps
   *   endsLeft    endsLeft[i] tells whether point i ends in the left cluster
   *   step        how many steps are done
   *   shown       how many points get a route
   *   circled     the index of the circled point
   *   towardsNoise  the routes run from data to noise, so rows[k] lies at time k / steps, and
   *               endsLeft tells whether a point comes from the left cluster
   *   onlyInView  leaves out the parts of a route outside the picture. Without this, the VE
   *               path with its wide noise would fill the picture with lines across it.
   */

  // Bars instead of the colored area. Their height is a density, so they fit the curve
  // when the points follow it.
  fillCurve(box) {
    const { ctx } = this;
    const positions = this.scene.rows[this.scene.step];
    const bins = 48;
    const width = (2 * PANEL_WINDOW) / bins;
    const counts = new Array(bins).fill(0);
    for (const x of positions) {
      const bin = Math.floor((x + PANEL_WINDOW) / width);
      if (bin >= 0 && bin < bins) counts[bin] += 1;
    }
    // A bar that is taller than the picture fades out at the top, to show that it goes on.
    // This happens when the model has an error and the crowd gets too narrow.
    const fill = ctx.createLinearGradient(0, 0, 0, box.curveTop);
    fill.addColorStop(0, `${this.color.soft}00`);
    fill.addColorStop(1, this.color.soft);
    ctx.fillStyle = fill;
    ctx.globalAlpha = 0.34; // clearly darker than the grid lines, lighter than the curve
    counts.forEach((count, bin) => {
      const left = box.toX(-PANEL_WINDOW + bin * width);
      const top = this.toCurveY(box, count / positions.length / width);
      ctx.fillRect(left + 0.5, top, box.toX(width) - box.toX(0) - 1, box.curveBottom - top);
    });
    ctx.globalAlpha = 1;
  }

  drawOverlay(box) {
    const { ctx } = this;
    const { rows, endsLeft, step, shown, circled } = this.scene;
    const colorOf = (i) => `rgb(${endsLeft[i] ? this.color.left : this.color.right})`;
    const others = Array.from({ length: shown }, (_, i) => i).filter((i) => i !== circled);

    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.pathTop, box.right - box.left, box.pathBottom - box.pathTop);
    ctx.clip();
    ctx.globalAlpha = 0.6;
    for (const i of others) this.strokeRoute(box, i, colorOf(i), 1);
    ctx.globalAlpha = 1;
    this.strokeRoute(box, circled, `rgb(${this.color.paper})`, 6); // a halo below the thick route
    this.strokeRoute(box, circled, colorOf(circled), 3);
    ctx.restore();

    const y = box.toTime(this.timeOf(step));
    const inView = (i) => Math.abs(rows[step][i]) <= PANEL_WINDOW;
    for (const i of others.filter(inView)) {
      ctx.fillStyle = colorOf(i);
      ctx.beginPath();
      ctx.arc(box.toX(rows[step][i]), y, 2.75, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (inView(circled)) this.ring(box.toX(rows[step][circled]), y, colorOf(circled));

    if (!this.curveShare) return;
    this.nameInCorner(`${rows[0].length.toLocaleString("en-US")} points`, box.right, box.curveTop);
    this.nameInCorner(`${shown} routes`, box.right, box.pathTop + 5);
  }

  // The time after k steps.
  timeOf(k) {
    const { rows, towardsNoise } = this.scene;
    const done = k / (rows.length - 1);
    return towardsNoise ? done : 1 - done;
  }

  // The positions of one point after every step so far, joined by straight lines.
  strokeRoute(box, i, color, width) {
    const { ctx } = this;
    const { rows, step, onlyInView } = this.scene;
    const isShown = (k) => !onlyInView || Math.abs(rows[k][i]) <= PANEL_WINDOW;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let k = 0; k <= step; k++) {
      const place = [box.toX(rows[k][i]), box.toTime(this.timeOf(k))];
      if (k > 0 && isShown(k - 1) && isShown(k)) ctx.lineTo(...place);
      else ctx.moveTo(...place);
    }
    ctx.stroke();
  }

  // The halo keeps the name readable when a route runs below it.
  nameInCorner(text, x, y) {
    const { ctx } = this;
    ctx.font = this.font(14);
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.strokeStyle = `rgb(${this.color.paper})`;
    ctx.lineWidth = 5;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = this.color.soft;
    ctx.fillText(text, x, y);
  }

  hover(place, dragging) {
    this.showCursor(place, dragging);
  }

  stopHover() {}
}
