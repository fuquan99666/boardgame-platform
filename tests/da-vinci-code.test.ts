import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DaVinciCodeMatch } from '../src/games/da-vinci-code/game.js';
import type { DvcFace, DvcGuess } from '../src/games/da-vinci-code/types.js';
import type { GameToPlatform, Seat } from '../src/protocol/protocol.js';

const MATCH_ID = 'dvc1';

function seats(count: number): Seat[] {
  const names = ['Host', 'Guest', 'Third', 'Fourth'];
  return Array.from({ length: count }, (_, index) => ({
    userId: `p${index}`,
    name: names[index]!,
    seat: index,
    ready: true,
  }));
}

function setup(count: number, rng: () => number = Math.random) {
  const sent: GameToPlatform[] = [];
  const match = new DaVinciCodeMatch((message) => sent.push(message), rng);
  const players = seats(count);
  match.handle({
    v: 1,
    t: 'match.create',
    matchId: MATCH_ID,
    gameId: 'da-vinci-code',
    seats: players,
    settings: {},
  });
  return { match, sent, players };
}

function start(count: number, rng: () => number = Math.random) {
  const context = setup(count, rng);
  for (const player of context.players) {
    context.match.handle({ v: 1, t: 'player.ready', matchId: MATCH_ID, playerId: player.userId });
  }
  return context;
}

function lastView(sent: GameToPlatform[], to: string): any {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const message = sent[i]!;
    if (message.t === 'view' && message.to === to) return message.view;
  }
  throw new Error(`view for ${to} not found`);
}

function lastActions(sent: GameToPlatform[], to: string): any[] {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const message = sent[i]!;
    if (message.t === 'view' && message.to === to) return message.actions ?? [];
  }
  return [];
}

const spectator = (sent: GameToPlatform[]) => lastView(sent, 'spectator');

function act(match: DaVinciCodeMatch, playerId: string, action: unknown, id = 'a'): void {
  match.handle({ v: 1, t: 'action', matchId: MATCH_ID, playerId, seq: 1, actionId: id, action });
}

function faceGuess(face: DvcFace): DvcGuess {
  return face.kind === 'joker'
    ? { kind: 'joker' }
    : { kind: 'number', color: face.color, value: face.value };
}

function wrongGuess(face: DvcFace): DvcGuess {
  if (face.kind === 'joker') return { kind: 'number', color: face.color, value: 0 };
  return { kind: 'number', color: face.color === 'black' ? 'white' : 'black', value: face.value };
}

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function hiddenTile(view: any, userId: string): any {
  const player = view.players.find((candidate: any) => candidate.userId === userId);
  assert.ok(player, `player ${userId} missing`);
  const tile = player.tiles.find((candidate: any) => !candidate.revealed);
  assert.ok(tile, `player ${userId} has no hidden tile`);
  return tile;
}

test('2 players get 4 tiles each and an 18 tile pool', () => {
  const { sent } = setup(2);
  const waiting = spectator(sent);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.poolCount, 18);
  assert.deepEqual(
    waiting.players.map((player: any) => player.tiles.length),
    [4, 4],
  );
  const host = lastView(sent, 'player:p0');
  assert.equal(host.you.userId, 'p0');
  assert.ok(host.players[0].tiles.every((tile: any) => tile.face));
  assert.ok(host.players[1].tiles.every((tile: any) => tile.face === undefined));
});

test('4 players get 3 tiles each and hands are sorted with jokers at the right end', () => {
  const { sent } = setup(4, lcg(7));
  const waiting = spectator(sent);
  assert.equal(waiting.poolCount, 26 - 12);
  for (const player of waiting.players) {
    assert.equal(player.tiles.length, 3);
    const keys = player.tiles.map((tile: any) => {
      const face = tile.face as DvcFace;
      return face.kind === 'joker' ? 12 : face.value;
    });
    for (let i = 1; i < keys.length; i += 1) assert.ok(keys[i - 1] <= keys[i]);
    const faces = player.tiles.map((tile: any) => {
      const face = tile.face as DvcFace;
      return face.kind === 'joker' ? 12 : face.value;
    });
    const firstJoker = faces.indexOf(12);
    if (firstJoker >= 0) assert.ok(faces.slice(firstJoker).every((value) => value === 12));
  }
});

