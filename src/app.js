/**
 * Ultimatch — Interactive Tabletop Controller
 * Supports:
 * 1. Solitaire (1 Player)
 * 2. Pass & Play (2–5 Players, shared device with inline Privacy Shield)
 * 3. Online Room (2–5 Players, zero-backend WebRTC P2P with refresh reconnect, trade vibes & pings)
 */
import {
  COLOR_META,
  PLAYER_SETUP,
  TRADE_VIBES,
  createSolitaireGame,
  createMultiplayerGame,
  donateToAltaHand,
  setTradeOffer,
  executeTrade,
  getPassEligibility,
  passTurn,
  evaluateMatch,
  playMove,
  resolveUltimatchReward,
  getBestHint,
  countRemainingPyramid,
  getActivePlayer,
  sortHandCards,
} from './engine.js';
import {
  OnlineRoomController,
  normalizeRoomCode,
  readTabSession,
  readHostBackup,
  readGuestSeatHint,
} from './online.js';
import { renderCardFaceMarkup, renderCardBackMarkup, describeCard } from './cards.js';
import { sound } from './audio.js';

const STATS_STORAGE_KEY = 'ultimatch_solitaire_stats_v1';
const COOP_STATS_STORAGE_KEY = 'ultimatch_coop_stats_v1';
const PREFS_STORAGE_KEY = 'ultimatch_solitaire_prefs_v1';

// Core Game State
let gameState = null;
let undoStack = [];
let selectedCards = []; // Array<{ source: 'hand'|'alta', id: string }>
let selectedTarget = null; // { row, col } | null
let activeHint = null;
let sortBy = 'color'; // 'color' | 'number'
let toastTimer = null;
let currentGameRecorded = false;
let lastRevealedKeys = new Set();
let lastDrawnIds = new Set();

// Pass & Play Privacy State
let usePrivacyCurtain = true;
let isHandShielded = false;
let shieldRecap = '';
let pendingRewardKeepId = null;

// Online Room State
let online = {
  active: false,
  controller: null,
  roomCode: null,
  isHost: false,
  viewerIndex: -1,
  seats: [],
  canUndo: false,
  connectionStatus: 'idle',
  connectionDetail: '',
  selectedVibe: 'helpful',
  pingMode: false,
  activePing: null, // { key, fromName, timer }
  lastSeq: -1,
  inLobby: false,
};

// Remembered Setup Config
let lastConfig = {
  mode: 'solitaire',
  playerCount: 2,
  playerNames: ['Player 1', 'Player 2', 'Player 3', 'Player 4', 'Player 5'],
  onlineDisplayName: 'Player 1',
  rules: {
    extraAltaCards: 0,
    maxTradesPerTurn: 1,
    removeOneStartingAlta: false,
    keepBothUltimatchInHand: false,
  },
  usePrivacyCurtain: true,
};

let setupDraftMode = 'solitaire';
let setupDraftCount = 2;

// Trade Modal Internal State
let tradeUi = {
  view: 'overview', // 'overview' | 'teammate-shield' | 'teammate-pick' | 'return-shield'
  teammateIndex: null,
  teammatePickedCardId: null,
  selectedPartnerIndex: null,
  selectedGiveCardId: null,
};

// Cached DOM References
const el = {
  appRoot: document.getElementById('app-root'),
  btnModeBadge: document.getElementById('btn-mode-badge'),
  rosterBar: document.getElementById('roster-bar'),
  rosterList: document.getElementById('roster-list'),
  rosterStatus: document.getElementById('roster-status'),
  onlineBanner: document.getElementById('online-status-banner'),
  onlineStatusText: document.getElementById('online-status-text'),
  btnOnlineRoomInfo: document.getElementById('btn-online-room-info'),
  pyramidStage: document.getElementById('pyramid-stage'),
  aidUltiNote: document.getElementById('aid-ulti-note'),
  altaDock: document.getElementById('alta-dock'),
  altaCount: document.getElementById('alta-count'),
  altaHint: document.getElementById('alta-hint'),
  btnPingMode: document.getElementById('btn-ping-mode'),
  altaTray: document.getElementById('alta-tray'),
  handTitle: document.getElementById('hand-title'),
  handTray: document.getElementById('hand-tray'),
  handCount: document.getElementById('hand-count'),
  handSelectedNote: document.getElementById('hand-selected-note'),
  btnHideHand: document.getElementById('btn-hide-hand'),
  privacyShield: document.getElementById('privacy-shield'),
  privacyRecap: document.getElementById('privacy-recap'),
  privacyHeading: document.getElementById('privacy-heading'),
  privacySub: document.getElementById('privacy-sub'),
  btnRevealHand: document.getElementById('btn-reveal-hand'),
  drawPileVisual: document.getElementById('draw-pile-visual'),
  drawCount: document.getElementById('draw-count'),
  discardBtn: document.getElementById('btn-discard-pile'),
  discardCount: document.getElementById('discard-count'),
  statPyramid: document.getElementById('stat-pyramid'),
  statUltimatches: document.getElementById('stat-ultimatches'),
  statTurn: document.getElementById('stat-turn'),
  matchFeedback: document.getElementById('match-feedback'),
  onlineVibeBar: document.getElementById('online-vibe-bar'),
  toastBanner: document.getElementById('toast-banner'),
  btnPlayMatch: document.getElementById('btn-play-match'),
  btnTrade: document.getElementById('btn-trade'),
  btnTradeLabel: document.getElementById('btn-trade-label'),
  btnPass: document.getElementById('btn-pass'),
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
  // Setup Modal
  modalSetup: document.getElementById('modal-setup'),
  tabSolitaire: document.getElementById('tab-mode-solitaire'),
  tabMultiplayer: document.getElementById('tab-mode-multiplayer'),
  tabOnline: document.getElementById('tab-mode-online'),
  panelSolitaire: document.getElementById('setup-panel-solitaire'),
  panelMultiplayer: document.getElementById('setup-panel-multiplayer'),
  panelOnline: document.getElementById('setup-panel-online'),
  playerCountRow: document.getElementById('player-count-row'),
  setupDealNote: document.getElementById('setup-deal-note'),
  playerNamesGrid: document.getElementById('player-names-grid'),
  optExtraAlta: document.getElementById('opt-extra-alta'),
  optTwoTrades: document.getElementById('opt-two-trades'),
  optRemoveAlta: document.getElementById('opt-remove-alta'),
  optKeepBoth: document.getElementById('opt-keep-both'),
  optPrivacyCurtain: document.getElementById('opt-privacy-curtain'),
  btnStartSolitaire: document.getElementById('btn-start-solitaire'),
  btnStartMultiplayer: document.getElementById('btn-start-multiplayer'),
  onlinePlayerName: document.getElementById('online-player-name'),
  onlineRoomCode: document.getElementById('online-room-code'),
  onlineSetupStatus: document.getElementById('online-setup-status'),
  onlineRestoreRow: document.getElementById('online-restore-row'),
  btnOnlineRestoreHost: document.getElementById('btn-online-restore-host'),
  btnOnlineHost: document.getElementById('btn-online-host'),
  btnOnlineJoin: document.getElementById('btn-online-join'),
  // Online Lobby Modal
  modalLobby: document.getElementById('modal-online-lobby'),
  lobbyTitle: document.getElementById('lobby-modal-title'),
  lobbySubtitle: document.getElementById('lobby-modal-subtitle'),
  lobbyRoomCode: document.getElementById('lobby-room-code'),
  lobbyConnStatus: document.getElementById('lobby-conn-status'),
  lobbyPlayerCount: document.getElementById('lobby-player-count'),
  lobbySeatsList: document.getElementById('lobby-seats-list'),
  lobbyRulesSection: document.getElementById('lobby-rules-section'),
  lobbyRulesHint: document.getElementById('lobby-rules-hint'),
  lobbyOptExtraAlta: document.getElementById('lobby-opt-extra-alta'),
  lobbyOptTwoTrades: document.getElementById('lobby-opt-two-trades'),
  lobbyOptRemoveAlta: document.getElementById('lobby-opt-remove-alta'),
  lobbyOptKeepBoth: document.getElementById('lobby-opt-keep-both'),
  btnCopyInvite: document.getElementById('btn-copy-invite'),
  btnCopyCode: document.getElementById('btn-copy-code'),
  btnLobbyDeal: document.getElementById('btn-lobby-deal'),
  btnLobbyResume: document.getElementById('btn-lobby-resume'),
  btnLobbyLeave: document.getElementById('btn-lobby-leave'),
  // Trade Modal
  modalTrade: document.getElementById('modal-trade'),
  tradeTitle: document.getElementById('trade-modal-title'),
  tradeSubtitle: document.getElementById('trade-modal-subtitle'),
  tradeBody: document.getElementById('trade-modal-body'),
  // Alta Reveal Modal
  modalAltaReveal: document.getElementById('modal-alta-reveal'),
  altaRevealSubtitle: document.getElementById('alta-reveal-subtitle'),
  altaRevealCards: document.getElementById('alta-reveal-cards'),
  altaRevealStarter: document.getElementById('alta-reveal-starter'),
  btnAltaRevealContinue: document.getElementById('btn-alta-reveal-continue'),
  // Ultimatch Reward Modal
  modalReward: document.getElementById('modal-ultimatch-reward'),
  rewardSubtitle: document.getElementById('reward-modal-subtitle'),
  rewardChoices: document.getElementById('reward-choices'),
  btnConfirmReward: document.getElementById('btn-confirm-reward'),
  // Info Modals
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
  btnGameOverSetup: document.getElementById('btn-gameover-setup'),
  btnGameOverUndo: document.getElementById('btn-gameover-undo'),
};

/* ==========================================================================
   Persistence & URL Helpers
   ========================================================================== */
function loadStatsByKey(key) {
  const defaults = {
    played: 0,
    wins: 0,
    currentStreak: 0,
    bestStreak: 0,
    totalUltimatches: 0,
  };
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

function saveStatsByKey(key, stats) {
  try {
    localStorage.setItem(key, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
}

function recordGameOutcome(won) {
  if (currentGameRecorded) return;
  currentGameRecorded = true;
  const key = gameState.mode === 'multiplayer' ? COOP_STATS_STORAGE_KEY : STATS_STORAGE_KEY;
  const stats = loadStatsByKey(key);
  stats.played += 1;
  stats.totalUltimatches += gameState.ultimatches;
  if (won) {
    stats.wins += 1;
    stats.currentStreak += 1;
    stats.bestStreak = Math.max(stats.bestStreak, stats.currentStreak);
  } else {
    stats.currentStreak = 0;
  }
  saveStatsByKey(key, stats);
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { sound: true, sortBy: 'color', lastConfig };
    const parsed = JSON.parse(raw);
    return {
      sound: parsed.sound !== false,
      sortBy: parsed.sortBy === 'number' ? 'number' : 'color',
      lastConfig: parsed.lastConfig
        ? {
            ...lastConfig,
            ...parsed.lastConfig,
            rules: { ...lastConfig.rules, ...(parsed.lastConfig.rules || {}) },
          }
        : lastConfig,
    };
  } catch {
    return { sound: true, sortBy: 'color', lastConfig };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ sound: sound.enabled, sortBy, lastConfig })
    );
  } catch {
    // Ignore storage errors
  }
}

function setUrlRoomCode(code) {
  try {
    const url = new URL(window.location.href);
    if (code) {
      url.searchParams.set('room', code);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history API errors
  }
}

function getRoomInviteUrl(code) {
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  return url.toString();
}

async function copyTextToClipboard(text, successMsg) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, 'default', 2000);
      return;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast(successMsg, 'default', 2000);
  } catch {
    showToast('Copy failed — copy the code manually.', 'default', 2200);
  } finally {
    ta.remove();
  }
}

/* ==========================================================================
   Toast Notifications & Modals
   ========================================================================== */
