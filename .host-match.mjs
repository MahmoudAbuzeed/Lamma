// Scripted host: creates a room as tester1, waits for a second player, starts a
// quiz, answers every item, and logs the match until ENDED. Writes the room code
// to host-room.json so the app can join it.
import { io } from 'socket.io-client';
import { writeFileSync } from 'node:fs';
const A = 'http://127.0.0.1:3100/api';
const FIXTURE = process.argv[2] || 'fixture:mcq-1';
const MODE = process.argv[3] || 'classic';
const login = async (email) => (await (await fetch(`${A}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Passw0rd!' }) })).json());
const t1 = await login('tester1@dev.local');
const H = { 'content-type': 'application/json', authorization: `Bearer ${t1.accessToken}` };
const cards = (await (await fetch(`${A}/quizzes?limit=50`)).json()).items;
const quiz = cards.find((q) => q.tags.includes(FIXTURE));
const created = await (await fetch(`${A}/rooms`, { method: 'POST', headers: H, body: JSON.stringify({ title: 'لمّة الاختبار', lang: 'ar-EG' }) })).json();
const room = created.room;
const s = io('http://127.0.0.1:3100/game', { transports: ['websocket'], auth: { token: t1.accessToken } });
const ack = (ev, p) => new Promise((r) => s.emit(ev, p, r));
let lastQuestionSeq = 0; let matchId = null; let started = false;
s.on('hello', async () => {
  const j = await ack('room:join', { roomId: room.id });
  console.log('host joined', j.ok, 'code', room.code);
  writeFileSync(process.argv[4] || 'host-room.json', JSON.stringify({ roomId: room.id, code: room.code, quizId: quiz.id }));
});
s.on('room:player_joined', async (d) => {
  console.log('player joined:', d.player.name, d.player.role);
  if (started) return; started = true;
  setTimeout(async () => { const st = await ack('room:start', { roomId: room.id, quizId: quiz.id, modeId: MODE }); console.log('start', JSON.stringify(st)); matchId = st.matchId; }, 4000);
});
s.on('match:phase', (d) => { console.log('phase', d.phase, 'item', d.itemIdx, 'seq', d.phaseSeq); if (d.phase === 'QUESTION') lastQuestionSeq = d.phaseSeq; if (d.phase === 'ENDED' || d.phase === 'ABORTED') setTimeout(() => process.exit(0), 1500); });
s.on('match:item', (d) => {
  setTimeout(async () => {
    const inp = d.item?.input || {}; let payload = null;
    if (inp.kind === 'mcq') payload = { optionId: inp.options[Math.floor(Math.random() * inp.options.length)].id };
    else if (inp.kind === 'true_false') payload = { value: Math.random() > 0.5 };
    else if (inp.kind === 'typed') payload = { text: 'x' };
    else if (inp.kind === 'emoji') payload = { emoji: inp.emojiOptions?.[0] };
    else if (inp.kind === 'slider') payload = { value: inp.range?.min ?? 0 };
    if (!payload) return;
    const r = await ack('match:answer', { matchId, itemIdx: d.itemIdx, seq: lastQuestionSeq, answerId: crypto.randomUUID(), payload });
    console.log('host answered item', d.itemIdx, r.status);
  }, 4500);
});
s.on('match:reveal', (d) => console.log('reveal', d.itemIdx, JSON.stringify(d.perPlayer.map((p) => [p.userId.slice(0, 4), p.isCorrect, p.points]))));
s.on('match:podium', (d) => console.log('podium', JSON.stringify(d.standings.map((x) => [x.name, x.score])), 'awards', JSON.stringify(d.awards)));
setTimeout(() => { console.log('timeout, closing'); process.exit(0); }, 12 * 60 * 1000);