test('hidden tiles stay hidden from opponents but spectators see everything', () => {
  const { sent } = start(2, lcg(11));
  const view = spectator(sent);
  assert.equal(view.status, 'playing');
  assert.equal(view.youAreSpectator, true);
  assert.ok(view.turn);
  assert.ok(view.players.every((player: any) => player.tiles.every((tile: any) => tile.face)));
  for (const player of view.players) {
    const own = lastView(sent, `player:${player.userId}`);
    const ownTiles = own.players.find((candidate: any) => candidate.userId === player.userId).tiles;
    assert.ok(ownTiles.every((tile: any) => tile.face && tile.revealed === false));
    for (const other of own.players.filter((candidate: any) => candidate.userId !== player.userId)) {
      assert.ok(other.tiles.every((tile: any) => tile.face === undefined && tile.revealed === false));
    }
    assert.equal(own.you.userId, player.userId);
  }
  assert.deepEqual(lastActions(sent, 'spectator'), []);
});

test('a correct guess reveals the target tile and lets the player keep guessing', () => {
  const { match, sent } = start(2, lcg(3));
  const view = spectator(sent);
  const active = view.turn as string;
  const target = view.players.find((player: any) => player.userId !== active);
  const tile = target.tiles.find((candidate: any) => !candidate.revealed)!;
  act(match, active, {
    type: 'guess',
    targetUserId: target.userId,
    tileId: tile.id,
    guess: faceGuess(tile.face),
  });
  const after = spectator(sent);
  const revealed = after.players
    .find((player: any) => player.userId === target.userId)
    .tiles.find((candidate: any) => candidate.id === tile.id);
  assert.equal(revealed.revealed, true);
  assert.deepEqual(revealed.face, tile.face);
  assert.equal(after.turn, active);
  assert.equal(after.lastGuess.correct, true);
  assert.ok(lastActions(sent, `player:${active}`).some((action) => action.type === 'stop'));
  assert.equal(
    lastView(sent, `player:${target.userId}`).players.find(
      (player: any) => player.userId === target.userId,
    ).hidden,
    target.tiles.length - 1,
  );
});

test('stopping before the first guess is rejected', () => {
  const { match, sent } = start(2, lcg(5));
  const active = spectator(sent).turn as string;
  const before = sent.length;
  act(match, active, { type: 'stop' });
  const errors = sent.slice(before).filter((message) => message.t === 'error');
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as any).code, 'E_MUST_GUESS');
  assert.equal(spectator(sent).turn, active);
});

test('a wrong guess reveals the tile drawn this turn and passes the turn', () => {
  const { match, sent } = start(2, lcg(13));
  const view = spectator(sent);
  const active = view.turn as string;
  const opponent = view.players.find((player: any) => player.userId !== active)!;
  const target = opponent.tiles.find((tile: any) => !tile.revealed)!;
  const drawnId = view.drawnTileId as string;
  assert.ok(drawnId);
  act(match, active, {
    type: 'guess',
    targetUserId: opponent.userId,
    tileId: target.id,
    guess: wrongGuess(target.face),
  });
  const after = spectator(sent);
  const activeAfter = after.players.find((player: any) => player.userId === active);
  const drawn = activeAfter.tiles.find((tile: any) => tile.id === drawnId)!;
  assert.equal(drawn.revealed, true);
  const targetAfter = lastView(sent, `player:${active}`).players
    .find((player: any) => player.userId === opponent.userId)
    .tiles.find((tile: any) => tile.id === target.id);
  assert.equal(targetAfter.revealed, false);
  assert.equal(targetAfter.face, undefined);
  assert.notEqual(after.turn, active);
  assert.equal(after.poolCount, view.poolCount - 1);
  assert.equal(after.lastGuess.correct, false);
});

