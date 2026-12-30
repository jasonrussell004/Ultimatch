import test from 'node:test';
import assert from 'node:assert/strict';
import { OnlineRoomController, readHostBackup, readTabSession } from '../src/online.js';
import {
  encodeConnect,
  encodeSubscribe,
  encodePublish,
  createPacketDecoder,
  deriveRoomCrypto,
} from '../src/mqttTransport.js';

/**
 * In-memory mock transport bus simulating multiple browser tabs / devices over MQTT-WSS
 * including broker-retained state slots (`publishRetained`).
 */
function createMockBus() {
  const rooms = new Map(); // roomCode -> { peers: Map<peerId, peerNode>, retained: Map<slotKey, { data, peerId }> }
  let peerSeq = 0;

  return async function transportFactory(roomCode) {
    const peerId = `peer_${++peerSeq}`;
    if (!rooms.has(roomCode)) {
      rooms.set(roomCode, { peers: new Map(), retained: new Map() });
    }
    const { peers, retained } = rooms.get(roomCode);

    const node = {
      peerId,
      joinCbs: [],
      leaveCbs: [],
      msgCbs: [],
      errCbs: [],
    };
    peers.set(peerId, node);

    // Notify existing peers asynchronously
    setTimeout(() => {
      for (const [otherId, other] of peers.entries()) {
        if (otherId === peerId) continue;
        other.joinCbs.forEach((cb) => cb(peerId));
        node.joinCbs.forEach((cb) => cb(otherId));
      }
    }, 0);

    return {
      selfPeerId: peerId,
      onPeerJoin(cb) {
        node.joinCbs.push(cb);
        for (const otherId of peers.keys()) {
          if (otherId !== peerId) setTimeout(() => cb(otherId), 0);
        }
        return () => {};
      },
      onPeerLeave(cb) {
        node.leaveCbs.push(cb);
        return () => {};
      },
      onError(cb) {
        node.errCbs.push(cb);
        return () => {};
      },
      onMessage(cb) {
        node.msgCbs.push(cb);
        // Replay broker-retained slots from other peers just like MQTT SUBACK!
        const snapshot = [...retained.values()];
        setTimeout(() => {
          for (const item of snapshot) {
            if (item.peerId !== peerId) {
              cb(structuredClone(item.data), item.peerId);
            }
          }
        }, 0);
        return () => {};
      },
      async send(data, targetPeerId = null) {
        const clone = structuredClone(data);
        if (targetPeerId) {
          const target = peers.get(targetPeerId);
          if (target) target.msgCbs.forEach((cb) => cb(clone, peerId));
          return;
        }
        for (const [otherId, other] of peers.entries()) {
          if (otherId !== peerId) {
            other.msgCbs.forEach((cb) => cb(clone, peerId));
          }
        }
      },
      async publishRetained(slotKey, data) {
        if (data === null) {
          retained.delete(slotKey);
          return;
        }
        const clone = structuredClone(data);
        retained.set(slotKey, { data: clone, peerId });
        for (const [otherId, other] of peers.entries()) {
          if (otherId !== peerId) {
            other.msgCbs.forEach((cb) => cb(structuredClone(clone), peerId));
          }
        }
      },
      async leave() {
        peers.delete(peerId);
        for (const other of peers.values()) {
          other.leaveCbs.forEach((cb) => cb(peerId));
        }
      },
    };
  };
}

