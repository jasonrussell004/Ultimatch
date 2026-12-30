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
 * In-memory mock transport bus simulating multiple browser tabs / devices over WebRTC.
 */
function createMockBus() {
  const rooms = new Map(); // roomCode -> Map<peerId, peerNode>
  let peerSeq = 0;

  return async function transportFactory(roomCode) {
    const peerId = `peer_${++peerSeq}`;
    if (!rooms.has(roomCode)) rooms.set(roomCode, new Map());
    const peers = rooms.get(roomCode);

    const node = {
      peerId,
      joinCbs: [],
      leaveCbs: [],
      msgCbs: [],
      errCbs: [],
    };
    peers.set(peerId, node);

    // Notify existing peers asynchronously (just like real WebRTC peer discovery)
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
        // Replay existing peers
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

test('MQTT 3.1.1 codec encodes CONNECT/SUBSCRIBE/PUBLISH and decodes split & coalesced frames', () => {
  const conn = encodeConnect('um_client_1', 45);
  assert.equal(conn[0], 0x10);
  const sub = encodeSubscribe(1, 'ultimatch/v2/r/abcd');
  assert.equal(sub[0], 0x82);

  // Coalesce CONNACK + SUBACK + PUBLISH (>128 byte payload to exercise multi-byte varint!)
  const largePayload = JSON.stringify({ hello: 'world', pad: 'x'.repeat(300) });
  const pub = encodePublish('ultimatch/v2/r/abcd', largePayload);
  const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);
  const suback = new Uint8Array([0x90, 0x03, 0x00, 0x01, 0x00]);

  const combined = new Uint8Array(connack.length + suback.length + pub.length);
  combined.set(connack, 0);
  combined.set(suback, connack.length);
  combined.set(pub, connack.length + suback.length);

  const packets = [];
  const push = createPacketDecoder((pkt) => packets.push(pkt));

  // Feed byte-by-byte to stress-test streaming reassembly
  for (let i = 0; i < combined.length; i += 7) {
    push(combined.subarray(i, Math.min(combined.length, i + 7)));
  }

  assert.equal(packets.length, 3);
  assert.equal(packets[0].type, 'connack');
  assert.equal(packets[0].code, 0);
  assert.equal(packets[1].type, 'suback');
  assert.equal(packets[1].packetId, 1);
  assert.equal(packets[2].type, 'publish');
  assert.equal(packets[2].topic, 'ultimatch/v2/r/abcd');
  assert.equal(packets[2].payload, largePayload);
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


