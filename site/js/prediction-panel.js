/*
 * The panel of panel.js with the predictions of an ideal model: one arrow at each of many
 * spots.
 *
 *   noise      across: how much noise is in a point here, to the right or to the left
 *   score      across: the side on which points are denser, and how fast the density rises
 *   velocity   along the way that a point takes through the spot while noise is added
 *
 * Arrows across are longer for larger numbers. A velocity shows in the direction instead,
 * because the picture has an axis for time.
 */
class PredictionPanel extends Panel {
  constructor(canvas, { onDrag, curveShare, bare }) {
    super(canvas, { onDrag, curveShare, bare, pathOpacity: 0.5 });
    this.timeLine = { color: this.color.soft, width: 1 }; // the arrows should stand out
  }

  /*
   * scene = { data, path, t, curveMax, prediction, asked, error }
   *   prediction  "noise", "score" or "velocity"
   *   asked       [{ name, x, t, isLeft }], the spots where samplers asked the model last
   *   error       the error of the model, as in DiffusionMath.modelPredictions. Only the
   *               sampler figure sets it, and that figure is on the VP path.
   */
  drawOverlay(box) {
    const { ctx } = this;
    const { data, path } = this.scene;
    const rowCount = Math.round((box.pathBottom - box.pathTop) / 24);

    for (let row = 0; row < rowCount; row++) {
      const t = (row + 0.5) / rowCount;
      const dist = DiffusionMath.distributionAt(data, path, t);
      const heightAt = (x) => DiffusionMath.density(dist, x);
      const tallest = Math.max(heightAt(dist.left.mean), heightAt(dist.right.mean));
      const gap = this.arrowGap(box);
      for (let x = gap / 2 - PANEL_WINDOW; x < PANEL_WINDOW; x += gap) {
        // Hardly any point is ever out there, so a model would not be asked.
        ctx.globalAlpha = Math.min(1, 0.2 + (30 * heightAt(x)) / tallest);
        this.drawPrediction(box, x, t);
      }
    }
    ctx.globalAlpha = 1;
    this.drawAsked(box);
  }

  // The distance between two arrows on the x axis. In a narrow picture there are fewer.
  arrowGap(box) {
    return box.toX(1) - box.toX(0) < 14 ? 2 : 1;
  }

  // At t = 0 there is no noise yet, and the speed of sigma would be a division by 0.
  predictionAt(x, t) {
    const { data, path, prediction, error } = this.scene;
    const time = Math.max(t, 0.001);
    const answers = error
      ? DiffusionMath.modelPredictions(data, time, x, error)
      : DiffusionMath.idealPredictions(data, path, time, x);
    return answers[prediction];
  }

  // One prediction as an arrow with its middle on the spot.
  drawPrediction(box, x, t) {
    const value = this.predictionAt(x, t);
    const unit = box.toX(1) - box.toX(0);
    const longest = Math.min(0.92 * unit * this.arrowGap(box), 30);
    const half = { x: (longest / 2) * Math.sign(value) * (1 - Math.exp(-Math.abs(value))), y: 0 };
    if (this.scene.prediction === "velocity") {
      const angle = Math.atan2(box.pathBottom - box.pathTop, value * unit);
      half.x = (longest / 2) * Math.cos(angle);
      half.y = (longest / 2) * Math.sin(angle);
    }
    const spot = { x: box.toX(x), y: box.toTime(t) };
    this.arrow(
      { x: spot.x - half.x, y: spot.y - half.y },
      { x: spot.x + half.x, y: spot.y + half.y },
      { head: 8, width: 1.75, halo: false }
    );
  }

  // The spot of the point further left gets its label on the left, so labels never collide.
  drawAsked(box) {
    const { asked = [] } = this.scene;
    const inOrder = [...asked].sort((a, b) => a.x - b.x);
    inOrder.forEach(({ name, x, t, isLeft }, i) => {
      if (Math.abs(x) > PANEL_WINDOW) return;
      const spot = { x: box.toX(x), y: box.toTime(t) };
      this.ring(spot.x, spot.y, `rgb(${isLeft ? this.color.left : this.color.right})`);
      this.label(box, `${name} ${withSign(this.predictionAt(x, t))}`.trim(), spot.x, spot.y, i > 0, 13);
    });
  }

  describe(x, t) {
    return { bold: [`${this.scene.prediction} ${withSign(this.predictionAt(x, t))}`], normal: [] };
  }
}
