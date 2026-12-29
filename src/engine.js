/**
 * Ultimatch Core Game Engine (Solitaire + 2–5 Player Cooperative Pass & Play)
 *
 * Implements the official Fireside Games Ultimatch rules:
 * - 48 unique cards: 6 colors (Red, Orange, Yellow, Green, Blue, Purple) x numbers 1-8
 * - Pyramid: 5 rows (15 cards) for 1–3 players; 6 rows (21 cards) for 4–5 players
 * - Starting hands: 1p: 13, 2p: 6, 3p: 4, 4p: 5, 5p: 4
 * - Solitaire: no alta-hand, no trading, no passing; keep both Ultimatch reward cards in hand
 * - Multiplayer (2–5p):
 *   - Setup: each player secretly donates 1 card to the shared alta-hand (+1 from draw pile in 2–3p)
 *   - Highest numerical donor goes first (ties broken by closest to dealer's left = lowest player index)
 *   - Turn order: (1) Optional silent trade (up to 1, or 2 in Easy mode), (2) Make a match using
 *     1 or 2 cards from hand and/or alta-hand (or pass & draw 1 if no hand-involved match exists),
 *     (3) Remove matched cards to discard, (4) Reveal uncovered pyramid cards, (5) Ultimatch reward:
 *     draw 2 cards, choose 1 for hand & 1 faceup for alta-hand (or keep both in Harder mode)
 *   - Win: clear the last pyramid card. Loss: all players pass immediately one after another (or
 *     no valid match in solitaire).
 * - Draw pile exhaustion: automatically reshuffle discard pile into new draw pile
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

export const PLAYER_SETUP = Object.freeze({
  1: { rows: 5, handSize: 13, extraAltaDraw: 0 },
  2: { rows: 5, handSize: 6, extraAltaDraw: 1 },
  3: { rows: 5, handSize: 4, extraAltaDraw: 1 },
  4: { rows: 6, handSize: 5, extraAltaDraw: 0 },
  5: { rows: 6, handSize: 4, extraAltaDraw: 0 },
});

export const DEFAULT_MULTIPLAYER_RULES = Object.freeze({
  extraAltaCards: 0, // Easier: 1 or 2 bonus cards drawn into starting alta-hand
  maxTradesPerTurn: 1, // Easier: 2 trades per turn
  removeOneStartingAlta: false, // Harder: randomly remove 1 card from starting alta-hand
  keepBothUltimatchInHand: false, // Harder: keep both Ultimatch reward cards in hand (none to alta)
});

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
 * Evaluate whether 1 or 2 cards validly match a target pyramid card,
 * and whether the play qualifies as an ULTIMATCH.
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
      reason: 'Select 1 or 2 cards and a faceup pyramid card.',
    };
  }

  const targetColorName = COLOR_META[targetCard.color].name;

  if (playedCards.length === 1) {
    const c1 = playedCards[0];
    const sameNumber = c1.number === targetCard.number;
    const sameColor = c1.color === targetCard.color;
    const valid = sameNumber || sameColor;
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

function dealPyramid(deck, rows) {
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
  return { pyramid, cursor };
}

export const TRADE_VIBES = Object.freeze({
  maybe: { id: 'maybe', emoji: '🤷', label: 'Maybe' },
  helpful: { id: 'helpful', emoji: '👍', label: 'Helpful' },
  strong: { id: 'strong', emoji: '🔥', label: 'Trust me!' },
});

/**
 * Create a new Solitaire game state.
 */
export function createSolitaireGame(options = {}) {
  const { rng = Math.random, rows = 5, handSize = 13 } = options;
  const deck = shuffle(createDeck(), rng);
  const { pyramid, cursor: startCursor } = dealPyramid(deck, rows);
  let cursor = startCursor;

  const hand = deck.slice(cursor, cursor + handSize);
  cursor += handSize;

  const drawPile = deck.slice(cursor);

  const state = {
    mode: 'solitaire',
    phase: 'playing', // 'playing' | 'finished'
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
    altaHand: [],
    drawPile,
    discardPile: [],
    rules: { ...DEFAULT_MULTIPLAYER_RULES, keepBothUltimatchInHand: true },
    donatePlayerIndex: 0,
    pendingDonations: [],
    tradesUsedThisTurn: 0,
    tradeOffers: {},
    tradeOfferVibes: {},
    consecutivePasses: 0,
    passedStreakIndices: [],
    pendingUltimatchReward: null,
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing', // 'playing' | 'won' | 'lost'
    lastEvent: null,
  };

  if (findAllValidMoves(state).length === 0) {
    state.status = 'lost';
    state.phase = 'finished';
  }

  return state;
}