function createMemoryStorage() {
  const mk = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  };
  return { session: mk(), local: mk() };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('online room: host + guest join, deal, simultaneous donate, private hands, vibe offer, ping, and refresh reconnect', async () => {
  const bus = createMockBus();
  const hostStorage = createMemoryStorage();
  const guestStorage = createMemoryStorage();

  let hostView = null;
  let guestView = null;
  let guestLobby = null;
  const guestPings = [];

  const host = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    rng: () => 0.25,
    onStateUpdate: (u) => {
      hostView = u;
    },
  });

  const guest = new OnlineRoomController({
    transportFactory: bus,
    storage: guestStorage,
    onLobbyUpdate: (l) => {
      guestLobby = l;
    },
    onStateUpdate: (u) => {
      guestView = u;
    },
    onPing: (p) => {
      guestPings.push(p);
    },
  });

  const { roomCode } = await host.hostRoom({ playerName: 'Maya', roomCode: 'TEST' });
  assert.equal(roomCode, 'TEST');

  await guest.joinRoom({ roomCode: 'TEST', playerName: 'Sam' });
  await tick();

  assert.ok(guestLobby);
  assert.equal(guestLobby.seats.length, 2);
  assert.equal(guestLobby.seats[0].name, 'Maya');
  assert.equal(guestLobby.seats[1].name, 'Sam');

  // Host deals game
  host.startOnlineGame();
  await tick();

  assert.ok(hostView && guestView);
  assert.equal(hostView.state.phase, 'donate');
  assert.equal(guestView.state.phase, 'donate');

  // Strict privacy check: Host sees seat 0 hand, NOT seat 1; Guest sees seat 1 hand, NOT seat 0!
  assert.ok(hostView.state.players[0].hand.every((c) => c && c.id));
  assert.ok(hostView.state.players[1].hand.every((c) => c === null));
  assert.ok(guestView.state.players[1].hand.every((c) => c && c.id));
  assert.ok(guestView.state.players[0].hand.every((c) => c === null));

  // Simultaneous donations (Guest donates first, then Host!)
  guest.sendAction({ kind: 'donate', cardId: guestView.state.players[1].hand[0].id });
  await tick();
  assert.equal(hostView.state.phase, 'donate');
  assert.equal(hostView.state.pendingDonations.length, 1);

  host.sendAction({ kind: 'donate', cardId: hostView.state.players[0].hand[0].id });
  await tick();
  assert.equal(hostView.state.phase, 'playing');
  assert.equal(guestView.state.phase, 'playing');
  assert.equal(hostView.state.altaHand.length, 3); // 2 donated + 1 draw for 2p

  // Non-active player places a silent trade offer with 'strong' vibe
  const activeIdx = hostView.state.currentPlayerIndex;
  const mateController = activeIdx === 0 ? guest : host;
  const mateView = activeIdx === 0 ? guestView : hostView;
  const mateIdx = activeIdx === 0 ? 1 : 0;

  mateController.sendAction({
    kind: 'tradeOffer',
    cardId: mateView.state.players[mateIdx].hand[0].id,
    vibe: 'strong',
  });
  await tick();

  // Active player sees facedown offer + vibe, NOT cardId!
  const activeView = activeIdx === 0 ? hostView : guestView;
  assert.equal(activeView.state.tradeOffers[mateIdx], true);
  assert.equal(activeView.state.tradeOfferVibes[mateIdx], 'strong');

  // Host sends Alta-Hand ping -> Guest receives it!
  host.sendPing({ kind: 'alta', cardId: hostView.state.altaHand[0].id });
  await tick();
  assert.equal(guestPings.length, 1);
  assert.equal(guestPings[0].fromName, 'Maya');

  // --- SIMULATE GUEST BROWSER REFRESH ---
  const savedGuestTab = readTabSession(guestStorage);
  assert.equal(savedGuestTab.roomCode, 'TEST');
  await guest.disconnect({ clearSession: false });
  await tick();

  let rejoinedGuestView = null;
  const guestReloaded = new OnlineRoomController({
    transportFactory: bus,
    storage: guestStorage,
    onStateUpdate: (u) => {
      rejoinedGuestView = u;
    },
  });
  await guestReloaded.joinRoom({
    roomCode: savedGuestTab.roomCode,
    playerName: savedGuestTab.playerName,
    clientId: savedGuestTab.clientId,
  });
  await tick();

  assert.ok(rejoinedGuestView);
  assert.equal(rejoinedGuestView.viewerIndex, 1);
  assert.ok(rejoinedGuestView.state.players[1].hand.every((c) => c && c.id));

  // --- SIMULATE HOST BROWSER REFRESH ---
  const savedHostBackup = readHostBackup('TEST', hostStorage);
  assert.ok(savedHostBackup && savedHostBackup.fullState);
  await host.disconnect({ clearSession: false });
  await tick();
  assert.equal(guestReloaded.status, 'reconnecting');

  let reloadedHostView = null;
  const hostReloaded = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    onStateUpdate: (u) => {
      reloadedHostView = u;
    },
  });
  await hostReloaded.hostRoom({
    playerName: 'Maya',
    restoreBackup: savedHostBackup,
  });
  await tick(40);

  assert.ok(reloadedHostView);
  assert.equal(guestReloaded.status, 'playing');
  assert.equal(reloadedHostView.state.altaHand.length, 3);

  await hostReloaded.disconnect();
  await guestReloaded.disconnect();
});

