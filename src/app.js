/**
 * Ultimatch Solitaire — Interactive Tabletop Controller
 */
import {
  COLOR_META,
  createSolitaireGame,
  evaluateMatch,
  playMove,
  getBestHint,
  countRemainingPyramid,
  getActiveHand,
  sortHandCards,
} from './engine.js';
import { renderCardFaceMarkup, renderCardBackMarkup, describeCard } from './cards.js';
import { sound } from './audio.js';

const STATS_STORAGE_KEY = 'ultimatch_solitaire_stats_v1';
const PREFS_STORAGE_KEY = 'ultimatch_solitaire_prefs_v1';

// Application State
let gameState = null;
let undoStack = [];
let selectedHandIds = [];
let selectedTarget = null; // { row, col } | null
let activeHint = null; // { handCardIds, targetRow, targetCol, evaluation } | null
let sortBy = 'color'; // 'color' | 'number'
let toastTimer = null;
let currentGameRecorded = false;
let lastRevealedKeys = new Set();
let lastDrawnIds = new Set();

// Cached DOM References
const el = {
  pyramidStage: document.getElementById('pyramid-stage'),
  handTray: document.getElementById('hand-tray'),
  handCount: document.getElementById('hand-count'),
  handSelectedNote: document.getElementById('hand-selected-note'),
  drawPileVisual: document.getElementById('draw-pile-visual'),
  drawCount: document.getElementById('draw-count'),
  discardBtn: document.getElementById('btn-discard-pile'),
  discardCount: document.getElementById('discard-count'),
  statPyramid: document.getElementById('stat-pyramid'),
  statUltimatches: document.getElementById('stat-ultimatches'),
  statTurn: document.getElementById('stat-turn'),
  matchFeedback: document.getElementById('match-feedback'),
  toastBanner: document.getElementById('toast-banner'),
  btnPlayMatch: document.getElementById('btn-play-match'),
  btnClear: document.getElementById('btn-clear-selection'),
  btnUndo: document.getElementById('btn-undo'),
  btnHint: document.getElementById('btn-hint'),
  btnNewGame: document.getElementById('btn-new-game'),
  btnSortColor: document.getElementById('btn-sort-color'),
  btnSortNumber: document.getElementById('btn-sort-number'),
  btnRules: document.getElementById('btn-rules'),
  btnStats: document.getElementById('btn-stats'),
  btnSound: document.getElementById('btn-sound'),
  iconSoundOn: document.getElementById('icon-sound-on'),
  iconSoundOff: document.getElementById('icon-sound-off'),
  // Modals
  modalRules: document.getElementById('modal-rules'),
  modalDiscard: document.getElementById('modal-discard'),
  discardSubtitle: document.getElementById('discard-modal-subtitle'),
  discardGrid: document.getElementById('discard-grid'),
  modalStats: document.getElementById('modal-stats'),
  statsSummaryGrid: document.getElementById('stats-summary-grid'),
  btnResetStats: document.getElementById('btn-reset-stats'),
  modalGameOver: document.getElementById('modal-gameover'),
  gameoverBadge: document.getElementById('gameover-badge'),
  gameoverTitle: document.getElementById('gameover-title'),
  gameoverSubtitle: document.getElementById('gameover-subtitle'),
  gameoverMetrics: document.getElementById('gameover-metrics'),
  btnPlayAgain: document.getElementById('btn-play-again'),
  btnGameOverUndo: document.getElementById('btn-gameover-undo'),
};

/* ==========================================================================
   Persistence (Stats & User Preferences)
   ========================================================================== */