test('with an empty pool a wrong guess waits for the player to reveal an own tile', () => {
  const { match, sent } = start(2, lcg(17));
  for (let turn = 0; turn < 18; turn += 1) {
    const view = spectator(sent);
    const active = view.turn as string;
    const opponent = view.players.find((player: any) => player.userId !== active)!;
    const target = opponent.tiles.find((tile: any) => !tile.revealed)!;
    act(match, active, {
      type: 'guess',
      targetUserId: opponent.userId,
      tileId: target.id,
      guess: wrongGuess(target.face),
    });
  }
  const empty = spectator(sent);
  assert.equal(empty.poolCount, 0);
  assert.equal(empty.drawnTileId, null);
  const active = empty.turn as string;
  const opponent = empty.players.find((player: any) => player.userId !== active)!;
  const target = opponent.tiles.find((tile: any) => !tile.revealed)!;
  act(match, active, {
    type: 'guess',
    targetUserId: opponent.userId,
    tileId: target.id,
    guess: wrongGuess(target.face),
  });

  const waiting = spectator(sent);
  assert.equal(waiting.awaitingReveal, active);
  assert.equal(waiting.turn, active);
  const revealActions = lastActions(sent, `player:${active}`).filter(
    (action) => action.type === 'reveal',
  );
  assert.ok(revealActions.length > 0);

  const ownBefore = waiting.players.find((player: any) => player.userId === active).hidden;
  act(match, active, revealActions[0]);
  const after = spectator(sent);
  assert.equal(after.awaitingReveal, null);
  assert.notEqual(after.turn, active);
  assert.equal(
    after.players.find((player: any) => player.userId === active).hidden,
    ownBefore - 1,
  );
});

test('a joker is guessed without naming a color', () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const { match, sent } = start(2, lcg(seed));
    const view = spectator(sent);
    const active = view.turn as string;
    const opponent = view.players.find((player: any) => player.userId !== active)!;
    const joker = opponent.tiles.find(
      (tile: any) => !tile.revealed && (tile.face as DvcFace).kind === 'joker',
    );
    if (!joker) continue;
    act(match, active, {
      type: 'guess',
      targetUserId: opponent.userId,
      tileId: joker.id,
      guess: { kind: 'joker' },
    });
    const after = spectator(sent);
    assert.equal(after.lastGuess.correct, true);
    const revealed = after.players
      .find((player: any) => player.userId === opponent.userId)
      .tiles.find((tile: any) => tile.id === joker.id);
    assert.equal(revealed.revealed, true);
    return;
  }
  assert.fail('no joker was dealt to an opponent across 30 seeds');
});

test('revealing the last opponent tile ends the game with the guesser as winner', () => {
  const rng = () => 0;
  const { match, sent } = start(2, rng);
  assert.equal(spectator(sent).turn, 'p0');
  for (let step = 0; step < 10; step += 1) {
    const view = spectator(sent);
    if (view.status === 'finished') break;
    const opponent = view.players.find((player: any) => player.userId === 'p1')!;
    const tile = opponent.tiles.find((candidate: any) => !candidate.revealed);
    if (!tile) break;
    act(match, 'p0', {
      type: 'guess',
      targetUserId: 'p1',
      tileId: tile.id,
      guess: faceGuess(tile.face),
    });
  }
  const final = sent.findLast((message) => message.t === 'result');
  assert.ok(final && final.t === 'result');
  const result = final.result as any;
  assert.deepEqual(result.winners, ['p0']);
  assert.equal(result.reason, 'last_standing');
  assert.equal(result.hands.length, 2);
  assert.equal(result.hands.find((hand: any) => hand.userId === 'p1').faces.length, 4);
  const finishedView = spectator(sent);
  assert.equal(finishedView.status, 'finished');
  assert.equal(finishedView.turn, null);
  for (const player of finishedView.players) {
    assert.ok(player.tiles.every((tile: any) => tile.face));
  }
  assert.deepEqual(lastActions(sent, 'player:p0'), []);
});