test('5-player online room: 6-row pyramid (21 cards), 4 cards each, 5 donations, 6th player rejected, full turn rotation', async () => {
  const bus = createMockBus();
  const names = ['P1', 'P2', 'P3', 'P4', 'P5'];
  const views = new Array(5).fill(null);
  const controllers = [];

  const host = new OnlineRoomController({
    transportFactory: bus,
    storage: createMemoryStorage(),
    rng: () => 0.2,
    onStateUpdate: (u) => {
      views[0] = u;
    },
  });
  controllers.push(host);
  await host.hostRoom({ playerName: names[0], roomCode: 'FIVE' });

  for (let i = 1; i < 5; i++) {
    const idx = i;
    const guest = new OnlineRoomController({
      transportFactory: bus,
      storage: createMemoryStorage(),
      onStateUpdate: (u) => {
        views[idx] = u;
      },
    });
    controllers.push(guest);
    await guest.joinRoom({ roomCode: 'FIVE', playerName: names[idx] });
  }
  await tick(40);

  assert.equal(host.seats.length, 5);

  // 6th player trying to join receives room-full error and is not seated
  let sixthError = null;
  const sixth = new OnlineRoomController({
    transportFactory: bus,
    storage: createMemoryStorage(),
    onError: (msg) => {
      sixthError = msg;
    },
  });
  await sixth.joinRoom({ roomCode: 'FIVE', playerName: 'P6' });
  await tick(40);
  assert.equal(host.seats.length, 5);
  assert.match(sixthError || '', /full|max 5/i);
  await sixth.disconnect();

  // Host deals 5-player game
  host.startOnlineGame();
  await tick(40);

  // Verify official 5-player setup: 6 rows (21 cards), 4 cards each, 7 draw pile
  assert.equal(views[0].state.rows, 6);
  assert.equal(views[0].state.drawPile.length, 7);
  for (let i = 0; i < 5; i++) {
    assert.ok(views[i], `player ${i} received view`);
    assert.equal(views[i].viewerIndex, i);
    assert.equal(views[i].state.players[i].hand.filter(Boolean).length, 4);
  }

  // All 5 players donate simultaneously in reverse order
  for (let i = 4; i >= 0; i--) {
    const cardId = views[i].state.players[i].hand[0].id;
    controllers[i].sendAction({ kind: 'donate', cardId });
  }
  await tick(50);

  // All 5 cards revealed in Alta-Hand (0 extra draw cards in 4-5p), each player now holds 3 cards
  assert.equal(views[0].state.phase, 'playing');
  assert.equal(views[0].state.altaHand.length, 5);
  assert.equal(views[0].state.drawPile.length, 7);
  for (let i = 0; i < 5; i++) {
    assert.equal(views[i].state.players[i].hand.filter(Boolean).length, 3);
  }

  for (const c of controllers) {
    await c.disconnect();
  }
});

