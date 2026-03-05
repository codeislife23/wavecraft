const express = require('express');
const multer = require('multer');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const FormData = require('form-data');
require('dotenv').config();

const app = express();
const upload = multer({ dest: path.join(__dirname, 'tmp_uploads') });
const PORT = process.env.PORT || 8090;

const ACR_HOST = process.env.ACR_HOST;
const ACR_ACCESS_KEY = process.env.ACR_ACCESS_KEY;
const ACR_ACCESS_SECRET = process.env.ACR_ACCESS_SECRET;
const ACR_BUCKET_NAME = process.env.ACR_BUCKET_NAME || '';

app.use(express.static(__dirname));
app.use(express.json());

function buildAcrSignature({ accessKey, accessSecret, timestamp }) {
  const httpMethod = 'POST';
  const httpUri = '/v1/identify';
  const dataType = 'audio';
  const signatureVersion = '1';
  const stringToSign = [httpMethod, httpUri, accessKey, dataType, signatureVersion, timestamp].join('\n');
  return crypto.createHmac('sha1', accessSecret).update(Buffer.from(stringToSign, 'utf-8')).digest('base64');
}

app.post('/api/recognize', upload.single('file'), async (req, res) => {
  try {
    if (!ACR_HOST || !ACR_ACCESS_KEY || !ACR_ACCESS_SECRET) {
      return res.status(500).json({ ok: false, error: 'ACRCloud credentials missing on server' });
    }

    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'Please upload an audio file for recognition.' });
    }

    const filePath = req.file.path;
    const fileBuffer = fs.readFileSync(filePath);
    const hardCapBytes = 40 * 1024 * 1024;
    const acrSampleCapBytes = 2 * 1024 * 1024; // keep request small for ACR identify reliability

    if (fileBuffer.length > hardCapBytes) {
      fs.unlink(filePath, () => {});
      return res.status(413).json({
        ok: false,
        error: 'File too large. Please upload an audio file under 40MB.'
      });
    }

    const usedBuffer = fileBuffer.length > acrSampleCapBytes
      ? fileBuffer.slice(0, acrSampleCapBytes)
      : fileBuffer;
    const wasTrimmed = usedBuffer.length !== fileBuffer.length;

    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = buildAcrSignature({
      accessKey: ACR_ACCESS_KEY,
      accessSecret: ACR_ACCESS_SECRET,
      timestamp,
    });

    const form = new FormData();
    form.append('sample', usedBuffer, {
      filename: req.file.originalname || 'upload.audio',
      contentType: req.file.mimetype || 'application/octet-stream'
    });
    form.append('sample_bytes', usedBuffer.length.toString());
    form.append('access_key', ACR_ACCESS_KEY);
    form.append('data_type', 'audio');
    form.append('signature_version', '1');
    form.append('signature', signature);
    form.append('timestamp', timestamp);

    const acrUrl = `https://${ACR_HOST}/v1/identify`;
    const resp = await axios.post(acrUrl, form, {
      headers: form.getHeaders(),
      timeout: 30000,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    fs.unlink(filePath, () => {});

    const payload = resp.data;
    const statusCode = payload?.status?.code;

    if (statusCode !== 0 || !payload?.metadata?.music?.length) {
      return res.status(404).json({
        ok: false,
        error: payload?.status?.msg || 'No match found',
        provider: 'acrcloud'
      });
    }

    const top = payload.metadata.music[0];
    const title = top.title || 'Unknown Title';
    const artist = top.artists?.map((a) => a.name).filter(Boolean).join(', ') || 'Unknown Artist';

    return res.json({
      ok: true,
      provider: 'acrcloud',
      title,
      artist,
      album: top.album?.name || '',
      release_date: top.release_date || '',
      score: top.score || null,
      isrc: top.external_metadata?.isrc || null,
      bucket: ACR_BUCKET_NAME || null,
      sample_trimmed: wasTrimmed,
      links: {
        spotify: top.external_metadata?.spotify?.track?.id
          ? `https://open.spotify.com/track/${top.external_metadata.spotify.track.id}`
          : null,
        apple_music: top.external_metadata?.itunes?.track?.id
          ? `https://music.apple.com/us/song/${top.external_metadata.itunes.track.id}`
          : null,
        youtube: null,
        soundcloud: null,
      },
    });
  } catch (err) {
    if (req.file?.path) fs.unlink(req.file.path, () => {});
    return res.status(500).json({
      ok: false,
      error: err.response?.data?.status?.msg || err.message || 'Recognition failed',
      provider: 'acrcloud',
    });
  }
});

app.listen(PORT, () => {
  console.log(`Wavecraft running on http://localhost:${PORT}`);
});