/**
 * Create a new 2–5 player cooperative game state (Pass & Play or Online).
 * Begins in `phase: 'donate'` where each player secretly donates 1 card to the alta-hand.
 */
export function createMultiplayerGame(options = {}) {
  const {
    playerCount = 2,
    playerNames = [],
    playerIds = [],
    rules = {},
    rng = Math.random,
  } = options;

  const count = Number(playerCount);
  if (!Number.isInteger(count) || count < 2 || count > 5) {
    throw new Error('Multiplayer requires between 2 and 5 players.');
  }

  const setup = PLAYER_SETUP[count];
  const mergedRules = {
    ...DEFAULT_MULTIPLAYER_RULES,
    ...rules,
  };
  mergedRules.extraAltaCards = Math.max(0, Math.min(2, Number(mergedRules.extraAltaCards) || 0));
  mergedRules.maxTradesPerTurn = mergedRules.maxTradesPerTurn === 2 ? 2 : 1;
  mergedRules.removeOneStartingAlta = Boolean(mergedRules.removeOneStartingAlta);
  mergedRules.keepBothUltimatchInHand = Boolean(mergedRules.keepBothUltimatchInHand);

  const deck = shuffle(createDeck(), rng);
  const { pyramid, cursor: startCursor } = dealPyramid(deck, setup.rows);
  let cursor = startCursor;

  const players = [];
  for (let i = 0; i < count; i++) {
    const rawName = typeof playerNames[i] === 'string' ? playerNames[i].trim() : '';
    const hand = deck.slice(cursor, cursor + setup.handSize);
    cursor += setup.handSize;
    players.push({
      id: playerIds[i] || `p${i + 1}`,
      name: rawName || `Player ${i + 1}`,
      hand,
    });
  }

  const drawPile = deck.slice(cursor);

  return {
    mode: 'multiplayer',
    phase: 'donate', // 'donate' | 'playing' | 'ultimatch-reward' | 'finished'
    rows: setup.rows,
    pyramid,
    players,
    currentPlayerIndex: 0,
    altaHand: [],
    drawPile,
    discardPile: [],
    rules: mergedRules,
    donatePlayerIndex: 0,
    pendingDonations: [], // Array<{ playerIndex, card }>
    tradesUsedThisTurn: 0,
    tradeOffers: {}, // { [fromPlayerIndex]: cardId }
    tradeOfferVibes: {}, // { [fromPlayerIndex]: 'maybe'|'helpful'|'strong'|null }
    consecutivePasses: 0,
    passedStreakIndices: [],
    pendingUltimatchReward: null, // { playerIndex, cards: Card[], reshuffled: boolean }
    turn: 1,
    ultimatches: 0,
    reshuffles: 0,
    status: 'playing', // 'playing' | 'won' | 'lost'
    lastEvent: null,
  };
}

/**
 * Deep clone a game state for immutable history / undo snapshots.
 */
export function cloneState(state) {
  return structuredClone(state);
}

/**
 * Helper to get the active player object.
 */
export function getActivePlayer(state) {
  if (state.phase === 'donate') {
    return state.players[state.donatePlayerIndex];
  }
  return state.players[state.currentPlayerIndex];
}

/**
 * Helper to get the active player's hand.
 */