test('MQTT 3.1.1 codec encodes CONNECT/SUBSCRIBE/PUBLISH (including RETAIN) and decodes split frames', () => {
  const conn = encodeConnect('um_client_1', 45);
  assert.equal(conn[0], 0x10);
  const sub = encodeSubscribe(1, 'ultimatch/v3/r/abcd/#');
  assert.equal(sub[0], 0x82);

  // Coalesce CONNACK + SUBACK + live PUBLISH + retained PUBLISH + 0-byte retained clear
  const largePayload = JSON.stringify({ hello: 'world', pad: 'x'.repeat(300) });
  const pubLive = encodePublish('ultimatch/v3/r/abcd/live', largePayload, false);
  const pubRetained = encodePublish('ultimatch/v3/r/abcd/s/lobby', '{"ok":1}', true);
  const pubClear = encodePublish('ultimatch/v3/r/abcd/s/lobby', '', true);
  assert.equal(pubLive[0], 0x30);
  assert.equal(pubRetained[0], 0x31);
  assert.equal(pubClear[0], 0x31);

  const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);
  const suback = new Uint8Array([0x90, 0x03, 0x00, 0x01, 0x00]);

  const total =
    connack.length + suback.length + pubLive.length + pubRetained.length + pubClear.length;
  const combined = new Uint8Array(total);
  let off = 0;
  for (const part of [connack, suback, pubLive, pubRetained, pubClear]) {
    combined.set(part, off);
    off += part.length;
  }

  const packets = [];
  const push = createPacketDecoder((pkt) => packets.push(pkt));

  // Feed 7 bytes at a time to stress-test streaming reassembly
  for (let i = 0; i < combined.length; i += 7) {
    push(combined.subarray(i, Math.min(combined.length, i + 7)));
  }

  assert.equal(packets.length, 5);
  assert.equal(packets[0].type, 'connack');
  assert.equal(packets[0].code, 0);
  assert.equal(packets[1].type, 'suback');
  assert.equal(packets[1].packetId, 1);
  assert.equal(packets[2].type, 'publish');
  assert.equal(packets[2].topic, 'ultimatch/v3/r/abcd/live');
  assert.equal(packets[2].retain, false);
  assert.equal(packets[2].payload, largePayload);
  assert.equal(packets[3].type, 'publish');
  assert.equal(packets[3].topic, 'ultimatch/v3/r/abcd/s/lobby');
  assert.equal(packets[3].retain, true);
  assert.equal(packets[3].payload, '{"ok":1}');
  assert.equal(packets[4].type, 'publish');
  assert.equal(packets[4].retain, true);
  assert.equal(packets[4].payload, '');
});

test('deriveRoomCrypto encrypts and decrypts payloads per room code and rejects wrong rooms', async () => {
  const roomA = await deriveRoomCrypto('K7M2');
  const roomB = await deriveRoomCrypto('Z9Q4');

  assert.notEqual(roomA.topic, roomB.topic);
  const sample = { kind: 'msg', from: 'p_1', data: { hand: ['red-5', 'blue-3'] } };
  const encrypted = await roomA.encrypt(sample);
  assert.ok(!encrypted.includes('red-5'));

  const decrypted = await roomA.decrypt(encrypted);
  assert.deepEqual(decrypted, sample);

  await assert.rejects(() => roomB.decrypt(encrypted));
});

