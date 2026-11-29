'use strict';

const COLORS = { red: '赤', blue: '青', green: '緑', yellow: '黄色' };
const INITIAL_ORDER = Object.keys(COLORS);
const ROUND_MS = 60_000;
const STARTING_LIVES = 3;
const FEEDBACK_MS = 260;
const HIGH_SCORE_KEY = 'dont-press-it.high-score';
const SOUND_KEY = 'dont-press-it.sound';
const POSITION_PROMPTS = [
  '一番左のボタンを押せ。',
  '左から2番目を押せ。',
  '右から2番目を押せ。',
  '一番右のボタンを押せ。',
];

function difficultyAt(elapsedMs) {
  if (elapsedMs < 15_000) return { level: 1, questionMs: 4_000 };
  if (elapsedMs < 35_000) return { level: 2, questionMs: 3_000 };
  return { level: 3, questionMs: 2_000 };
}

function shuffledOrder(order, random) {
  const shuffled = [...order];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function createQuestion({ level, order, lastCorrectColor, previousKey, random = Math.random }) {
  const basic = [];
  const tricks = [];
  const written = [];
  const adjacent = [];
  const shuffle = [];
  const waiting = [];
  const memory = [];
  const add = (group, prompt, answers, options = {}) => {
    group.push({
      key: `${prompt}|${options.ink ?? ''}`,
      prompt,
      accepted: new Set(answers),
      ink: options.ink ?? null,
      shuffleIndex: options.shuffleIndex,
      wait: options.wait ?? false,
    });
  };

  for (const color of order) {
    const name = COLORS[color];
    const others = order.filter((other) => other !== color);
    add(basic, `${name}を押せ。`, [color]);
    add(tricks, `${name}以外を押せ。`, others);
    add(tricks, `${name}だけは絶対に押すな。`, others);
    add(tricks, '指示文の文字色と同じ色を押せ。', [color], { ink: color });
    add(written, `指示文に書かれた色「${name}」以外を押せ。`, others);

    for (const ink of others) {
      add(tricks, `文字の意味に従え。「${name}」を押せ。`, [color], { ink });
    }
  }

  for (const [index, color] of order.entries()) {
    add(basic, POSITION_PROMPTS[index], [color]);
    add(adjacent, `${COLORS[color]}の隣にあるボタンを押せ。`, [order[index - 1], order[index + 1]].filter(Boolean));
    add(shuffle, `配置変更！ ${POSITION_PROMPTS[index]}`, [color], { shuffleIndex: index });

    for (const second of order.slice(index + 1)) {
      add(tricks, `${COLORS[color]}でも${COLORS[second]}でもないボタンを押せ。`,
        order.filter((candidate) => candidate !== color && candidate !== second));
    }
  }

  add(waiting, '何も押すな。', [], { wait: true });
  if (lastCorrectColor) {
    add(memory, '最後に正解したときに押した色を押せ。', [lastCorrectColor]);
  }
  // Later phases sometimes use easier prompts while retaining the current time limit.
  const useEasierPrompt = level > 1 && random() < 0.26;
  const promptLevel = useEasierPrompt ? 1 + Math.floor(random() * (level - 1)) : level;
  // Pick an advanced question type before picking a variant to balance their frequency.
  const groupsByLevel = [[basic], [tricks], [written, adjacent, shuffle, waiting, memory]];
  const available = groupsByLevel[promptLevel - 1]
    .map((group) => group.filter((question) => question.key !== previousKey))
    .filter((group) => group.length > 0);
  const group = available.length === 1 ? available[0] : available[Math.floor(random() * available.length)];
  const question = group.length === 1 ? group[0] : group[Math.floor(random() * group.length)];
  let questionOrder = order;
  if (question.shuffleIndex !== undefined) {
    questionOrder = shuffledOrder(order, random);
    const index = question.shuffleIndex;
    if (questionOrder[index] === order[index]) {
      const nextIndex = (index + 1) % questionOrder.length;
      [questionOrder[index], questionOrder[nextIndex]] = [questionOrder[nextIndex], questionOrder[index]];
    }
    question.accepted = new Set([questionOrder[index]]);
  }
  return { ...question, order: questionOrder };
}

function rankFor(score) {
  if (score >= 300) return 'S';
  if (score >= 220) return 'A';
  if (score >= 150) return 'B';
  if (score >= 80) return 'C';
  return 'D';
}

class Round {
  constructor(startedAt, random = Math.random) {
    this.startedAt = startedAt;
    this.endsAt = startedAt + ROUND_MS;
    this.random = random;
    this.score = 0;
    this.lives = STARTING_LIVES;
    this.combo = 0;
    this.maxCombo = 0;
    this.correct = 0;
    this.answered = 0;
    this.lastCorrectColor = null;
    this.outcome = null;
    this.endReason = null;
    this.openQuestion(startedAt);
  }

  openQuestion(now) {
    const { level, questionMs } = difficultyAt(now - this.startedAt);
    const question = createQuestion({
      level,
      order: this.question?.order ?? INITIAL_ORDER,
      lastCorrectColor: this.lastCorrectColor,
      previousKey: this.question?.key,
      random: this.random,
    });
    this.question = { ...question, level, duration: questionMs, endsAt: now + questionMs };
    this.outcome = null;
  }

  advance(now) {
    if (this.endReason) return;

    if (!this.outcome && this.question.endsAt <= this.endsAt && now >= this.question.endsAt) {
      this.resolve(this.question.wait, now, null, true);
    }
    if (!this.endReason && now >= this.endsAt) this.endReason = 'time';
    if (!this.endReason && this.outcome && now >= this.outcome.nextAt) this.openQuestion(now);
  }

  answer(slot, now) {
    const displayedQuestion = this.question;
    this.advance(now);
    if (this.endReason || this.outcome || this.question !== displayedQuestion) return;

    const color = this.question.order[slot];
    if (color) this.resolve(this.question.accepted.has(color), now, color, false);
  }

  resolve(correct, now, color, timedOut) {
    this.answered++;
    let bonus = 0;
    if (correct) {
      this.correct++;
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      bonus = this.combo % 3 === 0 ? 5 : 0;
      this.score += 10 + bonus;
      if (color) this.lastCorrectColor = color;
    } else {
      this.lives--;
      this.combo = 0;
      if (this.lives === 0) this.endReason = 'lives';
    }

    this.outcome = { correct, timedOut, bonus, color, at: now, nextAt: now + FEEDBACK_MS };
  }

  get accuracy() {
    return this.answered ? Math.round(this.correct / this.answered * 100) : 0;
  }
}

function readSetting(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The game keeps the current session's settings when storage is unavailable.
  }
}

