'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { COLORS, INITIAL_ORDER, Round, createQuestion, difficultyAt, rankFor } = require('../game.js');

function playCorrect(round, now) {
  const slot = round.question.order.findIndex((color) => round.question.accepted.has(color));
  assert.notEqual(slot, -1);
  round.answer(slot, now);
  return round.question.order[slot];
}

function playWrong(round, now) {
  const slot = round.question.order.findIndex((color) => !round.question.accepted.has(color));
  assert.notEqual(slot, -1);
  round.answer(slot, now);
}

function waitingRound(questionStart = 35_000) {
  const round = new Round(0, () => 0.79);
  const remembered = playCorrect(round, 100);
  round.advance(questionStart);
  assert.equal(round.question.wait, true);
  return { round, remembered };
}

test('difficulty changes at exactly 15 and 35 elapsed seconds', () => {
  for (const [at, level, questionMs] of [
    [0, 1, 4000], [14_999, 1, 4000], [15_000, 2, 3000],
    [34_999, 2, 3000], [35_000, 3, 2000], [59_999, 3, 2000],
  ]) {
    assert.deepEqual(difficultyAt(at), { level, questionMs });
  }

  const round = new Round(1000, () => 0);
  playCorrect(round, 2000);
  round.advance(16_000);
  assert.equal(round.question.level, 2);
  assert.equal(round.question.duration, 3000);
  assert.doesNotMatch(round.question.prompt, /以外|絶対|文字/);
  playCorrect(round, 16_100);
  round.advance(36_000);
  assert.equal(round.question.level, 3);
  assert.equal(round.question.duration, 2000);
});

test('normal, ink, negative, adjacent and shuffled prompts match their accepted colors', () => {
  let state = 12345;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const seen = new Set();
  const colorNamed = (prompt) => INITIAL_ORDER.filter((color) => prompt.includes(COLORS[color]));
  const positions = [/一番左/, /左から2番目/, /右から2番目/, /一番右/];

  for (const level of [1, 2, 3]) {
    let order = INITIAL_ORDER;
    let previousKey;
    for (let index = 0; index < 400; index++) {
      const question = createQuestion({ level, order, previousKey, random });
      const { prompt, accepted, ink } = question;
      assert.notEqual(question.key, previousKey);
      assert.deepEqual([...question.order].sort(), [...INITIAL_ORDER].sort());
      assert.equal(accepted.size === 0, question.wait);
      assert.doesNotMatch(prompt, /最後に正解/);

      const named = colorNamed(prompt);
      const position = positions.findIndex((positionPrompt) => positionPrompt.test(prompt));
      if (question.wait) {
        seen.add('wait');
      } else if (position >= 0) {
        assert.deepEqual([...accepted], [question.order[position]]);
        if (prompt.startsWith('配置変更')) {
          assert.notEqual(question.order[position], order[position]);
          seen.add('shuffle');
        }
      } else if (prompt.includes('文字色')) {
        assert.deepEqual([...accepted], [ink]);
        seen.add('ink');
      } else if (prompt.includes('隣')) {
        const center = order.indexOf(named[0]);
        assert.deepEqual([...accepted], [order[center - 1], order[center + 1]].filter(Boolean));
        seen.add('neighbor');
      } else if (/以外|絶対|でもない/.test(prompt)) {
        assert.deepEqual([...accepted], order.filter((color) => !named.includes(color)));
        if (named.length === 2) seen.add('double negative');
      } else {
        assert.deepEqual([...accepted], named);
        if (ink) {
          assert.notEqual(ink, named[0]);
          seen.add('meaning');
        }
      }
      order = question.order;
      previousKey = question.key;
    }
  }

  assert.deepEqual(seen, new Set(['wait', 'shuffle', 'ink', 'neighbor', 'double negative', 'meaning']));
});

