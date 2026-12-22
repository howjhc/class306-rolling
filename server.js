const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms.json');

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readDb() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('DB read error:', err);
  }
  return { rooms: {} };
}

let writeQueue = Promise.resolve();
function writeDbSafe(mutator) {
  writeQueue = writeQueue.then(() => {
    const db = readDb();
    const result = mutator(db);
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
    return result;
  }).catch(err => {
    console.error('DB write error:', err);
    throw err;
  });
  return writeQueue;
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'spms-306-rolling-paper', time: new Date().toISOString() });
});

// Get room by code (e.g. 306GP)
app.get('/api/rooms/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const db = readDb();
  const room = db.rooms[code];
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json(room);
});

// Update room metadata/settings/assignments WITHOUT overwriting concurrent student notes
// (Only replaces notes when _forceReplaceNotes === true, e.g. '쪽지 비우고 실전 시작')
app.put('/api/rooms/:code', async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const payload = req.body;
  if (!payload || !Array.isArray(payload.students)) {
    return res.status(400).json({ error: 'Invalid room payload' });
  }
  const forceReplace = Boolean(payload._forceReplaceNotes);
  const cleanPayload = { ...payload };
  delete cleanPayload._forceReplaceNotes;

  try {
    await writeDbSafe(db => {
      const existing = db.rooms[code];
      if (existing && !forceReplace) {
        // Merge notes by (fromId, toId) so concurrent student submissions are NEVER lost!
        const mergedMap = new Map();
        (existing.notes || []).forEach(n => mergedMap.set(`${n.fromId}__${n.toId}`, n));
        (cleanPayload.notes || []).forEach(n => {
          const k = `${n.fromId}__${n.toId}`;
          const prev = mergedMap.get(k);
          if (!prev || new Date(n.createdAt || 0) >= new Date(prev.createdAt || 0)) {
            mergedMap.set(k, n);
          }
        });
        db.rooms[code] = {
          ...cleanPayload,
          code,
          notes: Array.from(mergedMap.values()),
          updatedAt: new Date().toISOString()
        };
      } else {
        db.rooms[code] = { ...cleanPayload, code, updatedAt: new Date().toISOString() };
      }
    });
    res.json({ ok: true, code });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save room' });
  }
});

// Upsert a single student/teacher note (serialized write queue for 29 concurrent phones!)
app.post('/api/rooms/:code/notes', async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const note = req.body;
  if (!note || !note.toId || !note.fromId || !note.text) {
    return res.status(400).json({ error: 'Invalid note payload' });
  }
  try {
    const out = await writeDbSafe(db => {
      const room = db.rooms[code];
      if (!room) return null;
      if (!Array.isArray(room.notes)) room.notes = [];
      const idx = room.notes.findIndex(n => n.fromId === note.fromId && n.toId === note.toId);
      if (idx >= 0) room.notes[idx] = note;
      else room.notes.push(note);
      room.updatedAt = new Date().toISOString();
      return room.notes.length;
    });
    if (out === null) return res.status(404).json({ error: 'Room not found. Save room from teacher dashboard first.' });
    res.json({ ok: true, totalNotes: out });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save note' });
  }
});

// Delete a note
app.delete('/api/rooms/:code/notes/:noteId', async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const noteId = String(req.params.noteId || '');
  try {
    const ok = await writeDbSafe(db => {
      const room = db.rooms[code];
      if (!room) return false;
      room.notes = (room.notes || []).filter(n => n.id !== noteId);
      room.updatedAt = new Date().toISOString();
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'Room not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete note' });
  }
});

app.listen(PORT, () => {
  console.log(`순천승평중학교 3학년 6반 롤링페이퍼 서버 실행 중: http://localhost:${PORT}`);
});