test('random games always terminate with a consistent winner', () => {
  for (let seed = 1; seed <= 25; seed += 1) {
    const policy = lcg(seed * 7919);
    const { match, sent } = start(2 + (seed % 3), lcg(seed * 104729));
    let finished = false;
    for (let step = 0; step < 2000; step += 1) {
      const view = spectator(sent);
      if (view.status === 'finished') {
        finished = true;
        break;
      }
      if (view.awaitingReveal) {
        const own = view.players.find((player: any) => player.userId === view.awaitingReveal);
        const tile = own.tiles.find((candidate: any) => !candidate.revealed);
        assert.ok(tile);
        act(match, view.awaitingReveal, { type: 'reveal', tileId: tile.id }, `r-${seed}-${step}`);
        continue;
      }
      const active = view.turn as string;
      const opponents = view.players.filter((player: any) => player.userId !== active);
      const targets = opponents.flatMap((player: any) =>
        player.tiles
          .filter((tile: any) => !tile.revealed)
          .map((tile: any) => ({ userId: player.userId, tile })),
      );
      if (targets.length === 0) break;
      if (view.guessesThisTurn > 0 && policy() < 0.4) {
        act(match, active, { type: 'stop' }, `s-${seed}-${step}`);
        continue;
      }
      const target = targets[Math.floor(policy() * targets.length)]!;
      const guess = policy() < 0.55 ? faceGuess(target.tile.face) : wrongGuess(target.tile.face);
      act(
        match,
        active,
        { type: 'guess', targetUserId: target.userId, tileId: target.tile.id, guess },
        `g-${seed}-${step}`,
      );
    }
    assert.ok(finished, `seed ${seed} did not finish`);
    const result = sent.findLast((message) => message.t === 'result');
    assert.ok(result && result.t === 'result');
    const winners = (result.result as any).winners as string[];
    assert.equal(winners.length, 1);
    const finalView = spectator(sent);
    assert.ok(finalView.players.every((player: any) => player.tiles.every((tile: any) => tile.face)));
    assert.ok(finalView.players.some((player: any) => player.userId === winners[0]));
  }
});

test('actions are only offered to the player whose turn it is', () => {
  const { sent } = start(3, lcg(23));
  const view = spectator(sent);
  const active = view.turn as string;
  for (const player of view.players) {
    assert.deepEqual(lastActions(sent, `player:${player.userId}`), []);
  }
  const activeView = lastView(sent, `player:${active}`);
  assert.equal(activeView.mustGuess, true);
});

