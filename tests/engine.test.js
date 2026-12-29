import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLORS,
  NUMBERS,
  createDeck,
  colorsMixTo,
  evaluateMatch,
  createSolitaireGame,
  createMultiplayerGame,
  donateToAltaHand,
  donateToAltaHandForPlayer,
  setTradeOffer,
  executeTrade,
  getPassEligibility,
  passTurn,
  playMove,
  resolveUltimatchReward,
  findAllValidMoves,
  getBestHint,
  countRemainingPyramid,
  getActiveHand,
  sanitizeStateForPlayer,
} from '../src/engine.js';

const card = (color, number) => ({ id: `${color}-${number}`, color, number });

/* ==========================================================================
   Core & Solitaire Tests
   ========================================================================== */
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
  assert.equal(colorsMixTo('red', 'yellow', 'orange'), true);
  assert.equal(colorsMixTo('yellow', 'red', 'orange'), true);
  assert.equal(colorsMixTo('yellow', 'blue', 'green'), true);
  assert.equal(colorsMixTo('blue', 'yellow', 'green'), true);
  assert.equal(colorsMixTo('red', 'blue', 'purple'), true);
  assert.equal(colorsMixTo('blue', 'red', 'purple'), true);

  // Invalid: subtractive mixing is NOT allowed
  assert.equal(colorsMixTo('green', 'yellow', 'blue'), false);
  assert.equal(colorsMixTo('orange', 'red', 'yellow'), false);
  assert.equal(colorsMixTo('purple', 'blue', 'red'), false);
  assert.equal(colorsMixTo('orange', 'orange', 'orange'), false);
});

test('official rulebook Match Examples for target Orange 5', () => {
  const target = card('orange', 5);

  const m1 = evaluateMatch([card('green', 5)], target);
  assert.equal(m1.valid, true);
  assert.equal(m1.isUltimatch, false);
  assert.equal(m1.matchType, 'number');

  const m2 = evaluateMatch([card('orange', 3)], target);
  assert.equal(m2.valid, true);
  assert.equal(m2.isUltimatch, false);
  assert.equal(m2.matchType, 'color');

  const m3 = evaluateMatch([card('red', 7), card('purple', 2)], target);
  assert.equal(m3.valid, true);
  assert.equal(m3.isUltimatch, false);
  assert.equal(m3.matchType, 'subtract');

  const m4 = evaluateMatch([card('green', 2), card('blue', 3)], target);
  assert.equal(m4.valid, true);
  assert.equal(m4.isUltimatch, false);
  assert.equal(m4.matchType, 'add');

  const m5 = evaluateMatch([card('red', 1), card('yellow', 7)], target);
  assert.equal(m5.valid, true);
  assert.equal(m5.isUltimatch, false);
  assert.equal(m5.matchType, 'mix');

  const m6 = evaluateMatch([card('orange', 1), card('orange', 4)], target);
  assert.equal(m6.valid, true);
  assert.equal(m6.isUltimatch, true);
  assert.equal(m6.matchType, 'ultimatch');

  const m7 = evaluateMatch([card('yellow', 8), card('red', 3)], target);
  assert.equal(m7.valid, true);
  assert.equal(m7.isUltimatch, true);
  assert.equal(m7.matchType, 'ultimatch');
});

test('Ultimatch works on primary color targets with 2 cards of same primary color', () => {
  const target = card('blue', 6);
  assert.equal(evaluateMatch([card('blue', 2), card('blue', 4)], target).isUltimatch, true);
  assert.equal(evaluateMatch([card('blue', 8), card('blue', 2)], target).isUltimatch, true);
  assert.equal(evaluateMatch([card('blue', 2), card('red', 4)], target).isUltimatch, false);
  assert.equal(evaluateMatch([card('blue', 1), card('blue', 2)], target).valid, false);
});

test('solitaire setup creates 5-row pyramid (15 cards), 13-card hand, 20-card draw pile', () => {
  const state = createSolitaireGame({ rng: () => 0.42 });
  assert.equal(state.rows, 5);
  assert.equal(countRemainingPyramid(state.pyramid), 15);
  assert.equal(getActiveHand(state).length, 13);
  assert.equal(state.drawPile.length, 20);
  assert.equal(state.discardPile.length, 0);

  for (let r = 0; r < 5; r++) {
    assert.equal(state.pyramid[r].length, r + 1);
    for (const slot of state.pyramid[r]) {
      assert.equal(slot.faceUp, r === 4);
      assert.equal(slot.removed, false);
    }
  }
});