function mountGame() {
  const byId = (id) => document.getElementById(id);
  const title = byId('title-screen');
  const intro = byId('intro-screen');
  const scenes = Array.from(intro.querySelectorAll('[data-scene]'));
  const introPrev = byId('intro-prev');
  const introNext = byId('intro-next');
  const introSkip = byId('intro-skip');
  const introProgress = byId('intro-progress');
  const play = byId('play-screen');
  const ending = byId('ending-screen');
  const survivedEnding = ending.querySelector('[data-ending="survived"]');
  const lostEnding = ending.querySelector('[data-ending="lost"]');
  const result = byId('result-screen');
  const resultHeading = byId('result-heading');
  const start = byId('start');
  const question = byId('question');
  const consolePanel = byId('console');
  const answers = byId('answers');
  const answerButtons = Array.from(answers.querySelectorAll('.answer'));
  const answerNames = answerButtons.map((button) => button.querySelector('.answer-name'));
  const clock = byId('round-time');
  const timeCard = byId('time-card');
  const questionTime = byId('question-time');
  const progress = byId('question-progress');
  const level = byId('level');
  const score = byId('score');
  const combo = byId('combo');
  const lifeDisplay = byId('lives');
  const feedback = byId('feedback');
  const sound = byId('sound');
  const soundState = byId('sound-state');
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  let audio;
  let soundEnabled = Boolean(Audio) && readSetting(SOUND_KEY) === 'on';
  const storedScore = Number(readSetting(HIGH_SCORE_KEY));
  let highScore = Number.isSafeInteger(storedScore) && storedScore > 0 ? storedScore : 0;
  let round;
  let frame;
  let renderedQuestion;
  let renderedOutcome;
  let sceneIndex = 0;

  const hearts = Array.from({ length: STARTING_LIVES }, () => {
    const heart = document.createElement('span');
    heart.className = 'heart';
    heart.textContent = '♥';
    heart.setAttribute('aria-hidden', 'true');
    lifeDisplay.append(heart);
    return heart;
  });

  function setText(element, value) {
    const text = String(value);
    if (element.textContent !== text) element.textContent = text;
  }

  function showScreen(screen, focusTarget) {
    for (const panel of [title, intro, play, ending, result]) panel.hidden = panel !== screen;
    window.scrollTo(0, 0);
    focusTarget.focus({ preventScroll: true });
  }

  function showScene(index) {
    sceneIndex = index;
    scenes.forEach((scene, position) => { scene.hidden = position !== sceneIndex; });
    introPrev.disabled = sceneIndex === 0;
    setText(introNext, sceneIndex === scenes.length - 1 ? 'テスト開始' : '次へ');
    const count = String(scenes.length).padStart(2, '0');
    const number = String(sceneIndex + 1).padStart(2, '0');
    setText(introProgress, `${number} / ${count}`);
    showScreen(intro, scenes[sceneIndex].querySelector('h2'));
  }

  function unlockAudio() {
    if (!soundEnabled) return;
    try {
      audio ??= new Audio();
      if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch {
      soundEnabled = false;
      renderSound();
    }
  }

  function renderSound() {
    sound.setAttribute('aria-pressed', String(soundEnabled));
    setText(soundState, soundEnabled ? 'ON' : 'OFF');
  }

  function playSound(correct) {
    if (!soundEnabled || audio?.state !== 'running') return;
    const at = audio.currentTime;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = correct ? 'sine' : 'triangle';
    tone.frequency.setValueAtTime(correct ? 520 : 245, at);
    tone.frequency.exponentialRampToValueAtTime(correct ? 830 : 135, at + 0.12);
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.exponentialRampToValueAtTime(0.07, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.17);
  }

  function renderPlay(now) {
    const remaining = Math.max(0, round.endsAt - now);
    setText(clock, Math.ceil(remaining / 1000));
    timeCard.classList.toggle('urgent', remaining <= 10_000);

    if (renderedQuestion !== round.question) {
      renderedQuestion = round.question;
      setText(question, renderedQuestion.prompt);
      if (renderedQuestion.ink) question.dataset.ink = renderedQuestion.ink;
      else delete question.dataset.ink;
      setText(level, `LV. ${renderedQuestion.level}`);
      renderedQuestion.order.forEach((color, slot) => {
        answerButtons[slot].dataset.color = color;
        setText(answerNames[slot], COLORS[color]);
      });
    }

    const questionRemaining = Math.max(0, renderedQuestion.endsAt - (round.outcome?.at ?? now));
    progress.style.transform = `scaleX(${questionRemaining / renderedQuestion.duration})`;
    progress.classList.toggle('urgent', questionRemaining <= 700);
    setText(questionTime, (Math.ceil(questionRemaining / 100) / 10).toFixed(1));

    if (renderedOutcome === round.outcome) return;
    renderedOutcome = round.outcome;
    setText(score, round.score);
    setText(combo, round.combo);
    lifeDisplay.setAttribute('aria-label', `生命反応 ${round.lives} / ${STARTING_LIVES}`);
    play.classList.toggle('critical', round.lives === 1);
    hearts.forEach((heart, index) => heart.classList.toggle('spent', index >= round.lives));
    for (const button of answerButtons) {
      button.setAttribute('aria-disabled', String(Boolean(renderedOutcome)));
      button.classList.toggle('engaged', renderedOutcome?.color === button.dataset.color);
    }
    consolePanel.classList.remove('good', 'bad');
    feedback.className = 'feedback';
    if (!renderedOutcome) {
      setText(feedback, '');
      return;
    }

    const { correct, bonus, timedOut } = renderedOutcome;
    const status = correct ? 'good' : 'bad';
    consolePanel.classList.add(status);
    feedback.classList.add(status);
    let message = '不正解 ／ 生命反応 −1';
    if (timedOut) message = '時間切れ ／ 生命反応 −1';
    if (correct) message = bonus ? '正解 +10 PT ／ コンボ +5 PT' : '正解 +10 PT';
    setText(feedback, message);
    playSound(correct);
  }

  function finishRound() {
    cancelAnimationFrame(frame);
    frame = undefined;
    const newRecord = round.score > highScore;
    if (newRecord) {
      highScore = round.score;
      writeSetting(HIGH_SCORE_KEY, highScore);
    }

    setText(byId('title-high-score'), highScore);
    setText(byId('result-score'), round.score);
    setText(byId('result-high-score'), highScore);
    setText(byId('result-correct'), round.correct);
    setText(byId('result-accuracy'), `${round.accuracy}%`);
    setText(byId('result-combo'), round.maxCombo);
    setText(byId('rank'), rankFor(round.score));
    const survived = round.endReason === 'time';
    let message = '生存確認。60秒経過、出口ロック解除。';
    if (!survived) {
      message = round.outcome.timedOut ? '生命反応消失。時間切れ。' : '生命反応消失。誤入力。';
    }
    setText(byId('end-reason'), message);
    byId('new-record').hidden = !newRecord;
    for (const screen of [ending, result]) {
      screen.classList.toggle('bad', !survived);
      screen.classList.toggle('survived', survived);
    }
    survivedEnding.hidden = !survived;
    lostEnding.hidden = survived;
    const story = survived ? survivedEnding : lostEnding;
    showScreen(ending, story.querySelector('h2'));
  }

  function update(now) {
    round.advance(now);
    renderPlay(now);
    if (round.endReason) finishRound();
  }

  function tick() {
    update(performance.now());
    if (!round.endReason) frame = requestAnimationFrame(tick);
  }

  function beginRound() {
    cancelAnimationFrame(frame);
    unlockAudio();
    const now = performance.now();
    round = new Round(now);
    renderedOutcome = undefined;
    renderPlay(now);
    showScreen(play, question);
    frame = requestAnimationFrame(tick);
  }

  function submit(slot) {
    if (!round || round.endReason) return;
    const now = performance.now();
    round.answer(slot, now);
    update(now);
  }

  start.addEventListener('click', () => showScene(0));
  introPrev.addEventListener('click', () => showScene(sceneIndex - 1));
  introNext.addEventListener('click', () => {
    if (sceneIndex === scenes.length - 1) beginRound();
    else showScene(sceneIndex + 1);
  });
  introSkip.addEventListener('click', beginRound);
  byId('show-result').addEventListener('click', () => showScreen(result, resultHeading));
  byId('retry').addEventListener('click', beginRound);
  byId('back').addEventListener('click', () => showScreen(title, start));
  answers.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-slot]');
    if (button) submit(Number(button.dataset.slot));
  });
  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const playing = round && !round.endReason;
    const showingStory = !intro.hidden || !ending.hidden;
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && (playing || showingStory)) {
      event.preventDefault();
      return;
    }
    if (!intro.hidden && event.key === 'Escape') {
      event.preventDefault();
      showScreen(title, start);
      return;
    }
    if (!playing) return;
    const slot = ['1', '2', '3', '4'].indexOf(event.key);
    if (slot >= 0) {
      event.preventDefault();
      if (!event.repeat) submit(slot);
    }
  });
  sound.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    unlockAudio();
    writeSetting(SOUND_KEY, soundEnabled ? 'on' : 'off');
    renderSound();
    playSound(true);
  });

  setText(byId('title-high-score'), highScore);
  renderSound();
  sound.hidden = !Audio;
}

if (typeof module === 'object' && module.exports) {
  module.exports = { COLORS, INITIAL_ORDER, Round, createQuestion, difficultyAt, rankFor };
} else {
  mountGame();
}