test('platform integration routes private views and a real worker action', async () => {
  const { createPlatform } = await import('../src/platform/server.js');
  const { openDb } = await import('../src/platform/db.js');
  const { createUser } = await import('../src/platform/auth.js');
  const { loadConfig } = await import('../src/platform/config.js');
  const { io: connectIo } = await import('socket.io-client');

  const db = openDb(':memory:');
  const host = createUser(db, 'DvcHost', 'dvchost1', { email: 'dvchost@test.local' }).user;
  const guest = createUser(db, 'DvcGuest', 'dvcguest1', { email: 'dvcguest@test.local' }).user;
  createUser(db, 'DvcSpec', 'dvcspec1', { email: 'dvcspec@test.local' });
  const config = {
    ...loadConfig(),
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    webDir: new URL('../web', import.meta.url).pathname,
    publicOrigin: null,
    publicOrigins: [],
    cookieSecure: false,
    sessionTtlMs: 60_000,
    gameSecret: 'da-vinci-code-test-secret',
    loginRateLimit: 100,
    emailDebug: true,
    smtpHost: null,
    adminEmail: null,
    roomWaitTimeoutMs: 60_000,
  };
  const platform = createPlatform(config, db);
  const base = `http://127.0.0.1:${await platform.listen(0, '127.0.0.1')}`;
  const sockets: any[] = [];
  try {
    const login = async (email: string, password: string) => {
      const response = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      return response.headers.getSetCookie()[0]!.split(';')[0]!;
    };
    const api = async (path: string, cookie: string, init: RequestInit = {}) => {
      const response = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          Cookie: cookie,
          ...(init.headers ?? {}),
        },
      });
      const body = await response.json().catch(() => ({}));
      assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(body)}`);
      return body;
    };
    const hostCookie = await login('dvchost@test.local', 'dvchost1');
    const guestCookie = await login('dvcguest@test.local', 'dvcguest1');
    const specCookie = await login('dvcspec@test.local', 'dvcspec1');
    const created = await api('/api/rooms', hostCookie, {
      method: 'POST',
      body: JSON.stringify({ gameId: 'da-vinci-code' }),
    });
    const roomId = created.room.id as string;
    await api(`/api/rooms/${roomId}/join`, guestCookie, { method: 'POST', body: '{}' });
    await api(`/api/rooms/${roomId}/ready`, hostCookie, { method: 'POST', body: JSON.stringify({ ready: true }) });
    await api(`/api/rooms/${roomId}/ready`, guestCookie, { method: 'POST', body: JSON.stringify({ ready: true }) });

    const connect = (cookie: string) =>
      new Promise<any>((resolve, reject) => {
        const socket = connectIo(base, {
          transports: ['websocket'],
          extraHeaders: { Cookie: cookie },
          reconnection: false,
          timeout: 3000,
        });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const hostSocket = await connect(hostCookie);
    const guestSocket = await connect(guestCookie);
    const specSocket = await connect(specCookie);
    sockets.push(hostSocket, guestSocket, specSocket);
    const views: any[] = [];
    for (const [index, socket] of [hostSocket, guestSocket, specSocket].entries()) {
      socket.on('game.view', (payload: any) => {
        if (payload.view?.schema === 'da-vinci-code-v1') views[index] = payload;
      });
    }
    await hostSocket.emit('room.subscribe', { roomId });
    await guestSocket.emit('room.subscribe', { roomId });
    await specSocket.emit('room.subscribe', { roomId, spectate: true });
    await api(`/api/rooms/${roomId}/start`, hostCookie, { method: 'POST', body: '{}' });

    const waitFor = async (check: () => boolean, label: string) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`${label} timeout`);
    };
    await waitFor(() => views.filter(Boolean).length === 3 && Boolean(views[0]!.matchId), 'initial match views');
    for (const socket of [hostSocket, guestSocket]) {
      socket.emit('game.ready', { matchId: views[0]!.matchId });
    }
    await waitFor(
      () =>
        views.slice(0, 2).every((payload) => payload.view.status === 'playing') &&
        views[2].view.status === 'playing',
      'playing views',
    );

    const hostView = views[0]!.view;
    const guestView = views[1]!.view;
    const specView = views[2]!.view;
    assert.equal(hostView.you.userId, host.id);
    assert.equal(guestView.you.userId, guest.id);
    assert.equal(specView.you, null);
    assert.equal(specView.youAreSpectator, true);
    for (const opponent of hostView.players.filter((player: any) => player.userId !== host.id)) {
      assert.ok(opponent.tiles.every((tile: any) => tile.face === undefined));
    }
    for (const opponent of guestView.players.filter((player: any) => player.userId !== guest.id)) {
      assert.ok(opponent.tiles.every((tile: any) => tile.face === undefined));
    }
    assert.ok(specView.players.every((player: any) => player.tiles.every((tile: any) => tile.face)));
    assert.equal(specView.poolCount, 17);

    const activeId = specView.turn as string;
    const activeIndex = activeId === host.id ? 0 : 1;
    const activeSocket = activeIndex === 0 ? hostSocket : guestSocket;
    const target = specView.players.find((player: any) => player.userId !== activeId)!;
    const tile = target.tiles.find((candidate: any) => !candidate.revealed)!;
    const ack = await new Promise<any>((resolve) => {
      activeSocket.emit(
        'game.action',
        {
          matchId: views[activeIndex]!.matchId,
          seq: views[activeIndex]!.seq,
          actionId: randomUUID(),
          action: {
            type: 'guess',
            targetUserId: target.userId,
            tileId: tile.id,
            guess: faceGuess(tile.face),
          },
        },
        resolve,
      );
    });
    assert.deepEqual(ack, { ok: true });
    await waitFor(() => views[2]!.view.lastGuess?.correct === true, 'guess result view');
    const revealed = views[2]!.view.players
      .find((player: any) => player.userId === target.userId)
      .tiles.find((candidate: any) => candidate.id === tile.id);
    assert.equal(revealed.revealed, true);
  } finally {
    for (const socket of sockets) socket.close();
    await platform.close();
  }
});