function showToast(message, variant = 'default', duration = 2500) {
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
  const focusable = modalEl.querySelector('.modal-close, .btn-play');
  if (focusable) focusable.focus();
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

function closeAllModals() {
  [
    el.modalSetup,
    el.modalLobby,
    el.modalTrade,
    el.modalAltaReveal,
    el.modalReward,
    el.modalRules,
    el.modalDiscard,
    el.modalStats,
    el.modalGameOver,
  ].forEach(closeModal);
}

function isAnyModalOpen() {
  return [
    el.modalSetup,
    el.modalLobby,
    el.modalTrade,
    el.modalAltaReveal,
    el.modalReward,
    el.modalRules,
    el.modalDiscard,
    el.modalStats,
    el.modalGameOver,
  ].some((m) => !m.classList.contains('hidden'));
}

/* ==========================================================================
   Perspective Helpers (Local vs Online)
   ========================================================================== */
function isOnlineGameActive() {
  return online.active && !online.inLobby && gameState?.mode === 'multiplayer';
}

function getLocalSeatIndex() {
  if (online.active && online.viewerIndex >= 0) {
    return online.viewerIndex;
  }
  if (!gameState) return 0;
  return gameState.phase === 'donate'
    ? gameState.donatePlayerIndex
    : gameState.currentPlayerIndex;
}

function getLocalViewerPlayer() {
  if (!gameState) return null;
  const idx = getLocalSeatIndex();
  return gameState.players[idx] || gameState.players[0];
}

function isMyTurnToAct() {
  if (!gameState || gameState.status !== 'playing') return false;
  if (!online.active) return !isHandShielded;
  if (online.inLobby || online.connectionStatus === 'reconnecting') return false;

  const myIdx = online.viewerIndex;
  if (myIdx < 0) return false;
  if (gameState.phase === 'donate') {
    return !gameState.pendingDonations.some((d) => d.playerIndex === myIdx);
  }
  if (gameState.phase === 'ultimatch-reward') {
    return gameState.pendingUltimatchReward?.playerIndex === myIdx;
  }
  return gameState.currentPlayerIndex === myIdx;
}

function canTeammateOfferOnline() {
  if (!isOnlineGameActive()) return false;
  if (gameState.status !== 'playing' || gameState.phase !== 'playing') return false;
  if (online.connectionStatus === 'reconnecting') return false;
  if (gameState.currentPlayerIndex === online.viewerIndex) return false;
  const maxTrades = gameState.rules?.maxTradesPerTurn || 1;
  if ((gameState.tradesUsedThisTurn || 0) >= maxTrades) return false;
  const myPlayer = getLocalViewerPlayer();
  return Boolean(myPlayer && myPlayer.hand.filter(Boolean).length > 0);
}

/* ==========================================================================
   Online Room Lifecycle (WebRTC via OnlineRoomController)
   ========================================================================== */
function setOnlineSetupStatus(message = '', variant = 'info') {
  if (!message) {
    el.onlineSetupStatus.classList.add('hidden');
    el.onlineSetupStatus.textContent = '';
    return;
  }
  el.onlineSetupStatus.textContent = message;
  el.onlineSetupStatus.className = 'online-inline-status';
  if (variant === 'error') el.onlineSetupStatus.classList.add('is-error');
  else if (variant === 'warn') el.onlineSetupStatus.classList.add('is-warn');
}

function setOnlineButtonsBusy(busy, mode = 'host') {
  el.btnOnlineHost.disabled = busy;
  el.btnOnlineJoin.disabled = busy;
  el.btnOnlineHost.textContent = busy && mode === 'host' ? 'Creating Room...' : 'Create Online Room';
  el.btnOnlineJoin.textContent = busy && mode === 'join' ? 'Joining...' : 'Join';
}

function ensureOnlineController() {
  if (online.controller) return online.controller;
  online.controller = new OnlineRoomController({
    onLobbyUpdate: handleOnlineLobbyUpdate,
    onStateUpdate: handleOnlineStateUpdate,
    onPing: handleOnlinePing,
    onConnectionChange: handleOnlineConnectionChange,
    onToast: (msg) => showToast(msg, 'default', 2400),
    onError: (msg) => {
      sound.playError();
      setOnlineSetupStatus(msg, 'error');
      showToast(msg, 'default', 3200);
      renderLobbyModal();
    },
  });
  return online.controller;
}

async function leaveOnlineRoom({ startSolo = true } = {}) {
  if (online.controller) {
    await online.controller.disconnect({ clearSession: true });
  }
  if (online.activePing?.timer) clearTimeout(online.activePing.timer);
  online = {
    ...online,
    active: false,
    roomCode: null,
    isHost: false,
    viewerIndex: -1,
    seats: [],
    canUndo: false,
    connectionStatus: 'idle',
    connectionDetail: '',
    pingMode: false,
    activePing: null,
    lastSeq: -1,
    inLobby: false,
  };
  setUrlRoomCode(null);
  closeModal(el.modalLobby);
  if (startSolo) {
    startSolitaireGame();
  }
}

async function hostOnlineRoom(displayName, restoreBackup = null) {
  const name = (displayName || lastConfig.onlineDisplayName || 'Host').trim() || 'Host';
  lastConfig.onlineDisplayName = name;
  savePrefs();

  const ctrl = ensureOnlineController();
  setOnlineButtonsBusy(true, 'host');
  setOnlineSetupStatus('Opening room and connecting to live relays...', 'warn');
  try {
    online.active = true;
    online.isHost = true;
    online.lastSeq = -1;
    const { roomCode } = await ctrl.hostRoom({
      playerName: name,
      rules: lastConfig.rules,
      restoreBackup,
    });
    online.roomCode = roomCode;
    setUrlRoomCode(roomCode);
    setOnlineSetupStatus('');
    closeModal(el.modalSetup);
    if (!restoreBackup?.fullState) {
      online.inLobby = true;
      renderLobbyModal();
      openModal(el.modalLobby);
    }
  } catch (err) {
    online.active = false;
    setOnlineSetupStatus(
      `Could not create online room: ${err?.message || 'Connection failed. Check your network or try again.'}`,
      'error'
    );
  } finally {
    setOnlineButtonsBusy(false);
  }
}

async function joinOnlineRoom(roomCode, displayName, savedClientId = null) {
  const code = normalizeRoomCode(roomCode);
  if (code.length < 4) {
    sound.playError();
    setOnlineSetupStatus('Enter a valid 4-character room code (e.g. K7M2).', 'error');
    showToast('Enter a 4-character room code.', 'default', 2200);
    return;
  }
  const name = (displayName || lastConfig.onlineDisplayName || 'Player').trim() || 'Player';
  lastConfig.onlineDisplayName = name;
  savePrefs();

  const ctrl = ensureOnlineController();
  setOnlineButtonsBusy(true, 'join');
  setOnlineSetupStatus(`Joining room ${code}...`, 'warn');
  try {
    online.active = true;
    online.isHost = false;
    online.roomCode = code;
    online.inLobby = true;
    online.seats = [];
    online.lastSeq = -1;
    setUrlRoomCode(code);
    setOnlineSetupStatus('');
    closeModal(el.modalSetup);
    renderLobbyModal();
    openModal(el.modalLobby);

    await ctrl.joinRoom({
      roomCode: code,
      playerName: name,
      clientId: savedClientId,
    });
  } catch (err) {
    online.active = false;
    closeModal(el.modalLobby);
    openModal(el.modalSetup);
    setOnlineSetupStatus(
      `Could not join room ${code}: ${err?.message || 'Connection failed.'}`,
      'error'
    );
  } finally {
    setOnlineButtonsBusy(false);
  }
}

function handleOnlineConnectionChange({ status, roomCode, detail, transportInfo }) {
  online.connectionStatus = status;
  online.connectionDetail = detail || transportInfo || '';
  if (roomCode) online.roomCode = roomCode;
  renderOnlineBanner();
  renderLobbyModal();
  if (gameState) renderAll();
}

function handleOnlineLobbyUpdate(lobby) {
  online.active = true;
  online.inLobby = true;
  online.roomCode = lobby.roomCode;
  online.isHost = Boolean(lobby.isHost);
  online.seats = lobby.seats || [];
  online.viewerIndex = lobby.viewerIndex ?? -1;
  if (lobby.rules) {
    lastConfig.rules = { ...lastConfig.rules, ...lobby.rules };
  }
  renderLobbyModal();
  if (el.modalLobby.classList.contains('hidden')) {
    openModal(el.modalLobby);
  }
  renderOnlineBanner();
}

function handleOnlineStateUpdate(update) {
  const prevState = gameState;
  const isNewSeq = update.seq !== online.lastSeq;
  online.lastSeq = update.seq;

  online.active = true;
  online.inLobby = false;
  online.roomCode = update.roomCode;
  online.isHost = Boolean(update.isHost);
  online.seats = update.seats || [];
  online.viewerIndex = update.viewerIndex;
  online.canUndo = Boolean(update.canUndo);

  closeModal(el.modalLobby);

  const next = update.state;
  const evt = next.lastEvent;

  // Reset local selections whenever the board advances
  if (isNewSeq) {
    selectedCards = [];
    selectedTarget = null;
    activeHint = null;
    lastRevealedKeys = new Set((evt?.revealedSlots || []).map((s) => `${s.row}-${s.col}`));
    lastDrawnIds = new Set();

    if (evt?.type === 'trade') {
      if (evt.activePlayerIndex === online.viewerIndex && evt.receivedCard) {
        lastDrawnIds.add(evt.receivedCard.id);
      } else if (evt.partnerIndex === online.viewerIndex && evt.givenCard) {
        lastDrawnIds.add(evt.givenCard.id);
      }
    } else if (evt?.type === 'ultimatch-resolved' && evt.playerIndex === online.viewerIndex && evt.keptCard) {
      lastDrawnIds.add(evt.keptCard.id);
    } else if (evt?.drawnCards) {
      evt.drawnCards.filter(Boolean).forEach((c) => lastDrawnIds.add(c.id));
    }
  }

  gameState = next;
  isHandShielded = false;

  if (gameState.status === 'playing') {
    currentGameRecorded = false;
  }

  renderAll();

  if (!isNewSeq) return;

  // Trigger audio, modals & celebratory toasts based on the event
  if (evt?.type === 'alta-reveal') {
    openAltaRevealModal(evt);
    return;
  }

  if (gameState.status === 'won') {
    sound.playWin();
    recordGameOutcome(true);
    setTimeout(() => showGameOverModal(true), 300);
    return;
  }

  if (gameState.status === 'lost') {
    sound.playLoss();
    recordGameOutcome(false);
    setTimeout(() => showGameOverModal(false), 320);
    return;
  }

  if (gameState.phase === 'ultimatch-reward') {
    sound.playUltimatch();
    if (gameState.pendingUltimatchReward?.playerIndex === online.viewerIndex) {
      openUltimatchRewardModal();
    } else {
      const actor = gameState.players[gameState.pendingUltimatchReward.playerIndex]?.name || 'Teammate';
      showToast(`★ ${actor} scored an ULTIMATCH! Choosing Alta-Hand card...`, 'ultimatch', 2800);
    }
    return;
  }

  if (evt?.type === 'ultimatch-resolved') {
    sound.playMatch();
    const actor = gameState.players[evt.playerIndex]?.name || 'Teammate';
    const altaDesc = evt.altaCard
      ? `${COLOR_META[evt.altaCard.color].name} ${evt.altaCard.number}`
      : 'a card';
    showToast(`★ ${actor} added ${altaDesc} to the Alta-Hand!`, 'ultimatch', 2400);
  } else if (evt?.type === 'ultimatch') {
    sound.playUltimatch();
    const actor = gameState.players[evt.playerIndex]?.name || 'Teammate';
    showToast(`★ ${actor} scored an ULTIMATCH! (+2 cards)`, 'ultimatch', 2600);
  } else if (evt?.type === 'match') {
    sound.playMatch();
    const actor = gameState.players[evt.playerIndex]?.name || 'Teammate';
    const tDesc = `${COLOR_META[evt.targetCard.color].name} ${evt.targetCard.number}`;
    showToast(`${actor} matched ${tDesc}!`, 'default', 2000);
  } else if (evt?.type === 'trade') {
    sound.playMatch();
    const activeName = gameState.players[evt.activePlayerIndex]?.name || 'Player';
    const partnerName = gameState.players[evt.partnerIndex]?.name || 'Teammate';
    if (evt.activePlayerIndex === online.viewerIndex && evt.receivedCard) {
      const cName = `${COLOR_META[evt.receivedCard.color].name} ${evt.receivedCard.number}`;
      showToast(`Traded with ${partnerName}! Received ${cName}.`, 'default', 2600);
    } else if (evt.partnerIndex === online.viewerIndex && evt.givenCard) {
      const cName = `${COLOR_META[evt.givenCard.color].name} ${evt.givenCard.number}`;
      showToast(`Traded with ${activeName}! Received ${cName}.`, 'default', 2600);
    } else {
      showToast(`${activeName} & ${partnerName} traded facedown.`, 'default', 2000);
    }
    if (!el.modalTrade.classList.contains('hidden')) {
      closeModal(el.modalTrade);
    }
  } else if (evt?.type === 'trade-offer') {
    const mateName = gameState.players[evt.fromPlayerIndex]?.name || 'Teammate';
    if (evt.fromPlayerIndex !== online.viewerIndex) {
      if (evt.hasOffer) {
        const vibe = evt.vibe && TRADE_VIBES[evt.vibe] ? ` (${TRADE_VIBES[evt.vibe].emoji} ${TRADE_VIBES[evt.vibe].label})` : '';
        sound.playSelect();
        showToast(`${mateName} offered a card facedown${vibe}!`, 'default', 2200);
      } else {
        showToast(`${mateName} retracted their trade offer.`, 'default', 1600);
      }
    }
    if (!el.modalTrade.classList.contains('hidden')) {
      renderTradeModal();
    }
  } else if (evt?.type === 'pass') {
    sound.playDeselect();
    const actor = gameState.players[evt.playerIndex]?.name || 'Player';
    showToast(
      `${actor} passed (+1 card). Streak: ${evt.consecutivePasses}/${gameState.players.length}`,
      'default',
      2400
    );
  } else if (prevState && prevState.turn !== gameState.turn) {
    sound.playSelect();
  }
}

function handleOnlinePing(payload) {
  if (!payload?.target) return;
  const key =
    payload.target.kind === 'alta'
      ? `alta:${payload.target.cardId}`
      : `pyr:${payload.target.row}-${payload.target.col}`;

  if (online.activePing?.timer) clearTimeout(online.activePing.timer);
  const timer = setTimeout(() => {
    online.activePing = null;
    renderPyramid();
    renderAltaHand();
  }, 3200);

  online.activePing = { key, fromName: payload.fromName, timer };
  sound.playSelect();

  let cardLabel = 'a card';
  if (payload.target.kind === 'alta') {
    const c = gameState?.altaHand?.find((x) => x.id === payload.target.cardId);
    if (c) cardLabel = `${COLOR_META[c.color].name} ${c.number} (Alta-Hand)`;
  } else if (payload.target.kind === 'pyramid') {
    const slot = gameState?.pyramid?.[payload.target.row]?.[payload.target.col];
    if (slot?.card) cardLabel = `${COLOR_META[slot.card.color].name} ${slot.card.number} (Pyramid)`;
  }
  showToast(`📍 ${payload.fromName} pointed at ${cardLabel}`, 'default', 2400);
  renderPyramid();
  renderAltaHand();
}

function triggerOnlinePing(target) {
  if (!isOnlineGameActive() || !online.controller) return;
  online.controller.sendPing(target);
  if (online.pingMode) {
    online.pingMode = false;
    renderAltaHand();
  }
}

/* ==========================================================================
   Local Game Lifecycle (Solitaire & Pass & Play)
   ========================================================================== */
function startSolitaireGame() {
  if (online.active) {
    leaveOnlineRoom({ startSolo: false });
  }
  lastConfig.mode = 'solitaire';
  savePrefs();
  gameState = createSolitaireGame();
  undoStack = [];
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;
  currentGameRecorded = false;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();
  isHandShielded = false;
  shieldRecap = '';
  closeAllModals();
  renderAll();
  showToast('Fresh 5-row pyramid dealt. Good luck!', 'default', 1800);
}

function startPassAndPlayGame(config) {
  if (online.active) {
    leaveOnlineRoom({ startSolo: false });
  }
  lastConfig = {
    ...lastConfig,
    mode: 'multiplayer',
    playerCount: config.playerCount,
    playerNames: config.playerNames.slice(),
    rules: { ...config.rules },
    usePrivacyCurtain: Boolean(config.usePrivacyCurtain),
  };
  usePrivacyCurtain = lastConfig.usePrivacyCurtain;
  savePrefs();

  gameState = createMultiplayerGame({
    playerCount: config.playerCount,
    playerNames: config.playerNames.slice(0, config.playerCount),
    rules: config.rules,
  });
  undoStack = [];
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;
  currentGameRecorded = false;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();
  isHandShielded = usePrivacyCurtain;
  shieldRecap = `${config.playerCount}-player Pass & Play dealt! Each player secretly donates 1 card to the Alta-Hand.`;
  closeAllModals();
  renderAll();
  showToast(`Pass & Play (${config.playerCount} players) — Donate to the Alta-Hand!`, 'default', 2600);
}

function restartCurrentMode() {
  if (online.active) {
    if (online.isHost && online.controller) {
      closeAllModals();
      online.controller.startOnlineGame();
    }
    return;
  }
  if (lastConfig.mode === 'multiplayer') {
    startPassAndPlayGame(lastConfig);
  } else {
    startSolitaireGame();
  }
}

function clearSelection() {
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;
  renderAll();
}

function undoLastMove() {
  if (online.active) {
    if (online.isHost && online.canUndo && online.controller) {
      online.controller.sendAction({ kind: 'undo' });
    }
    return;
  }
  if (undoStack.length === 0) return;
  const previousPlayerId = getActivePlayer(gameState).id;
  gameState = undoStack.pop();
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();
  closeModal(el.modalGameOver);
  closeModal(el.modalReward);
  closeModal(el.modalAltaReveal);
  closeModal(el.modalTrade);

  if (gameState.mode === 'multiplayer' && usePrivacyCurtain && getActivePlayer(gameState).id !== previousPlayerId) {
    isHandShielded = true;
    shieldRecap = 'Undid last move.';
  } else {
    isHandShielded = false;
  }

  sound.playDeselect();
  renderAll();
  showToast('Undid last move.', 'default', 1400);
}

/* ==========================================================================
   Selection Helpers (Unified Hand + Alta-Hand)
   ========================================================================== */
function getSelectedCardObjects() {
  const viewer = getLocalViewerPlayer();
  const hand = (viewer?.hand || []).filter(Boolean);
  const alta = (gameState?.altaHand || []).filter(Boolean);
  return selectedCards
    .map((sel) => {
      const list = sel.source === 'alta' ? alta : hand;
      const card = list.find((c) => c.id === sel.id);
      return card ? { ...sel, card } : null;
    })
    .filter(Boolean);
}

function isCardSelected(source, id) {
  return selectedCards.some((s) => s.source === source && s.id === id);
}

function getSelectedPyramidSlot() {
  if (!selectedTarget) return null;
  const slot = gameState.pyramid[selectedTarget.row]?.[selectedTarget.col];
  if (!slot || slot.removed || !slot.faceUp) return null;
  return slot;
}

function toggleCardSelection(source, cardId) {
  if (gameState.status !== 'playing') return;
  if (!online.active && isHandShielded) return;
  if (gameState.phase === 'ultimatch-reward') return;

  // Online Ping Mode intercepts Alta-Hand taps to broadcast a public ping!
  if (online.active && online.pingMode && source === 'alta') {
    triggerOnlinePing({ kind: 'alta', cardId });
    return;
  }

  const teammateOffering = canTeammateOfferOnline();
  const myTurn = isMyTurnToAct();

  if (gameState.phase === 'donate') {
    if (!myTurn || source !== 'hand') return;
  } else if (online.active && !myTurn) {
    // Non-active online teammate can ONLY select 1 card from their own hand to offer as a silent trade!
    if (!teammateOffering || source !== 'hand') return;
  }

  activeHint = null;
  const maxSelect = gameState.phase === 'donate' || (online.active && !myTurn) ? 1 : 2;
  const idx = selectedCards.findIndex((s) => s.source === source && s.id === cardId);

  if (idx !== -1) {
    selectedCards.splice(idx, 1);
    sound.playDeselect();
  } else {
    if (selectedCards.length >= maxSelect) {
      selectedCards.shift();
    }
    selectedCards.push({ source, id: cardId });
    sound.playSelect();
  }

  renderAll();
}

function selectPyramidCard(row, col) {
  if (gameState.status !== 'playing' || gameState.phase !== 'playing') return;
  const slot = gameState.pyramid[row]?.[col];
  if (!slot || slot.removed || !slot.faceUp) return;

  if (online.active && online.pingMode) {
    triggerOnlinePing({ kind: 'pyramid', row, col });
    return;
  }

  if (!isMyTurnToAct()) return;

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

/* ==========================================================================
   Action Execution (Local OR Online Intent Dispatch)
   ========================================================================== */
function executePrimaryAction() {
  if (gameState.status !== 'playing') return;

  // Online teammate silent trade offer action
  if (canTeammateOfferOnline()) {
    const sel = getSelectedCardObjects();
    const myOfferedCardId = gameState.tradeOffers?.[online.viewerIndex];
    if (sel.length === 1 && sel[0].source === 'hand') {
      online.controller.sendAction({
        kind: 'tradeOffer',
        cardId: sel[0].id,
        vibe: online.selectedVibe,
      });
      selectedCards = [];
      sound.playMatch();
      const v = TRADE_VIBES[online.selectedVibe];
      showToast(`Placed facedown offer (${v.emoji} ${v.label})!`, 'default', 2000);
      renderAll();
    } else if (myOfferedCardId) {
      online.controller.sendAction({ kind: 'tradeOffer', cardId: null, vibe: null });
      sound.playDeselect();
      showToast('Retracted trade offer.', 'default', 1600);
    }
    return;
  }

  if (gameState.phase === 'donate') {
    executeDonateAction();
    return;
  }

  executeSelectedMatch();
}

function executeDonateAction() {
  if (gameState.phase !== 'donate' || !isMyTurnToAct()) return;
  const sel = getSelectedCardObjects();
  if (sel.length !== 1 || sel[0].source !== 'hand') return;

  if (online.active) {
    online.controller.sendAction({ kind: 'donate', cardId: sel[0].id });
    selectedCards = [];
    sound.playMatch();
    showToast('Card donated facedown! Waiting for teammates...', 'default', 2000);
    renderAll();
    return;
  }

  const donorName = getActivePlayer(gameState).name;
  undoStack.push(gameState);
  const next = donateToAltaHand(gameState, sel[0].id);
  gameState = next;
  selectedCards = [];
  selectedTarget = null;
  sound.playMatch();

  if (gameState.phase === 'donate') {
    isHandShielded = usePrivacyCurtain;
    shieldRecap = `${donorName} donated a card facedown to the Alta-Hand.`;
    renderAll();
    showToast(
      `${donorName} donated facedown (${gameState.pendingDonations.length}/${gameState.players.length}).`,
      'default',
      1800
    );
  } else {
    isHandShielded = usePrivacyCurtain;
    const starter = gameState.players[gameState.currentPlayerIndex];
    shieldRecap = `${starter.name} donated the highest card and starts play!`;
    renderAll();
    openAltaRevealModal(gameState.lastEvent);
  }
}

function executeSelectedMatch() {
  if (gameState.phase !== 'playing' || !isMyTurnToAct()) return;

  const selectedObjs = getSelectedCardObjects();
  const targetSlot = getSelectedPyramidSlot();
  if (!targetSlot || selectedObjs.length === 0) return;

  const playedCards = selectedObjs.map((o) => o.card);
  const evaluation = evaluateMatch(playedCards, targetSlot.card);
  if (!evaluation.valid) {
    sound.playError();
    showToast(evaluation.reason, 'default', 2400);
    return;
  }

  const handCardIds = selectedObjs.filter((o) => o.source === 'hand').map((o) => o.id);
  const altaCardIds = selectedObjs.filter((o) => o.source === 'alta').map((o) => o.id);

  if (online.active) {
    online.controller.sendAction({
      kind: 'playMove',
      handCardIds,
      altaCardIds,
      targetRow: targetSlot.row,
      targetCol: targetSlot.col,
    });
    selectedCards = [];
    selectedTarget = null;
    activeHint = null;
    renderAll();
    return;
  }

  const actingPlayerName = getActivePlayer(gameState).name;
  undoStack.push(gameState);
  const nextState = playMove(gameState, {
    handCardIds,
    altaCardIds,
    targetRow: targetSlot.row,
    targetCol: targetSlot.col,
  });

  const evt = nextState.lastEvent;
  lastRevealedKeys = new Set((evt?.revealedSlots || []).map((s) => `${s.row}-${s.col}`));
  lastDrawnIds = new Set((evt?.drawnCards || []).map((c) => c.id));

  gameState = nextState;
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;

  if (gameState.status === 'won') {
    sound.playWin();
    recordGameOutcome(true);
    isHandShielded = false;
    renderAll();
    setTimeout(() => showGameOverModal(true), 320);
    return;
  }

  if (gameState.phase === 'ultimatch-reward') {
    sound.playUltimatch();
    renderAll();
    openUltimatchRewardModal();
    return;
  }

  const targetDesc = `${COLOR_META[targetSlot.card.color].name} ${targetSlot.card.number}`;
  if (evt?.type === 'ultimatch') {
    sound.playUltimatch();
    const reshuffleNote = evt.reshuffled ? ' (Discard reshuffled!)' : '';
    showToast(`★ ULTIMATCH! +2 cards drawn${reshuffleNote}`, 'ultimatch', 2800);
    if (gameState.mode === 'multiplayer') {
      isHandShielded = usePrivacyCurtain;
      shieldRecap = `${actingPlayerName} scored an ★ ULTIMATCH on ${targetDesc} and drew +2 cards!`;
    }
  } else {
    sound.playMatch();
    if (gameState.mode === 'multiplayer') {
      isHandShielded = usePrivacyCurtain;
      const revNote = evt?.revealedSlots?.length
        ? ` and revealed ${evt.revealedSlots.length} pyramid ${evt.revealedSlots.length === 1 ? 'card' : 'cards'}`
        : '';
      shieldRecap = `${actingPlayerName} matched ${targetDesc}${revNote}.`;
      showToast(`${actingPlayerName} matched ${targetDesc}!`, 'default', 1900);
    } else if (evt?.revealedSlots?.length > 0) {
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

function executePassAction() {
  if (gameState.mode !== 'multiplayer' || gameState.phase !== 'playing' || !isMyTurnToAct()) return;
  const eligibility = getPassEligibility(gameState);
  if (!eligibility.canPass) {
    sound.playError();
    showToast(eligibility.reason, 'default', 2400);
    return;
  }

  if (online.active) {
    online.controller.sendAction({ kind: 'pass' });
    selectedCards = [];
    selectedTarget = null;
    activeHint = null;
    renderAll();
    return;
  }

  const passingPlayerName = getActivePlayer(gameState).name;
  undoStack.push(gameState);
  const next = passTurn(gameState);
  gameState = next;
  selectedCards = [];
  selectedTarget = null;
  activeHint = null;
  lastRevealedKeys = new Set();
  lastDrawnIds = new Set();

  if (gameState.status === 'lost') {
    sound.playLoss();
    recordGameOutcome(false);
    isHandShielded = false;
    renderAll();
    setTimeout(() => showGameOverModal(false), 320);
    return;
  }

  sound.playDeselect();
  isHandShielded = usePrivacyCurtain;
  const reshuffleNote = gameState.lastEvent?.reshuffled ? ' (Discard reshuffled)' : '';
  shieldRecap = `${passingPlayerName} passed and drew 1 card${reshuffleNote}. Pass streak: ${gameState.consecutivePasses}/${gameState.players.length}.`;
  renderAll();
  showToast(
    `${passingPlayerName} passed (+1 card). Streak: ${gameState.consecutivePasses}/${gameState.players.length}`,
    'default',
    2400
  );
}

function showHint() {
  if (gameState.status !== 'playing' || gameState.phase !== 'playing' || !isMyTurnToAct()) return;
  const hint = getBestHint(gameState);
  if (!hint) {
    if (gameState.mode === 'multiplayer') {
      showToast('No matches available — Trade with a teammate or Pass (+1)!', 'default', 2400);
    } else {
      showToast('No valid matches remaining.', 'default', 2000);
    }
    return;
  }
  activeHint = hint;
  selectedCards = [
    ...(hint.handCardIds || []).map((id) => ({ source: 'hand', id })),
    ...(hint.altaCardIds || []).map((id) => ({ source: 'alta', id })),
  ];
  selectedTarget = { row: hint.targetRow, col: hint.targetCol };
  sound.playSelect();
  renderAll();
  const label = hint.evaluation.isUltimatch ? '★ Ultimatch Hint' : 'Hint';
  showToast(
    `${label}: ${hint.evaluation.summary}`,
    hint.evaluation.isUltimatch ? 'ultimatch' : 'default',
    2600
  );
}

/* ==========================================================================
   Rendering: Core Tabletop
   ========================================================================== */
function renderAll() {
  if (!gameState) return;
  const isMulti = gameState.mode === 'multiplayer';
  el.appRoot.classList.toggle('mode-multiplayer', isMulti);
  el.appRoot.classList.toggle('pyramid-6-rows', gameState.rows === 6);

  renderHeader();
  renderOnlineBanner();
  renderRoster();
  renderPiles();
  renderPyramid();
  renderAltaHand();
  renderActionDock();
  renderHand();
}

function renderHeader() {
  const isMulti = gameState.mode === 'multiplayer';
  if (online.active && online.roomCode) {
    el.btnModeBadge.textContent = `Online · ${online.roomCode}`;
    el.btnModeBadge.title = 'Open Online Room Lobby & Invite Link';
  } else if (isMulti) {
    el.btnModeBadge.textContent = `Pass & Play · ${gameState.players.length}P`;
    el.btnModeBadge.title = 'Switch mode or configure players';
  } else {
    el.btnModeBadge.textContent = 'Solitaire';
    el.btnModeBadge.title = 'Switch mode or configure players';
  }

  const remaining = countRemainingPyramid(gameState.pyramid);
  const total = (gameState.rows * (gameState.rows + 1)) / 2;
  el.statPyramid.textContent = `${remaining} / ${total}`;
  el.statUltimatches.textContent = String(gameState.ultimatches);
  el.statTurn.textContent = String(gameState.turn);

  if (isMulti && !gameState.rules?.keepBothUltimatchInHand) {
    el.aidUltiNote.innerHTML =
      '<strong>ULTIMATCH!</strong><span>Match <em>both</em> number &amp; color with 2 cards to draw <strong>+2</strong> (1 to hand, 1 to Alta-Hand).</span>';
  } else {
    el.aidUltiNote.innerHTML =
      '<strong>ULTIMATCH!</strong><span>Match <em>both</em> number &amp; color with 2 cards to draw <strong>+2</strong> into your hand.</span>';
  }
}

function renderOnlineBanner() {
  const showBanner =
    online.active &&
    (online.connectionStatus === 'connecting' || online.connectionStatus === 'reconnecting');
  el.onlineBanner.classList.toggle('hidden', !showBanner);
  if (showBanner) {
    el.onlineStatusText.textContent =
      online.connectionStatus === 'reconnecting'
        ? `Reconnecting to host for room ${online.roomCode}...`
        : online.connectionDetail || `Connecting to room ${online.roomCode}...`;
  }
}

function renderRoster() {
  if (gameState.mode !== 'multiplayer') {
    el.rosterBar.classList.add('hidden');
    return;
  }

  el.rosterBar.classList.remove('hidden');
  el.rosterList.innerHTML = '';

  const activeIdx =
    gameState.phase === 'donate' ? gameState.donatePlayerIndex : gameState.currentPlayerIndex;

  gameState.players.forEach((player, idx) => {
    const isMe = online.active && idx === online.viewerIndex;
    const seatMeta = online.active ? online.seats[idx] : null;
    const isDisconnected = Boolean(seatMeta && !seatMeta.connected);
    const isActivePill =
      gameState.status === 'playing' &&
      (gameState.phase === 'donate'
        ? !gameState.pendingDonations.some((d) => d.playerIndex === idx) &&
          (online.active || idx === activeIdx)
        : idx === activeIdx);

    const pill = document.createElement('div');
    pill.className = `roster-pill ${isActivePill ? 'is-active' : ''} ${isDisconnected ? 'is-disconnected' : ''}`;

    const donated =
      gameState.phase === 'donate' &&
      gameState.pendingDonations.some((d) => d.playerIndex === idx);
    const hasOffer = gameState.phase === 'playing' && Boolean(gameState.tradeOffers?.[idx]);
    const vibeId = gameState.tradeOfferVibes?.[idx];
    const vibeEmoji = vibeId && TRADE_VIBES[vibeId] ? `${TRADE_VIBES[vibeId].emoji} ` : '';
    const passed =
      gameState.phase === 'playing' &&
      Array.isArray(gameState.passedStreakIndices) &&
      gameState.passedStreakIndices.includes(idx);

    let tagHtml = '';
    if (isDisconnected) tagHtml = '<span class="roster-tag tag-passed">Offline</span>';
    else if (donated) tagHtml = '<span class="roster-tag tag-donated">Donated</span>';
    else if (hasOffer) tagHtml = `<span class="roster-tag tag-offer">${vibeEmoji}Offer</span>`;
    else if (passed) tagHtml = '<span class="roster-tag tag-passed">Passed</span>';

    pill.innerHTML = `
      <span class="roster-dot" aria-hidden="true"></span>
      <span>${escapeHtml(player.name)}${isMe ? ' (You)' : ''}</span>
      <span class="roster-card-count">${player.hand.length}</span>
      ${tagHtml}
    `;
    el.rosterList.appendChild(pill);
  });

  if (gameState.phase === 'donate') {
    const remainingDonors = gameState.players.length - gameState.pendingDonations.length;
    el.rosterStatus.innerHTML = `<span>Alta-Hand Setup · ${remainingDonors} ${remainingDonors === 1 ? 'player' : 'players'} left to donate</span>`;
  } else if (gameState.consecutivePasses > 0 && gameState.status === 'playing') {
    const critical = gameState.consecutivePasses >= gameState.players.length - 1;
    el.rosterStatus.innerHTML = `
      <span class="pass-streak-pill ${critical ? 'is-critical' : ''}">
        ⚠ Pass Streak: ${gameState.consecutivePasses} / ${gameState.players.length}${critical ? ' — Next pass loses!' : ''}
      </span>
    `;
  } else if (gameState.status === 'playing') {
    const tradesLeft = Math.max(
      0,
      (gameState.rules?.maxTradesPerTurn || 1) - (gameState.tradesUsedThisTurn || 0)
    );
    const turnOwner = gameState.players[gameState.currentPlayerIndex]?.name || 'Player';
    const turnLabel =
      online.active && gameState.currentPlayerIndex === online.viewerIndex
        ? 'Your Turn'
        : `${escapeHtml(turnOwner)}'s Turn`;
    el.rosterStatus.innerHTML = `<span>${turnLabel} · Trades left: <strong>${tradesLeft}</strong></span>`;
  } else {
    el.rosterStatus.innerHTML = '';
  }
}

function renderPiles() {
  const drawLen = gameState.drawPile.length;
  el.drawCount.textContent = String(drawLen);
  if (drawLen === 0) {
    el.drawPileVisual.innerHTML = '<div class="pile-empty-ring"><span>Empty</span></div>';
  } else {
    const layers =
      drawLen > 8
        ? '<div class="deck-stack-layer layer-2"></div><div class="deck-stack-layer layer-1"></div>'
        : drawLen > 2
          ? '<div class="deck-stack-layer layer-1"></div>'
          : '';
    el.drawPileVisual.innerHTML = `${layers}${renderCardBackMarkup()}`;
  }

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
  const myTurn = isMyTurnToAct();
  const playedCards = myTurn ? getSelectedCardObjects().map((o) => o.card) : [];
  const canClickPyramid =
    gameState.status === 'playing' &&
    gameState.phase === 'playing' &&
    (myTurn || (online.active && online.pingMode));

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
          myTurn && selectedTarget && selectedTarget.row === slot.row && selectedTarget.col === slot.col
        );
        const isHinted = Boolean(
          myTurn && activeHint && activeHint.targetRow === slot.row && activeHint.targetCol === slot.col
        );
        const pingKey = `pyr:${slot.row}-${slot.col}`;
        const isPinged = online.activePing?.key === pingKey;

        if (isSelected) btn.classList.add('is-selected');
        if (isHinted) btn.classList.add('is-hinted');
        if (isPinged) btn.classList.add('is-pinged');

        if (playedCards.length > 0 && myTurn && gameState.phase === 'playing') {
          const check = evaluateMatch(playedCards, slot.card);
          if (check.isUltimatch) {
            btn.classList.add('is-ultimatchable');
          } else if (check.valid) {
            btn.classList.add('is-matchable');
          }
        }

        btn.disabled = !canClickPyramid;
        btn.setAttribute('aria-label', `Pyramid card: ${describeCard(slot.card)}`);
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.innerHTML = `${
          isPinged ? `<span class="card-ping-tag">📍 ${escapeHtml(online.activePing.fromName)}</span>` : ''
        }${renderCardFaceMarkup(slot.card)}`;

        btn.addEventListener('click', () => selectPyramidCard(slot.row, slot.col));
        btn.addEventListener('contextmenu', (e) => {
          if (isOnlineGameActive() && gameState.phase === 'playing') {
            e.preventDefault();
            triggerOnlinePing({ kind: 'pyramid', row: slot.row, col: slot.col });
          }
        });
        btn.addEventListener('dblclick', () => {
          if (myTurn && !online.pingMode && gameState.phase === 'playing' && selectedCards.length > 0) {
            selectedTarget = { row: slot.row, col: slot.col };
            const check = evaluateMatch(
              getSelectedCardObjects().map((o) => o.card),
              slot.card
            );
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

function renderAltaHand() {
  if (gameState.mode !== 'multiplayer') {
    el.altaDock.classList.add('hidden');
    return;
  }

  el.altaDock.classList.remove('hidden');
  el.altaTray.innerHTML = '';

  const showPingBtn =
    isOnlineGameActive() && gameState.phase === 'playing' && gameState.status === 'playing';
  el.btnPingMode.classList.toggle('hidden', !showPingBtn);
  el.btnPingMode.classList.toggle('is-active', online.pingMode);
  el.btnPingMode.setAttribute('aria-pressed', String(online.pingMode));
  el.btnPingMode.textContent = online.pingMode ? '📍 Tap Card to Ping' : '📍 Ping Card';

  if (gameState.phase === 'donate') {
    const donated = gameState.pendingDonations.length;
    const total = gameState.players.length;
    el.altaCount.textContent = `${donated} / ${total} donated`;
    el.altaHint.textContent = online.active
      ? 'Everyone donates 1 card simultaneously — cards reveal together!'
      : 'Donated cards stay facedown until every player has contributed';

    if (donated === 0) {
      el.altaTray.innerHTML = '<p class="alta-empty-msg">Waiting for players to donate 1 card facedown...</p>';
    } else {
      for (let i = 0; i < donated; i++) {
        const wrap = document.createElement('div');
        wrap.className = 'alta-card-wrap';
        wrap.innerHTML = renderCardBackMarkup();
        el.altaTray.appendChild(wrap);
      }
    }
    return;
  }

  const alta = sortHandCards((gameState.altaHand || []).filter(Boolean), sortBy);
  el.altaCount.textContent = `${alta.length} ${alta.length === 1 ? 'card' : 'cards'}`;
  el.altaHint.textContent = online.active
    ? 'Shared public cards · Right-click or tap Ping to point out a combo'
    : 'Shared public cards — combine with your hand or play directly';

  if (alta.length === 0) {
    el.altaTray.innerHTML = '<p class="alta-empty-msg">Alta-hand is empty. Score an Ultimatch to add a card!</p>';
    return;
  }

  const myTurn = isMyTurnToAct();
  const interactive =
    gameState.status === 'playing' &&
    gameState.phase === 'playing' &&
    (myTurn || (online.active && online.pingMode));

  alta.forEach((card) => {
    const isSelected = myTurn && isCardSelected('alta', card.id);
    const isHinted = Boolean(myTurn && activeHint && (activeHint.altaCardIds || []).includes(card.id));
    const pingKey = `alta:${card.id}`;
    const isPinged = online.activePing?.key === pingKey;

    const wrap = document.createElement('div');
    wrap.className = 'alta-card-wrap';
    wrap.setAttribute('role', 'listitem');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-btn';
    btn.dataset.altaCardId = card.id;
    btn.disabled = !interactive;
    if (isSelected) btn.classList.add('is-selected');
    if (isHinted) btn.classList.add('is-hinted');
    if (isPinged) btn.classList.add('is-pinged');

    btn.setAttribute('aria-label', `Alta-hand card: ${describeCard(card)}`);
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.innerHTML = `${
      isPinged ? `<span class="card-ping-tag">📍 ${escapeHtml(online.activePing.fromName)}</span>` : ''
    }${renderCardFaceMarkup(card)}`;

    btn.addEventListener('click', () => toggleCardSelection('alta', card.id));
    btn.addEventListener('contextmenu', (e) => {
      if (isOnlineGameActive() && gameState.phase === 'playing') {
        e.preventDefault();
        triggerOnlinePing({ kind: 'alta', cardId: card.id });
      }
    });
    wrap.appendChild(btn);
    el.altaTray.appendChild(wrap);
  });
}

function renderActionDock() {
  const isMulti = gameState.mode === 'multiplayer';
  const myTurn = isMyTurnToAct();
  const teammateOffering = canTeammateOfferOnline();
  const selectedObjs = getSelectedCardObjects();
  const targetSlot = getSelectedPyramidSlot();
  const hasSelection = selectedObjs.length > 0 || targetSlot !== null;

  el.btnClear.disabled = !hasSelection || (!myTurn && !teammateOffering);
  el.btnUndo.disabled = online.active ? !(online.isHost && online.canUndo) : undoStack.length === 0;
  el.btnHint.disabled =
    gameState.status !== 'playing' || gameState.phase !== 'playing' || !myTurn;

  // Vibe selector bar: visible ONLY for non-active online teammates who can place a silent trade offer
  el.onlineVibeBar.classList.toggle('hidden', !teammateOffering);
  if (teammateOffering) {
    el.onlineVibeBar.querySelectorAll('.vibe-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.vibe === online.selectedVibe);
    });
  }

  // Trade & Pass buttons (for active player in multiplayer)
  const showActiveMultiButtons =
    isMulti && gameState.phase === 'playing' && gameState.status === 'playing' && (!online.active || myTurn);
  el.btnTrade.classList.toggle('hidden', !showActiveMultiButtons);
  el.btnPass.classList.toggle('hidden', !showActiveMultiButtons);
  el.btnPass.classList.remove('btn-pass-urgent');

  if (showActiveMultiButtons) {
    const maxTrades = gameState.rules?.maxTradesPerTurn || 1;
    const tradesLeft = Math.max(0, maxTrades - (gameState.tradesUsedThisTurn || 0));
    const offerCount = Object.keys(gameState.tradeOffers || {}).length;
    el.btnTrade.disabled = !myTurn || tradesLeft === 0;
    el.btnTradeLabel.textContent =
      offerCount > 0 ? `Trade (${offerCount} ready)` : `Trade (${tradesLeft})`;

    const passElig = myTurn ? getPassEligibility(gameState) : { canPass: false, mustPass: false, reason: '' };
    el.btnPass.disabled = !myTurn || !passElig.canPass;
    el.btnPass.title = passElig.reason;
    if (passElig.mustPass) {
      el.btnPass.textContent = 'Must Pass (+1)';
      el.btnPass.classList.add('btn-pass-urgent');
    } else {
      el.btnPass.textContent = 'Pass (+1)';
    }
  }

  el.btnPlayMatch.classList.remove('is-ultimatch-ready');

  if (gameState.status === 'won') {
    el.matchFeedback.innerHTML = `<span class="status-badge badge-ulti">Victory</span><span class="status-ultimatch">${isMulti ? 'Team victory! Every card in the pyramid was cleared!' : 'You cleared the entire pyramid!'}</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (gameState.status === 'lost') {
    const lossMsg = isMulti
      ? 'All players passed in a row. Undo or play again!'
      : 'No valid matches remain. Undo a move or deal a new game.';
    el.matchFeedback.innerHTML = `<span class="status-badge badge-err">Game Over</span><span class="status-invalid">${lossMsg}</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (!online.active && isHandShielded) {
    const activePlayer = getActivePlayer(gameState);
    el.matchFeedback.innerHTML = `<span class="status-prompt">Pass the device to <strong>${escapeHtml(activePlayer.name)}</strong>, then tap <em>Reveal Hand</em> below.</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = gameState.phase === 'donate' ? 'Donate Card' : 'Play Match';
    return;
  }

  // Donate phase
  if (gameState.phase === 'donate') {
    if (online.active && !myTurn) {
      const left = gameState.players.length - gameState.pendingDonations.length;
      el.matchFeedback.innerHTML = `<span class="status-badge badge-ok">Donated</span><span class="status-valid">Waiting for ${left} more ${left === 1 ? 'teammate' : 'teammates'} to donate...</span>`;
      el.btnPlayMatch.disabled = true;
      el.btnPlayMatch.textContent = 'Donated ✓';
      return;
    }

    if (selectedObjs.length === 1) {
      const c = selectedObjs[0].card;
      el.matchFeedback.innerHTML = `<span class="status-badge badge-ok">Ready</span><span class="status-valid">Donate <strong>${COLOR_META[c.color].name} ${c.number}</strong> facedown to the Alta-Hand.</span>`;
      el.btnPlayMatch.disabled = false;
      el.btnPlayMatch.textContent = 'Donate Facedown';
    } else {
      const donor = getLocalViewerPlayer();
      el.matchFeedback.innerHTML = `<span class="status-prompt"><strong>${escapeHtml(donor.name)}:</strong> Choose 1 card from your hand to donate facedown to the Alta-Hand.</span>`;
      el.btnPlayMatch.disabled = true;
      el.btnPlayMatch.textContent = 'Donate Facedown';
    }
    return;
  }

  if (gameState.phase === 'ultimatch-reward') {
    const winnerName =
      gameState.players[gameState.pendingUltimatchReward?.playerIndex]?.name || 'Active player';
    el.matchFeedback.innerHTML = `<span class="status-badge badge-ulti">★ ULTIMATCH</span><span class="status-ultimatch">${
      myTurn
        ? 'Choose which drawn card to keep in hand and which goes to the Alta-Hand.'
        : `${escapeHtml(winnerName)} is choosing which Ultimatch reward card goes to the Alta-Hand...`
    }</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  // Online: Non-active teammate turn UI (Silent Trade Offer + Vibe!)
  if (online.active && !myTurn) {
    const activeName = gameState.players[gameState.currentPlayerIndex]?.name || 'Teammate';
    const myOfferId = gameState.tradeOffers?.[online.viewerIndex];
    const myVibeId = gameState.tradeOfferVibes?.[online.viewerIndex];

    if (teammateOffering) {
      if (selectedObjs.length === 1) {
        const c = selectedObjs[0].card;
        const v = TRADE_VIBES[online.selectedVibe];
        el.matchFeedback.innerHTML = `<span class="status-badge badge-ok">Silent Offer</span><span class="status-valid">Offer <strong>${COLOR_META[c.color].name} ${c.number}</strong> facedown to ${escapeHtml(activeName)} (${v.emoji} ${v.label}).</span>`;
        el.btnPlayMatch.disabled = false;
        el.btnPlayMatch.textContent = myOfferId ? 'Update Facedown Offer' : 'Offer Facedown';
      } else if (myOfferId) {
        const offeredCard = getLocalViewerPlayer()?.hand?.find((c) => c && c.id === myOfferId);
        const cDesc = offeredCard ? `${COLOR_META[offeredCard.color].name} ${offeredCard.number}` : 'a card';
        const vText = myVibeId && TRADE_VIBES[myVibeId] ? ` (${TRADE_VIBES[myVibeId].emoji})` : '';
        el.matchFeedback.innerHTML = `<span class="status-badge badge-ok">Offered</span><span class="status-valid">Holding <strong>${cDesc}</strong>${vText} facedown for ${escapeHtml(activeName)}. Pick another card to change, or retract.</span>`;
        el.btnPlayMatch.disabled = false;
        el.btnPlayMatch.textContent = 'Retract Offer';
      } else {
        el.matchFeedback.innerHTML = `<span class="status-prompt">Waiting on <strong>${escapeHtml(activeName)}</strong> — tap 1 of your cards to offer a silent facedown trade, or Ping an Alta-Hand card!</span>`;
        el.btnPlayMatch.disabled = true;
        el.btnPlayMatch.textContent = 'Offer Facedown';
      }
    } else {
      el.matchFeedback.innerHTML = `<span class="status-prompt">Waiting on <strong>${escapeHtml(activeName)}</strong> to make a match... (You can still Ping public Alta-Hand/Pyramid cards!)</span>`;
      el.btnPlayMatch.disabled = true;
      el.btnPlayMatch.textContent = `${activeName}'s Turn`;
    }
    return;
  }

  // Active player's turn (Solitaire, Pass & Play, or Online)
  const activePlayer = getLocalViewerPlayer();
  if (selectedObjs.length === 0 && !targetSlot) {
    const passElig = isMulti ? getPassEligibility(gameState) : null;
    if (passElig?.mustPass) {
      el.matchFeedback.innerHTML =
        '<span class="status-badge badge-err">No Match</span><span class="status-invalid">No valid matches right now — Trade with a teammate or click Must Pass (+1).</span>';
    } else {
      el.matchFeedback.innerHTML = `<span class="status-prompt">${
        isMulti
          ? `<strong>${online.active ? 'Your Turn' : escapeHtml(activePlayer.name)}:</strong> Optionally Trade, or select 1–2 cards (hand &amp;/or Alta-Hand) and a faceup pyramid card.`
          : 'Select 1 or 2 hand cards and a faceup pyramid card to make a match.'
      }</span>`;
    }
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (selectedObjs.length === 0 && targetSlot) {
    const tName = `${COLOR_META[targetSlot.card.color].name} ${targetSlot.card.number}`;
    el.matchFeedback.innerHTML = `<span class="status-prompt">Target: <strong>${tName}</strong> — choose 1 or 2 cards${isMulti ? ' from your hand and/or Alta-Hand' : ' from your hand'}.</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  if (selectedObjs.length > 0 && !targetSlot) {
    const names = selectedObjs
      .map((o) => {
        const base = `${COLOR_META[o.card.color].name} ${o.card.number}`;
        return isMulti ? `${base} (${o.source === 'alta' ? 'Alta' : 'Hand'})` : base;
      })
      .join(' + ');
    el.matchFeedback.innerHTML = `<span class="status-prompt">Selected <strong>${names}</strong> — pick a faceup pyramid card${selectedObjs.length === 1 ? ' (or add a 2nd card)' : ''}.</span>`;
    el.btnPlayMatch.disabled = true;
    el.btnPlayMatch.textContent = 'Play Match';
    return;
  }

  const evalResult = evaluateMatch(
    selectedObjs.map((o) => o.card),
    targetSlot.card
  );
  if (evalResult.isUltimatch) {
    const rewardNote =
      isMulti && !gameState.rules?.keepBothUltimatchInHand
        ? 'Draw 2 (1 Hand, 1 Alta)!'
        : 'Draw +2 cards!';
    el.matchFeedback.innerHTML = `
      <span class="status-badge badge-ulti">★ ULTIMATCH</span>
      <span class="status-ultimatch">${evalResult.summary} — ${rewardNote}</span>
    `;
    el.btnPlayMatch.disabled = false;
    el.btnPlayMatch.textContent = 'Play ULTIMATCH! (+2)';
    el.btnPlayMatch.classList.add('is-ultimatch-ready');
  } else if (evalResult.valid) {
    el.matchFeedback.innerHTML = `
      <span class="status-badge badge-ok">Valid Match</span>
      <span class="status-valid">${evalResult.summary}${selectedObjs.length === 1 ? ' · Or add a 2nd card for an Ultimatch' : ''}</span>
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
  const isMulti = gameState.mode === 'multiplayer';
  const viewer = getLocalViewerPlayer();
  const hand = sortHandCards((viewer?.hand || []).filter(Boolean), sortBy);
  const myOfferId = online.active ? gameState.tradeOffers?.[online.viewerIndex] : null;

  el.handTitle.textContent = online.active
    ? `Your Hand (${viewer?.name || 'You'})`
    : isMulti
      ? `${viewer.name}'s Hand`
      : 'Your Hand';
  el.handCount.textContent = `${hand.length} ${hand.length === 1 ? 'card' : 'cards'}`;

  const maxSel = gameState.phase === 'donate' || (online.active && !isMyTurnToAct()) ? 1 : 2;
  el.handSelectedNote.textContent =
    (!isHandShielded || online.active) && selectedCards.length > 0
      ? `(${selectedCards.length}/${maxSel} selected)`
      : '';

  el.btnSortColor.classList.toggle('active', sortBy === 'color');
  el.btnSortNumber.classList.toggle('active', sortBy === 'number');
  el.btnHideHand.classList.toggle(
    'hidden',
    online.active || !isMulti || isHandShielded || gameState.status !== 'playing'
  );

  // Inline Privacy Shield (Pass & Play ONLY — never needed in Online mode!)
  if (!online.active && isMulti && isHandShielded && gameState.status === 'playing') {
    el.privacyShield.classList.remove('hidden');
    el.handTray.classList.add('hidden');
    el.handTray.innerHTML = '';

    el.privacyRecap.textContent = shieldRecap || '';
    el.privacyHeading.textContent =
      gameState.phase === 'donate'
        ? `Pass device to ${viewer.name} (Donate to Alta-Hand)`
        : `Pass device to ${viewer.name}`;
    el.privacySub.textContent =
      gameState.phase === 'donate'
        ? 'The pyramid is public. Tap below once only this player can see the screen, then pick 1 card to donate facedown.'
        : 'The pyramid and shared Alta-Hand stay visible for team discussion. Tap below once only the active player can see the screen.';
    el.btnRevealHand.textContent = `I'm ${viewer.name} — Reveal Hand`;
    return;
  }

  el.privacyShield.classList.add('hidden');
  el.handTray.classList.remove('hidden');

  let overlapPx = 6;
  if (hand.length >= 16) overlapPx = -22;
  else if (hand.length >= 14) overlapPx = -12;
  else if (hand.length === 13) overlapPx = 2;
  el.handTray.style.setProperty('--hand-overlap', `${overlapPx}px`);

  el.handTray.innerHTML = '';

  if (hand.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hand-empty-msg';
    empty.textContent = isMulti
      ? 'No cards in hand — you can still play from the Alta-Hand, receive a gift in Trade, or Pass (+1).'
      : 'No cards remaining in hand.';
    el.handTray.appendChild(empty);
    return;
  }

  const canTapHand = isMyTurnToAct() || canTeammateOfferOnline();

  hand.forEach((card, idx) => {
    const isSelected = isCardSelected('hand', card.id);
    const isHinted = Boolean(isMyTurnToAct() && activeHint && (activeHint.handCardIds || []).includes(card.id));
    const isOffered = Boolean(myOfferId && myOfferId === card.id);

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
    btn.disabled = !canTapHand;
    if (isSelected) btn.classList.add('is-selected');
    if (isHinted) btn.classList.add('is-hinted');
    if (isOffered) btn.classList.add('is-pinged');

    btn.setAttribute('aria-label', `Hand card: ${describeCard(card)}`);
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.innerHTML = `${
      isOffered ? '<span class="card-ping-tag">Offered</span>' : ''
    }${renderCardFaceMarkup(card)}`;

    btn.addEventListener('click', () => toggleCardSelection('hand', card.id));
    btn.addEventListener('dblclick', () => {
      if (isMyTurnToAct() && gameState.phase === 'playing' && selectedTarget) {
        if (!isCardSelected('hand', card.id)) {
          selectedCards = [{ source: 'hand', id: card.id }];
        }
        const slot = getSelectedPyramidSlot();
        if (slot && evaluateMatch(getSelectedCardObjects().map((o) => o.card), slot.card).valid) {
          executeSelectedMatch();
        }
      }
    });

    wrap.appendChild(btn);
    el.handTray.appendChild(wrap);
  });
}

/* ==========================================================================
   Setup Modal & Online Lobby Modal
   ========================================================================== */
function openSetupModal(preferredMode = null, prefillRoomCode = null) {
  setupDraftMode = preferredMode || (online.active ? 'online' : lastConfig.mode || 'solitaire');
  setupDraftCount = lastConfig.playerCount || 2;

  el.optExtraAlta.value = String(lastConfig.rules?.extraAltaCards || 0);
  el.optTwoTrades.checked = (lastConfig.rules?.maxTradesPerTurn || 1) === 2;
  el.optRemoveAlta.checked = Boolean(lastConfig.rules?.removeOneStartingAlta);
  el.optKeepBoth.checked = Boolean(lastConfig.rules?.keepBothUltimatchInHand);
  el.optPrivacyCurtain.checked = lastConfig.usePrivacyCurtain !== false;

  el.onlinePlayerName.value = lastConfig.onlineDisplayName || lastConfig.playerNames[0] || 'Player 1';
  setOnlineSetupStatus('');
  if (prefillRoomCode) {
    const cleanCode = normalizeRoomCode(prefillRoomCode);
    el.onlineRoomCode.value = cleanCode;
    const backup = readHostBackup(cleanCode);
    el.onlineRestoreRow.classList.toggle('hidden', !backup);
    if (backup) {
      el.btnOnlineRestoreHost.textContent = `Restore Closed Host Room (${cleanCode})`;
      el.btnOnlineRestoreHost.dataset.restoreCode = cleanCode;
    }
  } else {
    el.onlineRestoreRow.classList.add('hidden');
  }

  renderSetupModalState();
  openModal(el.modalSetup);
}

function renderSetupModalState() {
  el.tabSolitaire.classList.toggle('active', setupDraftMode === 'solitaire');
  el.tabSolitaire.setAttribute('aria-selected', String(setupDraftMode === 'solitaire'));
  el.tabMultiplayer.classList.toggle('active', setupDraftMode === 'multiplayer');
  el.tabMultiplayer.setAttribute('aria-selected', String(setupDraftMode === 'multiplayer'));
  el.tabOnline.classList.toggle('active', setupDraftMode === 'online');
  el.tabOnline.setAttribute('aria-selected', String(setupDraftMode === 'online'));

  el.panelSolitaire.classList.toggle('hidden', setupDraftMode !== 'solitaire');
  el.panelMultiplayer.classList.toggle('hidden', setupDraftMode !== 'multiplayer');
  el.panelOnline.classList.toggle('hidden', setupDraftMode !== 'online');

  el.playerCountRow.querySelectorAll('.count-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.count) === setupDraftCount);
  });

  const setup = PLAYER_SETUP[setupDraftCount];
  const pyramidTotal = (setup.rows * (setup.rows + 1)) / 2;
  const extraText =
    setup.extraAltaDraw > 0 ? ' · +1 deck card added to Alta-Hand' : ' · Alta-Hand from player donations';
  el.setupDealNote.textContent = `${setup.rows}-row pyramid (${pyramidTotal} cards) · ${setup.handSize} cards each${extraText}`;

  const currentInputs = el.playerNamesGrid.querySelectorAll('input[data-player-idx]');
  currentInputs.forEach((inp) => {
    const i = Number(inp.dataset.playerIdx);
    if (!Number.isNaN(i)) lastConfig.playerNames[i] = inp.value;
  });

  el.playerNamesGrid.innerHTML = '';
  for (let i = 0; i < setupDraftCount; i++) {
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 18;
    inp.className = 'player-name-input';
    inp.dataset.playerIdx = String(i);
    inp.placeholder = `Player ${i + 1}`;
    inp.value = lastConfig.playerNames[i] || `Player ${i + 1}`;
    inp.setAttribute('aria-label', `Player ${i + 1} name`);
    el.playerNamesGrid.appendChild(inp);
  }
}

function renderLobbyModal() {
  if (!online.active) return;

  el.lobbyRoomCode.textContent = online.roomCode || '----';
  el.lobbyPlayerCount.textContent = String(online.seats.length);
  el.lobbyTitle.textContent = online.inLobby ? 'Online Room Lobby' : `Online Room · ${online.roomCode}`;
  el.lobbySubtitle.textContent = online.inLobby
    ? online.isHost
      ? 'Share the invite link or room code (2–5 players total), then click Deal Game.'
      : 'Connected! Waiting for the host to start the game...'
    : 'Game is live! Anyone who refreshes can rejoin automatically with this room link.';

  // Clear inline connection & readiness status
  const transportNote = online.controller?.transportInfo ? ` (${online.controller.transportInfo})` : '';
  el.lobbyConnStatus.className = 'online-inline-status';
  if (online.connectionStatus === 'connecting') {
    el.lobbyConnStatus.classList.add('is-warn');
    el.lobbyConnStatus.textContent = online.connectionDetail || `Connecting to room ${online.roomCode}...`;
  } else if (online.connectionStatus === 'reconnecting') {
    el.lobbyConnStatus.classList.add('is-warn');
    el.lobbyConnStatus.textContent = 'Host disconnected — waiting to reconnect automatically...';
  } else if (online.isHost && online.seats.length < 2) {
    el.lobbyConnStatus.classList.add('is-warn');
    el.lobbyConnStatus.textContent = `Room open${transportNote}. Share the invite link or open it in another tab/device — Deal Game enables as soon as 2+ players are in the room.`;
  } else if (online.isHost) {
    el.lobbyConnStatus.textContent = `Ready${transportNote}! ${online.seats.length} players connected — click Deal below to begin.`;
  } else if (online.seats.length === 0) {
    el.lobbyConnStatus.classList.add('is-warn');
    el.lobbyConnStatus.textContent = `Looking for host of room ${online.roomCode}${transportNote}... Make sure the host still has the room open.`;
  } else if (online.viewerIndex === -1) {
    el.lobbyConnStatus.classList.add('is-warn');
    el.lobbyConnStatus.textContent = `Found ${online.seats[0]?.name || 'Host'}'s room${transportNote}! Join request sent — if you're hosting on this same phone, switch back to the host browser so it can confirm & deal.`;
  } else {
    el.lobbyConnStatus.textContent = `Connected to ${online.seats[0]?.name || 'Host'}'s room${transportNote}. Waiting for host to deal...`;
  }

  el.lobbySeatsList.innerHTML = '';
  if (online.seats.length === 0) {
    el.lobbySeatsList.innerHTML = `<div class="lobby-seat-row"><span>Connecting to room ${escapeHtml(online.roomCode || '')}...</span></div>`;
  } else {
    online.seats.forEach((seat, idx) => {
      const isMe = idx === online.viewerIndex;
      const row = document.createElement('div');
      row.className = 'lobby-seat-row';
      row.innerHTML = `
        <div class="lobby-seat-left">
          <span class="conn-dot ${seat.connected ? '' : 'is-offline'}" aria-hidden="true"></span>
          <strong>${escapeHtml(seat.name)}${isMe ? ' (You)' : ''}</strong>
          ${seat.isHost ? '<span class="roster-tag tag-donated">Host</span>' : ''}
        </div>
        <span class="alta-hint">${seat.connected ? 'Online' : 'Reconnecting...'}</span>
      `;
      el.lobbySeatsList.appendChild(row);
    });
  }

  // Sync difficulty controls
  const rules = online.controller?.rules || lastConfig.rules;
  el.lobbyOptExtraAlta.value = String(rules?.extraAltaCards || 0);
  el.lobbyOptTwoTrades.checked = (rules?.maxTradesPerTurn || 1) === 2;
  el.lobbyOptRemoveAlta.checked = Boolean(rules?.removeOneStartingAlta);
  el.lobbyOptKeepBoth.checked = Boolean(rules?.keepBothUltimatchInHand);

  const canEditRules = online.isHost && online.inLobby;
  [el.lobbyOptExtraAlta, el.lobbyOptTwoTrades, el.lobbyOptRemoveAlta, el.lobbyOptKeepBoth].forEach(
    (ctrl) => {
      ctrl.disabled = !canEditRules;
    }
  );
  el.lobbyRulesSection.classList.toggle('hidden', !online.inLobby);
  el.lobbyRulesHint.textContent = online.isHost ? '(You control rules)' : '(Set by host)';

  el.btnLobbyDeal.classList.toggle('hidden', !(online.isHost && online.inLobby));
  el.btnLobbyDeal.disabled = online.seats.length < 2;
  el.btnLobbyDeal.textContent =
    online.seats.length < 2
      ? 'Waiting for 2+ Players...'
      : `Deal ${online.seats.length}-Player Game`;

  el.btnLobbyResume.classList.toggle('hidden', online.inLobby);
}

/* ==========================================================================
   Alta-Hand Reveal & Ultimatch Reward Modals
   ========================================================================== */
function openAltaRevealModal(evt) {
  if (!evt || evt.type !== 'alta-reveal') return;
  const starter = gameState.players[evt.startingPlayerIndex];

  el.altaRevealSubtitle.textContent =
    'All donated cards flip faceup and remain shared for the rest of the game.';
  el.altaRevealCards.innerHTML = '';

  evt.donations.forEach((d) => {
    const isStarter = d.playerIndex === evt.startingPlayerIndex;
    const item = document.createElement('div');
    item.className = `reveal-card-item ${isStarter ? 'is-winner' : ''}`;
    item.innerHTML = `
      <div class="reveal-card-box">${renderCardFaceMarkup(d.card)}</div>
      <span class="reveal-card-owner">${escapeHtml(gameState.players[d.playerIndex].name)}${isStarter ? ' ★' : ''}</span>
    `;
    el.altaRevealCards.appendChild(item);
  });

  (evt.bonusCards || []).forEach((card) => {
    const item = document.createElement('div');
    item.className = 'reveal-card-item';
    item.innerHTML = `
      <div class="reveal-card-box">${renderCardFaceMarkup(card)}</div>
      <span class="reveal-card-owner">Draw Pile</span>
    `;
    el.altaRevealCards.appendChild(item);
  });

  const removedNote = evt.removedAltaCard
    ? ` (Harder mode: ${COLOR_META[evt.removedAltaCard.color].name} ${evt.removedAltaCard.number} was randomly removed.)`
    : '';
  el.altaRevealStarter.innerHTML = `<strong>${escapeHtml(starter.name)}</strong> donated the highest number (${evt.highestNumber}) and goes first!${removedNote}`;
  el.btnAltaRevealContinue.textContent =
    online.active && evt.startingPlayerIndex === online.viewerIndex
      ? 'Start — Your Turn!'
      : `Start — ${starter.name}'s Turn`;

  sound.playUltimatch();
  openModal(el.modalAltaReveal);
}

function openUltimatchRewardModal() {
  const pending = gameState.pendingUltimatchReward;
  if (!pending || pending.cards.some((c) => !c)) return;

  pendingRewardKeepId = null;
  const player = gameState.players[pending.playerIndex];
  const reshuffleText = pending.reshuffled ? ' (Discard pile was reshuffled!)' : '';
  el.rewardSubtitle.textContent = `${player.name}, choose 1 card to keep in your hand. The other card goes faceup to the shared Alta-Hand.${reshuffleText}`;
  renderRewardChoices();
  openModal(el.modalReward);
}

function renderRewardChoices() {
  const pending = gameState.pendingUltimatchReward;
  if (!pending) return;

  el.rewardChoices.innerHTML = '';
  pending.cards.forEach((card) => {
    if (!card) return;
    const isKeep = pendingRewardKeepId === card.id;
    const isOther = pendingRewardKeepId !== null && !isKeep;

    const item = document.createElement('div');
    item.className = 'reward-choice-card';

    const box = document.createElement('div');
    box.className = 'reward-card-box';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `card-btn ${isKeep ? 'is-selected' : ''}`;
    btn.dataset.rewardCardId = card.id;
    btn.setAttribute('aria-label', `Keep ${describeCard(card)} in your hand`);
    btn.innerHTML = renderCardFaceMarkup(card);
    btn.addEventListener('click', () => {
      pendingRewardKeepId = card.id;
      sound.playSelect();
      renderRewardChoices();
    });

    box.appendChild(btn);
    item.appendChild(box);

    const tag = document.createElement('span');
    tag.className = `reward-dest-tag ${isKeep ? 'dest-hand' : isOther ? 'dest-alta' : ''}`;
    tag.textContent = isKeep ? 'Keep in Hand' : isOther ? '→ Alta-Hand' : 'Tap to Keep';
    item.appendChild(tag);

    el.rewardChoices.appendChild(item);
  });

  el.btnConfirmReward.disabled = !pendingRewardKeepId;
}

function confirmUltimatchReward() {
  if (!pendingRewardKeepId || gameState.phase !== 'ultimatch-reward') return;

  if (online.active) {
    online.controller.sendAction({ kind: 'resolveReward', keepCardId: pendingRewardKeepId });
    pendingRewardKeepId = null;
    closeModal(el.modalReward);
    return;
  }

  const actingName = gameState.players[gameState.pendingUltimatchReward.playerIndex].name;
  undoStack.push(gameState);
  const next = resolveUltimatchReward(gameState, pendingRewardKeepId);
  const evt = next.lastEvent;
  gameState = next;
  pendingRewardKeepId = null;

  closeModal(el.modalReward);
  sound.playMatch();

  const altaDesc = evt?.altaCard
    ? `${COLOR_META[evt.altaCard.color].name} ${evt.altaCard.number}`
    : 'a card';
  isHandShielded = usePrivacyCurtain;
  shieldRecap = `${actingName} scored an ★ ULTIMATCH! Added ${altaDesc} to the Alta-Hand.`;
  renderAll();
  showToast(`★ Reward placed! ${altaDesc} added to Alta-Hand.`, 'ultimatch', 2400);
}

/* ==========================================================================
   Silent Trade Modal (Pass & Play AND Online Active Player)
   ========================================================================== */
function openTradeModal() {
  if (gameState.mode !== 'multiplayer' || gameState.phase !== 'playing' || !isMyTurnToAct()) return;
  const maxTrades = gameState.rules?.maxTradesPerTurn || 1;
  if (gameState.tradesUsedThisTurn >= maxTrades) return;

  tradeUi = {
    view: 'overview',
    teammateIndex: null,
    teammatePickedCardId: null,
    selectedPartnerIndex: null,
    selectedGiveCardId: null,
  };

  const offeredIdx = Object.keys(gameState.tradeOffers || {})[0];
  if (offeredIdx !== undefined) {
    tradeUi.selectedPartnerIndex = Number(offeredIdx);
  }

  renderTradeModal();
  openModal(el.modalTrade);
}

function renderTradeModal() {
  const activeIdx = gameState.currentPlayerIndex;
  const activePlayer = gameState.players[activeIdx];
  const maxTrades = gameState.rules?.maxTradesPerTurn || 1;
  const tradesLeft = maxTrades - gameState.tradesUsedThisTurn;

  if (!online.active && tradeUi.view === 'teammate-shield') {
    const mate = gameState.players[tradeUi.teammateIndex];
    el.tradeTitle.textContent = `Silent Offer — ${mate.name}`;
    el.tradeSubtitle.textContent = 'Keep hands secret while passing the device.';
    el.tradeBody.innerHTML = `
      <div class="trade-privacy-box">
        <h3>Pass device to ${escapeHtml(mate.name)}</h3>
        <p>Inspect your hand and choose 1 card to offer facedown to <strong>${escapeHtml(activePlayer.name)}</strong> (gestures OK, no words or showing cards!).</p>
        <div class="setup-actions">
          <button type="button" class="btn-play" id="btn-trade-reveal-mate">I'm ${escapeHtml(mate.name)} — View My Hand</button>
          <button type="button" class="btn-secondary" id="btn-trade-back-overview">Cancel</button>
        </div>
      </div>
    `;
    document.getElementById('btn-trade-reveal-mate').addEventListener('click', () => {
      tradeUi.view = 'teammate-pick';
      tradeUi.teammatePickedCardId = gameState.tradeOffers?.[tradeUi.teammateIndex] || null;
      sound.playSelect();
      renderTradeModal();
    });
    document.getElementById('btn-trade-back-overview').addEventListener('click', () => {
      tradeUi.view = 'overview';
      renderTradeModal();
    });
    return;
  }

  if (!online.active && tradeUi.view === 'teammate-pick') {
    const mate = gameState.players[tradeUi.teammateIndex];
    const mateHand = sortHandCards(mate.hand.filter(Boolean), sortBy);
    el.tradeTitle.textContent = `${mate.name} — Choose Facedown Offer`;
    el.tradeSubtitle.textContent = `Pick 1 card to hold facedown toward ${activePlayer.name}. They won't see it until the trade is confirmed.`;

    el.tradeBody.innerHTML = `
      <div class="trade-hand-picker" id="mate-offer-picker"></div>
      <div class="setup-actions">
        <button type="button" class="btn-play" id="btn-mate-confirm-offer" ${tradeUi.teammatePickedCardId ? '' : 'disabled'}>Place Facedown Offer</button>
        <button type="button" class="btn-secondary" id="btn-mate-no-offer">No Offer</button>
      </div>
    `;

    const picker = document.getElementById('mate-offer-picker');
    if (mateHand.length === 0) {
      picker.innerHTML = '<p class="hand-empty-msg">You have 0 cards — you can still be given a card by the active player!</p>';
    } else {
      mateHand.forEach((card) => {
        const opt = document.createElement('div');
        opt.className = 'trade-card-option';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `card-btn ${tradeUi.teammatePickedCardId === card.id ? 'is-selected' : ''}`;
        btn.setAttribute('aria-label', `Offer ${describeCard(card)} facedown`);
        btn.innerHTML = renderCardFaceMarkup(card);
        btn.addEventListener('click', () => {
          tradeUi.teammatePickedCardId =
            tradeUi.teammatePickedCardId === card.id ? null : card.id;
          sound.playSelect();
          renderTradeModal();
        });
        opt.appendChild(btn);
        picker.appendChild(opt);
      });
    }

    document.getElementById('btn-mate-confirm-offer').addEventListener('click', () => {
      if (!tradeUi.teammatePickedCardId) return;
      gameState = setTradeOffer(gameState, tradeUi.teammateIndex, tradeUi.teammatePickedCardId);
      tradeUi.selectedPartnerIndex = tradeUi.teammateIndex;
      tradeUi.view = usePrivacyCurtain ? 'return-shield' : 'overview';
      sound.playMatch();
      renderAll();
      renderTradeModal();
    });

    document.getElementById('btn-mate-no-offer').addEventListener('click', () => {
      if (gameState.tradeOffers?.[tradeUi.teammateIndex]) {
        gameState = setTradeOffer(gameState, tradeUi.teammateIndex, null);
      }
      if (tradeUi.selectedPartnerIndex === tradeUi.teammateIndex) {
        tradeUi.selectedPartnerIndex = null;
      }
      tradeUi.view = usePrivacyCurtain ? 'return-shield' : 'overview';
      sound.playDeselect();
      renderAll();
      renderTradeModal();
    });
    return;
  }

  if (!online.active && tradeUi.view === 'return-shield') {
    const mate = gameState.players[tradeUi.teammateIndex];
    const placed = Boolean(gameState.tradeOffers?.[tradeUi.teammateIndex]);
    el.tradeTitle.textContent = 'Return to Active Player';
    el.tradeSubtitle.textContent = 'Offer recorded secretly.';
    el.tradeBody.innerHTML = `
      <div class="trade-privacy-box">
        <h3>Pass device back to ${escapeHtml(activePlayer.name)}</h3>
        <p>${
          placed
            ? `${escapeHtml(mate.name)} placed a card facedown on the table!`
            : `${escapeHtml(mate.name)} chose not to offer a card.`
        }</p>
        <div class="setup-actions">
          <button type="button" class="btn-play" id="btn-trade-return-active">I'm ${escapeHtml(activePlayer.name)} — Continue</button>
        </div>
      </div>
    `;
    document.getElementById('btn-trade-return-active').addEventListener('click', () => {
      tradeUi.view = 'overview';
      renderTradeModal();
    });
    return;
  }

  // Overview for Active Player (works for both Pass & Play and Online!)
  el.tradeTitle.textContent = `Silent Trade — ${activePlayer.name} (${tradesLeft} left)`;
  el.tradeSubtitle.textContent = online.active
    ? 'Teammates can offer 1 card facedown from their own devices. Pick 1 offer to swap without peeking!'
    : 'Teammates who can help may offer 1 card facedown. Pick 1 teammate to swap with without peeking!';

  const teammates = gameState.players
    .map((p, idx) => ({ player: p, idx }))
    .filter(({ idx }) => idx !== activeIdx);

  const selectedPartner =
    tradeUi.selectedPartnerIndex !== null ? gameState.players[tradeUi.selectedPartnerIndex] : null;
  const partnerHasOffer =
    tradeUi.selectedPartnerIndex !== null &&
    Boolean(gameState.tradeOffers?.[tradeUi.selectedPartnerIndex]);
  const partnerIsEmpty = Boolean(selectedPartner && selectedPartner.hand.length === 0);
  const canTradeWithSelected = Boolean(selectedPartner && (partnerHasOffer || partnerIsEmpty));
  const activeHand = activePlayer.hand.filter(Boolean);
  const activeNeedsGiveCard = activeHand.length > 0;
  const readyToConfirm =
    canTradeWithSelected && (!activeNeedsGiveCard || Boolean(tradeUi.selectedGiveCardId));

  el.tradeBody.innerHTML = `
    <h3 class="trade-section-title">1. Teammate Facedown Offers</h3>
    <div class="trade-partners-list" id="trade-partners-list"></div>
    <h3 class="trade-section-title">2. ${
      activeNeedsGiveCard
        ? 'Choose 1 Card From Your Hand to Give Facedown'
        : 'Your hand is empty — you will receive the offered card!'
    }</h3>
    <div class="trade-hand-picker" id="active-give-picker"></div>
    <div class="setup-actions">
      <button type="button" class="btn-play" id="btn-execute-trade" ${readyToConfirm ? '' : 'disabled'}>
        ${partnerIsEmpty ? `Give Card to ${escapeHtml(selectedPartner.name)}` : 'Complete Silent Trade'}
      </button>
      <button type="button" class="btn-secondary" data-close-modal="modal-trade">Done</button>
    </div>
  `;

  const partnersList = document.getElementById('trade-partners-list');
  teammates.forEach(({ player, idx }) => {
    const hasOffer = Boolean(gameState.tradeOffers?.[idx]);
    const vibeId = gameState.tradeOfferVibes?.[idx];
    const vibeBadge =
      hasOffer && vibeId && TRADE_VIBES[vibeId]
        ? ` · ${TRADE_VIBES[vibeId].emoji} ${TRADE_VIBES[vibeId].label}`
        : '';
    const isEmpty = player.hand.length === 0;
    const isSelected = tradeUi.selectedPartnerIndex === idx;

    const row = document.createElement('div');
    row.className = `trade-partner-row ${isSelected ? 'is-selected' : ''}`;

    const statusText = hasOffer
      ? `Facedown card offered${vibeBadge}`
      : isEmpty
        ? '0 cards (can be given a card)'
        : `${player.hand.length} ${player.hand.length === 1 ? 'card' : 'cards'} · ${online.active ? 'No offer yet (they can tap a card to offer)' : 'No offer yet'}`;

    row.innerHTML = `
      <div class="trade-partner-info">
        ${hasOffer ? `<div class="trade-offer-mini-back">${renderCardBackMarkup()}</div>` : ''}
        <div>
          <strong>${escapeHtml(player.name)}</strong>
          <div class="alta-hint">${statusText}</div>
        </div>
      </div>
      <div class="trade-partner-actions">
        ${
          !online.active && !isEmpty
            ? `<button type="button" class="btn-secondary btn-compact" data-peek-mate="${idx}">${hasOffer ? 'Change Offer' : 'Teammate Offer'}</button>`
            : ''
        }
        ${
          hasOffer || isEmpty
            ? `<button type="button" class="btn-secondary btn-compact" data-pick-partner="${idx}">${isSelected ? 'Selected ✓' : isEmpty ? 'Select to Give' : 'Select Trade'}</button>`
            : ''
        }
      </div>
    `;
    partnersList.appendChild(row);
  });

  partnersList.querySelectorAll('[data-peek-mate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tradeUi.teammateIndex = Number(btn.dataset.peekMate);
      tradeUi.view = usePrivacyCurtain ? 'teammate-shield' : 'teammate-pick';
      tradeUi.teammatePickedCardId = gameState.tradeOffers?.[tradeUi.teammateIndex] || null;
      renderTradeModal();
    });
  });

  partnersList.querySelectorAll('[data-pick-partner]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tradeUi.selectedPartnerIndex = Number(btn.dataset.pickPartner);
      sound.playSelect();
      renderTradeModal();
    });
  });

  const givePicker = document.getElementById('active-give-picker');
  if (activeNeedsGiveCard) {
    sortHandCards(activeHand, sortBy).forEach((card) => {
      const opt = document.createElement('div');
      opt.className = 'trade-card-option';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `card-btn ${tradeUi.selectedGiveCardId === card.id ? 'is-selected' : ''}`;
      btn.setAttribute('aria-label', `Give ${describeCard(card)} facedown`);
      btn.innerHTML = renderCardFaceMarkup(card);
      btn.addEventListener('click', () => {
        tradeUi.selectedGiveCardId = tradeUi.selectedGiveCardId === card.id ? null : card.id;
        sound.playSelect();
        renderTradeModal();
      });
      opt.appendChild(btn);
      givePicker.appendChild(opt);
    });
  } else {
    givePicker.innerHTML = '<p class="hand-empty-msg">Select an offered card above to receive it into your hand.</p>';
  }

  document.getElementById('btn-execute-trade').addEventListener('click', () => {
    if (!readyToConfirm) return;
    if (online.active) {
      online.controller.sendAction({
        kind: 'executeTrade',
        partnerIndex: tradeUi.selectedPartnerIndex,
        giveCardId: tradeUi.selectedGiveCardId,
      });
      closeModal(el.modalTrade);
      return;
    }

    const partnerName = gameState.players[tradeUi.selectedPartnerIndex].name;
    undoStack.push(gameState);
    const next = executeTrade(gameState, {
      partnerIndex: tradeUi.selectedPartnerIndex,
      giveCardId: tradeUi.selectedGiveCardId,
    });
    const evt = next.lastEvent;
    gameState = next;
    selectedCards = [];
    lastDrawnIds = new Set(evt?.receivedCard ? [evt.receivedCard.id] : []);
    closeModal(el.modalTrade);
    sound.playMatch();
    renderAll();

    if (evt?.receivedCard) {
      const cName = `${COLOR_META[evt.receivedCard.color].name} ${evt.receivedCard.number}`;
      showToast(`Traded with ${partnerName}! Received ${cName}.`, 'default', 2600);
    } else {
      showToast(`Gave a card to ${partnerName}!`, 'default', 2200);
    }
  });

  el.tradeBody.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(el.modalTrade));
  });
}

/* ==========================================================================
   Other Modals: Discard Pile, Stats, Game Over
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
  const solo = loadStatsByKey(STATS_STORAGE_KEY);
  const coop = loadStatsByKey(COOP_STATS_STORAGE_KEY);
  const soloRate = solo.played > 0 ? Math.round((solo.wins / solo.played) * 100) : 0;
  const coopRate = coop.played > 0 ? Math.round((coop.wins / coop.played) * 100) : 0;

  el.statsSummaryGrid.innerHTML = `
    <div class="stat-tile">
      <span class="stat-tile-value">${solo.wins} / ${solo.played}</span>
      <span class="stat-tile-label">Solitaire Wins (${soloRate}%)</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${coop.wins} / ${coop.played}</span>
      <span class="stat-tile-label">Co-op Wins (${coopRate}%)</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${Math.max(solo.bestStreak, coop.bestStreak)}</span>
      <span class="stat-tile-label">Best Win Streak</span>
    </div>
    <div class="stat-tile">
      <span class="stat-tile-value">${solo.totalUltimatches + coop.totalUltimatches}</span>
      <span class="stat-tile-label">Total Ultimatches</span>
    </div>
  `;
  openModal(el.modalStats);
}

function showGameOverModal(won) {
  const isMulti = gameState.mode === 'multiplayer';
  const remaining = countRemainingPyramid(gameState.pyramid);
  const totalCardsInHands = gameState.players.reduce((acc, p) => acc + p.hand.length, 0);

  el.gameoverBadge.className = `gameover-badge ${won ? 'is-win' : 'is-loss'}`;
  el.gameoverBadge.textContent = won ? '★' : '!';

  if (won) {
    el.gameoverTitle.textContent = isMulti ? 'Team Victory!' : 'Pyramid Cleared!';
    el.gameoverSubtitle.textContent = isMulti
      ? `Incredible teamwork! All ${gameState.players.length} players worked together to clear the entire ${gameState.rows}-row pyramid.`
      : 'Brilliant matching! You removed every card from the pyramid to win Ultimatch.';
    el.btnGameOverUndo.classList.add('hidden');
  } else {
    el.gameoverTitle.textContent = isMulti ? 'Everyone Passed' : 'Out of Matches';
    el.gameoverSubtitle.textContent = isMulti
      ? `All ${gameState.players.length} players passed one after another with ${remaining} pyramid ${remaining === 1 ? 'card' : 'cards'} remaining.`
      : `No valid matches remain with ${remaining} pyramid ${remaining === 1 ? 'card' : 'cards'} left. You can undo your last move or deal a fresh pyramid.`;
    const showUndo = online.active ? online.isHost && online.canUndo : undoStack.length > 0;
    el.btnGameOverUndo.classList.toggle('hidden', !showUndo);
  }

  el.btnPlayAgain.classList.toggle('hidden', online.active && !online.isHost);
  el.btnPlayAgain.textContent = online.active ? 'Deal Again for Room' : 'Play Again';
  el.btnGameOverSetup.textContent = online.active ? 'Room Lobby' : 'Change Mode';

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
      <strong>${won ? totalCardsInHands : remaining}</strong>
      <span>${won ? (isMulti ? 'Team Cards Left' : 'Cards Left') : 'Pyramid Left'}</span>
    </div>
  `;

  openModal(el.modalGameOver);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/* ==========================================================================
   Event Wiring & Keyboard Shortcuts
   ========================================================================== */
function updateSoundToggleUI() {
  el.btnSound.setAttribute('aria-pressed', String(sound.enabled));
  el.iconSoundOn.classList.toggle('hidden', !sound.enabled);
  el.iconSoundOff.classList.toggle('hidden', sound.enabled);
}

function pushLobbyRuleChanges() {
  if (!online.active || !online.isHost || !online.controller) return;
  const rules = {
    extraAltaCards: Number(el.lobbyOptExtraAlta.value) || 0,
    maxTradesPerTurn: el.lobbyOptTwoTrades.checked ? 2 : 1,
    removeOneStartingAlta: el.lobbyOptRemoveAlta.checked,
    keepBothUltimatchInHand: el.lobbyOptKeepBoth.checked,
  };
  lastConfig.rules = rules;
  savePrefs();
  online.controller.updateLobbyRules(rules);
}

function bindEvents() {
  el.btnPlayMatch.addEventListener('click', executePrimaryAction);
  el.btnTrade.addEventListener('click', openTradeModal);
  el.btnPass.addEventListener('click', executePassAction);
  el.btnClear.addEventListener('click', clearSelection);
  el.btnUndo.addEventListener('click', undoLastMove);
  el.btnHint.addEventListener('click', showHint);

  el.btnPingMode.addEventListener('click', () => {
    online.pingMode = !online.pingMode;
    sound.playSelect();
    if (online.pingMode) {
      showToast('Tap any Alta-Hand or faceup Pyramid card to ping it!', 'default', 2200);
    }
    renderPyramid();
    renderAltaHand();
  });

  el.onlineVibeBar.querySelectorAll('.vibe-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      online.selectedVibe = btn.dataset.vibe;
      sound.playSelect();
      renderActionDock();
    });
  });

  el.btnNewGame.addEventListener('click', () => openSetupModal());
  el.btnModeBadge.addEventListener('click', () => {
    if (online.active) {
      renderLobbyModal();
      openModal(el.modalLobby);
    } else {
      openSetupModal();
    }
  });
  el.btnOnlineRoomInfo.addEventListener('click', () => {
    renderLobbyModal();
    openModal(el.modalLobby);
  });

  el.btnPlayAgain.addEventListener('click', restartCurrentMode);
  el.btnGameOverSetup.addEventListener('click', () => {
    closeModal(el.modalGameOver);
    if (online.active) {
      if (online.isHost) online.controller.returnToLobby();
      renderLobbyModal();
      openModal(el.modalLobby);
    } else {
      openSetupModal();
    }
  });
  el.btnGameOverUndo.addEventListener('click', undoLastMove);

  el.btnRevealHand.addEventListener('click', () => {
    isHandShielded = false;
    sound.playSelect();
    renderAll();
  });

  el.btnHideHand.addEventListener('click', () => {
    isHandShielded = true;
    shieldRecap = 'Hand hidden for public Alta-Hand discussion.';
    sound.playDeselect();
    renderAll();
  });

  // Setup Modal Tabs & Actions
  el.tabSolitaire.addEventListener('click', () => {
    setupDraftMode = 'solitaire';
    renderSetupModalState();
  });
  el.tabMultiplayer.addEventListener('click', () => {
    setupDraftMode = 'multiplayer';
    renderSetupModalState();
  });
  el.tabOnline.addEventListener('click', () => {
    setupDraftMode = 'online';
    renderSetupModalState();
  });

  el.playerCountRow.querySelectorAll('.count-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setupDraftCount = Number(btn.dataset.count);
      renderSetupModalState();
    });
  });

  el.btnStartSolitaire.addEventListener('click', startSolitaireGame);
  el.btnStartMultiplayer.addEventListener('click', () => {
    const names = [];
    el.playerNamesGrid.querySelectorAll('input[data-player-idx]').forEach((inp) => {
      names.push(inp.value.trim() || inp.placeholder);
    });
    for (let i = names.length; i < 5; i++) {
      names.push(lastConfig.playerNames[i] || `Player ${i + 1}`);
    }
    startPassAndPlayGame({
      playerCount: setupDraftCount,
      playerNames: names,
      rules: {
        extraAltaCards: Number(el.optExtraAlta.value) || 0,
        maxTradesPerTurn: el.optTwoTrades.checked ? 2 : 1,
        removeOneStartingAlta: el.optRemoveAlta.checked,
        keepBothUltimatchInHand: el.optKeepBoth.checked,
      },
      usePrivacyCurtain: el.optPrivacyCurtain.checked,
    });
  });

  el.btnOnlineHost.addEventListener('click', () => {
    hostOnlineRoom(el.onlinePlayerName.value);
  });

  el.btnOnlineJoin.addEventListener('click', () => {
    const code = normalizeRoomCode(el.onlineRoomCode.value);
    const tabSession = readTabSession();
    // Only reuse a saved clientId automatically if THIS exact tab was previously in this room.
    // Fresh tabs always get a distinct clientId so two tabs on one device never collide!
    const sameTabClientId =
      tabSession?.role === 'guest' && tabSession.roomCode === code ? tabSession.clientId : null;
    joinOnlineRoom(code, el.onlinePlayerName.value, sameTabClientId);
  });

  el.btnOnlineRestoreHost.addEventListener('click', () => {
    const code = normalizeRoomCode(el.btnOnlineRestoreHost.dataset.restoreCode || el.onlineRoomCode.value);
    const backup = readHostBackup(code);
    if (!backup) {
      setOnlineSetupStatus('No saved host backup found for that room.', 'error');
      return;
    }
    hostOnlineRoom(el.onlinePlayerName.value || backup.seats?.[0]?.name || 'Host', backup);
  });

  el.onlineRoomCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.btnOnlineJoin.click();
    }
  });

  // Online Lobby Controls
  el.btnCopyInvite.addEventListener('click', () => {
    if (!online.roomCode) return;
    copyTextToClipboard(getRoomInviteUrl(online.roomCode), 'Invite link copied!');
  });
  el.btnCopyCode.addEventListener('click', () => {
    if (!online.roomCode) return;
    copyTextToClipboard(online.roomCode, `Room code ${online.roomCode} copied!`);
  });
  [el.lobbyOptExtraAlta, el.lobbyOptTwoTrades, el.lobbyOptRemoveAlta, el.lobbyOptKeepBoth].forEach(
    (ctrl) => ctrl.addEventListener('change', pushLobbyRuleChanges)
  );
  el.btnLobbyDeal.addEventListener('click', () => {
    if (!online.isHost || !online.controller) return;
    try {
      online.controller.startOnlineGame();
    } catch (err) {
      sound.playError();
      showToast(err.message, 'default', 2400);
    }
  });
  el.btnLobbyLeave.addEventListener('click', () => {
    leaveOnlineRoom({ startSolo: true });
    showToast('Left online room.', 'default', 1800);
  });

  el.btnAltaRevealContinue.addEventListener('click', () => {
    closeModal(el.modalAltaReveal);
    renderAll();
  });

  el.btnConfirmReward.addEventListener('click', confirmUltimatchReward);

  // Hand sorting
  el.btnSortColor.addEventListener('click', () => {
    sortBy = 'color';
    savePrefs();
    renderAltaHand();
    renderHand();
  });

  el.btnSortNumber.addEventListener('click', () => {
    sortBy = 'number';
    savePrefs();
    renderAltaHand();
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
    const blank = { played: 0, wins: 0, currentStreak: 0, bestStreak: 0, totalUltimatches: 0 };
    saveStatsByKey(STATS_STORAGE_KEY, blank);
    saveStatsByKey(COOP_STATS_STORAGE_KEY, blank);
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

  [
    el.modalSetup,
    el.modalLobby,
    el.modalTrade,
    el.modalRules,
    el.modalDiscard,
    el.modalStats,
    el.modalGameOver,
  ].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) {
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoLastMove();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (
        !el.modalAltaReveal.classList.contains('hidden') ||
        !el.modalReward.classList.contains('hidden')
      ) {
        return;
      }
      if (online.pingMode) {
        online.pingMode = false;
        renderPyramid();
        renderAltaHand();
        return;
      }
      if (isAnyModalOpen()) {
        closeAllModals();
      } else {
        clearSelection();
      }
      return;
    }

    if (isAnyModalOpen()) return;

    if (!online.active && isHandShielded && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      isHandShielded = false;
      sound.playSelect();
      renderAll();
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'enter' && !el.btnPlayMatch.disabled) {
      e.preventDefault();
      executePrimaryAction();
    } else if (key === 'z') {
      undoLastMove();
    } else if (key === 'h') {
      showHint();
    } else if (key === 't' && !el.btnTrade.classList.contains('hidden') && !el.btnTrade.disabled) {
      openTradeModal();
    } else if (key === 's') {
      sortBy = sortBy === 'color' ? 'number' : 'color';
      savePrefs();
      renderAltaHand();
      renderHand();
      showToast(`Sorted by ${sortBy}.`, 'default', 1200);
    } else if (key === '?') {
      openModal(el.modalRules);
    }
  });
}

