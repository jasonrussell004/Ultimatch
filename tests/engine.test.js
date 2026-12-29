import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLORS,
  NUMBERS,
  createDeck,
  colorsMixTo,
  evaluateMatch,
  createSolitaireGame,
  playMove,
  findAllValidMoves,
  getBestHint,
  countRemainingPyramid,
  getActiveHand,
} from '../src/engine.js';

const card = (color, number) => ({ id: `${color}-${number}`, color, number });

test('deck has exactly 48 unique cards (6 colors x 1-8)', () => {
  const deck = createDeck();
  assert.equal(deck.length, 48);
  const ids = new Set(deck.map((c) => c.id));
  assert.equal(ids.size, 48);
  for (const color of COLORS) {
    for (const num of NUMBERS) {
      assert.ok(ids.has(`${color}-${num}`));
    }
  }
});

test('color mixing is strictly additive (primary + primary = secondary)', () => {
  // Valid additive mixes
  assert.equal(colorsMixTo('red', 'yellow', 'orange'), true);
  assert.equal(colorsMixTo('yellow', 'red', 'orange'), true);
  assert.equal(colorsMixTo('yellow', 'blue', 'green'), true);
  assert.equal(colorsMixTo('blue', 'yellow', 'green'), true);
  assert.equal(colorsMixTo('red', 'blue', 'purple'), true);
  assert.equal(colorsMixTo('blue', 'red', 'purple'), true);

  // Invalid: subtractive mixing is NOT allowed (green - yellow != blue)
  assert.equal(colorsMixTo('green', 'yellow', 'blue'), false);
  assert.equal(colorsMixTo('orange', 'red', 'yellow'), false);
  assert.equal(colorsMixTo('purple', 'blue', 'red'), false);

  // Invalid: same color does not count as mixing
  assert.equal(colorsMixTo('orange', 'orange', 'orange'), false);
  assert.equal(colorsMixTo('red', 'red', 'red'), false);
});

test('official rulebook Match Examples for target Orange 5', () => {
  const target = card('orange', 5);

  // Green 5 -> valid number match, not Ultimatch
  const m1 = evaluateMatch([card('green', 5)], target);
  assert.equal(m1.valid, true);
  assert.equal(m1.isUltimatch, false);
  assert.equal(m1.matchType, 'number');

  // Orange 3 -> valid color match, not Ultimatch
  const m2 = evaluateMatch([card('orange', 3)], target);
  assert.equal(m2.valid, true);
  assert.equal(m2.isUltimatch, false);
  assert.equal(m2.matchType, 'color');

  // Red 7 and Purple 2 -> subtraction 7-2=5, not Ultimatch
  const m3 = evaluateMatch([card('red', 7), card('purple', 2)], target);
  assert.equal(m3.valid, true);
  assert.equal(m3.isUltimatch, false);
  assert.equal(m3.matchType, 'subtract');

  // Green 2 and Blue 3 -> addition 2+3=5, not Ultimatch
  const m4 = evaluateMatch([card('green', 2), card('blue', 3)], target);
  assert.equal(m4.valid, true);
  assert.equal(m4.isUltimatch, false);
  assert.equal(m4.matchType, 'add');

  // Red 1 and Yellow 7 -> color mix to Orange, not Ultimatch
  const m5 = evaluateMatch([card('red', 1), card('yellow', 7)], target);
  assert.equal(m5.valid, true);
  assert.equal(m5.isUltimatch, false);
  assert.equal(m5.matchType, 'mix');

  // Orange 1 and Orange 4 -> ULTIMATCH (1+4=5 AND both Orange)
  const m6 = evaluateMatch([card('orange', 1), card('orange', 4)], target);
  assert.equal(m6.valid, true);
  assert.equal(m6.isUltimatch, true);
  assert.equal(m6.matchType, 'ultimatch');

  // Yellow 8 and Red 3 -> ULTIMATCH (8-3=5 AND Yellow+Red=Orange)
  const m7 = evaluateMatch([card('yellow', 8), card('red', 3)], target);
  assert.equal(m7.valid, true);
  assert.equal(m7.isUltimatch, true);
  assert.equal(m7.matchType, 'ultimatch');
});

test('Ultimatch works on primary color targets with 2 cards of same primary color', () => {
  const target = card('blue', 6);
  const addUlti = evaluateMatch([card('blue', 2), card('blue', 4)], target);
  assert.equal(addUlti.valid, true);
  assert.equal(addUlti.isUltimatch, true);

  const subUlti = evaluateMatch([card('blue', 8), card('blue', 2)], target);
  assert.equal(subUlti.valid, true);
  assert.equal(subUlti.isUltimatch, true);

  // Only 1 card matches color + numbers add -> valid number match, NOT Ultimatch
  const partialColor = evaluateMatch([card('blue', 2), card('red', 4)], target);
  assert.equal(partialColor.valid, true);
  assert.equal(partialColor.isUltimatch, false);

  // Two same-color cards whose numbers do NOT add/subtract to target -> invalid 2-card play
  const wasteTwo = evaluateMatch([card('blue', 1), card('blue', 2)], target);
  assert.equal(wasteTwo.valid, false);
  assert.equal(wasteTwo.isUltimatch, false);
});