function loadStats() {
  const defaults = {
    played: 0,
    wins: 0,
    currentStreak: 0,
    bestStreak: 0,
    totalUltimatches: 0,
    bestUltimatchesInWin: 0,
  };
  try {
    const raw = localStorage.getItem(STATS_STORAGE_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

function saveStats(stats) {
  try {
    localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function recordGameOutcome(won) {
  if (currentGameRecorded) return;
  currentGameRecorded = true;
  const stats = loadStats();
  stats.played += 1;
  stats.totalUltimatches += gameState.ultimatches;
  if (won) {
    stats.wins += 1;
    stats.currentStreak += 1;
    stats.bestStreak = Math.max(stats.bestStreak, stats.currentStreak);
    stats.bestUltimatchesInWin = Math.max(stats.bestUltimatchesInWin, gameState.ultimatches);
  } else {
    stats.currentStreak = 0;
  }
  saveStats(stats);
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { sound: true, sortBy: 'color' };
    return { sound: true, sortBy: 'color', ...JSON.parse(raw) };
  } catch {
    return { sound: true, sortBy: 'color' };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ sound: sound.enabled, sortBy }));
  } catch {
    // Ignore storage errors
  }
}

/* ==========================================================================
   Toast Notifications & Modals
   ========================================================================== */
function showToast(message, variant = 'default', duration = 2400) {
  if (toastTimer) clearTimeout(toastTimer);
  el.toastBanner.textContent = message;
  el.toastBanner.className = 'toast-banner visible';
  if (variant === 'ultimatch') {
    el.toastBanner.classList.add('toast-ultimatch');
  }
  toastTimer = setTimeout(() => {
    el.toastBanner.classList.remove('visible');
  }, duration);
}

function openModal(modalEl) {
  modalEl.classList.remove('hidden');
  const closeBtn = modalEl.querySelector('.modal-close, .btn-play');
  if (closeBtn) closeBtn.focus();
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

function closeAllModals() {
  [el.modalRules, el.modalDiscard, el.modalStats, el.modalGameOver].forEach(closeModal);
}

function isAnyModalOpen() {
  return [el.modalRules, el.modalDiscard, el.modalStats, el.modalGameOver].some(
    (m) => !m.classList.contains('hidden')
  );
}

/* ==========================================================================
   Game Lifecycle
   ========================================================================== */
function startNewGame() {
  gameState = createSolitaireGame();
  undoStack = [];
  selectedHandIds = [];
  selectedTarget = null;
  activeHint = null;
  currentGameRecorded = false;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();
  closeAllModals();
  renderAll();
  showToast('Fresh 5-row pyramid dealt. Good luck!', 'default', 1800);
}

function clearSelection() {
  selectedHandIds = [];
  selectedTarget = null;
  activeHint = null;
  renderAll();
}

function undoLastMove() {
  if (undoStack.length === 0) return;
  gameState = undoStack.pop();
  selectedHandIds = [];
  selectedTarget = null;
  activeHint = null;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();
  closeModal(el.modalGameOver);
  sound.playDeselect();
  renderAll();
  showToast('Undid last move.', 'default', 1400);
}

/* ==========================================================================
   Selection & Move Execution
   ========================================================================== */
function getSelectedHandCards() {
  const hand = getActiveHand(gameState);
  return selectedHandIds
    .map((id) => hand.find((c) => c.id === id))
    .filter(Boolean);
}

function getSelectedPyramidSlot() {
  if (!selectedTarget) return null;
  const slot = gameState.pyramid[selectedTarget.row]?.[selectedTarget.col];
  if (!slot || slot.removed || !slot.faceUp) return null;
  return slot;
}

function toggleHandCard(cardId) {
  if (gameState.status !== 'playing') return;
  activeHint = null;

  const idx = selectedHandIds.indexOf(cardId);
  if (idx !== -1) {
    selectedHandIds.splice(idx, 1);
    sound.playDeselect();
  } else {
    if (selectedHandIds.length >= 2) {
      // Replace the oldest selected card so switching combinations stays fluid
      selectedHandIds.shift();
    }
    selectedHandIds.push(cardId);
    sound.playSelect();
  }

  renderAll();
}

function selectPyramidCard(row, col) {
  if (gameState.status !== 'playing') return;
  const slot = gameState.pyramid[row]?.[col];
  if (!slot || slot.removed || !slot.faceUp) return;

  activeHint = null;

  if (selectedTarget && selectedTarget.row === row && selectedTarget.col === col) {
    selectedTarget = null;
    sound.playDeselect();
  } else {
    selectedTarget = { row, col };
    sound.playSelect();
  }

  renderAll();
}

function executeSelectedMatch() {
  if (gameState.status !== 'playing') return;
  const playedCards = getSelectedHandCards();
  const targetSlot = getSelectedPyramidSlot();
  if (!targetSlot || playedCards.length === 0) return;

  const evaluation = evaluateMatch(playedCards, targetSlot.card);
  if (!evaluation.valid) {
    sound.playError();
    showToast(evaluation.reason, 'default', 2400);
    return;
  }

  undoStack.push(gameState);
  const nextState = playMove(gameState, {
    handCardIds: selectedHandIds.slice(),
    targetRow: targetSlot.row,
    targetCol: targetSlot.col,
  });

  const evt = nextState.lastEvent;
  lastRevealedKeys = new Set((evt?.revealedSlots || []).map((s) => `${s.row}-${s.col}`));
  lastDrawnIds = new Set((evt?.drawnCards || []).map((c) => c.id));

  gameState = nextState;
  selectedHandIds = [];
  selectedTarget = null;
  activeHint = null;

  if (gameState.status === 'won') {
    sound.playWin();
    recordGameOutcome(true);
    renderAll();
    setTimeout(() => showGameOverModal(true), 320);
    return;
  }

  if (evt?.type === 'ultimatch') {
    sound.playUltimatch();
    const reshuffleNote = evt.reshuffled ? ' (Discard reshuffled!)' : '';
    showToast(`★ ULTIMATCH! +2 cards drawn${reshuffleNote}`, 'ultimatch', 2800);
  } else {
    sound.playMatch();
    if (evt?.revealedSlots?.length > 0) {
      const n = evt.revealedSlots.length;
      showToast(`Matched! Revealed ${n} pyramid ${n === 1 ? 'card' : 'cards'}.`, 'default', 1800);
    }
  }

  renderAll();

  if (gameState.status === 'lost') {
    sound.playLoss();
    recordGameOutcome(false);
    setTimeout(() => showGameOverModal(false), 380);
  }
}

function showHint() {
  if (gameState.status !== 'playing') return;
  const hint = getBestHint(gameState);
  if (!hint) {
    showToast('No valid matches remaining.', 'default', 2000);
    return;
  }
  activeHint = hint;
  // Also pre-select the hinted cards and target so player can inspect or click Play immediately
  selectedHandIds = hint.handCardIds.slice();
  selectedTarget = { row: hint.targetRow, col: hint.targetCol };
  sound.playSelect();
  renderAll();
  const label = hint.evaluation.isUltimatch ? '★ Ultimatch Hint' : 'Hint';
  showToast(`${label}: ${hint.evaluation.summary}`, hint.evaluation.isUltimatch ? 'ultimatch' : 'default', 2600);
}

/* ==========================================================================
   Rendering
   ========================================================================== */
function renderAll() {
  renderHud();
  renderPiles();
  renderPyramid();
  renderActionDock();
  renderHand();
}

function renderHud() {
  const remaining = countRemainingPyramid(gameState.pyramid);
  const total = (gameState.rows * (gameState.rows + 1)) / 2;
  el.statPyramid.textContent = `${remaining} / ${total}`;
  el.statUltimatches.textContent = String(gameState.ultimatches);
  el.statTurn.textContent = String(gameState.turn);
}

function renderPiles() {
  // Draw Pile
  const drawLen = gameState.drawPile.length;
  el.drawCount.textContent = String(drawLen);
  if (drawLen === 0) {
    el.drawPileVisual.innerHTML = '<div class="pile-empty-ring"><span>Empty</span></div>';
  } else {
    const layers = drawLen > 8
      ? '<div class="deck-stack-layer layer-2"></div><div class="deck-stack-layer layer-1"></div>'
      : drawLen > 2
        ? '<div class="deck-stack-layer layer-1"></div>'
        : '';
    el.drawPileVisual.innerHTML = `${layers}${renderCardBackMarkup()}`;
  }

  // Discard Pile
  const discardLen = gameState.discardPile.length;
  el.discardCount.textContent = String(discardLen);
  if (discardLen === 0) {
    el.discardBtn.innerHTML = '<div class="pile-empty-ring"><span>Discard</span></div>';
  } else {
    const topCard = gameState.discardPile[discardLen - 1];
    el.discardBtn.innerHTML = renderCardFaceMarkup(topCard);
  }
}

function renderPyramid() {
  const playedCards = getSelectedHandCards();
  el.pyramidStage.innerHTML = '';

  gameState.pyramid.forEach((rowSlots, rIdx) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'pyramid-row';
    rowEl.style.zIndex = String(rIdx + 1);

    rowSlots.forEach((slot) => {
      const slotWrap = document.createElement('div');
      if (slot.removed) {
        slotWrap.className = 'pyramid-slot-empty';
        slotWrap.setAttribute('aria-hidden', 'true');
        rowEl.appendChild(slotWrap);
        return;
      }

      slotWrap.className = 'pyramid-slot';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `card-btn pyramid-card ${slot.faceUp ? 'face-up' : 'face-down'}`;
      btn.dataset.row = String(slot.row);
      btn.dataset.col = String(slot.col);

      const key = `${slot.row}-${slot.col}`;
      if (slot.faceUp && lastRevealedKeys.has(key)) {
        btn.classList.add('just-revealed');
      }

      if (!slot.faceUp) {
        btn.disabled = true;
        btn.setAttribute('aria-label', `Facedown pyramid card, row ${slot.row + 1}`);
        btn.innerHTML = renderCardBackMarkup();
      } else {
        const isSelected = Boolean(
          selectedTarget && selectedTarget.row === slot.row && selectedTarget.col === slot.col
        );
        const isHinted = Boolean(
          activeHint && activeHint.targetRow === slot.row && activeHint.targetCol === slot.col
        );

        if (isSelected) btn.classList.add('is-selected');
        if (isHinted) btn.classList.add('is-hinted');

        // Live matchable badge when player has 1 or 2 hand cards selected
        if (playedCards.length > 0 && gameState.status === 'playing') {
          const check = evaluateMatch(playedCards, slot.card);
          if (check.isUltimatch) {
            btn.classList.add('is-ultimatchable');
          } else if (check.valid) {
            btn.classList.add('is-matchable');
          }
        }

        btn.setAttribute('aria-label', `Pyramid card: ${describeCard(slot.card)}`);
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.innerHTML = renderCardFaceMarkup(slot.card);

        btn.addEventListener('click', () => selectPyramidCard(slot.row, slot.col));
        btn.addEventListener('dblclick', () => {
          // Double-click quick-plays if current hand selection forms a valid match with this pyramid card
          if (selectedHandIds.length > 0) {
            selectedTarget = { row: slot.row, col: slot.col };
            const check = evaluateMatch(getSelectedHandCards(), slot.card);
            if (check.valid) {
              executeSelectedMatch();
            }
          }
        });
      }

      slotWrap.appendChild(btn);
      rowEl.appendChild(slotWrap);
    });

    el.pyramidStage.appendChild(rowEl);
  });
}

function renderActionDock() {
  const playedCards = getSelectedHandCards();
  const targetSlot = getSelectedPyramidSlot();
  const hasSelection = playedCards.length > 0 || targetSlot !== null;

  el.btnClear.disabled = !hasSelection;
  el.btnUndo.disabled = undoStack.length === 0;
  el.btnHint.disabled = gameState.status !== 'playing';

  el.btnPlayMatch.classList.remove('is-ultimatch-ready');

  if (gameState.status === 'won') {
    el.matchFeedback.innerHTML =
      '<span class="status-badge badge-ulti">Victory</span><span class="status-ultimatch">You cleared the entire pyramid!</span>';
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (gameState.status === 'lost') {
    el.matchFeedback.innerHTML =
      '<span class="status-badge badge-err">No Moves</span><span class="status-invalid">No valid matches remain. Undo a move or deal a new game.</span>';
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (playedCards.length === 0 && !targetSlot) {
    el.matchFeedback.innerHTML =
      '<span class="status-prompt">Select 1 or 2 hand cards and a faceup pyramid card to make a match.</span>';
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (playedCards.length === 0 && targetSlot) {
    const tName = `${COLOR_META[targetSlot.card.color].name} ${targetSlot.card.number}`;
    el.matchFeedback.innerHTML =
      `<span class="status-prompt">Target: <strong>${tName}</strong> — choose 1 or 2 cards from your hand.</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (playedCards.length > 0 && !targetSlot) {
    const names = playedCards.map((c) => `${COLOR_META[c.color].name} ${c.number}`).join(' + ');
    el.matchFeedback.innerHTML =
      `<span class="status-prompt">Selected <strong>${names}</strong> — pick a faceup pyramid card${playedCards.length === 1 ? ' (or add a 2nd hand card)' : ''}.</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  // Both hand card(s) and pyramid target selected -> live evaluation!
  const evalResult = evaluateMatch(playedCards, targetSlot.card);
  if (evalResult.isUltimatch) {
    el.matchFeedback.innerHTML = `
      <span class="status-badge badge-ulti">★ ULTIMATCH</span>
      <span class="status-ultimatch">${evalResult.summary} — Draw +2 cards!</span>
    `;
    el.btnPlayMatch.disabled = false;
    el.btnPlayMatch.textContent = 'Play ULTIMATCH! (+2)';
    el.btnPlayMatch.classList.add('is-ultimatch-ready');
  } else if (evalResult.valid) {
    el.matchFeedback.innerHTML = `
      <span class="status-badge badge-ok">Valid Match</span>
      <span class="status-valid">${evalResult.summary}${playedCards.length === 1 ? ' · Or pick a 2nd card for an Ultimatch' : ''}</span>
    `;
    el.btnPlayMatch.disabled = false;
    el.btnPlayMatch.textContent = 'Play Match';
  } else {
    el.matchFeedback.innerHTML = `
      <span class="status-badge badge-err">No Match</span>
      <span class="status-invalid">${evalResult.reason}</span>
    `;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
  }
}

function renderHand() {
  const hand = sortHandCards(getActiveHand(gameState), sortBy);
  el.handCount.textContent = `${hand.length} ${hand.length === 1 ? 'card' : 'cards'}`;
  el.handSelectedNote.textContent =
    selectedHandIds.length > 0 ? `(${selectedHandIds.length}/2 selected)` : '';

  el.btnSortColor.classList.toggle('active', sortBy === 'color');
  el.btnSortNumber.classList.toggle('active', sortBy === 'number');

  // Keep cards comfortably spaced when room permits; gently tighten only for large hands
  let overlapPx = 6;
  if (hand.length >= 16) overlapPx = -22;
  else if (hand.length >= 14) overlapPx = -12;
  else if (hand.length === 13) overlapPx = 2;
  el.handTray.style.setProperty('--hand-overlap', `${overlapPx}px`);

  el.handTray.innerHTML = '';

  if (hand.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hand-empty-msg';
    empty.textContent = 'No cards remaining in hand.';
    el.handTray.appendChild(empty);
    return;
  }

  hand.forEach((card, idx) => {
    const isSelected = selectedHandIds.includes(card.id);
    const isHinted = Boolean(activeHint && activeHint.handCardIds.includes(card.id));

    const wrap = document.createElement('div');
    wrap.className = 'hand-card-wrap';
    wrap.setAttribute('role', 'listitem');
    wrap.style.zIndex = String(idx + 1);
    if (isSelected) wrap.classList.add('has-selected');
    if (lastDrawnIds.has(card.id)) wrap.classList.add('just-drawn');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-btn';
    btn.dataset.cardId = card.id;
    if (isSelected) btn.classList.add('is-selected');
    if (isHinted) btn.classList.add('is-hinted');

    btn.setAttribute('aria-label', `Hand card: ${describeCard(card)}`);
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.innerHTML = renderCardFaceMarkup(card);

    btn.addEventListener('click', () => toggleHandCard(card.id));
    btn.addEventListener('dblclick', () => {
      // If a pyramid target is already selected, double-clicking a matching hand card executes immediately
      if (selectedTarget) {
        if (!selectedHandIds.includes(card.id)) {
          selectedHandIds = [card.id];
        }
        const slot = getSelectedPyramidSlot();
        if (slot && evaluateMatch(getSelectedHandCards(), slot.card).valid) {
          executeSelectedMatch();
        }
      }
    });

    wrap.appendChild(btn);
    el.handTray.appendChild(wrap);
  });
}

/* ==========================================================================
   Modal Views
   ========================================================================== */
function openDiscardModal() {
  const pile = gameState.discardPile;
  el.discardSubtitle.textContent = `${pile.length} ${pile.length === 1 ? 'card' : 'cards'} discarded (newest first)`;
  el.discardGrid.innerHTML = '';

  if (pile.length === 0) {
    el.discardGrid.innerHTML = '<p class="discard-empty-note">No cards have been discarded yet.</p>';
  } else {
    pile
      .slice()
      .reverse()
      .forEach((card) => {
        const div = document.createElement('div');
        div.className = 'discard-mini-card';
        div.title = describeCard(card);
        div.innerHTML = renderCardFaceMarkup(card);
        el.discardGrid.appendChild(div);
      });
  }
  openModal(el.modalDiscard);
}

function openStatsModal() {
  const stats = loadStats();
  const winRate = stats.played > 0 ? Math.round((stats.wins / stats.played) * 100) : 0;

  el.statsSummaryGrid.innerHTML = `
    <div class="stat-tile">
      <span class="stat-tile-value">${stats.played}</span>
      <span class="stat-tile-label">Games Played</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${winRate}%</span>
      <span class="stat-tile-label">Win Rate (${stats.wins} won)</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${stats.currentStreak}</span>
      <span class="stat-tile-label">Current Streak (Best: ${stats.bestStreak})</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${stats.totalUltimatches}</span>
      <span class="stat-tile-label">Total Ultimatches</span>
    </div>
  `;
  openModal(el.modalStats);
}

function showGameOverModal(won) {
  const remaining = countRemainingPyramid(gameState.pyramid);
  const handLeft = getActiveHand(gameState).length;

  el.gameoverBadge.className = `gameover-badge ${won ? 'is-win' : 'is-loss'}`;
  el.gameoverBadge.textContent = won ? '★' : '!';

  if (won) {
    el.gameoverTitle.textContent = 'Pyramid Cleared!';
    el.gameoverSubtitle.textContent =
      'Brilliant matching! You removed every card from the pyramid to win Ultimatch Solitaire.';
    el.btnGameOverUndo.classList.add('hidden');
  } else {
    el.gameoverTitle.textContent = 'Out of Matches';
    el.gameoverSubtitle.textContent = `No valid matches remain with ${remaining} pyramid ${remaining === 1 ? 'card' : 'cards'} left. You can undo your last move to try another line or deal a fresh pyramid.`;
    el.btnGameOverUndo.classList.toggle('hidden', undoStack.length === 0);
  }

  el.gameoverMetrics.innerHTML = `
    <div class="gameover-metric">
      <strong>${gameState.turn}</strong>
      <span>Turns</span>
    </div>
    <div class="gameover-metric">
      <strong>${gameState.ultimatches}</strong>
      <span>Ultimatches</span>
    </div>
    <div class="gameover-metric">
      <strong>${won ? handLeft : remaining}</strong>
      <span>${won ? 'Cards Left' : 'Pyramid Left'}</span>
    </div>
  `;

  openModal(el.modalGameOver);
}

/* ==========================================================================
   Event Wiring & Keyboard Shortcuts
   ========================================================================== */
function updateSoundToggleUI() {
  el.btnSound.setAttribute('aria-pressed', String(sound.enabled));
  el.iconSoundOn.classList.toggle('hidden', !sound.enabled);
  el.iconSoundOff.classList.toggle('hidden', sound.enabled);
}

function bindEvents() {
  el.btnPlayMatch.addEventListener('click', executeSelectedMatch);
  el.btnClear.addEventListener('click', clearSelection);
  el.btnUndo.addEventListener('click', undoLastMove);
  el.btnHint.addEventListener('click', showHint);
  el.btnNewGame.addEventListener('click', startNewGame);
  el.btnPlayAgain.addEventListener('click', startNewGame);
  el.btnGameOverUndo.addEventListener('click', undoLastMove);

  el.btnSortColor.addEventListener('click', () => {
    sortBy = 'color';
    savePrefs();
    renderHand();
  });

  el.btnSortNumber.addEventListener('click', () => {
    sortBy = 'number';
    savePrefs();
    renderHand();
  });

  el.btnRules.addEventListener('click', () => openModal(el.modalRules));
  el.btnStats.addEventListener('click', openStatsModal);
  el.discardBtn.addEventListener('click', openDiscardModal);

  el.btnSound.addEventListener('click', () => {
    sound.setEnabled(!sound.enabled);
    updateSoundToggleUI();
    savePrefs();
    if (sound.enabled) sound.playSelect();
  });

  el.btnResetStats.addEventListener('click', () => {
    saveStats({
      played: 0,
      wins: 0,
      currentStreak: 0,
      bestStreak: 0,
      totalUltimatches: 0,
      bestUltimatchesInWin: 0,
    });
    openStatsModal();
    showToast('Statistics reset.', 'default', 1600);
  });

  // Modal close buttons & backdrop clicks
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-close-modal');
      const modal = document.getElementById(targetId);
      if (modal) closeModal(modal);
    });
  });

  [el.modalRules, el.modalDiscard, el.modalStats, el.modalGameOver].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoLastMove();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (isAnyModalOpen()) {
        closeAllModals();
      } else {
        clearSelection();
      }
      return;
    }

    if (isAnyModalOpen()) return;

    const key = e.key.toLowerCase();
    if (key === 'enter' && !el.btnPlayMatch.disabled) {
      e.preventDefault();
      executeSelectedMatch();
    } else if (key === 'z') {
      undoLastMove();
    } else if (key === 'h') {
      showHint();
    } else if (key === 's') {
      sortBy = sortBy === 'color' ? 'number' : 'color';
      savePrefs();
      renderHand();
      showToast(`Sorted hand by ${sortBy}.`, 'default', 1200);
    } else if (key === '?') {
      openModal(el.modalRules);
    }
  });
}

/* ==========================================================================
   Boot
   ========================================================================== */
function init() {
  const prefs = loadPrefs();
  sortBy = prefs.sortBy === 'number' ? 'number' : 'color';
  sound.setEnabled(prefs.sound !== false);
  updateSoundToggleUI();
  bindEvents();
  startNewGame();
}

init();