test('every color accepted by a multi-answer question scores', () => {
  for (const slot of [1, 2, 3]) {
    const rolls = [0, 0.5, 0];
    const round = new Round(0, () => rolls.shift());
    playCorrect(round, 100);
    round.advance(15_000);
    assert.equal(round.question.accepted.size, 3);
    round.answer(slot, 15_100);
    assert.equal(round.score, 20);
    assert.equal(round.lives, 3);
  }
});

test('rapid repeat input scores once, and combo bonuses recur at streaks of three', () => {
  const round = new Round(0, () => 0);
  for (let attempt = 0; attempt < 6; attempt++) {
    const at = attempt * 500;
    round.advance(at);
    playCorrect(round, at);
    playCorrect(round, at + 1);
  }
  assert.equal(round.score, 70);
  assert.equal(round.maxCombo, 6);
  assert.equal(round.correct, 6);
  assert.equal(round.answered, 6);

  round.advance(3000);
  playWrong(round, 3001);
  assert.equal(round.lives, 2);
  assert.equal(round.combo, 0);
  assert.equal(round.maxCombo, 6);
  assert.equal(round.accuracy, 86);
});

test('input at the question deadline times out and three misses end the round', () => {
  const round = new Round(0, () => 0);
  playCorrect(round, 4000);
  assert.equal(round.outcome.timedOut, true);
  assert.equal(round.lives, 2);
  round.advance(4300);
  playWrong(round, 4500);
  round.advance(4800);
  playWrong(round, 4900);
  assert.equal(round.endReason, 'lives');
  assert.equal(round.lives, 0);
  round.advance(50_000);
  round.answer(0, 59_000);
  assert.equal(round.answered, 3);
});

test('waiting can succeed by timing out or fail by pressing, and preserves color history', () => {
  const { round, remembered } = waitingRound();
  round.advance(36_999);
  assert.equal(round.correct, 1);
  round.answer(0, 37_000);
  assert.equal(round.correct, 2);
  assert.equal(round.score, 20);
  assert.equal(round.lastCorrectColor, remembered);
  assert.equal(round.lives, 3);

  const { round: pressed } = waitingRound();
  playWrong(pressed, 35_500);
  assert.equal(pressed.correct, 1);
  assert.equal(pressed.lives, 2);

  const memory = createQuestion({ level: 3, order: INITIAL_ORDER, lastCorrectColor: remembered, random: () => .99 });
  assert.match(memory.prompt, /最後に正解/);
  assert.deepEqual([...memory.accepted], [remembered]);
});

test('the 60-second deadline truncates unfinished questions and counts those due at 60', () => {
  const { round } = waitingRound(58_800);
  round.advance(59_999);
  assert.equal(round.endReason, null);
  round.answer(0, 60_000);
  assert.equal(round.endReason, 'time');
  assert.equal(round.answered, 1);
  assert.equal(round.lives, 3);

  const { round: due } = waitingRound(58_000);
  due.advance(60_000);
  assert.equal(due.endReason, 'time');
  assert.equal(due.answered, 2);
  assert.equal(due.score, 20);
});

test('a new round resets the timer, order, statistics and reference history', () => {
  const { round } = waitingRound();
  playWrong(round, 36_000);
  const retry = new Round(40_000, () => 0);
  assert.equal(retry.endsAt, 100_000);
  assert.deepEqual(retry.question.order, INITIAL_ORDER);
  assert.equal(retry.question.level, 1);
  assert.equal(retry.lives, 3);
  assert.equal(retry.lastCorrectColor, null);
  assert.equal(retry.score, 0);
  assert.equal(retry.maxCombo, 0);
  assert.equal(retry.answered, 0);
  assert.equal(retry.accuracy, 0);
});

test('rank thresholds include the first score of each rank', () => {
  assert.deepEqual([0, 79, 80, 149, 150, 219, 220, 299, 300].map(rankFor),
    ['D', 'D', 'C', 'C', 'B', 'B', 'A', 'A', 'S']);
});
