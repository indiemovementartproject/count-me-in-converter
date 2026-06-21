// Count Me In — YouTube → MP3 converter backend
// Tiny Express service that uses yt-dlp + ffmpeg to extract audio.
// Endpoints:  GET /info?url=<youtube>   GET /convert?url=<youtube>
const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const app = express();

// Allow the app (e.g. your GitHub Pages site) to call this server.
// To lock it down, replace with: cors({ origin: 'https://YOURNAME.github.io' })
app.use(cors());

const MAX_DURATION = 1800; // reject videos longer than 30 min (protects free hosts)

function extractId(u) {
  if (!u) return null;
  u = String(u);
  let m = u.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|v\/))([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  m = u.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{11}$/.test(u.trim())) return u.trim();
  return null;
}

app.get('/', (req, res) =>
  res.type('text').send('Count Me In converter is running. Use /info?url=... and /convert?url=...'));
app.get('/health', (req, res) => res.json({ ok: true }));

// Video metadata (title / duration / uploader / thumbnail)
app.get('/info', (req, res) => {
  const id = extractId(req.query.url);
  if (!id) return res.status(400).json({ error: 'Not a valid YouTube URL' });
  const url = 'https://www.youtube.com/watch?v=' + id; // canonical — never pass raw user input
  const p = spawn('yt-dlp', ['--no-playlist', '--no-warnings', '--dump-single-json', url]);
  let out = '', err = '';
  p.stdout.on('data', d => (out += d));
  p.stderr.on('data', d => (err += d));
  const killer = setTimeout(() => p.kill('SIGKILL'), 60000);
  p.on('close', code => {
    clearTimeout(killer);
    if (code !== 0) return res.status(500).json({ error: 'Could not read video info', detail: err.slice(-300) });
    try {
      const j = JSON.parse(out);
      res.json({
        id,
        title: j.title,
        duration: j.duration,
        uploader: j.uploader,
        thumbnail: j.thumbnail || ('https://img.youtube.com/vi/' + id + '/hqdefault.jpg'),
      });
    } catch (e) {
      res.status(500).json({ error: 'Parse error' });
    }
  });
});

// Extract audio and stream back an MP3
app.get('/convert', (req, res) => {
  const id = extractId(req.query.url);
  if (!id) return res.status(400).json({ error: 'Not a valid YouTube URL' });
  const url = 'https://www.youtube.com/watch?v=' + id;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmi-'));
  const outTpl = path.join(dir, '%(id)s.%(ext)s');
  const args = [
    '-x', '--audio-format', 'mp3', '--audio-quality', '192K',
    '--no-playlist', '--no-warnings',
    '--match-filter', 'duration < ' + MAX_DURATION,
    '-o', outTpl, url,
  ];
  const p = spawn('yt-dlp', args);
  let err = '';
  p.stderr.on('data', d => (err += d));
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} };
  const killer = setTimeout(() => p.kill('SIGKILL'), 180000);
  p.on('close', code => {
    clearTimeout(killer);
    const file = path.join(dir, id + '.mp3');
    if (code !== 0 || !fs.existsSync(file)) {
      cleanup();
      return res.status(500).json({
        error: 'Conversion failed (video may be too long, private, region-locked, or unavailable)',
        detail: err.slice(-300),
      });
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Disposition', 'attachment; filename="' + id + '.mp3"');
    const stream = fs.createReadStream(file);
    stream.pipe(res);
    stream.on('close', cleanup);
    res.on('close', () => { try { stream.destroy(); } catch (e) {} cleanup(); });
  });
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log('Count Me In converter listening on ' + PORT));