export function getActiveHand(state) {
  return getActivePlayer(state).hand;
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
 * Setup Step 4 (Multiplayer — supports both sequential Pass & Play and simultaneous Online donations):
 * Player `donorIndex` secretly donates 1 card from their hand to the alta-hand.
 * When all players have donated, flips all cards faceup, draws bonus card(s) for 2–3p,
 * and picks the starting player (highest numerical donor; ties broken by lowest player index).
 */
export function donateToAltaHandForPlayer(currentState, donorIndex, cardId, rng = Math.random) {
  if (currentState.mode !== 'multiplayer' || currentState.phase !== 'donate') {
    throw new Error('Not currently in the alta-hand donation phase.');
  }

  const next = cloneState(currentState);
  const donor = next.players[donorIndex];
  if (!donor) {
    throw new Error('Invalid donating player.');
  }
  if (next.pendingDonations.some((d) => d.playerIndex === donorIndex)) {
    throw new Error(`${donor.name} has already donated a card.`);
  }

  const card = donor.hand.find((c) => c.id === cardId);
  if (!card) {
    throw new Error(`Card ${cardId} is not in ${donor.name}'s hand.`);
  }

  donor.hand = donor.hand.filter((c) => c.id !== cardId);
  next.pendingDonations.push({ playerIndex: donorIndex, card });

  if (next.pendingDonations.length < next.players.length) {
    // Advance sequential pointer to the next player who hasn't donated yet
    const donatedSet = new Set(next.pendingDonations.map((d) => d.playerIndex));
    let nextIdx = next.donatePlayerIndex;
    for (let step = 1; step <= next.players.length; step++) {
      const candidate = (donorIndex + step) % next.players.length;
      if (!donatedSet.has(candidate)) {
        nextIdx = candidate;
        break;
      }
    }
    next.donatePlayerIndex = nextIdx;
    next.lastEvent = {
      type: 'donate-pending',
      playerIndex: donorIndex,
      donatedCount: next.pendingDonations.length,
      totalPlayers: next.players.length,
    };
    return next;
  }

  // Sort donations in seat order for clean display
  next.pendingDonations.sort((a, b) => a.playerIndex - b.playerIndex);

  let startingPlayerIndex = 0;
  let highestNumber = -1;
  for (const donation of next.pendingDonations) {
    if (
      donation.card.number > highestNumber ||
      (donation.card.number === highestNumber && donation.playerIndex < startingPlayerIndex)
    ) {
      highestNumber = donation.card.number;
      startingPlayerIndex = donation.playerIndex;
    }
  }

  next.altaHand = next.pendingDonations.map((d) => d.card);

  const setup = PLAYER_SETUP[next.players.length];
  const totalBonusDraws = setup.extraAltaDraw + (next.rules?.extraAltaCards || 0);
  const bonusResult =
    totalBonusDraws > 0 ? drawCardsFromDeck(next, totalBonusDraws, rng) : { drawn: [] };
  next.altaHand.push(...bonusResult.drawn);

  let removedAltaCard = null;
  if (next.rules?.removeOneStartingAlta && next.altaHand.length > 0) {
    const removeIdx = Math.floor(rng() * next.altaHand.length);
    [removedAltaCard] = next.altaHand.splice(removeIdx, 1);
    next.discardPile.push(removedAltaCard);
  }

  const donationsSnapshot = next.pendingDonations.slice();
  next.pendingDonations = [];
  next.donatePlayerIndex = 0;
  next.currentPlayerIndex = startingPlayerIndex;
  next.phase = 'playing';
  next.tradesUsedThisTurn = 0;
  next.tradeOffers = {};
  next.tradeOfferVibes = {};
  next.lastEvent = {
    type: 'alta-reveal',
    donations: donationsSnapshot,
    bonusCards: bonusResult.drawn,
    removedAltaCard,
    startingPlayerIndex,
    highestNumber,
  };

  return next;
}

/**
 * Convenience wrapper for sequential Pass & Play donation.
 */
export function donateToAltaHand(currentState, cardId, rng = Math.random) {
  return donateToAltaHandForPlayer(currentState, currentState.donatePlayerIndex, cardId, rng);
}

/**
 * Place or retract a teammate's silent facedown trade offer for the current turn,
 * optionally attaching a non-verbal vibe signal ('maybe' | 'helpful' | 'strong').
 * Pass `cardId = null` to retract an offer.
 */
export function setTradeOffer(currentState, fromPlayerIndex, cardId, vibe = null) {
  if (currentState.mode !== 'multiplayer' || currentState.phase !== 'playing') {
    throw new Error('Trade offers can only be placed during a multiplayer turn.');
  }
  if (fromPlayerIndex === currentState.currentPlayerIndex) {
    throw new Error('The active player cannot offer a trade to themselves.');
  }
  if (currentState.tradesUsedThisTurn >= (currentState.rules?.maxTradesPerTurn || 1)) {
    throw new Error('No trades remaining this turn.');
  }

  const next = cloneState(currentState);
  if (!next.tradeOfferVibes) next.tradeOfferVibes = {};
  const teammate = next.players[fromPlayerIndex];
  if (!teammate) {
    throw new Error('Invalid teammate index.');
  }

  if (cardId === null) {
    delete next.tradeOffers[fromPlayerIndex];
    delete next.tradeOfferVibes[fromPlayerIndex];
  } else {
    const found = teammate.hand.find((c) => c.id === cardId);
    if (!found) {
      throw new Error(`Card ${cardId} is not in ${teammate.name}'s hand.`);
    }
    next.tradeOffers[fromPlayerIndex] = cardId;
    next.tradeOfferVibes[fromPlayerIndex] = vibe && TRADE_VIBES[vibe] ? vibe : null;
  }

  next.lastEvent = {
    type: 'trade-offer',
    fromPlayerIndex,
    hasOffer: cardId !== null,
    vibe: next.tradeOfferVibes[fromPlayerIndex] || null,
  };
  return next;
}

/**
 * Execute a silent facedown trade between the active player and one teammate.
 */
export function executeTrade(currentState, { partnerIndex, giveCardId = null, receiveCardId = null }) {
  if (currentState.mode !== 'multiplayer' || currentState.phase !== 'playing') {
    throw new Error('Trading is only available during an active multiplayer turn.');
  }
  const maxTrades = currentState.rules?.maxTradesPerTurn || 1;
  if (currentState.tradesUsedThisTurn >= maxTrades) {
    throw new Error('No trades remaining this turn.');
  }
  if (partnerIndex === currentState.currentPlayerIndex) {
    throw new Error('Cannot trade with yourself.');
  }

  const next = cloneState(currentState);
  if (!next.tradeOfferVibes) next.tradeOfferVibes = {};
  const activePlayer = next.players[next.currentPlayerIndex];
  const partner = next.players[partnerIndex];
  if (!partner) {
    throw new Error('Invalid trade partner.');
  }

  const resolvedReceiveId = receiveCardId ?? next.tradeOffers[partnerIndex] ?? null;

  let givenCard = null;
  let receivedCard = null;

  if (activePlayer.hand.length > 0) {
    if (!giveCardId) {
      throw new Error('Select a card from your hand to give in the trade.');
    }
    givenCard = activePlayer.hand.find((c) => c.id === giveCardId);
    if (!givenCard) {
      throw new Error(`Card ${giveCardId} is not in ${activePlayer.name}'s hand.`);
    }
  }

  if (partner.hand.length > 0) {
    if (!resolvedReceiveId) {
      throw new Error(`${partner.name} must offer a card to complete this trade.`);
    }
    receivedCard = partner.hand.find((c) => c.id === resolvedReceiveId);
    if (!receivedCard) {
      throw new Error(`Offered card ${resolvedReceiveId} is not in ${partner.name}'s hand.`);
    }
  }

  if (!givenCard && !receivedCard) {
    throw new Error('At least one player must have a card to trade or give.');
  }

  if (givenCard) {
    activePlayer.hand = activePlayer.hand.filter((c) => c.id !== givenCard.id);
    partner.hand.push(givenCard);
  }
  if (receivedCard) {
    partner.hand = partner.hand.filter((c) => c.id !== receivedCard.id);
    activePlayer.hand.push(receivedCard);
  }

  delete next.tradeOffers[partnerIndex];
  delete next.tradeOfferVibes[partnerIndex];
  next.tradesUsedThisTurn += 1;
  if (next.tradesUsedThisTurn >= maxTrades) {
    next.tradeOffers = {};
    next.tradeOfferVibes = {};
  }

  next.lastEvent = {
    type: 'trade',
    activePlayerIndex: next.currentPlayerIndex,
    partnerIndex,
    givenCard,
    receivedCard,
  };

  return next;
}

/**
 * Determine whether the active player can or must pass in multiplayer mode.
 * Official rule:
 * - You must make a match on your turn if you can.
 * - However, if the ONLY match available uses JUST cards from the alta-hand, you may pass.
 * - If you cannot make a match at all, you must pass.
 */
export function getPassEligibility(state) {
  if (state.mode !== 'multiplayer' || state.phase !== 'playing' || state.status !== 'playing') {
    return {
      canPass: false,
      mustPass: false,
      hasHandMatch: false,
      hasAltaOnlyMatch: false,
      reason: 'Passing is not available right now.',
    };
  }

  const moves = findAllValidMoves(state);
  const hasHandMatch = moves.some((m) => m.handCardIds.length > 0);
  const hasAltaOnlyMatch = moves.some((m) => m.handCardIds.length === 0 && m.altaCardIds.length > 0);

  if (hasHandMatch) {
    return {
      canPass: false,
      mustPass: false,
      hasHandMatch: true,
      hasAltaOnlyMatch,
      reason: 'You have a valid match using your hand and must play it.',
    };
  }

  if (hasAltaOnlyMatch) {
    return {
      canPass: true,
      mustPass: false,
      hasHandMatch: false,
      hasAltaOnlyMatch: true,
      reason: 'Only alta-hand matches are available — you may pass and draw 1 card.',
    };
  }

  return {
    canPass: true,
    mustPass: true,
    hasHandMatch: false,
    hasAltaOnlyMatch: false,
    reason: 'No valid matches available — you must pass and draw 1 card.',
  };
}

/**
 * Pass the active player's turn in multiplayer mode:
 * draw 1 card from the draw pile (reshuffling discard if needed) and end turn.
 * If all players pass immediately one after another, the team loses.
 */
export function passTurn(currentState, rng = Math.random) {
  const eligibility = getPassEligibility(currentState);
  if (!eligibility.canPass) {
    throw new Error(eligibility.reason);
  }

  const next = cloneState(currentState);
  const passingPlayerIndex = next.currentPlayerIndex;
  const passingPlayer = next.players[passingPlayerIndex];

  next.tradeOffers = {};
  next.tradeOfferVibes = {};
  next.tradesUsedThisTurn = 0;

  const drawResult = drawCardsFromDeck(next, 1, rng);
  passingPlayer.hand.push(...drawResult.drawn);

  next.consecutivePasses += 1;
  if (!next.passedStreakIndices.includes(passingPlayerIndex)) {
    next.passedStreakIndices.push(passingPlayerIndex);
  }

  const allPassed = next.consecutivePasses >= next.players.length;
  if (allPassed) {
    next.status = 'lost';
    next.phase = 'finished';
  } else {
    next.turn += 1;
    next.currentPlayerIndex = (passingPlayerIndex + 1) % next.players.length;
  }

  next.lastEvent = {
    type: 'pass',
    playerIndex: passingPlayerIndex,
    drawnCards: drawResult.drawn,
    reshuffled: drawResult.reshuffled,
    consecutivePasses: next.consecutivePasses,
    allPassed,
  };

  return next;
}

/**
 * Execute a match move in Solitaire or Multiplayer mode.
 * Accepts `{ handCardIds?: string[], altaCardIds?: string[], targetRow: number, targetCol: number }`.
 * Returns a new state object (does not mutate input state).
 */
export function playMove(currentState, move, rng = Math.random) {
  if (currentState.status !== 'playing') {
    throw new Error('Game is already finished.');
  }
  if (currentState.phase && currentState.phase !== 'playing') {
    throw new Error(`Cannot play a match during phase "${currentState.phase}".`);
  }

  const next = cloneState(currentState);
  const playerIndex = next.currentPlayerIndex;
  const player = next.players[playerIndex];
  const slot = next.pyramid[move.targetRow]?.[move.targetCol];

  if (!slot || slot.removed || !slot.faceUp) {
    throw new Error('Selected pyramid card is not available to match.');
  }

  const handCardIds = Array.isArray(move.handCardIds) ? move.handCardIds : [];
  const altaCardIds = Array.isArray(move.altaCardIds) ? move.altaCardIds : [];

  if (next.mode === 'solitaire' && altaCardIds.length > 0) {
    throw new Error('Solitaire mode does not have an alta-hand.');
  }

  const playedHandCards = handCardIds.map((id) => {
    const found = player.hand.find((c) => c.id === id);
    if (!found) throw new Error(`Card ${id} is not in ${player.name}'s hand.`);
    return found;
  });

  const playedAltaCards = altaCardIds.map((id) => {
    const found = next.altaHand.find((c) => c.id === id);
    if (!found) throw new Error(`Card ${id} is not in the alta-hand.`);
    return found;
  });

  const playedCards = [...playedHandCards, ...playedAltaCards];
  const evaluation = evaluateMatch(playedCards, slot.card);
  if (!evaluation.valid) {
    throw new Error(evaluation.reason || 'Invalid match.');
  }

  // Step 2: Remove matched cards -> place played cards & matched pyramid card faceup in discard pile
  const handIdSet = new Set(handCardIds);
  const altaIdSet = new Set(altaCardIds);
  player.hand = player.hand.filter((c) => !handIdSet.has(c.id));
  next.altaHand = next.altaHand.filter((c) => !altaIdSet.has(c.id));
  slot.removed = true;
  next.discardPile.push(...playedCards, slot.card);

  // Any match breaks a consecutive pass streak and clears unaccepted trade offers
  next.consecutivePasses = 0;
  next.passedStreakIndices = [];
  next.tradeOffers = {};
  next.tradeOfferVibes = {};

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
    next.phase = 'finished';
    next.lastEvent = {
      type: evaluation.isUltimatch ? 'ultimatch' : 'match',
      playerIndex,
      playedCards,
      handCardIds,
      altaCardIds,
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

  // Step 4 / 5: Get Ultimatch rewards
  if (evaluation.isUltimatch) {
    next.ultimatches += 1;
    const reward = drawCardsFromDeck(next, 2, rng);
    drawnCards = reward.drawn;
    reshuffled = reward.reshuffled;

    const keepBoth = next.mode === 'solitaire' || Boolean(next.rules?.keepBothUltimatchInHand);
    if (keepBoth || drawnCards.length <= 1) {
      player.hand.push(...drawnCards);
    } else {
      // Standard Multiplayer: current player chooses 1 drawn card for their hand & 1 for alta-hand
      next.phase = 'ultimatch-reward';
      next.pendingUltimatchReward = {
        playerIndex,
        cards: drawnCards,
        reshuffled,
      };
      next.lastEvent = {
        type: 'ultimatch-pending',
        playerIndex,
        playedCards,
        handCardIds,
        altaCardIds,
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
  }

  // Advance turn
  next.turn += 1;
  next.tradesUsedThisTurn = 0;

  if (next.mode === 'multiplayer') {
    next.currentPlayerIndex = (playerIndex + 1) % next.players.length;
  } else {
    // Solitaire: if no valid match remains, game ends in a loss
    const availableMoves = findAllValidMoves(next);
    if (availableMoves.length === 0) {
      next.status = 'lost';
      next.phase = 'finished';
    }
  }

  next.lastEvent = {
    type: evaluation.isUltimatch ? 'ultimatch' : 'match',
    playerIndex,
    playedCards,
    handCardIds,
    altaCardIds,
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
 * Multiplayer Step 5: Resolve a pending Ultimatch reward by choosing which of the 2 drawn cards
 * goes to the active player's hand; the other is placed faceup in the alta-hand.
 */
export function resolveUltimatchReward(currentState, keepCardId) {
  if (currentState.phase !== 'ultimatch-reward' || !currentState.pendingUltimatchReward) {
    throw new Error('No Ultimatch reward is waiting to be resolved.');
  }

  const next = cloneState(currentState);
  const { playerIndex, cards, reshuffled } = next.pendingUltimatchReward;
  const keptCard = cards.find((c) => c.id === keepCardId);
  if (!keptCard) {
    throw new Error(`Card ${keepCardId} is not one of the drawn Ultimatch reward cards.`);
  }

  const altaCard = cards.find((c) => c.id !== keepCardId) || null;
  next.players[playerIndex].hand.push(keptCard);
  if (altaCard) {
    next.altaHand.push(altaCard);
  }

  next.pendingUltimatchReward = null;
  next.phase = 'playing';
  next.turn += 1;
  next.tradesUsedThisTurn = 0;
  next.currentPlayerIndex = (playerIndex + 1) % next.players.length;

  next.lastEvent = {
    type: 'ultimatch-resolved',
    playerIndex,
    keptCard,
    altaCard,
    reshuffled,
  };

  return next;
}

/**
 * Find every valid 1-card and 2-card move for the active player (combining hand and alta-hand).
 */
export function findAllValidMoves(state) {
  const hand = getActiveHand(state).filter(Boolean);
  const alta = (state.mode === 'multiplayer' ? state.altaHand : []).filter(Boolean);
  const pool = [
    ...hand.map((card) => ({ card, source: 'hand' })),
    ...alta.map((card) => ({ card, source: 'alta' })),
  ];
  const targets = getPlayablePyramidSlots(state.pyramid);
  const moves = [];

  for (const slot of targets) {
    // 1-card moves
    for (let i = 0; i < pool.length; i++) {
      const p1 = pool[i];
      const eval1 = evaluateMatch([p1.card], slot.card);
      if (eval1.valid) {
        moves.push({
          handCardIds: p1.source === 'hand' ? [p1.card.id] : [],
          altaCardIds: p1.source === 'alta' ? [p1.card.id] : [],
          playedCards: [p1.card],
          targetRow: slot.row,
          targetCol: slot.col,
          targetCard: slot.card,
          evaluation: eval1,
        });
      }
    }

    // 2-card moves
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        const p1 = pool[i];
        const p2 = pool[j];
        const eval2 = evaluateMatch([p1.card, p2.card], slot.card);
        if (eval2.valid) {
          const handCardIds = [];
          const altaCardIds = [];
          if (p1.source === 'hand') handCardIds.push(p1.card.id);
          else altaCardIds.push(p1.card.id);
          if (p2.source === 'hand') handCardIds.push(p2.card.id);
          else altaCardIds.push(p2.card.id);

          moves.push({
            handCardIds,
            altaCardIds,
            playedCards: [p1.card, p2.card],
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
  if (col - 1 >= 0) {
    const parent = pyramid[row - 1][col - 1];
    const sibling = pyramid[row][col - 1];
    if (parent && !parent.removed && !parent.faceUp && sibling?.removed) {
      reveals += 1;
    }
  }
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
 * 1. Ultimatches (draws 2 cards!), preferring ones that reveal a pyramid card
 * 2. 1-card matches, preferring ones that reveal a pyramid card & preserve primaries
 * 3. 2-card regular matches, preferring reveals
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

    // Slight preference for clearing higher rows when equal
    score += (state.rows - move.targetRow) * 5;

    // In multiplayer, slightly prefer involving a hand card so shared alta-hand stays rich when equal
    if (state.mode === 'multiplayer' && move.handCardIds.length > 0 && !move.evaluation.isUltimatch) {
      score += 8;
    }

    // Preserve primary colors when possible on non-Ultimatch plays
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

/**
 * Create a sanitized view of `state` for `viewerIndex` in Online Multiplayer.
 * Guarantees that no hidden information leaks over the wire:
 * - Facedown pyramid cards have `card: null`
 * - Draw pile cards are replaced with `null` placeholders (preserving `.length`)
 * - Other players' hands are replaced with `null` placeholders (preserving `.length`)
 * - Pending donations by other players mask `card: null`
 * - Trade offers by other players mask card IDs to boolean `true` (preserving own cardId for the offerer)
 * - Pending Ultimatch reward cards are masked to `null` for non-acting teammates
 * - Private fields on `lastEvent` (traded/drawn cards) are hidden from non-recipients
 */
export function sanitizeStateForPlayer(state, viewerIndex) {
  const view = cloneState(state);

  view.pyramid = view.pyramid.map((row) =>
    row.map((slot) =>
      slot.faceUp || slot.removed ? slot : { ...slot, card: null }
    )
  );

  view.drawPile = new Array(view.drawPile.length).fill(null);

  view.players = view.players.map((p, idx) =>
    idx === viewerIndex
      ? p
      : { ...p, hand: new Array(p.hand.length).fill(null) }
  );

  view.pendingDonations = (view.pendingDonations || []).map((d) =>
    d.playerIndex === viewerIndex ? d : { playerIndex: d.playerIndex, card: null }
  );

  const maskedOffers = {};
  for (const [k, cardId] of Object.entries(view.tradeOffers || {})) {
    const idx = Number(k);
    maskedOffers[idx] = idx === viewerIndex ? cardId : true;
  }
  view.tradeOffers = maskedOffers;

  if (view.pendingUltimatchReward && view.pendingUltimatchReward.playerIndex !== viewerIndex) {
    view.pendingUltimatchReward = {
      ...view.pendingUltimatchReward,
      cards: new Array(view.pendingUltimatchReward.cards.length).fill(null),
    };
  }

  if (view.lastEvent) {
    const evt = { ...view.lastEvent };
    if (evt.type === 'trade') {
      if (evt.activePlayerIndex !== viewerIndex) evt.receivedCard = null;
      if (evt.partnerIndex !== viewerIndex) evt.givenCard = null;
    } else if (evt.type === 'pass' && evt.playerIndex !== viewerIndex) {
      evt.drawnCards = new Array((evt.drawnCards || []).length).fill(null);
    } else if (
      (evt.type === 'ultimatch' || evt.type === 'ultimatch-pending') &&
      evt.playerIndex !== viewerIndex
    ) {
      evt.drawnCards = new Array((evt.drawnCards || []).length).fill(null);
    } else if (evt.type === 'ultimatch-resolved' && evt.playerIndex !== viewerIndex) {
      evt.keptCard = null;
    }
    view.lastEvent = evt;
  }

  return view;
}

