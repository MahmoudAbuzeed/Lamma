/*
 * Live-room load: ROOMS rooms × PLAYERS guests each, every room plays one multiple-choice
 * match to the podium over Socket.IO (Engine.IO v4 framing over a raw WebSocket).
 *
 *   k6 run tools/load/k6-live.js -e BASE=http://localhost:3100 -e ROOMS=20 -e PLAYERS=8
 *
 * Metrics: join_ack_ms (room:join ack), answer_ack_ms (match:answer ack), fanout_ms
 * (serverNow in each event vs receive time; same clock when the API runs locally),
 * matches_finished. Thresholds mirror the plan's M3 target: p95 fan-out under 300 ms.
 */
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://localhost:3100';
const API = `${BASE}/api`;
const ROOMS = Number(__ENV.ROOMS || 10);
const PLAYERS = Number(__ENV.PLAYERS || 8);
const NS = '/game';

const joinAck = new Trend('join_ack_ms', true);
const answerAck = new Trend('answer_ack_ms', true);
const fanout = new Trend('fanout_ms', true);
const finished = new Counter('matches_finished');
const errors = new Counter('socket_errors');

export const options = {
  scenarios: {
    rooms: {
      executor: 'per-vu-iterations',
      vus: ROOMS * PLAYERS,
      iterations: 1,
      maxDuration: '6m',
    },
  },
  thresholds: {
    join_ack_ms: ['p(95)<500'],
    answer_ack_ms: ['p(95)<300'],
    fanout_ms: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
    socket_errors: ['count<5'],
  },
};