test('solitaire setup creates 5-row pyramid (15 cards), 13-card hand, 20-card draw pile', () => {
  const state = createSolitaireGame({ rng: () => 0.42 });
  assert.equal(state.rows, 5);
  assert.equal(countRemainingPyramid(state.pyramid), 15);
  assert.equal(getActiveHand(state).length, 13);
  assert.equal(state.drawPile.length, 20);
  assert.equal(state.discardPile.length, 0);

  // Bottom row faceup, rows 0..3 facedown
  for (let r = 0; r < 5; r++) {
    assert.equal(state.pyramid[r].length, r + 1);
    for (const slot of state.pyramid[r]) {
      assert.equal(slot.faceUp, r === 4);
      assert.equal(slot.removed, false);
    }
  }
});

test('removing both overlapping children reveals the parent pyramid card', () => {
  const state = createSolitaireGame({ rng: () => 0.1 });
  // Craft a deterministic 2-row mini pyramid
  const customState = {
    mode: 'solitaire',
    rows: 2,
    pyramid: [
      [{ row: 0, col: 0, card: card('purple', 5), faceUp: false, removed: false }],
      [
        { row: 1, col: 0, card: card('red', 4), faceUp: true, removed: false },
        { row: 1, col: 1, card: card('blue', 6), faceUp: true, removed: false },
      ],
    ],
    players: [
      {
        id: 'solo',
        name: 'Player 1',
        hand: [card('red', 1), card('blue', 2), card('red', 3), card('blue', 8)],
      },
    ],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('green', 1), card('yellow', 2)],
    discardPile: [],
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Remove left child (1,0) -> parent (0,0) still covered by (1,1)
  const s1 = playMove(customState, { handCardIds: ['red-1'], targetRow: 1, targetCol: 0 });
  assert.equal(s1.pyramid[0][0].faceUp, false);
  assert.equal(s1.discardPile.length, 2);

  // Remove right child (1,1) -> parent (0,0) becomes faceup!
  const s2 = playMove(s1, { handCardIds: ['blue-2'], targetRow: 1, targetCol: 1 });
  assert.equal(s2.pyramid[0][0].faceUp, true);
  assert.equal(s2.lastEvent.revealedSlots.length, 1);
  assert.equal(s2.status, 'playing');

  // Match apex (0,0) Purple 5 with Red 3 + Blue 8 (8-3=5 & Red+Blue=Purple -> ULTIMATCH + WIN!)
  const s3 = playMove(s2, { handCardIds: ['red-3', 'blue-8'], targetRow: 0, targetCol: 0 });
  assert.equal(s3.status, 'won');
  assert.equal(s3.ultimatches, 1);
  assert.equal(countRemainingPyramid(s3.pyramid), 0);
});

test('Ultimatch rewards 2 cards to hand and reshuffles discard pile when draw pile empties', () => {
  const customState = {
    mode: 'solitaire',
    rows: 2,
    pyramid: [
      [{ row: 0, col: 0, card: card('green', 7), faceUp: false, removed: false }],
      [
        { row: 1, col: 0, card: card('orange', 5), faceUp: true, removed: false },
        { row: 1, col: 1, card: card('blue', 1), faceUp: true, removed: false },
      ],
    ],
    players: [
      {
        id: 'solo',
        name: 'Player 1',
        // Last 2 cards in hand! Making an Ultimatch should draw 2 cards so player stays alive
        hand: [card('red', 2), card('yellow', 3)],
      },
    ],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('blue', 7)], // Only 1 card left in draw pile!
    discardPile: [card('purple', 4)],
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Red 2 + Yellow 3 -> Orange 5 (ULTIMATCH!)
  const next = playMove(customState, {
    handCardIds: ['red-2', 'yellow-3'],
    targetRow: 1,
    targetCol: 0,
  }, () => 0);

  assert.equal(next.ultimatches, 1);
  assert.equal(next.reshuffles, 1);
  assert.equal(getActiveHand(next).length, 2); // Drew 2 cards!
  assert.equal(next.lastEvent.drawnCards.length, 2);
  assert.equal(next.lastEvent.reshuffled, true);
  // Hand contains blue-7 which matches pyramid (1,1) blue-1 -> still playing!
  assert.equal(next.status, 'playing');
});

test('game ends in loss when no valid match remains', () => {
  const customState = {
    mode: 'solitaire',
    rows: 1,
    pyramid: [
      [
        { row: 0, col: 0, card: card('red', 1), faceUp: true, removed: false },
        { row: 0, col: 1, card: card('blue', 8), faceUp: true, removed: false },
      ],
    ],
    players: [
      {
        id: 'solo',
        name: 'Player 1',
        hand: [card('red', 2), card('green', 3)],
      },
    ],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [],
    discardPile: [],
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Match red-1 with red-2; remaining hand is [green-3], remaining pyramid is [blue-8] -> no match -> loss!
  const next = playMove(customState, { handCardIds: ['red-2'], targetRow: 0, targetCol: 0 });
  assert.equal(next.status, 'lost');
  assert.equal(findAllValidMoves(next).length, 0);
});

test('getBestHint prioritizes Ultimatch over regular matches', () => {
  const customState = {
    mode: 'solitaire',
    rows: 1,
    pyramid: [[{ row: 0, col: 0, card: card('orange', 5), faceUp: true, removed: false }]],
    players: [
      {
        id: 'solo',
        name: 'Player 1',
        hand: [card('green', 5), card('red', 2), card('yellow', 3)],
      },
    ],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('blue', 1), card('blue', 2)],
    discardPile: [],
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  const hint = getBestHint(customState);
  assert.ok(hint);
  assert.equal(hint.evaluation.isUltimatch, true);
  assert.deepEqual(new Set(hint.handCardIds), new Set(['red-2', 'yellow-3']));
});
