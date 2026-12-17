/*
 * The mathematics behind every picture on the page.
 *
 * One rule carries data to noise (Lecture 1, Theorem 3; Lecture 5, slide 7):
 *
 *     x_t = alpha_t * x_0 + sigma_t * eps,      eps ~ N(0, 1)
 *
 * t = 0 is data, t = 1 is noise. alpha_t says how much signal is kept and
 * sigma_t how much noise is added. Choosing the two functions is choosing a path.
 * (Slide numbers refer to lec01-variational-v1, lec02-score-based_updated,
 * lec03-score-sde_updated, lec04-flow-based_last, lec05-unified and lec07-sampling.)
 *
 * Nothing in this file touches the page, so it can be checked on its own:
 *     node tests/math.test.js
 */
const DiffusionMath = (() => {
  // ---------------------------------------------------------------- the paths

  // Variance preserving (VP). beta(t) rises linearly from 0.1 to 20, which is the
  // continuous version of DDPM's 1000-step noise table (Lecture 3, slide 16).
  const BETA_MIN = 0.1;
  const BETA_MAX = 20;
  const beta = (t) => BETA_MIN + (BETA_MAX - BETA_MIN) * t;
  const betaIntegral = (t) => BETA_MIN * t + 0.5 * (BETA_MAX - BETA_MIN) * t * t;

  // Variance exploding (VE). The noise level grows geometrically from 0.01 to 50.
  // The kernel's variance is level(t)^2 - level(0)^2 (Lecture 3, slide 15).
  const LEVEL_MIN = 0.01;
  const LEVEL_MAX = 50;
  const noiseLevel = (t) => LEVEL_MIN * (LEVEL_MAX / LEVEL_MIN) ** t;

  const PATHS = {
    vp: {
      alpha: (t) => Math.exp(-0.5 * betaIntegral(t)),
      // 1 - exp(-B), written so that it stays accurate when B is tiny.
      sigma: (t) => Math.sqrt(-Math.expm1(-betaIntegral(t))),
      // How fast the two change with t: the derivatives of alpha and sigma.
      alphaRate: (t) => -0.5 * beta(t) * PATHS.vp.alpha(t),
      sigmaRate: (t) => (0.5 * beta(t) * PATHS.vp.alpha(t) ** 2) / PATHS.vp.sigma(t),
    },
    ve: {
      alpha: () => 1,
      sigma: (t) => Math.sqrt(noiseLevel(t) ** 2 - noiseLevel(0) ** 2),
      alphaRate: () => 0,
      sigmaRate: (t) => (noiseLevel(t) ** 2 * Math.log(LEVEL_MAX / LEVEL_MIN)) / PATHS.ve.sigma(t),
    },
    // The straight-line interpolation of flow matching (Lecture 4, slide 52),
    // read on the diffusion clock: t = 0 is data (Lecture 4, slide 58).
    linear: {
      alpha: (t) => 1 - t,
      sigma: (t) => t,
      alphaRate: () => -1,
      sigmaRate: () => 1,
    },
  };

  // ---------------------------------------------------------------- one scale for every path

  // Every affine path is the linear one, rescaled (Lecture 5, slides 15 to 17). Divide a mix
  // by the sum of its weights, and they add up to 1, as they always do on the linear path:
  //
  //     x_t / (alpha_t + sigma_t) = (1 - tau) * x_0 + tau * eps,
  //     tau = sigma_t / (alpha_t + sigma_t).
  //
  // So x_t is the linear path at time tau, multiplied by alpha_t + sigma_t. The lecture calls
  // the linear path canonical and the sum c(t).
  const weightSum = (path, t) => path.alpha(t) + path.sigma(t);
  const linearTime = (path, t) => path.sigma(t) / weightSum(path, t);

  // The path on its way to the linear one: with `amount` 0 it is unchanged, with 1 it is
  // linear. Positions are divided by weightSum^amount, and the time moves from t to tau.
  // The result is a path again, so the page can draw it like any other. newTime and
  // ownTime convert between its time and the time of the original path.
  function towardsLinear(path, amount) {
    const newTime = (t) => (1 - amount) * t + amount * linearTime(path, t);

    // newTime only grows, so halving the range again and again finds the way back.
    function ownTime(time) {
      let [low, high] = [0, 1];
      for (let i = 0; i < 40; i++) {
        const middle = (low + high) / 2;
        if (newTime(middle) < time) low = middle;
        else high = middle;
      }
      return Math.round(1e9 * high) / 1e9;
    }

    const scaled = (part) => (time) => {
      const t = ownTime(time);
      return path[part](t) / weightSum(path, t) ** amount;
    };
    return { alpha: scaled("alpha"), sigma: scaled("sigma"), newTime, ownTime };
  }

  // ---------------------------------------------------------------- Gaussians

  const normalPdf = (x, mean, sd) =>
    Math.exp(-0.5 * ((x - mean) / sd) ** 2) / (sd * Math.sqrt(2 * Math.PI));

  // P(Z < z) for a standard normal Z (Abramowitz & Stegun 7.1.26, error < 2e-7).
  function normalCdf(z) {
    const y = Math.abs(z) / Math.SQRT2;
    const k = 1 / (1 + 0.3275911 * y);
    const poly =
      k * (0.254829592 + k * (-0.284496736 + k * (1.421413741 + k * (-1.453152027 + k * 1.061405429))));
    const upperTail = 0.5 * poly * Math.exp(-y * y);
    return z >= 0 ? 1 - upperTail : upperTail;
  }

  // ---------------------------------------------------------------- the data

  // Two Gaussian clusters, `distance` apart and centred on zero.
  // shareLeft is the fraction of the data that belongs to the left one.
  function makeData({ distance = 4, width = 0.4, shareLeft = 0.5 } = {}) {
    return {
      width,
      left: { center: -distance / 2, weight: shareLeft },
      right: { center: distance / 2, weight: 1 - shareLeft },
    };
  }

  // ---------------------------------------------------------------- the distribution p_t

  // Scaling a Gaussian cluster and adding Gaussian noise gives a Gaussian again, so
  // p_t is a mixture of two Gaussians for every t. The weights never change; only
  //     mean = alpha_t * center   and   sd^2 = alpha_t^2 * width^2 + sigma_t^2  do.
  function distributionAt(data, path, t) {
    const alpha = path.alpha(t);
    const sigma = path.sigma(t);
    return {
      sd: Math.hypot(alpha * data.width, sigma),
      left: { mean: alpha * data.left.center, weight: data.left.weight },
      right: { mean: alpha * data.right.center, weight: data.right.weight },
    };
  }

  // The height of the curve p_t at position x.
  const density = (dist, x) =>
    dist.left.weight * normalPdf(x, dist.left.mean, dist.sd) +
    dist.right.weight * normalPdf(x, dist.right.mean, dist.sd);

  // Bayes' rule: the probability that a point now at x started in the left cluster.
  // It is computed from the log of the ratio, because far from both clusters the two
  // densities are numerically 0 and dividing them directly would give 0/0.
  function probabilityFromLeft(dist, x) {
    const { left, right, sd } = dist;
    const logRatio =
      Math.log(left.weight / right.weight) +
      ((x - right.mean) ** 2 - (x - left.mean) ** 2) / (2 * sd * sd);
    return 1 / (1 + Math.exp(-logRatio));
  }

  // The position where both clusters are equally likely: probabilityFromLeft = 1/2.
  function evenPosition({ left, right, sd }) {
    const gap = right.mean - left.mean;
    return (left.mean + right.mean) / 2 + ((sd * sd) / gap) * Math.log(left.weight / right.weight);
  }

  // How often the best possible guess of a point's starting cluster is right when only
  // its position is known. The best guess names the likelier cluster at that position,
  // so it switches sides where both are equally likely.
  function bestGuessAccuracy(dist) {
    const { left, right, sd } = dist;
    if (right.mean - left.mean < 1e-9) return Math.max(left.weight, right.weight); // position says nothing
    const cut = evenPosition(dist);
    return (
      left.weight * normalCdf((cut - left.mean) / sd) +
      right.weight * normalCdf((right.mean - cut) / sd)
    );
  }

  // The fraction of the distribution that lies outside [-limit, limit].
  function shareOutside(dist, limit) {
    const inside = ({ mean, weight }) =>
      weight * (normalCdf((limit - mean) / dist.sd) - normalCdf((-limit - mean) / dist.sd));
    return 1 - inside(dist.left) - inside(dist.right);
  }

  // ---------------------------------------------------------------- ideal predictions at one spot

  // A model is given a position x and a time t. Many points can be there, because
  //     alpha_t * x_0 + sigma_t * eps = x
  // is one equation for two unknowns. Bayes' rule says which pairs (x_0, eps) are likely.
  //
  // Take one cluster. Its points are at alpha * center on average, and they miss that
  // position by `miss` for two reasons: the width of the cluster, with variance
  // (alpha * width)^2, and the noise, with variance sigma^2. Each is responsible for its
  // share of the miss.
  function pointsAt(data, path, t, x) {
    const dist = distributionAt(data, path, t);
    const alpha = path.alpha(t);
    const sigma = path.sigma(t);
    const variance = dist.sd ** 2;
    const fromLeft = probabilityFromLeft(dist, x);

    const averageOf = (center, mean, probability) => {
      const miss = x - mean;
      return {
        probability,
        x0: center + ((alpha * data.width ** 2) / variance) * miss,
        eps: (sigma / variance) * miss,
      };
    };
    return {
      left: averageOf(data.left.center, dist.left.mean, fromLeft),
      right: averageOf(data.right.center, dist.right.mean, 1 - fromLeft),
      // How far single points of a cluster lie from these averages (standard deviations).
      x0Spread: (sigma * data.width) / dist.sd,
      epsSpread: (alpha * data.width) / dist.sd,
    };
  }

  // One of the points that can be at the spot. A larger x_0 needs a smaller eps to arrive
  // at the same x, so a single random number moves both, in opposite directions.
  function pointThrough(points, draw) {
    const isLeft = draw.clusterDraw < points.left.probability;
    const cluster = isLeft ? points.left : points.right;
    return {
      isLeft,
      x0: cluster.x0 + points.x0Spread * draw.offset,
      eps: cluster.eps - points.epsSpread * draw.offset,
    };
  }

  // The score is the slope of log p_t at x (Lecture 2, slide 5). It points from x to
  // the cluster centers, and each center counts as much as its cluster is likely the origin.
  function scoreAt(dist, x) {
    const fromLeft = probabilityFromLeft(dist, x);
    const toCenters = fromLeft * (dist.left.mean - x) + (1 - fromLeft) * (dist.right.mean - x);
    return toCenters / dist.sd ** 2;
  }

  // What an ideal model answers at (x, t). Training with the squared error leads to the
  // average over all points that can be there (Lecture 5, slides 8 to 10).
  function idealPredictions(data, path, t, x) {
    const { left, right } = pointsAt(data, path, t, x);
    const average = (what) => left.probability * left[what] + right.probability * right[what];
    const origin = average("x0");
    const noise = average("eps");
    return {
      origin,
      noise,
      score: scoreAt(distributionAt(data, path, t), x),
      // A point moves with speed alpha' * x_0 + sigma' * eps. This is the average speed.
      velocity: path.alphaRate(t) * origin + path.sigmaRate(t) * noise,
    };
  }

  // Turning one prediction into another takes only x and t, which a model is given anyway.
  // (Noise to score: Lecture 2, slide 46. Score to velocity: Lecture 5, slide 12, where
  // the factors of x and of the score are both -beta/2 on the VP path.)
  const scoreFromNoise = (t, noise) => -noise / PATHS.vp.sigma(t);
  const velocityFromScore = (t, x, score) => -0.5 * beta(t) * (x + score);

  // The same two conversions on any path, for the figure with one spot (the general formulas
  // of Lecture 2, slide 46, and Lecture 5, slide 12). A point at x is
  // x = alpha x_0 + sigma eps, and it moves with speed alpha' x_0 + sigma' eps. Write
  // (x - sigma eps) / alpha for x_0 and -sigma * score for eps:
  //
  //     velocity = (alpha'/alpha) x - sigma (sigma' - sigma alpha'/alpha) score
  //
  // The part with x shrinks every position at the rate at which the signal shrinks. The part
  // with the score moves points away from where they are dense: the growing noise spreads
  // them out.
  //   VP      both factors are -beta/2, which gives velocityFromScore above.
  //   VE      alpha' = 0: nothing shrinks, and -sigma sigma' score is left.
  //   linear  -(x + sigma score) / alpha.
  // All of this needs alpha > 0. The linear path has none left at t = 1.
  const scoreFromNoiseOn = (path, t, noise) => -noise / path.sigma(t);
  function velocityFromScoreOn(path, t, x, score) {
    const sigma = path.sigma(t);
    const shrinking = path.alphaRate(t) / path.alpha(t);
    return shrinking * x - sigma * (path.sigmaRate(t) - sigma * shrinking) * score;
  }

  // ---------------------------------------------------------------- samplers on the VP path

  // A step needs the velocity, and in the SDE also the score. Whatever the model
  // predicts, it is first turned into the score.
  const SCORE_FROM = {
    noise: (t, x, noise) => scoreFromNoise(t, noise),
    score: (t, x, score) => score,
    velocity: (t, x, velocity) => (-2 * velocity) / beta(t) - x, // velocityFromScore, solved for the score
  };

  // What the model of the samplers answers at (x, t). Without an `error` it is the ideal
  // model. With one, it overestimates the noise in every point by that share: by 30% for
  // error = 0.3. Its score is then too large by the same share, because noise and score
  // differ only by the factor -sigma, and its velocity is the one that belongs to this
  // score. So the three answers are still one answer in three forms.
  function modelPredictions(data, t, x, error = 0) {
    const { noise, score, velocity } = idealPredictions(data, PATHS.vp, t, x);
    if (error === 0) return { noise, score, velocity };
    const wrongScore = (1 + error) * score;
    return {
      noise: (1 + error) * noise,
      score: wrongScore,
      velocity: velocityFromScore(t, x, wrongScore),
    };
  }

  // What moves a point at x during one step of length h, from time t towards the data.
  // The model is asked once, at the start of the step, for the output it was trained on.
  //
  //   ODE: follow the velocity backwards (probability flow ODE, Lecture 4, slide 3).
  //   SDE: the same, plus the score term and the injected noise. Added up this is
  //        x + h beta (x / 2 + score) + sqrt(h beta) z, one step of the reverse SDE
  //        (Lecture 4, slide 2, with the VP coefficients of Lecture 3, slide 16).
  //
  // The two added parts are a Langevin step (Lecture 2, slide 14) with eta = h beta / 2. Such
  // steps leave p_t as it is. That is why both rules pass through the same distributions.
  //
  // `z` is a standard normal number, or undefined for the ODE.
  //
  // `error` is the error of the model, as in modelPredictions. A score that is too large
  // moves the point too far towards denser regions: by h beta error score / 2 in the
  // velocity, and by as much again in the score term. Without injected noise these extra
  // moves add up from step to step. With it they cannot, because the injected noise spreads
  // the points out again.
  function stepFrom(data, t, h, x, prediction, z, error = 0) {
    const answer = modelPredictions(data, t, x, error)[prediction];
    const score = SCORE_FROM[prediction](t, x, answer);
    const random = z !== undefined;
    return {
      velocity: -h * velocityFromScore(t, x, score),
      scoreTerm: random ? 0.5 * h * beta(t) * score : 0,
      injectedNoise: random ? Math.sqrt(h * beta(t)) * z : 0,
    };
  }

  // Moves points from t = 1 to t = 0 in equal steps. `starts` are their positions at t = 1.
  // `injectedNoise[k][i]` is the random number z of point i in step k; without it, this is the ODE.
  // `error` is the error of the model, and 0 for the ideal one.
  // In the result, rows[k][i] is where point i is after k steps, at time 1 - k / steps.
  function runSampler({ data, steps, starts, prediction, injectedNoise, error = 0 }) {
    const h = 1 / steps;
    const rows = [Float64Array.from(starts)];
    for (let k = 0; k < steps; k++)
      rows.push(
        rows[k].map((x, i) => {
          const move = stepFrom(data, 1 - k * h, h, x, prediction, injectedNoise?.[k][i], error);
          return x + move.velocity + move.scoreTerm + move.injectedNoise;
        })
      );
    return rows;
  }

  // ---------------------------------------------------------------- samplers on any path

  // The last figure combines every sampler with every path. These steps need only alpha and
  // sigma, so they work on all paths. Each takes a point that is at x at time t to the
  // earlier time s. `normal` returns a new random number every time it is called.
  const SAMPLER_STEPS = {
    // Split x into the estimated data point and the estimated noise, and mix the two again
    // for time s. Nothing is random, and small steps follow the velocity backwards.
    ode: (data, path, t, s, x) => remix(data, path, t, s, x, 0),

    // The same, but some of the noise is replaced by new noise: as much as Bayes' rule gives
    // for the way back. This is the step of DDPM, written for any path.
    ancestral(data, path, t, s, x, normal) {
      const added = path.sigma(t) ** 2 - ((path.alpha(t) / path.alpha(s)) * path.sigma(s)) ** 2;
      const fresh = (path.sigma(s) * Math.sqrt(added)) / path.sigma(t);
      return remix(data, path, t, s, x, fresh) + fresh * normal();
    },

    // Annealed Langevin (Lecture 2, slides 42 and 43): go to time s without moving the point.
    // There, repeat "a step along the score, plus injected noise" until the points fit p_s.
    langevin(data, path, t, s, x, normal) {
      const dist = distributionAt(data, path, s);
      const size = 0.1 * dist.sd ** 2; // small compared with the width of a cluster
      for (let i = 0; i < 10; i++) x += size * scoreAt(dist, x) + Math.sqrt(2 * size) * normal();
      return x;
    },
  };

  // The ODE and the ancestral steps differ only in `fresh`, the size of the new noise
  // (Lecture 7, slide 21).
  function remix(data, path, t, s, x, fresh) {
    const { origin, noise } = idealPredictions(data, path, t, x);
    return path.alpha(s) * origin + Math.sqrt(path.sigma(s) ** 2 - fresh ** 2) * noise;
  }

  // Like runSampler, for any sampler on any path. `starts` are standard normal numbers.
  function runOnPath({ data, path, sampler, steps, starts, normal }) {
    const rows = [Float64Array.from(starts, (z) => path.sigma(1) * z)];
    for (let k = 0; k < steps; k++) {
      const [t, s] = [1 - k / steps, 1 - (k + 1) / steps];
      rows.push(rows[k].map((x) => SAMPLER_STEPS[sampler](data, path, t, s, x, normal)));
    }
    return rows;
  }

  // ---------------------------------------------------------------- noise in small steps

  // The way from data to noise in steps, as DDPM and NCSN define it (Lecture 3, slide 6):
  // keep a part of x and add new noise. On the VE path nothing is lost, so `keep` is 1. The
  // amounts are those that lead from p_t exactly to p_s. For small steps this is one step of
  // the forward SDE dx = f dt + g dw (Lecture 3, slides 10 to 12).
  // In the result, rows[k][i] is where point i is after k steps, at time k / steps.
  function addNoiseInSteps({ path, steps, starts, noise }) {
    const rows = [Float64Array.from(starts)];
    for (let k = 0; k < steps; k++) {
      const [t, s] = [k / steps, (k + 1) / steps];
      const keep = path.alpha(s) / path.alpha(t);
      const added = Math.sqrt(path.sigma(s) ** 2 - (keep * path.sigma(t)) ** 2);
      rows.push(rows[k].map((x, i) => keep * x + added * noise[k][i]));
    }
    return rows;
  }

  // ---------------------------------------------------------------- samples

  // A small seeded generator, so the page shows the same dots on every visit.
  function makeRandom(seed) {
    let state = seed >>> 0;
    const uniform = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let z = state;
      z = Math.imul(z ^ (z >>> 15), z | 1);
      z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
      return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
    };
    // Box-Muller turns two uniform numbers into one standard normal number.
    const normal = () =>
      Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
    return { uniform, normal };
  }

  // A sample stores only its random draws. Its data point x_0 and its position x_t
  // follow from them, so it can be placed at any time without simulating the steps
  // in between.
  const drawSamples = (count, random) =>
    Array.from({ length: count }, () => ({
      clusterDraw: random.uniform(),
      offset: random.normal(),
      eps: random.normal(),
    }));

  function dataPoint(data, sample) {
    const isLeft = sample.clusterDraw < data.left.weight;
    const cluster = isLeft ? data.left : data.right;
    return { isLeft, x0: cluster.center + data.width * sample.offset };
  }

  const positionAt = (path, t, x0, eps) => path.alpha(t) * x0 + path.sigma(t) * eps;

  return {
    PATHS,
    beta,
    weightSum,
    linearTime,
    towardsLinear,
    normalPdf,
    normalCdf,
    makeData,
    distributionAt,
    density,
    probabilityFromLeft,
    evenPosition,
    bestGuessAccuracy,
    shareOutside,
    pointsAt,
    pointThrough,
    scoreAt,
    idealPredictions,
    scoreFromNoise,
    velocityFromScore,
    scoreFromNoiseOn,
    velocityFromScoreOn,
    modelPredictions,
    stepFrom,
    runSampler,
    SAMPLER_STEPS,
    runOnPath,
    addNoiseInSteps,
    makeRandom,
    drawSamples,
    dataPoint,
    positionAt,
  };
})();

if (typeof module !== "undefined") module.exports = DiffusionMath;