// Every VU presents its own client IP (the API trusts one proxy hop), so per-IP limits
// behave as they would for real phones instead of collapsing onto the load generator.
const vuIp = () => `10.${(__VU >> 16) & 255}.${(__VU >> 8) & 255}.${__VU & 255}`;
const headersFor = (token) => ({
  'Content-Type': 'application/json',
  'X-Forwarded-For': __VU ? vuIp() : '10.0.0.1',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const post = (path, body, token) =>
  http.post(`${API}${path}`, JSON.stringify(body), { headers: headersFor(token) });

export function setup() {
  const host = post('/auth/login', {
    email: __ENV.HOST_EMAIL || 'tester1@dev.local',
    password: __ENV.HOST_PASSWORD || 'Passw0rd!',
  }).json();
  const quizzes = http.get(`${API}/quizzes?limit=50&format=MULTIPLE_CHOICE`).json();
  const quiz = quizzes.items.find((q) => q.tags.includes('fixture:mcq-1')) || quizzes.items[0];
  const rooms = [];
  for (let i = 0; i < ROOMS; i++) {
    const room = post(
      '/rooms',
      { title: `k6 room ${i}`, lang: 'ar-EG', settings: { videoEnabled: false, maxPlayers: Math.min(12, PLAYERS) } },
      host.accessToken,
    ).json();
    rooms.push({ id: room.room.id, code: room.room.code, hostToken: host.accessToken });
    sleep(0.15);
  }
  return { quizId: quiz.id, rooms };
}

// Engine.IO v4 packet helpers for the /game namespace.
const packet = {
  connect: (token) => `40${NS},${JSON.stringify({ token })}`,
  event: (id, name, body) => `42${NS},${id}${JSON.stringify([name, body])}`,
  pong: '3',
};
function parse(msg) {
  if (msg === '2') return { type: 'ping' };
  if (msg.startsWith('0')) return { type: 'open' };
  if (!msg.startsWith('4')) return { type: 'other', raw: msg };
  const body = msg.slice(1);
  const kind = body[0];
  const rest = body.slice(1).replace(`${NS},`, '');
  if (kind === '0') return { type: 'connected' };
  if (kind === '2' || kind === '3') {
    const m = rest.match(/^(\d*)(\[.*)$/s);
    if (!m) return { type: 'other', raw: msg };
    const arr = JSON.parse(m[2]);
    return kind === '2'
      ? { type: 'event', id: m[1] ? Number(m[1]) : null, name: arr[0], data: arr[1] }
      : { type: 'ack', id: Number(m[1]), data: arr[0] };
  }
  return { type: 'other', raw: msg };
}

export default function (data) {
  // Stagger logins so the per-IP throttle (10 req/s) is not the thing being measured.
  sleep(((__VU - 1) % 40) * 0.1);
  const roomIdx = (__VU - 1) % ROOMS;
  const isHost = __VU <= ROOMS;
  const room = data.rooms[roomIdx];
  let token = room.hostToken;
  if (!isHost) {
    const guest = post('/auth/guest', { name: `vu-${__VU}` });
    if (guest.status >= 400) console.log(`VU ${__VU} guest login ${guest.status}: ${guest.body.slice(0, 120)}`);
    token = guest.json().accessToken;
  }
  const wsUrl = `${BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;

  let ackId = 0;
  const pending = {};
  let matchId = null;
  let podium = false;
  const answered = {};
  const items = {};

  const res = ws.connect(wsUrl, { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': vuIp() } }, (socket) => {
    const emit = (name, body, onAck) => {
      const id = ++ackId;
      pending[id] = { at: Date.now(), onAck };
      socket.send(packet.event(id, name, body));
    };

    socket.on('message', (msg) => {
      const p = parse(msg);
      if (p.type === 'ping') return socket.send(packet.pong);
      if (p.type === 'open') return socket.send(packet.connect(token));
      // The connect ack arrives before the server finished authenticating; act on `hello`.
      if (p.type === 'event' && p.name === 'hello') {
        emit('room:join', isHost ? { roomId: room.id } : { code: room.code }, (ack, ms) => {
          joinAck.add(ms);
          check(ack, { 'room:join ok': (a) => a && a.ok });
          if (!ack || !ack.ok) console.log(`VU ${__VU} join failed: ${JSON.stringify(ack)}`);
          if (isHost) {
            // Give the guests a few seconds to join, then start the match.
            socket.setTimeout(() => emit('room:start', { roomId: room.id, quizId: data.quizId, modeId: 'classic' }, (a) => {
              check(a, { 'room:start ok': (x) => x && x.ok });
              if (!a || !a.ok) {
                errors.add(1);
                console.log(`VU ${__VU} start failed: ${JSON.stringify(a)}`);
              }
            }), 5000);
          }
        });
        return;
      }
      if (p.type === 'ack') {
        const entry = pending[p.id];
        if (entry) {
          delete pending[p.id];
          entry.onAck && entry.onAck(p.data, Date.now() - entry.at);
        }
        return;
      }
      if (p.type !== 'event') return;
      if (p.data && typeof p.data.serverNow === 'number') fanout.add(Math.max(0, Date.now() - p.data.serverNow));
      if (p.name === 'match:started') matchId = p.data.matchId;
      if (p.name === 'match:item') items[p.data.itemIdx] = p.data.item;
      if (p.name === 'match:phase' && p.data.phase === 'QUESTION' && !answered[p.data.itemIdx]) {
        answered[p.data.itemIdx] = true;
        const item = items[p.data.itemIdx];
        const options = item && item.input && item.input.options ? item.input.options : [];
        const choice = options.length ? options[Math.floor(Math.random() * options.length)].id : 'x';
        socket.setTimeout(() => emit('match:answer', {
          matchId: p.data.matchId,
          itemIdx: p.data.itemIdx,
          seq: p.data.phaseSeq,
          answerId: `${__VU}-${p.data.itemIdx}-${Date.now()}`,
          payload: { optionId: choice },
        }, (ack, ms) => {
          answerAck.add(ms);
          check(ack, { 'answer accepted': (a) => a && (a.status === 'accepted' || a.status === 'late') });
        }), 200 + Math.random() * 1500);
      }
      if (p.name === 'match:podium') {
        podium = true;
        if (isHost) finished.add(1);
        socket.setTimeout(() => socket.close(), 1000);
      }
    });
    socket.on('error', () => errors.add(1));
    socket.setTimeout(() => {
      if (!podium) errors.add(1);
      socket.close();
    }, 240000);
  });
  check(res, { 'ws status 101': (r) => r && r.status === 101 });
  sleep(1);
}

export function teardown(data) {
  for (const room of data.rooms) post(`/rooms/${room.id}/close`, {}, room.hostToken);
}