/* ==========================================================================
   Boot & Automatic Refresh Reconnect
   ========================================================================== */
function init() {
  const prefs = loadPrefs();
  sortBy = prefs.sortBy;
  lastConfig = prefs.lastConfig;
  usePrivacyCurtain = lastConfig.usePrivacyCurtain !== false;
  sound.setEnabled(prefs.sound);
  updateSoundToggleUI();
  bindEvents();

  // Start with a valid solitaire table underneath while checking for ?room= or refresh session
  gameState = createSolitaireGame();
  renderAll();

  const urlParams = new URLSearchParams(window.location.search);
  const urlRoom = normalizeRoomCode(urlParams.get('room'));
  const tabSession = readTabSession();

  // 1. Auto-restore Host after browser refresh!
  if (tabSession?.role === 'host' && (!urlRoom || urlRoom === tabSession.roomCode)) {
    const backup = readHostBackup(tabSession.roomCode);
    if (backup) {
      showToast(`Restoring hosted room ${tabSession.roomCode}...`, 'default', 2200);
      hostOnlineRoom(tabSession.playerName, backup);
      return;
    }
  }

  // 2. Auto-rejoin Guest after browser refresh!
  if (tabSession?.role === 'guest' && (!urlRoom || urlRoom === tabSession.roomCode)) {
    showToast(`Rejoining room ${tabSession.roomCode}...`, 'default', 2200);
    joinOnlineRoom(tabSession.roomCode, tabSession.playerName, tabSession.clientId);
    return;
  }

  // 3. Opened a shared invite link (?room=XXXX) in a fresh tab!
  // Always open the Join screen (never auto-hijack a host backup from another open tab!)
  if (urlRoom.length >= 4) {
    const guestHint = readGuestSeatHint(urlRoom);
    if (guestHint?.playerName && !readHostBackup(urlRoom)) {
      lastConfig.onlineDisplayName = guestHint.playerName;
    }
    openSetupModal('online', urlRoom);
    return;
  }

  showToast('Fresh 5-row pyramid dealt. Good luck!', 'default', 1800);
}

init();