test('frozen background browser (2 separate browsers on 1 phone): retained slots sync join, deal, and actions', async () => {
  const bus = createMockBus();
  const hostStorage = createMemoryStorage();
  const guestStorage = createMemoryStorage();

  // 1. Browser 1 (Host) opens room PHNE, then gets frozen when user switches to Browser 2
  const host1 = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    rng: () => 0.3,
  });
  await host1.hostRoom({ playerName: 'Jason', roomCode: 'PHNE' });
  await tick();
  const hostBackup1 = readHostBackup('PHNE', hostStorage);
  await host1.disconnect({ clearSession: false }); // Browser 1 frozen/backgrounded!

  // 2. Browser 2 (Guest) joins PHNE while Host is completely asleep
  let guestLobby = null;
  const guest1 = new OnlineRoomController({
    transportFactory: bus,
    storage: guestStorage,
    onLobbyUpdate: (l) => {
      guestLobby = l;
    },
  });
  await guest1.joinRoom({ roomCode: 'PHNE', playerName: 'Player 2' });
  await tick();

  // Guest immediately sees Host in the retained lobby (NOT 0/5!) and knows join request is pending
  assert.ok(guestLobby);
  assert.equal(guestLobby.seats.length, 1);
  assert.equal(guestLobby.seats[0].name, 'Jason');
  assert.equal(guestLobby.viewerIndex, -1);

  const guestTab = readTabSession(guestStorage);
  await guest1.disconnect({ clearSession: false }); // User switches back to Browser 1!

  // 3. Browser 1 (Host) wakes up -> receives Guest's retained hello -> seats Player 2 -> deals game while Guest sleeps
  let hostView = null;
  let hostErrors = [];
  const host2 = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    rng: () => 0.3,
    onStateUpdate: (u) => {
      hostView = u;
    },
    onError: (e) => {
      hostErrors.push(e);
    },
  });
  await host2.hostRoom({ playerName: 'Jason', restoreBackup: hostBackup1 });
  await tick();

  assert.equal(host2.seats.length, 2);
  assert.equal(host2.seats[1].name, 'Player 2');

  host2.startOnlineGame();
  await tick();
  assert.ok(hostView);
  assert.equal(hostView.state.phase, 'donate');

  const hostBackup2 = readHostBackup('PHNE', hostStorage);
  await host2.disconnect({ clearSession: false }); // User switches back to Browser 2!

  // 4. Browser 2 (Guest) wakes up -> immediately receives its own private dealt hand from retained seat slot!
  let guestView = null;
  const guest2 = new OnlineRoomController({
    transportFactory: bus,
    storage: guestStorage,
    onStateUpdate: (u) => {
      guestView = u;
    },
  });
  await guest2.joinRoom({
    roomCode: 'PHNE',
    playerName: guestTab.playerName,
    clientId: guestTab.clientId,
  });
  await tick();

  assert.ok(guestView, 'Guest should receive dealt game immediately from retained seat slot');
  assert.equal(guestView.viewerIndex, 1);
  assert.equal(guestView.state.phase, 'donate');
  assert.ok(guestView.state.players[1].hand.every((c) => c && c.id));
  assert.ok(guestView.state.players[0].hand.every((c) => c === null));

  // Guest submits a donation while Host is frozen!
  const donateCardId = guestView.state.players[1].hand[0].id;
  guest2.sendAction({ kind: 'donate', cardId: donateCardId });
  await tick();
  await guest2.disconnect({ clearSession: false }); // Switch back to Browser 1!

  // 5. Browser 1 (Host) wakes up -> receives & processes Guest's retained donate action ONCE!
  let hostView3 = null;
  const host3 = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    rng: () => 0.3,
    onStateUpdate: (u) => {
      hostView3 = u;
    },
    onError: (e) => {
      hostErrors.push(e);
    },
  });
  await host3.hostRoom({ playerName: 'Jason', restoreBackup: hostBackup2 });
  await tick();

  assert.ok(hostView3);
  assert.equal(hostView3.state.pendingDonations.length, 1);
  assert.equal(hostView3.state.pendingDonations[0].playerIndex, 1);
  assert.equal(hostErrors.length, 0);

  // Verify re-waking Host again does NOT double-process the retained donate action (actionId dedup!)
  const hostBackup3 = readHostBackup('PHNE', hostStorage);
  await host3.disconnect({ clearSession: false });
  const host4 = new OnlineRoomController({
    transportFactory: bus,
    storage: hostStorage,
    rng: () => 0.3,
    onError: (e) => {
      hostErrors.push(e);
    },
  });
  await host4.hostRoom({ playerName: 'Jason', restoreBackup: hostBackup3 });
  await tick();
  assert.equal(host4.fullState.pendingDonations.length, 1);
  assert.equal(hostErrors.length, 0);

  // Verify returnToLobby clears seat slots and transitions a waking Guest cleanly back to lobby
  host4.returnToLobby();
  await tick();
  let guestBackInLobby = null;
  const guest3 = new OnlineRoomController({
    transportFactory: bus,
    storage: guestStorage,
    onLobbyUpdate: (l) => {
      guestBackInLobby = l;
    },
  });
  await guest3.joinRoom({
    roomCode: 'PHNE',
    playerName: guestTab.playerName,
    clientId: guestTab.clientId,
  });
  await tick();
  assert.ok(guestBackInLobby);
  assert.equal(guest3.status, 'lobby');
  assert.equal(guestBackInLobby.seats.length, 2);

  await host4.disconnect();
  await guest3.disconnect();
});



