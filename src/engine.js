/**
 * Ultimatch Core Game Engine (Solitaire + extensible for Multiplayer)
 *
 * Implements the official Fireside Games Ultimatch rules:
 * - 48 unique cards: 6 colors (Red, Orange, Yellow, Green, Blue, Purple) x numbers 1-8
 * - 5-row pyramid (15 cards) for 1-3 players; bottom row faceup, upper rows facedown
 * - Solitaire: 13-card hand, 20-card draw pile, no alta-hand, no trading, no passing
 * - 1-card match: same number OR same color
 * - 2-card match: numbers add to target, numbers subtract to target, OR two primary colors
 *   additively mix to target's secondary color (Red+Yellow=Orange, Yellow+Blue=Green, Red+Blue=Purple)
 * - Ultimatch: 2 cards match BOTH number (add/subtract) AND color (both same color as target,
 *   OR two primary colors mixing to target's secondary color) -> draw 2 cards (keep both in solitaire)
 * - Draw pile exhaustion: reshuffle discard pile into new draw pile
 */

export const COLORS = Object.freeze([
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
]);

export const COLOR_META = Object.freeze({
  red: {
    id: 'red',
    name: 'Red',
    type: 'primary',
    order: 0,
    symbol: 'square',
    mixFrom: null,
  },
  orange: {
    id: 'orange',
    name: 'Orange',
    type: 'secondary',
    order: 1,
    symbol: 'diamond',
    mixFrom: ['red', 'yellow'],
  },
  yellow: {
    id: 'yellow',
    name: 'Yellow',
    type: 'primary',
    order: 2,
    symbol: 'triangle',
    mixFrom: null,
  },
  green: {
    id: 'green',
    name: 'Green',
    type: 'secondary',
    order: 3,
    symbol: 'hexagon',
    mixFrom: ['yellow', 'blue'],
  },
  blue: {
    id: 'blue',
    name: 'Blue',
    type: 'primary',
    order: 4,
    symbol: 'circle',
    mixFrom: null,
  },
  purple: {
    id: 'purple',
    name: 'Purple',
    type: 'secondary',
    order: 5,
    symbol: 'star',
    mixFrom: ['red', 'blue'],
  },
});

export const NUMBERS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * Create the canonical 48-card Ultimatch deck (no duplicates).
 */
export function createDeck() {
  const deck = [];
  for (const color of COLORS) {
    for (const number of NUMBERS) {
      deck.push({
        id: `${color}-${number}`,
        color,
        number,
      });
    }
  }
  return deck;
}

/**
 * Fisher-Yates shuffle returning a new array.
 * Accepts an optional RNG function () => [0, 1) for deterministic testing.
 */
