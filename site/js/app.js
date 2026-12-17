/*
 * Connects the controls on the page to the panels.
 *
 * The page has a map and one view for each stage. They share the data. The figures:
 *   stage 1   noise figure:    the VP path with sample points,
 *             paths figure:    VP, VE and linear side by side, in their original scale
 *                              or rescaled to the linear path,
 *             forward figure:  points that receive their noise in steps,
 *   stage 2   spot figure:     noise, score and velocity at one spot of a path,
 *   stage 3   sampler figure:  what a model predicts, and points that follow it from noise to
 *                              data, without and with injected noise,
 *   maps      the choices behind DDPM, NCSN and flow matching, with a picture for each. The
 *             first map leads to the stages, and on the last one every choice can be changed.
 */
(() => {
  const M = DiffusionMath;
  const byId = (id) => document.getElementById(id);
  const percent = (value) => `${Math.round(100 * value)}%`;
  const round = (value) => Math.round(100 * value) / 100;

  // ---------------------------------------------------------------- formulas

  for (const element of document.querySelectorAll(".tex, .tex-block"))
    katex.render(element.textContent, element, {
      displayMode: element.classList.contains("tex-block"),
      throwOnError: false,
    });

  // A comma or a period after a formula stays on the same line as the formula.
  for (const formula of document.querySelectorAll("span.tex")) {
    const text = formula.nextSibling;
    const mark = text?.nodeType === Node.TEXT_NODE ? text.data.match(/^[.,:;]/)?.[0] : null;
    if (!mark) continue;
    text.data = text.data.slice(1);
    const together = document.createElement("span");
    together.style.whiteSpace = "nowrap";
    formula.replaceWith(together);
    together.append(formula, mark);
  }

  // ---------------------------------------------------------------- data, shared by all figures

  const DEFAULT_DATA = { distance: 4, share: 50 };
  let data = M.makeData();
  let curveMax = tallestCurve(data);

  // One vertical scale for every curve on the page, so that heights can be compared
  // between times and between paths.
  function tallestCurve(someData) {
    let tallest = 0;
    for (const path of Object.values(M.PATHS))
      for (let t = 0; t <= 1; t += 0.02) {
        const dist = M.distributionAt(someData, path, t);
        for (let x = -PANEL_WINDOW; x <= PANEL_WINDOW; x += 0.05)
          tallest = Math.max(tallest, M.density(dist, x));
      }
    return 1.06 * tallest;
  }

  // ---------------------------------------------------------------- time slider with Play button

  const SECONDS_FOR_FULL_PLAY = 7;

  // A sampler goes from noise to data in whole steps. For it, Play runs `backwards`, and
  // `stepCount` returns the number of steps, so that the time stops only where a step ends.
  // `quantity` returns what the slider stands for, if that is not always the time t.
  const TIME = { symbol: "t", name: "Time t" };
  const SHARE_OF_NOISE = { symbol: "τ", name: "Share of noise τ" };
  function createTimeControl(host, startTime, onChange, { backwards = false, stepCount, quantity = () => TIME } = {}) {
    host.innerHTML = `
      <button type="button" class="play">Play</button>
      <span>Data</span>
      <input type="range" min="0" max="1" step="0.005">
      <span>Noise</span>
      <output></output>`;
    const button = host.querySelector("button");
    const slider = host.querySelector("input");
    const readout = host.querySelector("output");
    slider.id = `${host.id}-slider`;
    readout.htmlFor = slider.id;

    const [first, last] = backwards ? [1, 0] : [0, 1];
    let clock = startTime; // runs on while t waits for the next step
    let t = startTime;
    let playing = false;

    function set(value) {
      clock = t = Math.min(1, Math.max(0, value));
      if (stepCount) {
        t = Math.round(clock * stepCount()) / stepCount();
        slider.step = 1 / stepCount();
      }
      slider.value = t;
      const { symbol, name } = quantity();
      slider.setAttribute("aria-label", `${name}, from data to noise`);
      readout.textContent = `${symbol} = ${t.toFixed(2)}`;
      onChange(t);
    }

    function setPlaying(value) {
      playing = value;
      button.textContent = playing ? "Pause" : "Play";
      if (!playing) return;
      if (clock === last) set(first);
      let before = performance.now();
      const step = (now) => {
        if (!playing) return;
        set(clock + ((last - first) * (now - before)) / 1000 / SECONDS_FOR_FULL_PLAY);
        before = now;
        if (clock === last) setPlaying(false);
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }

    const setByHand = (value) => {
      setPlaying(false);
      set(value);
    };
    button.addEventListener("click", () => setPlaying(!playing));
    slider.addEventListener("input", () => setByHand(Number(slider.value)));
    return { get time() { return t; }, set, setByHand, stop: () => setPlaying(false) };
  }

  // ---------------------------------------------------------------- 1. noise figure

  const random = M.makeRandom(20);
  const samples = M.drawSamples(240, random);
  const lifts = samples.map(() => random.uniform()); // vertical spread of the dots
  let pickedIndex = 0;

  const noisePanel = new Panel(byId("noise-panel"), {
    stripHeight: 52,
    onDrag: ({ t }) => noiseTime.setByHand(t),
  });

  function drawNoiseFigure() {
    const t = noiseTime.time;
    const path = M.PATHS.vp;
    const dots = samples.map((sample, i) => {
      const { x0, isLeft } = M.dataPoint(data, sample);
      return { x: M.positionAt(path, t, x0, sample.eps), isLeft, lift: lifts[i] };
    });
    noisePanel.draw({ data, path, t, curveMax, dots, picked: dots[pickedIndex] });
    showSteps(path, t, samples[pickedIndex]);
    byId("guess-value").textContent = percent(M.bestGuessAccuracy(M.distributionAt(data, path, t)));
    byId("guess-time").textContent = `t = ${t.toFixed(2)}`;
  }

  // Each number is rounded before it is used, so the arithmetic on screen adds up.
  function showSteps(path, t, sample) {
    const inBrackets = (value) => (value < 0 ? `(${signed(value)})` : signed(value));
    const alpha = round(path.alpha(t));
    const sigma = round(path.sigma(t));
    const x0 = round(M.dataPoint(data, sample).x0);
    const eps = round(sample.eps);
    const signal = round(alpha * x0);
    const noise = round(sigma * eps);
    byId("step-signal").textContent = `${signed(alpha)} × ${inBrackets(x0)}`;
    byId("step-signal-result").textContent = signed(signal);
    byId("step-noise").textContent = `${signed(sigma)} × ${inBrackets(eps)}`;
    byId("step-noise-result").textContent = signed(noise);
    byId("step-position").textContent = signed(round(signal + noise));
  }

  byId("pick-point").addEventListener("click", () => {
    pickedIndex = (pickedIndex + 1) % samples.length;
    drawNoiseFigure();
  });
  byId("redraw-noise").addEventListener("click", () => {
    for (const sample of samples) sample.eps = random.normal();
    drawNoiseFigure();
  });

  // ---------------------------------------------------------------- 2. paths figure

  // The rows of numbers under each picture, with their symbols in the two scales.
  const PATH_NUMBERS = [
    { name: "Signal", symbols: { original: "\\alpha_t", rescaled: "1-\\tau" }, value: ({ signal }) => signal.toFixed(2) },
    { name: "Noise", symbols: { original: "\\sigma_t", rescaled: "\\tau" }, value: ({ noise }) => noise.toFixed(2) },
    { name: "Their sum", value: ({ signal, noise }) => (signal + noise).toFixed(2) },
    { name: "Best guess of the cluster", value: ({ dist }) => `${percent(M.bestGuessAccuracy(dist))} right` },
    { name: "Outside this view", value: ({ dist }) => percent(M.shareOutside(dist, PANEL_WINDOW)) },
  ];

  let scale = "original"; // or "rescaled", the scale of the linear path
  let amount = 0; // 0 in the original scale, 1 when rescaled, in between on the way

  const pathPanels = [...document.querySelectorAll(".paths-figure article")].map((article) => {
    const path = M.PATHS[article.dataset.path];
    const panel = new Panel(article.querySelector("canvas"), {
      onDrag: ({ t }) => pathsTime.setByHand(t),
    });
    return { path, panel, shown: path, article, cells: addNumberRows(article.querySelector("dl")) };
  });

  // Adds the empty rows once and returns the cells that will hold the values.
  function addNumberRows(list) {
    return PATH_NUMBERS.map(({ name, symbols = {} }) => {
      const row = document.createElement("div");
      const term = document.createElement("dt");
      const cell = document.createElement("dd");
      term.textContent = `${name} `;
      for (const [itsScale, symbol] of Object.entries(symbols)) {
        const span = term.appendChild(document.createElement("span"));
        span.dataset.scale = itsScale;
        span.hidden = itsScale !== scale;
        katex.render(symbol, span);
      }
      row.append(term, cell);
      list.append(row);
      return cell;
    });
  }

  // The slider sets the height of the lines. That is the time t in the original scale, and
  // the share of noise tau when rescaled, which each path reaches at another time t.
  function drawPathsFigure() {
    const height = pathsTime.time;
    for (const { path, panel, shown, article, cells } of pathPanels) {
      panel.draw({ data, path: shown, t: height, curveMax, axis: scale === "original" ? "x" : "y" });
      const t = panel.ownTime(height);

      // The shares of signal and noise are rounded so that they still add up to 1 on screen.
      const tau = M.linearTime(path, t);
      const numbers = scale === "original"
        ? { signal: round(path.alpha(t)), noise: round(path.sigma(t)), dist: M.distributionAt(data, path, t) }
        : { signal: 1 - round(tau), noise: round(tau), dist: M.distributionAt(data, M.PATHS.linear, tau) };
      PATH_NUMBERS.forEach(({ value }, i) => (cells[i].textContent = value(numbers)));

      const sentence = { t: t.toFixed(2), factor: M.weightSum(path, t).toFixed(2) };
      for (const place of article.querySelectorAll("[data-number]"))
        place.textContent = sentence[place.dataset.number];
    }
  }

  // The pictures move smoothly from one scale to the other, so that the eye can follow.
  let animation = 0;
  function showScale(name) {
    scale = name;
    for (const element of document.querySelectorAll("[data-scale]"))
      element.hidden = element.dataset.scale !== scale;

    const from = amount;
    const to = scale === "original" ? 0 : 1;
    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const begin = performance.now();
    cancelAnimationFrame(animation);
    const step = (now) => {
      const part = isStill ? 1 : Math.min(1, Math.max(0, (now - begin) / 900));
      amount = from + (to - from) * part * part * (3 - 2 * part);
      for (const entry of pathPanels) {
        const stays = amount === 0 || entry.path === M.PATHS.linear;
        entry.shown = stays ? entry.path : M.towardsLinear(entry.path, amount);
      }
      pathsTime.set(pathsTime.time); // draws the figure and names what the slider stands for
      if (part < 1) animation = requestAnimationFrame(step);
    };
    step(begin);
  }

  for (const input of document.querySelectorAll("[name=paths-scale]"))
    input.addEventListener("change", () => showScale(input.value));

  // ---------------------------------------------------------------- 3. spot figure

  // At t = 0 there is no noise, and turning a noise prediction into a score would divide
  // by sigma = 0. At t = 1 the linear path has no signal left, and turning a score into a
  // velocity would divide by alpha = 0. The figure stops just before either.
  const EARLIEST = 0.001;
  const LATEST = 0.999;

  // The thin lines: 40 points that can be at the spot, all equally likely. The cluster
  // draws are evenly spaced, so the number of blue and orange lines matches the odds.
  const LINES = 40;
  const lineRandom = M.makeRandom(3);
  const lineDraws = Array.from({ length: LINES }, (_, i) => ({
    clusterDraw: (i + 0.5) / LINES,
    offset: lineRandom.normal(),
  }));

  const positionSlider = byId("spot-x");
  const spotPanel = new SpotPanel(byId("spot-panel"), ({ t, x }) => moveSpot(t, x));
  let spotPath = "vp"; // the path of this figure: vp, ve or linear

  function drawSpotFigure() {
    const path = M.PATHS[spotPath];
    const t = Math.min(Math.max(spotTime.time, EARLIEST), path.alpha(1) > 0 ? 1 : LATEST);
    const x = Number(positionSlider.value);
    const odds = M.pointsAt(data, path, t, x);
    const ideal = M.idealPredictions(data, path, t, x);
    const points = lineDraws.map((draw) => M.pointThrough(odds, draw));
    spotPanel.draw({ data, path, t, curveMax, x, ideal, points });

    byId("spot-x-value").textContent = `x = ${signed(x)}`;
    byId("spot-left").textContent = percent(odds.left.probability);
    byId("spot-right").textContent = percent(odds.right.probability);
    // Besides sigma, the formula of each path needs one more number. Only the one of the
    // chosen path is on the page.
    byId("spot-sigma").textContent = precise(path.sigma(t));
    byId("spot-beta").textContent = precise(M.beta(t)); // VP
    byId("spot-sigma-rate").textContent = precise(path.sigmaRate(t)); // VE
    byId("spot-alpha").textContent = precise(path.alpha(t)); // linear

    // A caption belongs to its spot, and goes once the spot, the data or the path change.
    const stillThere =
      visit && visit.t === spotTime.time && visit.x === positionSlider.value &&
      visit.data === data && visit.path === spotPath;
    byId("spot-caption").textContent = stillThere ? visit.caption : FREE_CAPTION;

    // Every prediction is turned into a velocity by itself, from x and t alone.
    const asVelocity = {
      noise: M.velocityFromScoreOn(path, t, x, M.scoreFromNoiseOn(path, t, ideal.noise)),
      score: M.velocityFromScoreOn(path, t, x, ideal.score),
      velocity: ideal.velocity,
    };
    for (const name of ["noise", "score", "velocity"]) {
      byId(`${name}-value`).textContent = preciseWithSign(ideal[name]);
      byId(`${name}-velocity`).textContent = preciseWithSign(asVelocity[name]);
    }
  }

  // Spots worth a visit, with what can be seen there. Equal times do not mean equal noise,
  // so each path has its own times: those at which signal and noise compare about as they do
  // on the VP path. On the VE path a line does not end at its noise, so two captions have
  // other words for it there.
  const SPOTS = {
    between: {
      t: { vp: 0.2, ve: 0.5, linear: 0.42 },
      x: (dist) => M.evenPosition(dist),
      caption: "About half of these points come from each cluster. Their average starts where there is hardly any data and ends at a noise that hardly any of them has. An ideal prediction is an average, not a guess at the original.",
      captionOnVe: "About half of these points come from each cluster. Their average starts where there is hardly any data, and its noise is one that hardly any of them has. An ideal prediction is an average, not a guess at the original.",
    },
    data: {
      t: { vp: 0.04, ve: 0.31, linear: 0.12 },
      x: (dist) => dist.right.mean + 0.3,
      caption: "All lines start close together, but they end far apart. The spot gives away the origin and says little about the noise, so the predicted noise stays small.",
    },
    noise: {
      t: { vp: 0.9, ve: 0.95, linear: 0.97 },
      x: () => 1.5,
      caption: "Here it is the other way round. All lines end close together, but they start anywhere in the data. The spot gives away the noise, and the average origin is close to the average of all data.",
      captionOnVe: "Here it is the other way round. The lines start anywhere in the data, but they all have nearly the same noise. The spot gives away the noise, and the average origin is close to the average of all data.",
    },
  };
  const FREE_CAPTION = "Move the spot anywhere, on any path: the last column of the table always shows one velocity three times.";
  const PATH_CAPTION = "The spot stayed where it was, but on this path other points pass through it, and the numbers follow. The last column still shows one velocity three times.";
  // What the caption is about: a spot on a path, with which data, and the caption itself.
  let visit = null;

  function moveSpot(t, x) {
    positionSlider.value = x;
    spotTime.setByHand(t);
  }

  positionSlider.addEventListener("input", drawSpotFigure);
  for (const button of document.querySelectorAll("[data-spot]"))
    button.addEventListener("click", () => {
      const { t, x, caption, captionOnVe } = SPOTS[button.dataset.spot];
      const time = t[spotPath];
      positionSlider.value = x(M.distributionAt(data, M.PATHS[spotPath], time));
      visit = {
        t: time, x: positionSlider.value, data, path: spotPath,
        caption: (spotPath === "ve" && captionOnVe) || caption,
      };
      spotTime.setByHand(time);
    });

  // Text, formulas and numbers that belong to one path name it in data-spot-path.
  function showSpotPath() {
    for (const element of document.querySelectorAll("[data-spot-path]"))
      element.hidden = !element.dataset.spotPath.split(" ").includes(spotPath);
  }
  showSpotPath();
  for (const input of document.querySelectorAll("[name=spot-path]"))
    input.addEventListener("change", () => {
      spotPath = input.value;
      showSpotPath();
      visit = { t: spotTime.time, x: positionSlider.value, data, path: spotPath, caption: PATH_CAPTION };
      drawSpotFigure();
    });

  // ---------------------------------------------------------------- 4. sampler figure

  const CROWD = 3000; // points that move (the text on the page names this number, and the next)
  const SHOWN = 20; // so many of them show their route
  const MOST_STEPS = 100;

  // Both samplers get the same starts. The injected noise is drawn beforehand, so it stays the same
  // when the data, the prediction or the number of steps change.
  const crowdRandom = M.makeRandom(1160);
  const starts = Array.from({ length: CROWD }, crowdRandom.normal);
  const drawInjectedNoise = () =>
    Array.from({ length: MOST_STEPS }, () => Array.from({ length: CROWD }, crowdRandom.normal));
  let injectedNoise = drawInjectedNoise();

  let steps = MOST_STEPS;
  let prediction = "noise";
  let error = 0; // by which share the model overestimates the noise: 0, or the 0.3 of the page
  let circled = 0;
  // { data, curveMax, ode, sde }, where each sampler has its rows (the positions after every
  // step) and endsLeft (for every point, whether it ends in the left cluster).
  let runs = null;

  // The three pictures share the time, so they share the height at which a time lies.
  const samplerFigure = { curveShare: 0.36, onDrag: ({ t }) => samplerTime.setByHand(t) };
  const predictionPanel = new PredictionPanel(byId("prediction-panel"), samplerFigure);
  const samplerPanels = {};
  for (const article of document.querySelectorAll("[data-sampler]"))
    samplerPanels[article.dataset.sampler] = {
      panel: new SamplerPanel(article.querySelector("canvas"), samplerFigure),
      moves: article.querySelector(".moves"),
    };

  // For every point, whether the last row has it in the left cluster.
  function whoEndsLeft(rows) {
    const clean = M.distributionAt(data, M.PATHS.vp, 0);
    return Array.from(rows.at(-1), (x) => M.probabilityFromLeft(clean, x) > 0.5);
  }

  function runSamplers() {
    const run = (noiseOrNone) => {
      const rows = M.runSampler({ data, steps, starts, prediction, injectedNoise: noiseOrNone, error });
      return { rows, endsLeft: whoEndsLeft(rows) };
    };
    runs = { data, curveMax, ode: run(), sde: run(injectedNoise) };

    const switched = runs.sde.endsLeft.filter((isLeft, i) => isLeft !== runs.ode.endsLeft[i]);
    byId("switched-value").textContent = percent(switched.length / CROWD);
    samplerTime.set(samplerTime.time);
  }

  function drawSamplerFigure() {
    if (!runs) return;
    const t = samplerTime.time;
    const step = Math.round((1 - t) * steps);
    const scene = { data: runs.data, path: M.PATHS.vp, t, curveMax: runs.curveMax };
    for (const [name, { panel, moves }] of Object.entries(samplerPanels)) {
      panel.draw({ ...scene, ...runs[name], step, shown: SHOWN, circled });
      showMoves(moves, runs[name].rows, step, name === "sde");
    }

    // The model was asked last where the last step began.
    const asked = step === 0 ? [] : ["ode", "sde"].map((name) => ({
      name: name.toUpperCase(),
      x: runs[name].rows[step - 1][circled],
      t: 1 - (step - 1) / steps,
      isLeft: runs[name].endsLeft[circled],
    }));
    predictionPanel.draw({ ...scene, prediction, asked, error });
  }

  // What moved the circled point in all its steps so far.
  function addUpMoves(rows, step, someNoise) {
    const sum = { velocity: 0, scoreTerm: 0, injectedNoise: 0 };
    for (let k = 0; k < step; k++) {
      const x = rows[k][circled];
      const z = someNoise[k][circled];
      const move = M.stepFrom(runs.data, 1 - k / steps, 1 / steps, x, prediction, z, error);
      for (const part of Object.keys(sum)) sum[part] += move[part];
    }
    return sum;
  }

  // The table below a sampler's picture. Every move is an arrow on the same axis as the
  // picture, and each one begins where the one before it ended.
  function showMoves(table, rows, step, isRandom) {
    const start = round(rows[0][circled]);
    const now = round(rows[step][circled]);

    // The numbers are rounded, and the last move takes what is missing to the position,
    // so they add up on screen.
    const moves = { velocity: now - start, score: null, noise: null };
    if (isRandom) {
      const { velocity, scoreTerm } = addUpMoves(rows, step, injectedNoise);
      moves.velocity = round(velocity);
      moves.score = round(scoreTerm);
      moves.noise = now - start - moves.velocity - moves.score;
    }

    const caption = document.createElement("caption");
    caption.textContent = "What moved the circled point so far";
    table.replaceChildren(caption);
    const onAxis = (length) => `${(100 * length) / (2 * PANEL_WINDOW)}%`;
    const addRow = (name, text, mark, from, length = 0) => {
      const row = table.insertRow();
      const head = row.appendChild(document.createElement("th"));
      head.scope = "row";
      head.textContent = name;
      const cell = row.insertCell();
      if (mark) {
        const element = cell.appendChild(document.createElement("i"));
        element.className = mark;
        element.style.left = onAxis(from + PANEL_WINDOW);
        if (length) element.style.width = onAxis(length);
      }
      const number = cell.appendChild(document.createElement("span"));
      number.textContent = text;
      return row;
    };

    addRow("start", signed(start), "start", start);
    let from = start;
    for (const [name, move] of Object.entries(moves)) {
      if (move === null) {
        addRow(name, "none").className = "none";
        continue;
      }
      const to = from + move;
      addRow(name, withSign(move), move < 0 ? "to-left" : "to-right", Math.min(from, to), Math.abs(move));
      from = to;
    }
    addRow("now", signed(now), "now", now);
  }

  const PREDICTION_TEXTS = {
    noise: "Each arrow is the prediction at one spot: the average noise of the points there. It leads away from the clusters.",
    score: "Each arrow is the prediction at one spot: the side on which points are denser. It leads towards the clusters.",
    velocity: "Each arrow is the prediction at one spot: how the points there move on average while noise is added. The samplers follow it backwards.",
  };

  // With the error, noise and score are too large by the same share. The velocity is not.
  function showPredictionText() {
    const withError = !error
      ? ""
      : prediction === "velocity"
        ? ` With the error, it is the velocity that belongs to a noise ${percent(error)} too large.`
        : ` With the error, each prediction is ${percent(error)} too large.`;
    byId("prediction-text").textContent = PREDICTION_TEXTS[prediction] + withError;
  }

  const STEP_CAPTIONS = {
    1: "One big step fails. The ODE hardly moves the points, and the SDE throws more than half of them out of the picture.",
    5: "With 5 steps the bars come closer to the curve, but they do not fit it yet.",
    20: "With 20 steps the bars are close to the curve.",
    100: "With 100 steps the bars fit the curve at every time, in both pictures.",
  };
  // The same when the model overestimates the noise. These are about the end of the routes.
  const STEP_CAPTIONS_WITH_ERROR = {
    1: "One big step fails with the error as well: neither crowd ends near the curve.",
    5: "With 5 steps and the error, neither crowd ends on the curve.",
    20: "With 20 steps and the error, the ODE’s crowd misses the curve at the end. The SDE’s crowd ends much closer to it.",
    100: "With 100 steps and the error, the ODE’s crowd misses the curve at the end. The SDE’s crowd ends much closer to it.",
  };
  const stepCaption = () => (error ? STEP_CAPTIONS_WITH_ERROR : STEP_CAPTIONS)[steps];
  const samplerCaption = byId("sampler-caption");

  for (const input of document.querySelectorAll("[name=sampler-steps]"))
    input.addEventListener("change", () => {
      steps = Number(input.value);
      runSamplers();
      samplerTime.setByHand(0); // the captions are about the end of the routes
      samplerCaption.textContent = stepCaption();
    });

  // The time stays where it is, to compare the two models at any time.
  for (const input of document.querySelectorAll("[name=sampler-error]"))
    input.addEventListener("change", () => {
      error = Number(input.value);
      showPredictionText();
      runSamplers();
      samplerCaption.textContent = stepCaption();
    });

  for (const input of document.querySelectorAll("[name=sampler-prediction]"))
    input.addEventListener("change", () => {
      const before = runs;
      prediction = input.value;
      showPredictionText();
      runSamplers();
      let change = 0;
      for (const name of ["ode", "sde"])
        runs[name].rows.forEach((row, k) =>
          row.forEach((x, i) => (change = Math.max(change, Math.abs(x - before[name].rows[k][i])))));
      samplerCaption.textContent =
        `Every step now reads the ${prediction}. The arrows in the first picture changed, but no point left its route: the largest change is ${change.toFixed(6)}.`;
    });

  byId("new-injected-noise").addEventListener("click", () => {
    injectedNoise = drawInjectedNoise();
    runSamplers();
    samplerCaption.textContent =
      "Every point of the SDE took a new route, and its bars kept their shape. The ODE has no injected noise, so nothing changed there.";
  });
  byId("circle-route").addEventListener("click", () => {
    circled = (circled + 1) % SHOWN;
    drawSamplerFigure();
  });

  // ---------------------------------------------------------------- forward figure

  const forwardRandom = M.makeRandom(31);
  const forwardSamples = M.drawSamples(CROWD, forwardRandom);
  const drawForwardNoise = () =>
    Array.from({ length: MOST_STEPS }, () => Array.from({ length: CROWD }, forwardRandom.normal));
  let forwardNoise = drawForwardNoise();
  let forwardSteps = MOST_STEPS;
  let forwardRuns = null; // { data, curveMax, fromLeft, ve, vp }, the last two are rows

  const forwardPanels = {};
  for (const article of document.querySelectorAll("[data-forward]"))
    forwardPanels[article.dataset.forward] = new SamplerPanel(article.querySelector("canvas"), {
      curveShare: 0.36, onDrag: ({ t }) => forwardTime.setByHand(t),
    });

  function runForward() {
    const points = forwardSamples.map((sample) => M.dataPoint(data, sample));
    const starts = points.map(({ x0 }) => x0);
    forwardRuns = { data, curveMax, fromLeft: points.map(({ isLeft }) => isLeft) };
    for (const name of Object.keys(forwardPanels))
      forwardRuns[name] = M.addNoiseInSteps({
        path: M.PATHS[name], steps: forwardSteps, starts, noise: forwardNoise,
      });
    forwardTime.set(forwardTime.time);
  }

  function drawForwardFigure() {
    if (!forwardRuns) return;
    const t = forwardTime.time;
    for (const [name, panel] of Object.entries(forwardPanels))
      panel.draw({
        data: forwardRuns.data, path: M.PATHS[name], t, curveMax: forwardRuns.curveMax,
        rows: forwardRuns[name], endsLeft: forwardRuns.fromLeft, step: Math.round(t * forwardSteps),
        shown: SHOWN, circled: 0, towardsNoise: true, onlyInView: true,
      });
  }

  const FORWARD_CAPTIONS = {
    5: "With 5 steps every step adds a lot of noise, and the routes are coarse. After each step the bars still fit the curve.",
    20: "With 20 steps the routes get finer. The bars fit the curve as before.",
    100: "With 100 steps the routes come close to those of the SDE: a small move and a little noise at a time.",
  };
  const forwardCaption = byId("forward-caption");
  for (const input of document.querySelectorAll("[name=forward-steps]"))
    input.addEventListener("change", () => {
      forwardSteps = Number(input.value);
      runForward();
      forwardCaption.textContent = FORWARD_CAPTIONS[forwardSteps];
    });
  byId("new-forward-noise").addEventListener("click", () => {
    forwardNoise = drawForwardNoise();
    runForward();
    forwardCaption.textContent = "Every point took a new route from the same start, and the bars still fit the curves.";
  });

  // ---------------------------------------------------------------- maps

  const METHODS = {
    ddpm: { name: "DDPM", path: "vp", prediction: "noise", sampler: "ancestral" },
    ncsn: { name: "NCSN", path: "ve", prediction: "score", sampler: "langevin" },
    flow: { name: "Flow matching", path: "linear", prediction: "velocity", sampler: "ode" },
  };

  // Two mixes of the usual pairings that are used in practice.
  const KNOWN_MIXES = [
    { path: "vp", prediction: "noise", sampler: "ode",
      name: "DDIM", about: "It samples from a trained DDPM without adding fresh noise." },
    { path: "vp", prediction: "velocity", sampler: "ode",
      name: "Flow matching on the VP path", about: "Flow matching is not tied to the linear path." },
  ];

  // What a choice changes, and why.
  const EFFECT = {
    path: {
      changes: ["path", "prediction", "sampler"],
      why: "Everything changed. The path decides where the points are at every time, and the answers of the model and the routes follow from that.",
    },
    prediction: {
      changes: ["prediction"],
      why: "Only the answer of the model changed. On a given path, the three predictions carry the same information in different forms, so the points keep their routes.",
    },
    sampler: {
      changes: ["sampler"],
      why: "Only the routes changed. Each of these three samplers is designed to pass through the same distributions, so the points still fill the same area.",
    },
    method: { changes: null, why: "These are its usual choices. Now change one of them." },
  };

  const choices = { ...METHODS.ddpm };
  const isPicked = (option) =>
    ["path", "prediction", "sampler"].every((part) => option[part] === choices[part]);

  const startMap = document.querySelector(".map.start");
  const mixMap = document.querySelector(".map.mix");
  const inRow = (map, part, of) => map.querySelector(`[data-row="${part}"] [data-of="${of}"]`);
  const PICTURES = { path: Panel, prediction: PredictionPanel, sampler: SamplerPanel };

  // Nine small pictures: one for each part (a row) and method (a column).
  // In the column of a method lie the options that this method usually takes.
  function createPictures(map) {
    const pictures = [];
    for (const [part, Kind] of Object.entries(PICTURES))
      for (const [of, method] of Object.entries(METHODS)) {
        const canvas = inRow(map, part, of).querySelector("canvas");
        pictures.push({ part, of, option: method[part], panel: new Kind(canvas, { bare: true }) });
      }
    return pictures;
  }
  const startPictures = createPictures(startMap);
  const mixPictures = createPictures(mixMap);

  // The spot whose predictions are written into the pictures of the last map.
  const ASKED_SPOT = { name: "", x: 1, t: 0.4 };

  // The routes do not depend on the prediction, because every prediction gives the same ones:
  // the sampler figure shows it, and the tests check the conversions on all three paths.
  let routes = { data: null };
  function routesOn(pathName, sampler) {
    if (routes.data !== data) routes = { data };
    return (routes[`${pathName} ${sampler}`] ??= M.runOnPath({
      data, path: M.PATHS[pathName], sampler, steps: MOST_STEPS,
      starts: starts.slice(0, SHOWN), normal: M.makeRandom(8).normal,
    }));
  }

  function drawPicture({ part, option, panel }, pathName, asked) {
    const path = M.PATHS[pathName];
    if (part === "path") panel.draw({ data, path: M.PATHS[option] });
    if (part === "prediction") panel.draw({ data, path, prediction: option, asked });
    if (part === "sampler") {
      const rows = routesOn(pathName, option);
      panel.draw({
        data, path, rows, endsLeft: whoEndsLeft(rows), step: MOST_STEPS, shown: SHOWN, circled: 0,
        onlyInView: true,
      });
    }
  }

  function drawMaps() {
    // On the first map every picture shows the method of its column.
    for (const picture of startPictures) drawPicture(picture, METHODS[picture.of].path);

    // On the last one the predictions and the routes are those on the chosen path.
    const here = M.distributionAt(data, M.PATHS[choices.path], ASKED_SPOT.t);
    const isLeft = M.probabilityFromLeft(here, ASKED_SPOT.x) > 0.5;
    for (const picture of mixPictures)
      drawPicture(picture, choices.path, [{ ...ASKED_SPOT, isLeft }]);
  }

  // The cards that a line connects, from the name of the method down to the sampler.
  function cardsOf(map, option, head) {
    const columnOf = (part) =>
      Object.keys(METHODS).find((of) => METHODS[of][part] === option[part]);
    const cards = Object.keys(PICTURES).map((part) => inRow(map, part, columnOf(part)));
    return head ? [map.querySelector(`.head[data-of="${head}"]`), ...cards] : cards;
  }

  // A line lies behind the cards and shows in the gaps between them. On narrow screens the
  // text of a row is above its cards, and the line has to arrive in its column before that.
  function lineThrough(map, cards) {
    const frame = map.getBoundingClientRect();
    const places = cards.map((card) => {
      const { left, width } = card.getBoundingClientRect();
      const { top, bottom } = (card.closest(".kind") ?? card).getBoundingClientRect();
      const about = card.closest(".row")?.querySelector(".about").getBoundingClientRect();
      const isBelow = about && about.bottom <= top;
      return {
        x: left - frame.left + width / 2,
        arrive: (isBelow ? about.top : top) - frame.top,
        top: top - frame.top,
        bottom: bottom - frame.top,
      };
    });
    return places.slice(1).map((to, i) => {
      const from = places[i];
      const middle = (from.bottom + to.arrive) / 2;
      return `M${from.x} ${from.bottom - 4}V${from.bottom}`
        + `C${from.x} ${middle} ${to.x} ${middle} ${to.x} ${to.arrive}V${to.top + 4}`;
    }).join("");
  }

  function drawLines() {
    const usual = (map) => Object.entries(METHODS).map(([of, method]) => cardsOf(map, method, of));
    const draw = (map, lines) =>
      map.querySelector(".lines").replaceChildren(...lines.map(({ cards, name }) => {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
        line.setAttribute("class", name);
        line.setAttribute("d", lineThrough(map, cards));
        return line;
      }));

    // DDIM takes the model of DDPM to the ODE, so its line leaves the one of DDPM there.
    const ddim = [inRow(startMap, "prediction", "ddpm"), inRow(startMap, "sampler", "flow")];
    draw(startMap, [
      ...usual(startMap).map((cards) => ({ cards, name: "usual" })),
      { cards: ddim, name: "ddim" },
    ]);
    const frame = startMap.getBoundingClientRect();
    const [from, to] = ddim.map((card) => card.getBoundingClientRect());
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.textContent = "DDIM";
    label.setAttribute("x", (from.left + from.width / 2 + to.left + to.width / 2) / 2 - frame.left + 12);
    label.setAttribute("y", from.bottom - frame.top + 17);
    startMap.querySelector(".lines").append(label);

    // A model is trained for a path and a prediction. If a method trains this one, the line
    // begins at its name, also when another sampler uses the model.
    const trainedBy = Object.keys(METHODS).find((of) =>
      METHODS[of].path === choices.path && METHODS[of].prediction === choices.prediction);
    draw(mixMap, [
      ...usual(mixMap).map((cards) => ({ cards, name: "usual" })),
      { cards: cardsOf(mixMap, choices, trainedBy), name: "chosen" },
    ]);
  }
  const whenResized = new ResizeObserver(drawLines);
  whenResized.observe(startMap);
  whenResized.observe(mixMap);

  const methodButtons = [...mixMap.querySelectorAll("[data-method]")];
  const choiceInputs = [...mixMap.querySelectorAll("input")];

  function showChoices(whatChanged) {
    for (const input of choiceInputs) input.checked = choices[input.name] === input.value;
    for (const button of methodButtons)
      button.setAttribute("aria-pressed", isPicked(METHODS[button.dataset.method]));

    const mix = KNOWN_MIXES.find(isPicked);
    const method = Object.values(METHODS).find(isPicked);
    const title = document.createElement("strong");
    title.textContent = method ? method.name : mix ? mix.name : "Your own mix";
    const about = !method && mix ? `${mix.about} ` : "";
    const { changes, why } = EFFECT[whatChanged];
    byId("map-verdict").replaceChildren(title, ` ${about}${why}`);
    for (const part of Object.keys(PICTURES)) {
      const status = mixMap.querySelector(`[data-row="${part}"] .status`);
      const hasChanged = Boolean(changes?.includes(part));
      status.classList.toggle("none", !changes);
      status.classList.toggle("yes", hasChanged);
      status.querySelector("b").textContent = hasChanged ? "changed" : "unchanged";
    }
    drawMaps();
    drawLines();
  }

  for (const button of methodButtons)
    button.addEventListener("click", () => {
      const { path, prediction, sampler } = METHODS[button.dataset.method];
      Object.assign(choices, { path, prediction, sampler });
      showChoices("method");
    });
  for (const input of choiceInputs)
    input.addEventListener("change", () => {
      choices[input.name] = input.value;
      showChoices(input.name);
    });

  // ---------------------------------------------------------------- data sliders

  const distanceSlider = byId("data-distance");
  const shareSlider = byId("data-share");

  function drawAllFigures() {
    drawNoiseFigure();
    drawPathsFigure();
    drawSpotFigure();
    drawForwardFigure();
    drawSamplerFigure();
    drawMaps();
  }

  let crowdTimer = 0;
  function updateData() {
    const distance = Number(distanceSlider.value);
    const share = Number(shareSlider.value);
    data = M.makeData({ distance, shareLeft: share / 100 });
    curveMax = tallestCurve(data);
    byId("data-distance-value").textContent = distance.toFixed(1);
    byId("data-share-value").textContent = `${share}%`;
    byId("intro-left").textContent = `${share}%`;
    byId("intro-right").textContent = `${100 - share}%`;
    const center = Number((distance / 2).toFixed(2));
    byId("intro-left-center").textContent = `−${center}`;
    byId("intro-right-center").textContent = `+${center}`;
    byId("data-reset").disabled =
      distance === DEFAULT_DATA.distance && share === DEFAULT_DATA.share;
    drawAllFigures();

    // Moving the crowd takes a moment, so it waits until the data slider rests.
    clearTimeout(crowdTimer);
    crowdTimer = setTimeout(() => {
      if (runs.data !== data) runSamplers();
      if (forwardRuns.data !== data) runForward();
    }, 150);
  }

  distanceSlider.addEventListener("input", updateData);
  shareSlider.addEventListener("input", updateData);
  byId("data-reset").addEventListener("click", () => {
    distanceSlider.value = DEFAULT_DATA.distance;
    shareSlider.value = DEFAULT_DATA.share;
    updateData();
  });

  // ---------------------------------------------------------------- start

  // The first figure opens on the clean data, and the sampler figure where it arrives
  // there. The others open where the paths differ most clearly.
  const noiseTime = createTimeControl(byId("noise-time"), 0, drawNoiseFigure);
  const pathsTime = createTimeControl(byId("paths-time"), 0.45, drawPathsFigure, {
    quantity: () => (scale === "original" ? TIME : SHARE_OF_NOISE),
  });
  const spotTime = createTimeControl(byId("spot-time"), 0.45, drawSpotFigure);
  const samplerTime = createTimeControl(byId("sampler-time"), 0, drawSamplerFigure, {
    backwards: true,
    stepCount: () => steps,
  });
  const forwardTime = createTimeControl(byId("forward-time"), 1, drawForwardFigure, {
    stepCount: () => forwardSteps,
  });
  const timeControls = [noiseTime, pathsTime, spotTime, forwardTime, samplerTime];
  for (const control of timeControls) control.set(control.time);

  // After a Back step the browser may put old slider and button positions back, which
  // would no longer match the pictures. Ask it not to.
  for (const input of document.querySelectorAll("input")) input.autocomplete = "off";

  updateData();
  runForward();
  runSamplers();
  forwardCaption.textContent = FORWARD_CAPTIONS[forwardSteps];
  samplerCaption.textContent = stepCaption();
  showPredictionText();
  showChoices("method");

  // ---------------------------------------------------------------- views

  // The address names a view, like #path, or a section inside one, like #sde-ode. Only that view
  // is shown. So every stage is a page of its own that the browser's Back button leaves, while
  // the data and all settings stay as they are.
  const views = [...document.querySelectorAll(".view")];
  const pageTitle = document.title;
  const scrolledTo = new Map(); // view -> how far it was scrolled when it was left
  let shownView = byId("map");
  let wasClicked = false; // whether a link was clicked, and not Back or Forward

  function showView() {
    const target = byId(location.hash.slice(1));
    const view = target?.closest(".view") ?? byId("map");
    const isNew = view !== shownView;
    for (const control of timeControls) control.stop();
    for (const each of views) each.hidden = each !== view;
    shownView = view;
    const title = view.querySelector("h1");
    document.title = view.id === "map" ? pageTitle : `${title.textContent} | ${pageTitle}`;

    const comesBack = scrolledTo.has(view) && (!wasClicked || view.id === "map");
    if (isNew && comesBack) window.scrollTo(0, scrolledTo.get(view));
    else if (target && target !== view) target.scrollIntoView();
    else window.scrollTo(0, 0);
    if (isNew) title.focus({ preventScroll: true });
    wasClicked = false;
  }
  history.scrollRestoration = "manual";
  window.addEventListener("scroll", () => scrolledTo.set(shownView, window.scrollY));
  document.addEventListener("click", (event) => {
    if (event.target.closest("a[href^='#']")) wasClicked = true;
  });
  window.addEventListener("hashchange", showView);
  if (location.hash) showView();

  // Labels on the canvases need the web font, which may arrive after the first drawing.
  document.fonts.ready.then(drawAllFigures);
})();
