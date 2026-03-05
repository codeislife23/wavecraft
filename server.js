const express = require('express');
const multer = require('multer');
const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const app = express();
const upload = multer({ dest: path.join(__dirname, 'tmp_uploads') });
const PORT = process.env.PORT || 8090;
const AUDD_API_KEY = process.env.AUDD_API_KEY;

app.use(express.static(__dirname));
app.use(express.json());

app.post('/api/recognize', upload.single('file'), async (req, res) => {
  try {
    if (!AUDD_API_KEY) {
      return res.status(500).json({ ok: false, error: 'AUDD_API_KEY missing on server' });
    }

    const inputUrl = (req.body?.url || '').trim();
    if (!req.file && !inputUrl) {
      return res.status(400).json({ ok: false, error: 'Provide file or url' });
    }

    const form = new FormData();
    form.append('api_token', AUDD_API_KEY);
    form.append('return', 'spotify,apple_music,youtube_link,soundcloud');

    if (req.file) {
      form.append('file', fs.createReadStream(req.file.path));
    } else {
      form.append('url', inputUrl);
    }

    const auddResp = await axios.post('https://api.audd.io/', form, {
      headers: form.getHeaders(),
      timeout: 30000,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    if (req.file) {
      fs.unlink(req.file.path, () => {});
    }

    const payload = auddResp.data;
    if (!payload || payload.status !== 'success' || !payload.result) {
      return res.status(404).json({ ok: false, error: 'No match found', raw: payload });
    }

    const r = payload.result;
    return res.json({
      ok: true,
      title: r.title,
      artist: r.artist,
      album: r.album || '',
      release_date: r.release_date || '',
      timecode: r.timecode || '',
      links: {
        spotify: r.spotify?.external_urls?.spotify || null,
        apple_music: r.apple_music?.url || null,
        youtube: r.youtube?.url || r.youtube_link || null,
        soundcloud: r.soundcloud?.url || null,
      }
    });
  } catch (err) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.status(500).json({ ok: false, error: err.message || 'Recognition failed' });
  }
});

app.listen(PORT, () => {
  console.log(`Wavecraft running on http://localhost:${PORT}`);
});
