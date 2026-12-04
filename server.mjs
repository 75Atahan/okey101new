// WebSocket sunucusu. Çalıştır: npm install && npm start
import { originOk } from './origin.mjs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import { createHub } from './hub.mjs';
import { createStats } from './stats.mjs';
import { createMembers, createSender, createMailer } from './members.mjs';
import { createRtc } from './rtc.mjs';
import { createRoomManager } from './rooms.mjs';
import { createWallet } from './wallet.mjs';

const PORT = process.env.PORT || 3000;
// Üretimde izin verilen siteler: ALLOWED_ORIGINS="https://siteniz.com,https://www.siteniz.com"
const ALLOWED = (process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean);

const rtc = createRtc({
  url: process.env.LIVEKIT_URL,
  apiKey: process.env.LIVEKIT_API_KEY,
  apiSecret: process.env.LIVEKIT_API_SECRET,
});
if (!rtc) console.log('LiveKit ayarlanmadı: dahili (eşler arası) görüntülü sohbet kullanılacak.');
// Bazı ağlarda doğrudan bağlantı kurulamaz; istenirse TURN sunucusu eklenebilir (TURN_URL, TURN_USER, TURN_PASS).
const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
if (process.env.TURN_URL) iceServers.push({ urls: process.env.TURN_URL, username: process.env.TURN_USER, credential: process.env.TURN_PASS });
// Günlük istatistikler: STATS_FILE verilirse (örn. /opt/luna101/data/stats.json) yeniden başlatmada kaybolmaz
const stats = createStats({ file: process.env.STATS_FILE || null });
// Üyelik: MEMBERS_FILE (varsayılan data/members.json), SMS için NETGSM_USERCODE / NETGSM_PASSWORD / NETGSM_HEADER; OTP_TEST=1 ise kod ekranda gösterilir (yalnızca deneme için)
const memberStore = createMembers({ file: process.env.MEMBERS_FILE || 'data/members.json', sender: createSender(), mailer: createMailer(), testMode: process.env.OTP_TEST === '1' });
const hub = createHub({ memberStore, rooms: createRoomManager({ wallet: process.env.JETONLU === '1' ? createWallet() : null, onGame: () => stats.gameStarted(), randomStart: true }), stats, rtc, iceServers });
// Arayüz dosyaları (istemci okey101.mjs'yi önizleme doğrulaması için kullanır)
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/okey101.mjs': ['okey101.mjs', 'text/javascript; charset=utf-8'],
  '/assist.mjs': ['assist.mjs', 'text/javascript; charset=utf-8'],
  '/okeyrules.mjs': ['okeyrules.mjs', 'text/javascript; charset=utf-8'],
  '/luna-splash.jpg': [['luna-splash.jpg', 'assets/luna-splash.jpg'], 'image/jpeg', 'public, max-age=86400'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};
const server = http.createServer(async (req, res) => {
  if (req.url.split('?')[0] === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); }
  if (req.url.split('?')[0] === '/stats') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); return res.end(JSON.stringify(hub.statsSnapshot())); }
  const f = FILES[req.url.split('?')[0]];
  if (!f) { res.writeHead(404); return res.end('Bulunamadı'); }
  let body = null;
  for (const name of Array.isArray(f[0]) ? f[0] : [f[0]]) { try { body = await readFile(new URL(name, import.meta.url)); break; } catch { /* sıradaki yolu dene */ } }
  if (!body) { res.writeHead(404); return res.end('Dosya bulunamadı'); }
  res.writeHead(200, { 'content-type': f[1], 'cache-control': f[2] ?? 'no-cache' });   // kod dosyaları her açılışta yeni sürüm için kontrol edilir; görsel bir gün önbellekte kalır
  res.end(body);
});
const wss = new WebSocketServer({ server, maxPayload: 20000 });

wss.on('connection', (ws, req) => {
  if (!originOk(req.headers.origin, req.headers.host, ALLOWED)) return ws.close(1008, 'origin');   // başka sitedeki kopya arayüz bağlanamaz
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'x').split(',')[0].trim();
  const conn = hub.connect((data) => ws.readyState === ws.OPEN && ws.send(data), ip);
  ws.on('message', (d) => conn.message(d.toString()));
  ws.on('close', conn.close);
  ws.on('error', () => ws.terminate());
});

// Ölü bağlantıları temizle
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

setInterval(hub.tick, 500).unref(); // sıra süresi kontrolü
setInterval(() => stats.save(), 30000).unref();   // istatistikleri dosyaya yaz
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stats.save(); process.exit(0); });

server.listen(PORT, () => console.log(`Dinleniyor: ${PORT}`));