test('removing both overlapping children reveals the parent pyramid card', () => {
  const customState = {
    mode: 'solitaire',
    phase: 'playing',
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
    rules: { keepBothUltimatchInHand: true },
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  const s1 = playMove(customState, { handCardIds: ['red-1'], targetRow: 1, targetCol: 0 });
  assert.equal(s1.pyramid[0][0].faceUp, false);

  const s2 = playMove(s1, { handCardIds: ['blue-2'], targetRow: 1, targetCol: 1 });
  assert.equal(s2.pyramid[0][0].faceUp, true);
  assert.equal(s2.lastEvent.revealedSlots.length, 1);

  const s3 = playMove(s2, { handCardIds: ['red-3', 'blue-8'], targetRow: 0, targetCol: 0 });
  assert.equal(s3.status, 'won');
  assert.equal(s3.ultimatches, 1);
});

test('Ultimatch rewards 2 cards to hand and reshuffles discard pile when draw pile empties', () => {
  const customState = {
    mode: 'solitaire',
    phase: 'playing',
    rows: 2,
    pyramid: [
      [{ row: 0, col: 0, card: card('green', 7), faceUp: false, removed: false }],
      [
        { row: 1, col: 0, card: card('orange', 5), faceUp: true, removed: false },
        { row: 1, col: 1, card: card('blue', 1), faceUp: true, removed: false },
      ],
    ],
    players: [{ id: 'solo', name: 'Player 1', hand: [card('red', 2), card('yellow', 3)] }],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('blue', 7)],
    discardPile: [card('purple', 4)],
    rules: { keepBothUltimatchInHand: true },
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  const next = playMove(
    customState,
    { handCardIds: ['red-2', 'yellow-3'], targetRow: 1, targetCol: 0 },
    () => 0
  );
  assert.equal(next.ultimatches, 1);
  assert.equal(next.reshuffles, 1);
  assert.equal(getActiveHand(next).length, 2);
  assert.equal(next.status, 'playing');
});

test('solitaire ends in loss when no valid match remains', () => {
  const customState = {
    mode: 'solitaire',
    phase: 'playing',
    rows: 1,
    pyramid: [
      [
        { row: 0, col: 0, card: card('red', 1), faceUp: true, removed: false },
        { row: 0, col: 1, card: card('blue', 8), faceUp: true, removed: false },
      ],
    ],
    players: [{ id: 'solo', name: 'Player 1', hand: [card('red', 2), card('green', 3)] }],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [],
    discardPile: [],
    rules: { keepBothUltimatchInHand: true },
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  const next = playMove(customState, { handCardIds: ['red-2'], targetRow: 0, targetCol: 0 });
  assert.equal(next.status, 'lost');
  assert.equal(findAllValidMoves(next).length, 0);
});

test('getBestHint prioritizes Ultimatch over regular matches', () => {
  const customState = {
    mode: 'solitaire',
    phase: 'playing',
    rows: 1,
    pyramid: [[{ row: 0, col: 0, card: card('orange', 5), faceUp: true, removed: false }]],
    players: [{ id: 'solo', name: 'Player 1', hand: [card('green', 5), card('red', 2), card('yellow', 3)] }],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('blue', 1), card('blue', 2)],
    discardPile: [],
    rules: { keepBothUltimatchInHand: true },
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

/* ==========================================================================
   Multiplayer (2–5 Players Cooperative) Tests
   ========================================================================== */
test('multiplayer setup deals exact pyramid rows and hand counts for 2-5 players', () => {
  const expected = [
    { count: 2, rows: 5, pyr: 15, hand: 6, draw: 21 },
    { count: 3, rows: 5, pyr: 15, hand: 4, draw: 21 },
    { count: 4, rows: 6, pyr: 21, hand: 5, draw: 7 },
    { count: 5, rows: 6, pyr: 21, hand: 4, draw: 7 },
  ];

  for (const cfg of expected) {
    const s = createMultiplayerGame({ playerCount: cfg.count, rng: () => 0.3 });
    assert.equal(s.mode, 'multiplayer');
    assert.equal(s.phase, 'donate');
    assert.equal(s.rows, cfg.rows);
    assert.equal(countRemainingPyramid(s.pyramid), cfg.pyr);
    assert.equal(s.players.length, cfg.count);
    for (const p of s.players) {
      assert.equal(p.hand.length, cfg.hand);
    }
    assert.equal(s.drawPile.length, cfg.draw);
  }
});

test('alta-hand donation flips cards, adds 1 draw card in 2-3p, and selects highest donor (tie -> lowest index)', () => {
  // Craft 3-player state in donate phase where P1 donates 7, P2 donates 8, P3 donates 8 -> P2 wins tie!
  const s0 = createMultiplayerGame({ playerCount: 3, playerNames: ['Alice', 'Bob', 'Cara'], rng: () => 0.25 });
  s0.players[0].hand[0] = card('red', 7);
  s0.players[1].hand[0] = card('blue', 8);
  s0.players[2].hand[0] = card('green', 8);

  const drawBefore = s0.drawPile.length;
  const s1 = donateToAltaHand(s0, 'red-7');
  assert.equal(s1.phase, 'donate');
  assert.equal(s1.donatePlayerIndex, 1);

  const s2 = donateToAltaHand(s1, 'blue-8');
  assert.equal(s2.phase, 'donate');
  assert.equal(s2.donatePlayerIndex, 2);

  const s3 = donateToAltaHand(s2, 'green-8');
  assert.equal(s3.phase, 'playing');
  // 3 donated + 1 drawn from deck (for 2-3p) = 4 cards in alta-hand
  assert.equal(s3.altaHand.length, 4);
  assert.equal(s3.drawPile.length, drawBefore - 1);
  // Bob (index 1) and Cara (index 2) tied with 8 -> Bob (index 1, closest to dealer's left) starts!
  assert.equal(s3.currentPlayerIndex, 1);
  assert.equal(s3.lastEvent.type, 'alta-reveal');
  assert.equal(s3.lastEvent.startingPlayerIndex, 1);
});

test('4-player alta-hand does not draw extra card by default, and difficulty modifiers work', () => {
  // Standard 4-player: 4 donated, 0 bonus drawn
  const std = createMultiplayerGame({ playerCount: 4, rng: () => 0.1 });
  let cur = std;
  for (let i = 0; i < 4; i++) {
    cur = donateToAltaHand(cur, cur.players[i].hand[0].id);
  }
  assert.equal(cur.phase, 'playing');
  assert.equal(cur.altaHand.length, 4);
  assert.equal(cur.drawPile.length, 7);

  // Harder: removeOneStartingAlta -> 3 cards left in alta-hand, 1 in discard
  const hard = createMultiplayerGame({
    playerCount: 4,
    rules: { removeOneStartingAlta: true },
    rng: () => 0.1,
  });
  let curHard = hard;
  for (let i = 0; i < 4; i++) {
    curHard = donateToAltaHand(curHard, curHard.players[i].hand[0].id, () => 0);
  }
  assert.equal(curHard.altaHand.length, 3);
  assert.equal(curHard.discardPile.length, 1);
});

test('silent trading swaps facedown cards and supports empty-hand gifts', () => {
  const state = {
    mode: 'multiplayer',
    phase: 'playing',
    rows: 1,
    pyramid: [[{ row: 0, col: 0, card: card('orange', 5), faceUp: true, removed: false }]],
    players: [
      { id: 'p1', name: 'Alice', hand: [card('blue', 1), card('green', 2)] },
      { id: 'p2', name: 'Bob', hand: [card('red', 3), card('yellow', 4)] },
      { id: 'p3', name: 'Cara', hand: [] },
    ],
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile: [card('purple', 6)],
    discardPile: [],
    rules: { maxTradesPerTurn: 2, keepBothUltimatchInHand: false },
    tradesUsedThisTurn: 0,
    tradeOffers: {},
    consecutivePasses: 0,
    passedStreakIndices: [],
    pendingUltimatchReward: null,
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Bob places facedown offer of red-3
  const offered = setTradeOffer(state, 1, 'red-3');
  assert.equal(offered.tradeOffers[1], 'red-3');

  // Alice trades blue-1 for Bob's offered card
  const traded = executeTrade(offered, { partnerIndex: 1, giveCardId: 'blue-1' });
  assert.equal(traded.tradesUsedThisTurn, 1);
  assert.ok(traded.players[0].hand.some((c) => c.id === 'red-3'));
  assert.ok(!traded.players[0].hand.some((c) => c.id === 'blue-1'));
  assert.ok(traded.players[1].hand.some((c) => c.id === 'blue-1'));
  assert.ok(!traded.players[1].hand.some((c) => c.id === 'red-3'));

  // With maxTradesPerTurn: 2, Alice can also give green-2 to empty-handed Cara!
  const gifted = executeTrade(traded, { partnerIndex: 2, giveCardId: 'green-2' });
  assert.equal(gifted.tradesUsedThisTurn, 2);
  assert.equal(gifted.players[2].hand.length, 1);
  assert.equal(gifted.players[2].hand[0].id, 'green-2');

  // Third trade fails
  assert.throws(() => executeTrade(gifted, { partnerIndex: 1, giveCardId: 'red-3', receiveCardId: 'yellow-4' }));
});

test('multiplayer match combines hand + alta-hand and Ultimatch lets player split 2 reward cards', () => {
  const state = {
    mode: 'multiplayer',
    phase: 'playing',
    rows: 2,
    pyramid: [
      [{ row: 0, col: 0, card: card('blue', 7), faceUp: false, removed: false }],
      [
        { row: 1, col: 0, card: card('orange', 5), faceUp: true, removed: false },
        { row: 1, col: 1, card: card('green', 2), faceUp: true, removed: false },
      ],
    ],
    players: [
      { id: 'p1', name: 'Alice', hand: [card('red', 2)] },
      { id: 'p2', name: 'Bob', hand: [card('purple', 8)] },
    ],
    currentPlayerIndex: 0,
    altaHand: [card('yellow', 3)],
    drawPile: [card('blue', 4), card('green', 6)],
    discardPile: [],
    rules: { maxTradesPerTurn: 1, keepBothUltimatchInHand: false },
    tradesUsedThisTurn: 0,
    tradeOffers: {},
    consecutivePasses: 1,
    passedStreakIndices: [1],
    pendingUltimatchReward: null,
    turn: 2,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Alice plays Red 2 (hand) + Yellow 3 (alta) -> Orange 5 (ULTIMATCH!)
  const pending = playMove(state, {
    handCardIds: ['red-2'],
    altaCardIds: ['yellow-3'],
    targetRow: 1,
    targetCol: 0,
  });

  assert.equal(pending.phase, 'ultimatch-reward');
  assert.equal(pending.consecutivePasses, 0);
  assert.equal(pending.altaHand.length, 0);
  assert.equal(pending.pendingUltimatchReward.cards.length, 2);
  assert.equal(pending.currentPlayerIndex, 0); // Still Alice until she chooses!

  // Alice keeps Blue 4 in her hand -> Green 6 goes faceup to alta-hand -> Bob's turn!
  const resolved = resolveUltimatchReward(pending, 'blue-4');
  assert.equal(resolved.phase, 'playing');
  assert.equal(resolved.currentPlayerIndex, 1);
  assert.ok(resolved.players[0].hand.some((c) => c.id === 'blue-4'));
  assert.ok(resolved.altaHand.some((c) => c.id === 'green-6'));
});

test('multiplayer passing enforces alta-only exception and consecutive-pass team loss', () => {
  const base = {
    mode: 'multiplayer',
    phase: 'playing',
    rows: 1,
    pyramid: [[{ row: 0, col: 0, card: card('red', 7), faceUp: true, removed: false }]],
    players: [
      { id: 'p1', name: 'Alice', hand: [card('blue', 1)] }, // No hand match, but alta has Red 2!
      { id: 'p2', name: 'Bob', hand: [card('green', 3)] }, // No hand match
    ],
    currentPlayerIndex: 0,
    altaHand: [card('red', 2)],
    drawPile: [card('purple', 4), card('yellow', 5)],
    discardPile: [],
    rules: { maxTradesPerTurn: 1, keepBothUltimatchInHand: false },
    tradesUsedThisTurn: 0,
    tradeOffers: {},
    consecutivePasses: 0,
    passedStreakIndices: [],
    pendingUltimatchReward: null,
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing',
    lastEvent: null,
  };

  // Alice's only available match is Red 2 from alta-hand -> MAY pass!
  const eligA = getPassEligibility(base);
  assert.equal(eligA.canPass, true);
  assert.equal(eligA.mustPass, false);
  assert.equal(eligA.hasAltaOnlyMatch, true);

  // If Alice had Blue 5 (Blue 5 + Red 2 = 7 using 1 hand + 1 alta), she CANNOT pass!
  const withHandCombo = structuredClone(base);
  withHandCombo.players[0].hand.push(card('blue', 5));
  assert.equal(getPassEligibility(withHandCombo).canPass, false);

  // Alice passes -> draws Purple 4, consecutivePasses = 1, Bob's turn
  const afterA = passTurn(base);
  assert.equal(afterA.status, 'playing');
  assert.equal(afterA.consecutivePasses, 1);
  assert.equal(afterA.players[0].hand.length, 2);
  assert.equal(afterA.currentPlayerIndex, 1);

  // Bob also passes -> consecutivePasses = 2 === players.length -> TEAM LOSS!
  const afterB = passTurn(afterA);
  assert.equal(afterB.status, 'lost');
  assert.equal(afterB.phase, 'finished');
  assert.equal(afterB.consecutivePasses, 2);
});

test('simultaneous online donations accept players in any order and resolve once all donate', () => {
  const s0 = createMultiplayerGame({
    playerCount: 3,
    playerNames: ['Maya', 'Sam', 'Alex'],
    playerIds: ['u-maya', 'u-sam', 'u-alex'],
    rng: () => 0.2,
  });
  s0.players[0].hand[0] = card('red', 4);
  s0.players[1].hand[0] = card('blue', 8);
  s0.players[2].hand[0] = card('green', 6);

  // Alex (index 2) donates first, then Maya (index 0), then Sam (index 1)!
  const s1 = donateToAltaHandForPlayer(s0, 2, 'green-6');
  assert.equal(s1.phase, 'donate');
  assert.equal(s1.pendingDonations.length, 1);
  // Duplicate donation by Alex throws
  assert.throws(() => donateToAltaHandForPlayer(s1, 2, s1.players[2].hand[0].id));

  const s2 = donateToAltaHandForPlayer(s1, 0, 'red-4');
  assert.equal(s2.phase, 'donate');
  assert.equal(s2.pendingDonations.length, 2);

  const s3 = donateToAltaHandForPlayer(s2, 1, 'blue-8');
  assert.equal(s3.phase, 'playing');
  assert.equal(s3.altaHand.length, 4); // 3 donated + 1 draw card for 3p
  assert.equal(s3.currentPlayerIndex, 1); // Sam donated highest (8)
});

test('trade offers record optional non-verbal vibes and clear on trade or match', () => {
  const s0 = createMultiplayerGame({ playerCount: 2, rng: () => 0.2 });
  let s = donateToAltaHandForPlayer(s0, 0, s0.players[0].hand[0].id);
  s = donateToAltaHandForPlayer(s, 1, s.players[1].hand[0].id);

  const activeIdx = s.currentPlayerIndex;
  const mateIdx = activeIdx === 0 ? 1 : 0;
  const mateCard = s.players[mateIdx].hand[0];

  const offered = setTradeOffer(s, mateIdx, mateCard.id, 'strong');
  assert.equal(offered.tradeOffers[mateIdx], mateCard.id);
  assert.equal(offered.tradeOfferVibes[mateIdx], 'strong');

  const traded = executeTrade(offered, {
    partnerIndex: mateIdx,
    giveCardId: offered.players[activeIdx].hand[0].id,
  });
  assert.equal(traded.tradeOffers[mateIdx], undefined);
  assert.equal(traded.tradeOfferVibes[mateIdx], undefined);
});

test('sanitizeStateForPlayer hides other hands, facedown pyramid cards, draw pile, and facedown offers', () => {
  const s0 = createMultiplayerGame({ playerCount: 2, rng: () => 0.2 });
  let s = donateToAltaHandForPlayer(s0, 0, s0.players[0].hand[0].id);
  s = donateToAltaHandForPlayer(s, 1, s.players[1].hand[0].id);

  const activeIdx = s.currentPlayerIndex;
  const mateIdx = activeIdx === 0 ? 1 : 0;
  const mateCard = s.players[mateIdx].hand[0];
  s = setTradeOffer(s, mateIdx, mateCard.id, 'helpful');

  const activeView = sanitizeStateForPlayer(s, activeIdx);
  // Active player sees their own hand, but NOT teammate's hand
  assert.ok(activeView.players[activeIdx].hand.every((c) => c && c.id));
  assert.ok(activeView.players[mateIdx].hand.every((c) => c === null));
  assert.equal(activeView.players[mateIdx].hand.length, s.players[mateIdx].hand.length);
  // Active player sees facedown offer exists + vibe, but NOT which card it is
  assert.equal(activeView.tradeOffers[mateIdx], true);
  assert.equal(activeView.tradeOfferVibes[mateIdx], 'helpful');
  // Facedown pyramid cards & draw pile are hidden
  assert.equal(activeView.pyramid[0][0].card, null);
  assert.ok(activeView.pyramid[4][0].card && activeView.pyramid[4][0].card.id);
  assert.ok(activeView.drawPile.every((c) => c === null));
  assert.equal(activeView.drawPile.length, s.drawPile.length);

  // Teammate sees their own offered cardId so UI highlights which card they offered
  const mateView = sanitizeStateForPlayer(s, mateIdx);
  assert.equal(mateView.tradeOffers[mateIdx], mateCard.id);
});

