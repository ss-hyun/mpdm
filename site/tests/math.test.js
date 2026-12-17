/*
 * Checks js/math.js against facts that do not depend on it: limits from the lectures,
 * numerical integration, a step-by-step DDPM chain, and plain simulation.
 *
 *     node tests/math.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../js/math.js");

const TIMES = [0, 0.05, 0.2, 0.4, 0.6, 0.8, 1];
const DATASETS = [
  M.makeData(),
  M.makeData({ distance: 6, shareLeft: 0.8 }),
  M.makeData({ distance: 2, shareLeft: 0.3 }),
];

const near = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: got ${actual}, expected ${expected} (tolerance ${tolerance})`
  );

// Midpoint rule over a range wide enough to hold the whole distribution.
function integrate(f, dist, steps = 20000) {
  const reach = Math.max(Math.abs(dist.left.mean), Math.abs(dist.right.mean)) + 9 * dist.sd;
  const dx = (2 * reach) / steps;
  let sum = 0;
  for (let i = 0; i < steps; i++) sum += f(-reach + (i + 0.5) * dx) * dx;
  return sum;
}

function forEachCase(check) {
  for (const [name, path] of Object.entries(M.PATHS))
    for (const data of DATASETS)
      for (const t of TIMES) check(M.distributionAt(data, path, t), { name, path, data, t });
}

test("every path starts at the data and ends where the lectures say", () => {
  for (const [name, path] of Object.entries(M.PATHS)) {
    near(path.alpha(0), 1, 1e-12, `${name} alpha(0)`);
    near(path.sigma(0), 0, 1e-12, `${name} sigma(0)`);
  }
  near(M.PATHS.vp.alpha(1), 0, 0.01, "VP signal at t = 1");
  near(M.PATHS.vp.sigma(1), 1, 1e-4, "VP noise at t = 1");
  near(M.PATHS.ve.alpha(1), 1, 0, "VE keeps the whole signal");
  near(M.PATHS.ve.sigma(1), 50, 1e-4, "VE noise at t = 1");
  near(M.PATHS.linear.alpha(1), 0, 0, "linear signal at t = 1");
  near(M.PATHS.linear.sigma(1), 1, 0, "linear noise at t = 1");
});

test("VP keeps alpha^2 + sigma^2 = 1", () => {
  for (const t of TIMES)
    near(M.PATHS.vp.alpha(t) ** 2 + M.PATHS.vp.sigma(t) ** 2, 1, 1e-12, `t = ${t}`);
});

test("signal-to-noise falls all the way along every path", () => {
  for (const [name, path] of Object.entries(M.PATHS))
    for (let t = 0.01; t < 0.995; t += 0.01)
      assert.ok(
        path.alpha(t + 0.01) / path.sigma(t + 0.01) < path.alpha(t) / path.sigma(t),
        `${name} at t = ${t.toFixed(2)}`
      );
});

test("VP matches the one-step-at-a-time DDPM chain", () => {
  // DDPM's table: variances from 1e-4 to 0.02 over 1000 steps (Lecture 1, Definition 2).
  const L = 1000;
  const kept = [1];
  for (let i = 0; i < L; i++)
    kept.push(kept[i] * Math.sqrt(1 - (1e-4 + ((0.02 - 1e-4) * i) / (L - 1))));
  for (const t of [0.1, 0.25, 0.5, 0.75, 1])
    near(M.PATHS.vp.alpha(t), kept[t * L], 0.001, `alpha at t = ${t}`);

  // Lecture 1, slide 66: with 10 coarse steps the first one has noise variance 0.85.
  const coarse = 1 - (M.PATHS.vp.alpha(1) / M.PATHS.vp.alpha(0.9)) ** 2;
  near(coarse, 0.85, 0.005, "noise variance of the step from 0.9 to 1");
});

test("the curve has area 1 and the right mean and variance", () => {
  forEachCase((dist, { name, path, data, t }) => {
    const label = `${name}, t = ${t}`;
    const p = (x) => M.density(dist, x);
    const mean = integrate((x) => x * p(x), dist);
    const meanOfData = data.left.weight * data.left.center + data.right.weight * data.right.center;
    const varianceOfData =
      data.width ** 2 +
      data.left.weight * data.left.center ** 2 +
      data.right.weight * data.right.center ** 2 -
      meanOfData ** 2;
    const expected = path.alpha(t) ** 2 * varianceOfData + path.sigma(t) ** 2;

    near(integrate(p, dist), 1, 1e-6, `area, ${label}`);
    near(mean, path.alpha(t) * meanOfData, 1e-5 * (1 + dist.sd), `mean, ${label}`);
    near(
      integrate((x) => (x - mean) ** 2 * p(x), dist) / expected,
      1,
      1e-5,
      `variance, ${label}`
    );
  });
});

test("the best-guess score equals the integral of the likelier cluster", () => {
  forEachCase((dist, { name, t }) => {
    const likelier = (x) => {
      const fromLeft = M.probabilityFromLeft(dist, x);
      return Math.max(fromLeft, 1 - fromLeft) * M.density(dist, x);
    };
    near(M.bestGuessAccuracy(dist), integrate(likelier, dist), 1e-5, `${name}, t = ${t}`);
  });
});

test("the color of a point is always defined, even far from the data", () => {
  forEachCase((dist, { name, t }) => {
    for (const x of [-1000, -6, 0, 6, 1000]) {
      const p = M.probabilityFromLeft(dist, x);
      assert.ok(p >= 0 && p <= 1, `${name}, t = ${t}, x = ${x}: ${p}`);
    }
  });
});

test("simulated points agree with the formulas", () => {
  const data = M.makeData({ distance: 4, shareLeft: 0.35 });
  const samples = M.drawSamples(200000, M.makeRandom(7));
  for (const [name, path] of Object.entries(M.PATHS)) {
    for (const t of [0, 0.3, 0.5, 0.7]) {
      const dist = M.distributionAt(data, path, t);
      const points = samples.map((s) => {
        const { x0, isLeft } = M.dataPoint(data, s);
        return { x: M.positionAt(path, t, x0, s.eps), isLeft };
      });
      const label = `${name}, t = ${t}`;

      // Share of points in a few bins, and how many of those came from the left.
      const half = 0.25 * dist.sd + 0.1;
      for (const center of [dist.left.mean, 0, dist.right.mean]) {
        const inBin = points.filter((p) => Math.abs(p.x - center) < half);
        let mass = 0;
        let fromLeft = 0;
        const steps = 400;
        for (let i = 0; i < steps; i++) {
          const x = center - half + ((i + 0.5) * 2 * half) / steps;
          const m = (M.density(dist, x) * 2 * half) / steps;
          mass += m;
          fromLeft += m * M.probabilityFromLeft(dist, x);
        }
        near(inBin.length / points.length, mass, 0.005, `bin at ${center.toFixed(2)}, ${label}`);
        if (inBin.length > 2000)
          near(
            inBin.filter((p) => p.isLeft).length / inBin.length,
            fromLeft / mass,
            0.035,
            `origin at ${center.toFixed(2)}, ${label}`
          );
      }

      const right = points.filter((p) => M.probabilityFromLeft(dist, p.x) > 0.5 === p.isLeft);
      near(right.length / points.length, M.bestGuessAccuracy(dist), 0.005, `best guess, ${label}`);

      const outside = points.filter((p) => Math.abs(p.x) > 6).length / points.length;
      near(outside, M.shareOutside(dist, 6), 0.005, `outside the window, ${label}`);
    }
  }
});

// ------------------------------------------------------------------ noise, score and velocity

// Spots to ask for a prediction. t = 0 is left out, because there is no noise to predict there.
const SPOT_TIMES = [0.001, 0.05, 0.2, 0.35, 0.6, 0.9, 1];
const SPOT_POSITIONS = [-5, -1.3, 0, 0.26, 1, 2, 5];
const VP = M.PATHS.vp;

// The sampler figure uses the VP path only. The figure with one spot and the last one show
// predictions on all three.
function forEachSpot(check, paths = { vp: VP }) {
  for (const [name, path] of Object.entries(paths))
    for (const data of DATASETS)
      for (const t of SPOT_TIMES)
        for (const x of SPOT_POSITIONS)
          check(M.idealPredictions(data, path, t, x), {
            path, data, t, x, label: `${name}, t = ${t}, x = ${x}`,
          });
}

const relative = (actual, expected, tolerance, label) =>
  near(actual, expected, tolerance * (1 + Math.abs(expected)), label);

test("alphaRate and sigmaRate are the slopes of alpha and sigma", () => {
  const h = 1e-6;
  for (const [name, path] of Object.entries(M.PATHS))
    for (const t of [0.01, 0.1, 0.35, 0.7, 0.99]) {
      const slope = (f) => (f(t + h) - f(t - h)) / (2 * h);
      relative(path.alphaRate(t), slope(path.alpha), 1e-6, `alpha, ${name}, t = ${t}`);
      relative(path.sigmaRate(t), slope(path.sigma), 1e-6, `sigma, ${name}, t = ${t}`);
    }
});

test("origin, noise and velocity are averages over everything that can be at the spot", () => {
  // Bayes' rule by brute force: try every data point x_0. The noise it needs to reach x
  // is (x - alpha x_0) / sigma, and its weight is p_data(x_0) times the density of that noise.
  forEachSpot((ideal, { path, data, t, x, label }) => {
    const [alpha, sigma] = [path.alpha(t), path.sigma(t)];
    const clean = M.distributionAt(data, path, 0);
    // Only x_0 near x / alpha can matter when the noise is small, so look there closely.
    const from = Math.max(-9, (x - 12 * sigma) / alpha);
    const to = Math.min(9, (x + 12 * sigma) / alpha);
    const steps = 20000;
    const sums = { weight: 0, origin: 0, noise: 0, velocity: 0 };
    for (let i = 0; i < steps; i++) {
      const x0 = from + ((i + 0.5) * (to - from)) / steps;
      const eps = (x - alpha * x0) / sigma;
      const weight = M.density(clean, x0) * Math.exp(-0.5 * eps * eps);
      sums.weight += weight;
      sums.origin += weight * x0;
      sums.noise += weight * eps;
      sums.velocity += weight * (path.alphaRate(t) * x0 + path.sigmaRate(t) * eps);
    }
    for (const what of ["origin", "noise", "velocity"])
      relative(ideal[what], sums[what] / sums.weight, 1e-5, `${what}, ${label}`);
  }, M.PATHS);
});

test("the score is the slope of log p_t", () => {
  const h = 1e-5;
  forEachSpot((ideal, { path, data, t, x, label }) => {
    const dist = M.distributionAt(data, path, t);
    if (M.density(dist, x) < 1e-200) return; // log p_t cannot be computed there
    const slope = (Math.log(M.density(dist, x + h)) - Math.log(M.density(dist, x - h))) / (2 * h);
    relative(ideal.score, slope, 1e-5, label);
  }, M.PATHS);
});

test("noise, score and velocity turn into the same velocity", () => {
  forEachSpot((ideal, { t, x, label }) => {
    const fromScore = M.velocityFromScore(t, x, ideal.score);
    const fromNoise = M.velocityFromScore(t, x, M.scoreFromNoise(t, ideal.noise));
    relative(fromScore, ideal.velocity, 1e-9, `from the score, ${label}`);
    relative(fromNoise, ideal.velocity, 1e-9, `from the noise, ${label}`);
  });
});

test("on every path the three predictions carry the same information", () => {
  // The general formulas (Lecture 2, slide 46, and Lecture 5, slide 12). They need alpha > 0.
  forEachSpot((ideal, { path, t, x, label }) => {
    if (path.alpha(t) === 0) return;
    const sigma = path.sigma(t);
    const [a, s] = [path.alphaRate(t) / path.alpha(t), path.sigmaRate(t) / sigma];
    relative(-sigma * ideal.score, ideal.noise, 1e-9, `noise from the score, ${label}`);
    relative(a * x + sigma ** 2 * (a - s) * ideal.score, ideal.velocity, 1e-9, `velocity from the score, ${label}`);
  }, M.PATHS);
});

test("the conversions of the spot figure give one velocity on every path", () => {
  forEachSpot((ideal, { path, t, x, label }) => {
    if (path.alpha(t) === 0) return; // the figure stops just before the end of the linear path
    const score = M.scoreFromNoiseOn(path, t, ideal.noise);
    relative(score, ideal.score, 1e-9, `score from the noise, ${label}`);
    relative(M.velocityFromScoreOn(path, t, x, ideal.score), ideal.velocity, 1e-9, `from the score, ${label}`);
    relative(M.velocityFromScoreOn(path, t, x, score), ideal.velocity, 1e-9, `from the noise, ${label}`);
  }, M.PATHS);

  // On the VP path they are the conversions that the samplers use.
  forEachSpot((ideal, { t, x, label }) => {
    relative(M.scoreFromNoiseOn(VP, t, ideal.noise), M.scoreFromNoise(t, ideal.noise), 1e-12, `score, ${label}`);
    relative(M.velocityFromScoreOn(VP, t, x, ideal.score), M.velocityFromScore(t, x, ideal.score), 1e-9, `velocity, ${label}`);
  });
});

test("the formula that the page shows for each path gives its velocity", () => {
  const SHOWN = {
    vp: (path, t, x, score) => -0.5 * M.beta(t) * (x + score),
    ve: (path, t, x, score) => -path.sigma(t) * path.sigmaRate(t) * score,
    linear: (path, t, x, score) => -(x + path.sigma(t) * score) / path.alpha(t),
  };
  for (const [name, shown] of Object.entries(SHOWN))
    forEachSpot((ideal, { path, t, x, label }) => {
      if (path.alpha(t) === 0) return;
      relative(shown(path, t, x, ideal.score), ideal.velocity, 1e-9, label);
    }, { [name]: M.PATHS[name] });
});

test("the lines of each path are what the page says about them", () => {
  const { ve, linear } = M.PATHS;

  // VP and linear: at t = 1 nothing but noise is left, so a line ends at its noise.
  // VE: the signal stays, and the line ends at x_0 + 50 eps.
  for (const [x0, eps] of [[-2.3, 1.4], [1.9, -0.6], [0.2, 0.05]]) {
    const label = `from ${x0} with noise ${eps}`;
    near(M.positionAt(VP, 1, x0, eps), eps, 0.02, `VP, ${label}`);
    near(M.positionAt(linear, 1, x0, eps), eps, 0, `linear, ${label}`);
    near(M.positionAt(ve, 1, x0, eps), x0 + 50 * eps, 1e-4, `VE, ${label}`);

    // Linear: the line is straight, so it is always the same share of the way from x_0 to eps.
    for (const t of TIMES)
      near(M.positionAt(linear, t, x0, eps), x0 + t * (eps - x0), 1e-12, `straight, t = ${t}, ${label}`);
  }

  // Linear: the velocity is the end of the average line minus its start.
  forEachSpot((ideal, { label }) =>
    relative(ideal.velocity, ideal.noise - ideal.origin, 1e-12, label), { linear });

  // VE: the data point stays where it is, so only the growing noise moves a point.
  forEachSpot((ideal, { t, label }) =>
    relative(ideal.velocity, ve.sigmaRate(t) * ideal.noise, 1e-12, label), { ve });
});

test("the velocity moves the distribution along the path", () => {
  // Continuity equation (Lecture 4, slide 43): d/dt p_t + d/dx (p_t v_t) = 0.
  const h = 1e-4;
  for (const data of DATASETS)
    for (const t of [0.05, 0.2, 0.35, 0.6, 0.9])
      for (let x = -4; x <= 4; x += 0.5) {
        const p = (time, at) => M.density(M.distributionAt(data, VP, time), at);
        const flow = (at) => p(t, at) * M.idealPredictions(data, VP, t, at).velocity;
        const change = (p(t + h, x) - p(t - h, x)) / (2 * h);
        const outflow = (flow(x + h) - flow(x - h)) / (2 * h);
        near(change + outflow, 0, 2e-5, `t = ${t}, x = ${x}`);
      }
});

test("the drawn lines pass through the spot and average to the predictions", () => {
  const random = M.makeRandom(5);
  const count = 40000;
  const draws = Array.from({ length: count }, (_, i) => ({
    clusterDraw: (i + 0.5) / count,
    offset: random.normal(),
  }));
  forEachSpot((ideal, { path, data, t, x, label }) => {
    const points = M.pointsAt(data, path, t, x);
    let [x0, eps, left] = [0, 0, 0];
    for (const draw of draws) {
      const point = M.pointThrough(points, draw);
      near(M.positionAt(path, t, point.x0, point.eps), x, 1e-9, `passes through, ${label}`);
      x0 += point.x0 / count;
      eps += point.eps / count;
      left += point.isLeft / count;
    }
    near(x0, ideal.origin, 0.01, `average origin, ${label}`);
    near(eps, ideal.noise, 0.02, `average noise, ${label}`);
    near(left, M.probabilityFromLeft(M.distributionAt(data, path, t), x), 1e-4, `share, ${label}`);
  }, M.PATHS);
});

test("points simulated from the data agree with the predictions", () => {
  // Nothing here uses Bayes' rule: noise many data points, keep those that land at x.
  const data = M.makeData({ distance: 4, shareLeft: 0.35 });
  const samples = M.drawSamples(1500000, M.makeRandom(11));
  for (const [t, x] of [[0.2, 0], [0.35, 0.3], [0.35, 2], [0.6, 1]]) {
    const ideal = M.idealPredictions(data, VP, t, x);
    const here = { count: 0, origin: 0, noise: 0, velocity: 0 };
    for (const sample of samples) {
      const { x0 } = M.dataPoint(data, sample);
      if (Math.abs(M.positionAt(VP, t, x0, sample.eps) - x) > 0.02) continue;
      here.count += 1;
      here.origin += x0;
      here.noise += sample.eps;
      here.velocity += VP.alphaRate(t) * x0 + VP.sigmaRate(t) * sample.eps;
    }
    for (const what of ["origin", "noise", "velocity"])
      near(here[what] / here.count, ideal[what], 0.12, `${what}, t = ${t}, x = ${x} (${here.count} points)`);
  }
});

test("at the data the origin is known, at the far end the noise is", () => {
  for (const data of DATASETS)
    for (const x of [-2, 0.5, 3]) {
      near(M.idealPredictions(data, VP, 1e-6, x).origin, x, 1e-3, `origin near t = 0, x = ${x}`);
      near(M.idealPredictions(data, VP, 1, x).noise, x, 0.03, `noise at t = 1, x = ${x}`);
    }
});

test("both clusters are equally likely at evenPosition", () => {
  for (const data of DATASETS)
    for (const t of [0, 0.2, 0.5]) {
      const dist = M.distributionAt(data, VP, t);
      near(M.probabilityFromLeft(dist, M.evenPosition(dist)), 0.5, 1e-9, `t = ${t}`);
    }
});

// ------------------------------------------------------------------ samplers

// The share of the distribution that lies left of x.
const shareBelow = ({ left, right, sd }, x) =>
  left.weight * M.normalCdf((x - left.mean) / sd) + right.weight * M.normalCdf((x - right.mean) / sd);

// The largest difference between the share of points left of a position and the exact share
// (Kolmogorov-Smirnov). For n points that follow the distribution it is around 1 / sqrt(n).
function largestGap(positions, dist) {
  const sorted = Float64Array.from(positions).sort();
  let gap = 0;
  sorted.forEach((x, i) => {
    const exact = shareBelow(dist, x);
    gap = Math.max(gap, Math.abs(exact - i / sorted.length), Math.abs(exact - (i + 1) / sorted.length));
  });
  return gap;
}

function makeCrowd(count, steps, seed) {
  const random = M.makeRandom(seed);
  return {
    starts: Array.from({ length: count }, random.normal),
    injectedNoise: Array.from({ length: steps }, () => Array.from({ length: count }, random.normal)),
  };
}

test("along an ODE route the share of the crowd on the left never changes", () => {
  // In one dimension routes that cannot cross (Lecture 4, slide 74) must keep their rank.
  const steps = 2000;
  const starts = [-2.5, -1.5, -0.7, -0.1, 0.1, 0.7, 1.5, 2.5];
  for (const data of DATASETS) {
    const rows = M.runSampler({ data, steps, starts, prediction: "noise" });
    const rank = (k, i) => shareBelow(M.distributionAt(data, VP, 1 - k / steps), rows[k][i]);
    starts.forEach((start, i) => {
      for (let k = 0; k <= steps; k += 50)
        near(rank(k, i), rank(0, i), 0.004, `start ${start}, t = ${1 - k / steps}`);
    });
  }
});

test("ODE routes do not cross, not even with the steps used on the page", () => {
  const starts = Array.from({ length: 161 }, (_, i) => -4 + i / 20);
  for (const data of DATASETS)
    for (const steps of [5, 20, 100])
      M.runSampler({ data, steps, starts, prediction: "velocity" }).forEach((row, k) =>
        row.forEach((x, i) => assert.ok(i === 0 || x > row[i - 1], `${steps} steps, step ${k}, route ${i}`)));
});

test("with small steps both crowds follow p_t at every time", () => {
  const steps = 200;
  const { starts, injectedNoise } = makeCrowd(10000, steps, 8);
  for (const data of DATASETS)
    for (const [name, rows] of [
      ["ODE", M.runSampler({ data, steps, starts, prediction: "score" })],
      ["SDE", M.runSampler({ data, steps, starts, prediction: "score", injectedNoise })],
    ])
      for (const t of [1, 0.8, 0.6, 0.4, 0.2, 0.1, 0]) {
        const gap = largestGap(rows[Math.round((1 - t) * steps)], M.distributionAt(data, VP, t));
        assert.ok(gap < 0.02, `${name}, t = ${t}: the shares differ by ${gap}`);
      }
});

test("one SDE step undoes one small step of noise", () => {
  // From t - h to t the forward process multiplies by r and adds noise of variance 1 - r^2.
  // Bayes' rule tells where a point that is now at x was before: try all earlier positions.
  const h = 1e-5;
  for (const data of DATASETS)
    for (const t of [0.05, 0.2, 0.5, 0.9])
      for (const x of [-2.2, -0.5, 0, 1, 2]) {
        const r = VP.alpha(t) / VP.alpha(t - h);
        const sd = Math.sqrt(1 - r * r);
        const before = M.distributionAt(data, VP, t - h);
        const sums = { weight: 0, shift: 0, square: 0 };
        const steps = 4000;
        for (let i = 0; i < steps; i++) {
          const shift = (-10 + (20 * (i + 0.5)) / steps) * sd; // earlier position minus x
          const weight = M.density(before, x + shift) * M.normalPdf(x, r * (x + shift), sd);
          sums.weight += weight;
          sums.shift += weight * shift;
          sums.square += weight * shift * shift;
        }
        const mean = sums.shift / sums.weight;
        const variance = sums.square / sums.weight - mean ** 2;

        const move = M.stepFrom(data, t, h, x, "noise", 1);
        const label = `t = ${t}, x = ${x}`;
        near((move.velocity + move.scoreTerm) / h, mean / h, 0.02 * (1 + Math.abs(mean / h)), `drift, ${label}`);
        near(move.injectedNoise ** 2 / variance, 1, 0.005, `size of the injected noise, ${label}`);
      }
});

test("score term and injected noise alone move the points but not the crowd", () => {
  const [count, steps, h] = [10000, 200, 1 / 400];
  const { injectedNoise } = makeCrowd(count, steps, 12);
  for (const data of DATASETS)
    for (const t of [0.15, 0.5, 0.9]) {
      const samples = M.drawSamples(count, M.makeRandom(13));
      const before = samples.map((s) => M.positionAt(VP, t, M.dataPoint(data, s).x0, s.eps));
      let now = before;
      for (let k = 0; k < steps; k++)
        now = now.map((x, i) => {
          const { scoreTerm, injectedNoise: added } = M.stepFrom(data, t, h, x, "noise", injectedNoise[k][i]);
          return x + scoreTerm + added;
        });
      const dist = M.distributionAt(data, VP, t);
      const moved = now.reduce((sum, x, i) => sum + Math.abs(x - before[i]), 0) / count;
      assert.ok(moved > 0.3, `t = ${t}: the points moved by ${moved} on average`);
      assert.ok(largestGap(now, dist) < 0.02, `t = ${t}: the shares differ by ${largestGap(now, dist)}`);
    }
});

test("noise, score and velocity lead to the same routes", () => {
  const { starts, injectedNoise } = makeCrowd(300, 100, 9);
  for (const data of DATASETS)
    for (const steps of [1, 5, 100])
      for (const someNoise of [undefined, injectedNoise]) {
        const [noise, score, velocity] = ["noise", "score", "velocity"].map((prediction) =>
          M.runSampler({ data, steps, starts, prediction, injectedNoise: someNoise }));
        noise.forEach((row, k) =>
          row.forEach((x, i) => {
            relative(score[k][i], x, 1e-8, `score, ${steps} steps, step ${k}`);
            relative(velocity[k][i], x, 1e-8, `velocity, ${steps} steps, step ${k}`);
          }));
      }
});

test("what the page says about the number of steps holds for all data it offers", () => {
  const { starts, injectedNoise } = makeCrowd(3000, 100, 10);
  for (const [distance, shareLeft] of [[4, 0.5], [2, 0.1], [2, 0.9], [6, 0.1], [6, 0.9]]) {
    const data = M.makeData({ distance, shareLeft });
    const ends = (steps) => [undefined, injectedNoise].map((someNoise) =>
      M.runSampler({ data, steps, starts, prediction: "noise", injectedNoise: someNoise })[steps]);
    const gaps = (steps) => ends(steps).map((end) => largestGap(end, M.distributionAt(data, VP, 0)));
    const label = `${distance} apart, ${shareLeft} on the left`;

    const [ode, sde] = ends(1);
    assert.ok(ode.every((x, i) => Math.abs(x - starts[i]) < 0.2), `1 step, the ODE hardly moves, ${label}`);
    assert.ok(sde.filter((x) => Math.abs(x) > 6).length > 1500, `1 step, the SDE throws them out, ${label}`);
    assert.ok(Math.min(...gaps(5)) > 0.05, `5 steps do not fit yet, ${label}: ${gaps(5)}`);
    assert.ok(Math.max(...gaps(20)) < 0.1, `20 steps are close, ${label}: ${gaps(20)}`);
    assert.ok(Math.max(...gaps(100)) < 0.04, `100 steps fit, ${label}: ${gaps(100)}`);
  }
});

// ------------------------------------------------------------------ a model with an error

const ERROR = 0.3; // the error of the page: the model overestimates the noise by 30%
const OFFERED = [[4, 0.5], [2, 0.1], [2, 0.9], [6, 0.1], [6, 0.9], [2, 0.5], [6, 0.5], [6, 0.7], [3, 0.3]];

test("a model with an error overestimates the noise, and its three answers still belong together", () => {
  forEachSpot((ideal, { data, t, x, label }) => {
    const exact = M.modelPredictions(data, t, x);
    const wrong = M.modelPredictions(data, t, x, ERROR);
    for (const what of ["noise", "score", "velocity"])
      assert.equal(exact[what], ideal[what], `no error, ${what}, ${label}`);
    relative(wrong.noise, (1 + ERROR) * ideal.noise, 1e-12, `noise, ${label}`);
    relative(wrong.score, (1 + ERROR) * ideal.score, 1e-12, `score, ${label}`);
    relative(wrong.score, M.scoreFromNoise(t, wrong.noise), 1e-9, `score from the noise, ${label}`);
    relative(wrong.velocity, M.velocityFromScore(t, x, wrong.score), 1e-12, `velocity, ${label}`);
  });
});

test("with the error, noise, score and velocity still lead to the same routes", () => {
  const { starts, injectedNoise } = makeCrowd(300, 100, 17);
  for (const data of DATASETS)
    for (const steps of [1, 5, 100])
      for (const someNoise of [undefined, injectedNoise]) {
        const [noise, score, velocity] = ["noise", "score", "velocity"].map((prediction) =>
          M.runSampler({ data, steps, starts, prediction, injectedNoise: someNoise, error: ERROR }));
        const exact = M.runSampler({ data, steps, starts, prediction: "noise", injectedNoise: someNoise });
        let change = 0;
        noise.forEach((row, k) =>
          row.forEach((x, i) => {
            relative(score[k][i], x, 1e-8, `score, ${steps} steps, step ${k}`);
            relative(velocity[k][i], x, 1e-8, `velocity, ${steps} steps, step ${k}`);
            change = Math.max(change, Math.abs(x - exact[k][i]));
          }));
        assert.ok(change > 0.1, `${steps} steps: the error moved the routes by ${change} at most`);
      }
});

test("with the error every step goes too far towards denser regions, and twice as far in the SDE", () => {
  const h = 0.01;
  const total = (move) => move.velocity + move.scoreTerm + move.injectedNoise;
  forEachSpot((ideal, { data, t, x, label }) => {
    if (Math.abs(ideal.score) < 1e-6) return; // where the density is highest, no direction is denser
    const extra = (z) =>
      total(M.stepFrom(data, t, h, x, "noise", z, ERROR)) - total(M.stepFrom(data, t, h, x, "noise", z));
    assert.ok(extra() * ideal.score > 0, `the ODE goes too far along the score, ${label}`);
    relative(extra() / (0.5 * h * M.beta(t) * ERROR * ideal.score), 1, 1e-6, `by h beta error score / 2, ${label}`);
    relative(extra(1) / extra(), 2, 1e-6, `the SDE twice as far, ${label}`);
  });
});

test("what the page says about the error of the model holds for all data it offers", () => {
  const { starts, injectedNoise } = makeCrowd(3000, 100, 18);
  for (const [distance, shareLeft] of OFFERED) {
    const data = M.makeData({ distance, shareLeft });
    const gaps = (steps) => [undefined, injectedNoise].map((someNoise) => largestGap(
      M.runSampler({ data, steps, starts, prediction: "noise", injectedNoise: someNoise, error: ERROR })[steps],
      M.distributionAt(data, VP, 0)));
    const label = `${distance} apart, ${shareLeft} on the left`;

    for (const steps of [20, 100]) {
      const [ode, sde] = gaps(steps);
      assert.ok(ode > 0.15, `${steps} steps, the ODE misses the curve, ${label}: ${ode}`);
      assert.ok(sde < 0.5 * ode, `${steps} steps, the SDE ends much closer, ${label}: ${sde} and ${ode}`);
    }
    assert.ok(Math.min(...gaps(5)) > 0.08, `5 steps, neither ends on the curve, ${label}: ${gaps(5)}`);
    assert.ok(Math.min(...gaps(1)) > 0.1, `1 step, neither ends near the curve, ${label}: ${gaps(1)}`);
  }
});

test("without injected noise the error adds up early and stays, with it the error gets no worse", () => {
  const steps = 100;
  const { starts, injectedNoise } = makeCrowd(3000, steps, 19);
  const spread = (positions) => {
    const mean = positions.reduce((sum, x) => sum + x, 0) / positions.length;
    return Math.sqrt(positions.reduce((sum, x) => sum + (x - mean) ** 2, 0) / positions.length);
  };
  for (const [distance, shareLeft] of OFFERED) {
    const data = M.makeData({ distance, shareLeft });
    const [ode, sde] = [undefined, injectedNoise].map((someNoise) =>
      M.runSampler({ data, steps, starts, prediction: "noise", injectedNoise: someNoise, error: ERROR }));
    const gap = (rows, t) => largestGap(rows[Math.round((1 - t) * steps)], M.distributionAt(data, VP, t));
    const label = `${distance} apart, ${shareLeft} on the left`;

    // At t = 0.8 all data look like N(0, 1). Both crowds are too narrow, the ODE's far more.
    const [narrowOde, narrowSde] = [ode, sde].map((rows) => spread(rows[20]));
    assert.ok(narrowOde < 0.7, `t = 0.8, ${label}: the ODE's crowd is ${narrowOde} wide`);
    assert.ok(narrowSde > 0.7 && narrowSde < 0.95, `t = 0.8, ${label}: the SDE's crowd is ${narrowSde} wide`);

    assert.ok(gap(ode, 0.9) < gap(ode, 0.8) && gap(ode, 0.8) < gap(ode, 0.6), `the ODE's gap grows, ${label}`);
    for (const t of [0.6, 0.4, 0.2, 0])
      assert.ok(gap(ode, t) > 0.15, `ODE, t = ${t}, ${label}: the shares differ by ${gap(ode, t)}`);
    for (const t of [0.9, 0.8, 0.6, 0.4, 0.2, 0])
      assert.ok(gap(sde, t) < 0.15, `SDE, t = ${t}, ${label}: the shares differ by ${gap(sde, t)}`);
  }
});

test("an error made only in the first half of the way stays in the ODE and fades in the SDE", () => {
  // The model is wrong from t = 1 down to t = 0.5, and exact after that.
  const steps = 100;
  const { starts, injectedNoise } = makeCrowd(3000, steps, 20);
  for (const [distance, shareLeft] of OFFERED) {
    const data = M.makeData({ distance, shareLeft });
    const endGap = (someNoise) => {
      let now = Float64Array.from(starts);
      for (let k = 0; k < steps; k++) {
        const t = 1 - k / steps;
        now = now.map((x, i) => {
          const move = M.stepFrom(data, t, 1 / steps, x, "noise", someNoise?.[k][i], t > 0.5 ? ERROR : 0);
          return x + move.velocity + move.scoreTerm + move.injectedNoise;
        });
      }
      return largestGap(now, M.distributionAt(data, VP, 0));
    };
    const label = `${distance} apart, ${shareLeft} on the left`;
    assert.ok(endGap() > 0.15, `the ODE keeps the old error, ${label}: ${endGap()}`);
    assert.ok(endGap(injectedNoise) < 0.07, `the SDE forgets it, ${label}: ${endGap(injectedNoise)}`);
  }
});

// ------------------------------------------------------------------ samplers on any path

const forEachPath = (check) => {
  for (const [name, path] of Object.entries(M.PATHS))
    for (const data of DATASETS) check(path, data, name);
};

test("small ODE steps follow the velocity backwards on every path", () => {
  const h = 1e-6;
  forEachPath((path, data, name) => {
    for (const t of [0.05, 0.3, 0.6, 0.95])
      for (const x of [-2, 0.4, 3]) {
        const speed = (M.SAMPLER_STEPS.ode(data, path, t, t - h, x) - x) / h;
        relative(speed, -M.idealPredictions(data, path, t, x).velocity, 1e-4, `${name}, t = ${t}, x = ${x}`);
      }
  });
});

test("an ancestral step is the way back that Bayes' rule gives", () => {
  // From s to the later time t, a point is multiplied by r and gets noise of variance `added`.
  // Try all positions at time s, weighted by how well they explain the position x at time t.
  forEachPath((path, data, name) => {
    for (const [t, s] of [[1, 0.9], [0.9, 0.6], [0.5, 0.45], [0.3, 0.1]])
      for (const x of [-2, 0.4, 3]) {
        const r = path.alpha(t) / path.alpha(s);
        const added = path.sigma(t) ** 2 - (r * path.sigma(s)) ** 2;
        const explains = (y) => Math.exp((-0.5 * (x - r * y) ** 2) / added);
        const step = (normal) => M.SAMPLER_STEPS.ancestral(data, path, t, s, x, () => normal);
        const label = `${name}, from ${t} to ${s}, x = ${x}`;

        const earlier = M.distributionAt(data, path, s);
        const p = (y) => M.density(earlier, y) * explains(y);
        const mean = integrate((y) => y * p(y), earlier) / integrate(p, earlier);
        near(step(0), mean, 1e-4 * (1 + earlier.sd), `mean, ${label}`);

        // The new noise makes up for what stays open even when the data point x_0 is known.
        const x0 = 1.5;
        const ifKnown = { left: { mean: path.alpha(s) * x0 }, right: { mean: path.alpha(s) * x0 }, sd: path.sigma(s) };
        const q = (y) => M.normalPdf(y, path.alpha(s) * x0, path.sigma(s)) * explains(y);
        const total = integrate(q, ifKnown);
        const center = integrate((y) => y * q(y), ifKnown) / total;
        const variance = integrate((y) => (y - center) ** 2 * q(y), ifKnown) / total;
        relative((step(1) - step(0)) ** 2 / variance, 1, 1e-4, `new noise, ${label}`);
      }
  });
});

test("on the VP path small ancestral steps are steps of the reverse SDE", () => {
  const h = 1e-5;
  for (const data of DATASETS)
    for (const t of [0.05, 0.3, 0.9])
      for (const x of [-2, 0.4, 3]) {
        const step = (normal) => M.SAMPLER_STEPS.ancestral(data, VP, t, t - h, x, () => normal);
        const sde = M.stepFrom(data, t, h, x, "noise", 1);
        const label = `t = ${t}, x = ${x}`;
        relative((step(0) - x) / h, (sde.velocity + sde.scoreTerm) / h, 0.002, `drift, ${label}`);
        relative((step(1) - step(0)) / sde.injectedNoise, 1, 0.002, `injected noise, ${label}`);
      }
});

test("Langevin steps at time s leave p_s as it is", () => {
  const random = M.makeRandom(16);
  const samples = M.drawSamples(5000, random);
  forEachPath((path, data, name) => {
    const [t, s] = [0.5, 0.2];
    const dist = M.distributionAt(data, path, s);
    const before = samples.map((sample) => M.positionAt(path, s, M.dataPoint(data, sample).x0, sample.eps));
    let now = before;
    for (let i = 0; i < 5; i++)
      now = now.map((x) => M.SAMPLER_STEPS.langevin(data, path, t, s, x, random.normal));
    const moved = now.reduce((sum, x, i) => sum + Math.abs(x - before[i]), 0) / now.length;
    assert.ok(moved > 0.3, `${name}: the points moved by ${moved} on average`);
    assert.ok(largestGap(now, dist) < 0.03, `${name}: the shares differ by ${largestGap(now, dist)}`);
  });
});

test("every sampler follows p_t on every path", () => {
  const steps = 100;
  const { starts } = makeCrowd(3000, 0, 14);
  forEachPath((path, data, name) => {
    for (const sampler of Object.keys(M.SAMPLER_STEPS)) {
      const rows = M.runOnPath({ data, path, sampler, steps, starts, normal: M.makeRandom(15).normal });
      for (const t of [0.8, 0.5, 0.3, 0.1, 0]) {
        const gap = largestGap(rows[Math.round((1 - t) * steps)], M.distributionAt(data, path, t));
        assert.ok(gap < 0.06, `${sampler}, ${name}, t = ${t}: the shares differ by ${gap}`);
      }
    }
  });
});

// ------------------------------------------------------------------ one scale for every path

test("every path is the linear one, rescaled and at another time", () => {
  forEachCase((dist, { name, path, data, t }) => {
    const factor = M.weightSum(path, t);
    const twin = M.distributionAt(data, M.PATHS.linear, M.linearTime(path, t));
    for (let y = -6; y <= 6; y += 0.25)
      near(factor * M.density(dist, factor * y), M.density(twin, y), 1e-9, `${name} at t = ${t}, y = ${y}`);
    near(M.bestGuessAccuracy(dist), M.bestGuessAccuracy(twin), 1e-9, `${name} best guess at t = ${t}`);
  });
});

test("towardsLinear leads from a path to the linear one and keeps its time", () => {
  for (const [name, path] of Object.entries(M.PATHS))
    for (const t of TIMES) {
      for (const amount of [0, 0.3, 1]) {
        const moved = M.towardsLinear(path, amount);
        near(moved.ownTime(moved.newTime(t)), t, 1e-8, `${name} back to t = ${t}, amount ${amount}`);
        near(
          M.linearTime(moved, moved.newTime(t)), M.linearTime(path, t), 1e-7,
          `${name} share of noise at t = ${t}, amount ${amount}`
        );
      }
      const still = M.towardsLinear(path, 0);
      near(still.alpha(t), path.alpha(t), 1e-6, `${name} alpha unchanged at t = ${t}`);
      const linear = M.towardsLinear(path, 1);
      const time = M.linearTime(path, t);
      near(linear.alpha(time), 1 - time, 1e-6, `${name} signal when rescaled at t = ${t}`);
      near(linear.sigma(time), time, 1e-6, `${name} noise when rescaled at t = ${t}`);
    }
});

test("at the same share of noise, a model predicts the same noise and data on every path", () => {
  for (const data of DATASETS)
    for (const tau of [0.1, 0.45, 0.61, 0.9])
      for (let y = -3; y <= 3; y += 0.5) {
        const linear = M.idealPredictions(data, M.PATHS.linear, tau, y);
        for (const [name, path] of Object.entries(M.PATHS)) {
          const t = M.towardsLinear(path, 1).ownTime(tau);
          const x = M.weightSum(path, t) * y;
          const { noise } = M.idealPredictions(data, path, t, x);
          near(noise, linear.noise, 1e-6, `${name}, noise at tau = ${tau}, y = ${y}`);
          near(
            (x - path.sigma(t) * noise) / path.alpha(t), (y - tau * linear.noise) / (1 - tau), 1e-5,
            `${name}, data at tau = ${tau}, y = ${y}`
          );
        }
      }
});

test("from the same start, the ODE reaches the same data on every path", () => {
  for (const data of DATASETS)
    for (const start of [-1.2, 0.3, 0.87]) {
      const ends = Object.values(M.PATHS).map((path) => {
        const first = M.towardsLinear(path, 1).ownTime(0.97);
        const velocity = (t, x) => M.idealPredictions(data, path, Math.max(t, 1e-6), x).velocity;
        const steps = 4000;
        const h = first / steps;
        let x = M.weightSum(path, first) * start;
        for (let k = 0; k < steps; k++) {
          const t = first - k * h;
          x -= h * velocity(t - h / 2, x - 0.5 * h * velocity(t, x)); // midpoint method
        }
        return x / M.weightSum(path, 0);
      });
      for (const end of ends) near(end, ends[0], 2e-3, `start ${start}: ends ${ends}`);
    }
});

// ------------------------------------------------------------------ the far end

test("the far end forgets the data", () => {
  const even = M.distributionAt(M.makeData(), M.PATHS.vp, 1);
  const uneven = M.distributionAt(M.makeData({ distance: 6, shareLeft: 0.9 }), M.PATHS.vp, 1);
  for (let x = -4; x <= 4; x += 0.5) {
    near(M.density(even, x), M.normalPdf(x, 0, 1), 1e-3, `VP prior at x = ${x}`);
    near(M.density(uneven, x), M.normalPdf(x, 0, 1), 0.01, `VP prior at x = ${x}, other data`);
  }
});

// ------------------------------------------------------------------ steps towards noise

test("noise in steps leads to the same distributions as one jump, with any number of steps", () => {
  for (const name of ["vp", "ve"])
    for (const data of DATASETS)
      for (const steps of [5, 20, 100]) {
        const path = M.PATHS[name];
        const random = M.makeRandom(21);
        const starts = M.drawSamples(20000, random).map((sample) => M.dataPoint(data, sample).x0);
        const noise = Array.from({ length: steps }, () => Array.from({ length: 20000 }, random.normal));
        const rows = M.addNoiseInSteps({ path, steps, starts, noise });
        for (const share of [0.2, 0.6, 1]) {
          const gap = largestGap(rows[share * steps], M.distributionAt(data, path, share));
          assert.ok(gap < 0.02, `${name}, ${steps} steps, t = ${share}: the shares differ by ${gap}`);
        }
      }
});

test("a small step towards noise is a step of the forward SDE", () => {
  const [t, h] = [0.4, 1e-5];
  // Two points and two random numbers give drift and noise. The grid ends where t + h is.
  const oneStep = (path, x, z) => {
    const shifted = { alpha: (u) => path.alpha(t + u * h), sigma: (u) => path.sigma(t + u * h) };
    return M.addNoiseInSteps({ path: shifted, steps: 1, starts: [x], noise: [[z]] })[1][0];
  };
  const betaAt = -2 * M.PATHS.vp.alphaRate(t) / M.PATHS.vp.alpha(t);
  near((oneStep(M.PATHS.vp, 1.5, 0) - 1.5) / h, -0.5 * betaAt * 1.5, 1e-3, "drift of DDPM");
  near(oneStep(M.PATHS.ve, 1.5, 0), 1.5, 1e-12, "drift of NCSN");
  const size = (path) => (oneStep(path, 0, 1) / Math.sqrt(h));
  near(size(M.PATHS.vp), Math.sqrt(betaAt), 1e-3, "noise of DDPM");
  const { sigma, sigmaRate } = M.PATHS.ve;
  near(size(M.PATHS.ve), Math.sqrt(2 * sigma(t) * sigmaRate(t)), 1e-3, "noise of NCSN");
});