export function shuffle(cards, rng = Math.random) {
  const arr = cards.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Check if two primary colors mix additively to form targetColor.
 * Color mixing is strictly additive (primary + primary -> secondary).
 */
export function colorsMixTo(colorA, colorB, targetColor) {
  const meta = COLOR_META[targetColor];
  if (!meta || !meta.mixFrom) return false;
  const [p1, p2] = meta.mixFrom;
  return (colorA === p1 && colorB === p2) || (colorA === p2 && colorB === p1);
}

/**
 * Evaluate whether 1 or 2 hand cards validly match a target pyramid card,
 * and whether the play qualifies as an ULTIMATCH.
 *
 * @param {Array<{id:string, color:string, number:number}>} playedCards
 * @param {{id:string, color:string, number:number}} targetCard
 * @returns {{
 *   valid: boolean,
 *   isUltimatch: boolean,
 *   numberMatch: boolean,
 *   colorMatch: boolean,
 *   matchType: 'none'|'number'|'color'|'add'|'subtract'|'mix'|'ultimatch',
 *   summary: string,
 *   reason: string
 * }}
 */
export function evaluateMatch(playedCards, targetCard) {
  if (!targetCard || !Array.isArray(playedCards) || playedCards.length === 0 || playedCards.length > 2) {
    return {
      valid: false,
      isUltimatch: false,
      numberMatch: false,
      colorMatch: false,
      matchType: 'none',
      summary: '',
      reason: 'Select 1 or 2 cards from your hand and a faceup pyramid card.',
    };
  }

  const targetColorName = COLOR_META[targetCard.color].name;

  if (playedCards.length === 1) {
    const c1 = playedCards[0];
    const sameNumber = c1.number === targetCard.number;
    const sameColor = c1.color === targetCard.color;
    const valid = sameNumber || sameColor;
    // With 48 unique cards, sameNumber && sameColor never occurs in a standard deck,
    // but we preserve the general rule definition.
    const isUltimatch = sameNumber && sameColor;

    if (!valid) {
      return {
        valid: false,
        isUltimatch: false,
        numberMatch: false,
        colorMatch: false,
        matchType: 'none',
        summary: '',
        reason: `${COLOR_META[c1.color].name} ${c1.number} does not match ${targetColorName} or ${targetCard.number}. Add a 2nd card to combine!`,
      };
    }

    if (isUltimatch) {
      return {
        valid: true,
        isUltimatch: true,
        numberMatch: true,
        colorMatch: true,
        matchType: 'ultimatch',
        summary: `Exact match: ${targetColorName} ${targetCard.number}`,
        reason: 'Matches both color and number!',
      };
    }

    if (sameNumber) {
      return {
        valid: true,
        isUltimatch: false,
        numberMatch: true,
        colorMatch: false,
        matchType: 'number',
        summary: `Number match (${targetCard.number})`,
        reason: `Matches number ${targetCard.number}.`,
      };
    }

    return {
      valid: true,
      isUltimatch: false,
      numberMatch: false,
      colorMatch: true,
      matchType: 'color',
      summary: `Color match (${targetColorName})`,
      reason: `Matches color ${targetColorName}.`,
    };
  }

  // Two cards played
  const [c1, c2] = playedCards;
  if (c1.id === c2.id) {
    return {
      valid: false,
      isUltimatch: false,
      numberMatch: false,
      colorMatch: false,
      matchType: 'none',
      summary: '',
      reason: 'Cannot play the same card twice.',
    };
  }

  const sum = c1.number + c2.number;
  const high = Math.max(c1.number, c2.number);
  const low = Math.min(c1.number, c2.number);
  const diff = high - low;

  const isAdd = sum === targetCard.number;
  const isSub = diff === targetCard.number;
  const numberMatch = isAdd || isSub;

  const sameColorBoth = c1.color === targetCard.color && c2.color === targetCard.color;
  const isMix = colorsMixTo(c1.color, c2.color, targetCard.color);
  const colorMatch = sameColorBoth || isMix;

  const isUltimatch = numberMatch && colorMatch;
  // Per official rules: 2 cards match via addition, subtraction, or additive primary color mixing.
  // (Same-color pairs only form a 2-card play when they also match the number for an Ultimatch.)
  const valid = numberMatch || isMix;

  if (!valid) {
    const numHint = `${c1.number}+${c2.number}=${sum}, ${high}−${low}=${diff} (need ${targetCard.number})`;
    const targetMeta = COLOR_META[targetCard.color];
    const mixHint = targetMeta.mixFrom
      ? `${COLOR_META[targetMeta.mixFrom[0]].name} + ${COLOR_META[targetMeta.mixFrom[1]].name} = ${targetColorName}`
      : `${targetColorName} is a primary color (cannot be mixed)`;
    return {
      valid: false,
      isUltimatch: false,
      numberMatch: false,
      colorMatch,
      matchType: 'none',
      summary: '',
      reason: `No match: ${numHint} · ${mixHint}.`,
    };
  }

  const numExpr = isAdd
    ? `${c1.number} + ${c2.number} = ${targetCard.number}`
    : isSub
      ? `${high} − ${low} = ${targetCard.number}`
      : '';

  const colorExpr = isMix
    ? `${COLOR_META[c1.color].name} + ${COLOR_META[c2.color].name} = ${targetColorName}`
    : sameColorBoth
      ? `Both ${targetColorName}`
      : '';

  if (isUltimatch) {
    return {
      valid: true,
      isUltimatch: true,
      numberMatch: true,
      colorMatch: true,
      matchType: 'ultimatch',
      summary: `${numExpr} & ${colorExpr}`,
      reason: `ULTIMATCH! ${numExpr} and ${colorExpr} (+2 cards!)`,
    };
  }

  if (numberMatch) {
    return {
      valid: true,
      isUltimatch: false,
      numberMatch: true,
      colorMatch: false,
      matchType: isAdd ? 'add' : 'subtract',
      summary: numExpr,
      reason: isAdd ? `Addition match: ${numExpr}.` : `Subtraction match: ${numExpr}.`,
    };
  }

  return {
    valid: true,
    isUltimatch: false,
    numberMatch: false,
    colorMatch: true,
    matchType: 'mix',
    summary: colorExpr,
    reason: `Color mix match: ${colorExpr}.`,
  };
}

/**
 * Determine whether a pyramid slot (row, col) is uncovered (no cards remaining directly beneath it).
 */
export function isSlotUncovered(pyramid, row, col) {
  const slot = pyramid[row]?.[col];
  if (!slot || slot.removed) return false;
  if (row === pyramid.length - 1) return true;
  const leftChild = pyramid[row + 1]?.[col];
  const rightChild = pyramid[row + 1]?.[col + 1];
  return Boolean(leftChild?.removed && rightChild?.removed);
}

/**
 * Count remaining (not removed) cards in the pyramid.
 */
export function countRemainingPyramid(pyramid) {
  let count = 0;
  for (const row of pyramid) {
    for (const slot of row) {
      if (!slot.removed) count++;
    }
  }
  return count;
}

/**
 * Return all currently faceup (active, playable) pyramid slots.
 */
export function getPlayablePyramidSlots(pyramid) {
  const slots = [];
  for (const row of pyramid) {
    for (const slot of row) {
      if (!slot.removed && slot.faceUp) {
        slots.push(slot);
      }
    }
  }
  return slots;
}

/**
 * Create a new Solitaire game state.
 * Structured with `players` and `altaHand` so future multiplayer modes integrate cleanly.
 */
export function createSolitaireGame(options = {}) {
  const { rng = Math.random, rows = 5, handSize = 13 } = options;
  const deck = shuffle(createDeck(), rng);

  let cursor = 0;
  const pyramid = [];
  for (let r = 0; r < rows; r++) {
    const rowSlots = [];
    for (let c = 0; c <= r; c++) {
      rowSlots.push({
        row: r,
        col: c,
        card: deck[cursor++],
        faceUp: r === rows - 1,
        removed: false,
      });
    }
    pyramid.push(rowSlots);
  }

  const hand = deck.slice(cursor, cursor + handSize);
  cursor += handSize;

  const drawPile = deck.slice(cursor);

  const state = {
    mode: 'solitaire',
    rows,
    pyramid,
    players: [
      {
        id: 'solo',
        name: 'Player 1',
        hand,
      },
    ],
    currentPlayerIndex: 0,
    altaHand: [], // Unused in solitaire; ready for 2-5 player mode
    drawPile,
    discardPile: [],
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing', // 'playing' | 'won' | 'lost'
    lastEvent: null,
  };

  // Edge case check: could initial deal immediately have zero matches? (astronomically unlikely with 13 cards & 5 targets, but verify!)
  if (findAllValidMoves(state).length === 0) {
    state.status = 'lost';
  }

  return state;
}

/**
 * Deep clone a game state for immutable history / undo snapshots.
 */
export function cloneState(state) {
  return structuredClone(state);
}

/**
 * Helper to get the active player's hand.
 */
export function getActiveHand(state) {
  return state.players[state.currentPlayerIndex].hand;
}

/**
 * Sort a hand of cards either by 'color' (rainbow order, then number) or by 'number' (1-8, then rainbow order).
 */
export function sortHandCards(hand, sortBy = 'color') {
  return hand.slice().sort((a, b) => {
    if (sortBy === 'number') {
      if (a.number !== b.number) return a.number - b.number;
      return COLOR_META[a.color].order - COLOR_META[b.color].order;
    }
    const colorDiff = COLOR_META[a.color].order - COLOR_META[b.color].order;
    if (colorDiff !== 0) return colorDiff;
    return a.number - b.number;
  });
}

/**
 * Draw `count` cards from drawPile, automatically reshuffling discardPile into drawPile
 * whenever drawPile runs out.
 */
function drawCardsFromDeck(state, count, rng = Math.random) {
  const drawn = [];
  let reshuffled = false;

  for (let i = 0; i < count; i++) {
    if (state.drawPile.length === 0) {
      if (state.discardPile.length === 0) break;
      state.drawPile = shuffle(state.discardPile, rng);
      state.discardPile = [];
      state.reshuffles += 1;
      reshuffled = true;
    }
    const card = state.drawPile.shift();
    if (card) drawn.push(card);
  }

  return { drawn, reshuffled };
}

/**
 * Execute a move in Solitaire mode.
 * Returns a new state object (does not mutate input state) along with move metadata.
 *
 * @param {object} currentState
 * @param {{ handCardIds: string[], targetRow: number, targetCol: number }} move
 * @param {Function} [rng]
 */
export function playMove(currentState, move, rng = Math.random) {
  if (currentState.status !== 'playing') {
    throw new Error('Game is already finished.');
  }

  const next = cloneState(currentState);
  const player = next.players[next.currentPlayerIndex];
  const slot = next.pyramid[move.targetRow]?.[move.targetCol];

  if (!slot || slot.removed || !slot.faceUp) {
    throw new Error('Selected pyramid card is not available to match.');
  }

  const playedCards = move.handCardIds.map((id) => {
    const found = player.hand.find((c) => c.id === id);
    if (!found) throw new Error(`Card ${id} is not in hand.`);
    return found;
  });

  const evaluation = evaluateMatch(playedCards, slot.card);
  if (!evaluation.valid) {
    throw new Error(evaluation.reason || 'Invalid match.');
  }

  // Step 2: Remove matched cards -> place played cards & matched pyramid card faceup in discard pile
  const playedIdSet = new Set(move.handCardIds);
  player.hand = player.hand.filter((c) => !playedIdSet.has(c.id));
  slot.removed = true;
  next.discardPile.push(...playedCards, slot.card);

  // Step 3: Reveal pyramid cards that are no longer overlapped
  const revealedSlots = [];
  for (let r = next.pyramid.length - 2; r >= 0; r--) {
    for (let c = 0; c < next.pyramid[r].length; c++) {
      const candidate = next.pyramid[r][c];
      if (!candidate.removed && !candidate.faceUp && isSlotUncovered(next.pyramid, r, c)) {
        candidate.faceUp = true;
        revealedSlots.push({ row: r, col: c, card: candidate.card });
      }
    }
  }

  // Check win condition immediately after clearing the last pyramid card
  const remainingPyramid = countRemainingPyramid(next.pyramid);
  let drawnCards = [];
  let reshuffled = false;

  if (remainingPyramid === 0) {
    if (evaluation.isUltimatch) {
      next.ultimatches += 1;
    }
    next.status = 'won';
    next.lastEvent = {
      type: evaluation.isUltimatch ? 'ultimatch' : 'match',
      playedCards,
      targetCard: slot.card,
      targetPos: { row: slot.row, col: slot.col },
      evaluation,
      revealedSlots,
      drawnCards,
      reshuffled,
      turn: next.turn,
    };
    return next;
  }

  // Step 4: Get Ultimatch rewards (keep both cards in hand in solo mode)
  if (evaluation.isUltimatch) {
    next.ultimatches += 1;
    const reward = drawCardsFromDeck(next, 2, rng);
    drawnCards = reward.drawn;
    reshuffled = reward.reshuffled;
    player.hand.push(...drawnCards);
  }

  next.turn += 1;

  // Check loss condition: in Solitaire, if you cannot make a match on your next turn, you lose
  const availableMoves = findAllValidMoves(next);
  if (availableMoves.length === 0) {
    next.status = 'lost';
  }

  next.lastEvent = {
    type: evaluation.isUltimatch ? 'ultimatch' : 'match',
    playedCards,
    targetCard: slot.card,
    targetPos: { row: slot.row, col: slot.col },
    evaluation,
    revealedSlots,
    drawnCards,
    reshuffled,
    turn: currentState.turn,
  };

  return next;
}

/**
 * Find every valid 1-card and 2-card move for the current player.
 */
export function findAllValidMoves(state) {
  const hand = getActiveHand(state);
  const targets = getPlayablePyramidSlots(state.pyramid);
  const moves = [];

  for (const slot of targets) {
    // 1-card moves
    for (let i = 0; i < hand.length; i++) {
      const eval1 = evaluateMatch([hand[i]], slot.card);
      if (eval1.valid) {
        moves.push({
          handCardIds: [hand[i].id],
          playedCards: [hand[i]],
          targetRow: slot.row,
          targetCol: slot.col,
          targetCard: slot.card,
          evaluation: eval1,
        });
      }
    }

    // 2-card moves
    for (let i = 0; i < hand.length; i++) {
      for (let j = i + 1; j < hand.length; j++) {
        const eval2 = evaluateMatch([hand[i], hand[j]], slot.card);
        if (eval2.valid) {
          moves.push({
            handCardIds: [hand[i].id, hand[j].id],
            playedCards: [hand[i], hand[j]],
            targetRow: slot.row,
            targetCol: slot.col,
            targetCard: slot.card,
            evaluation: eval2,
          });
        }
      }
    }
  }

  return moves;
}

/**
 * Compute how many facedown cards above (row, col) would be revealed if this slot is removed.
 */
function countImmediateReveals(pyramid, row, col) {
  if (row === 0) return 0;
  let reveals = 0;
  // Left parent is (row - 1, col - 1), whose other child is (row, col - 1)
  if (col - 1 >= 0) {
    const parent = pyramid[row - 1][col - 1];
    const sibling = pyramid[row][col - 1];
    if (parent && !parent.removed && !parent.faceUp && sibling?.removed) {
      reveals += 1;
    }
  }
  // Right parent is (row - 1, col), whose other child is (row, col + 1)
  if (col < pyramid[row - 1].length) {
    const parent = pyramid[row - 1][col];
    const sibling = pyramid[row][col + 1];
    if (parent && !parent.removed && !parent.faceUp && sibling?.removed) {
      reveals += 1;
    }
  }
  return reveals;
}

/**
 * Recommend the strategically strongest move as a Hint.
 * Priority:
 * 1. Ultimatches (net 0 cards spent! huge advantage), preferring ones that reveal a pyramid card
 * 2. 1-card matches (net -1 card), preferring ones that reveal a pyramid card & spend secondary colors first
 * 3. 2-card regular matches (net -2 cards), preferring reveals
 */
export function getBestHint(state) {
  const moves = findAllValidMoves(state);
  if (moves.length === 0) return null;

  const scored = moves.map((move) => {
    let score = 0;
    const reveals = countImmediateReveals(state.pyramid, move.targetRow, move.targetCol);

    if (move.evaluation.isUltimatch) {
      score += 1000;
    } else if (move.playedCards.length === 1) {
      score += 400;
    } else {
      score += 100;
    }

    // Prefer moves that uncover new pyramid cards
    score += reveals * 80;

    // Slight preference for clearing higher rows when equal (gets closer to apex)
    score += (state.rows - move.targetRow) * 5;

    // Preserve primary colors when possible on non-Ultimatch plays (primaries are more versatile for future Ultimatches)
    if (!move.evaluation.isUltimatch) {
      for (const card of move.playedCards) {
        if (COLOR_META[card.color].type === 'secondary') {
          score += 15;
        }
      }
    }

    return { move, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].move;
}
