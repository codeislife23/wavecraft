const express = require('express');
const multer = require('multer');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const FormData = require('form-data');
const { spawn, spawnSync } = require('child_process');
const ytdl = require('ytdl-core');
const ffmpegPath = require('ffmpeg-static');
const ffmpeg = require('fluent-ffmpeg');
require('dotenv').config();

const app = express();
const tmpUploadDir = path.join(__dirname, 'tmp_uploads');
if (!fs.existsSync(tmpUploadDir)) {
  fs.mkdirSync(tmpUploadDir, { recursive: true });
}

const allowedAudioExtensions = new Set(['.mp3', '.wav', '.m4a', '.flac']);
const allowedAudioMimes = new Set([
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/x-flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
]);

const VIBE_MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const STEM_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const STEM_ROUTE_TIMEOUT_MS = 30 * 60 * 1000;
const STEM_PROGRESS_TTL_MS = 45 * 60 * 1000;
const stemProgressJobs = new Map();

const upload = multer({
  dest: tmpUploadDir,
  limits: {
    fileSize: STEM_MAX_UPLOAD_BYTES,
  },
});

const PORT = process.env.PORT || 8090;

const ACR_HOST = process.env.ACR_HOST;
const ACR_ACCESS_KEY = process.env.ACR_ACCESS_KEY;
const ACR_ACCESS_SECRET = process.env.ACR_ACCESS_SECRET;
const ACR_BUCKET_NAME = process.env.ACR_BUCKET_NAME || '';

if (ffmpegPath) {
  ffmpeg.setFfmpegPath(ffmpegPath);
}

app.use(express.static(__dirname));
app.use(express.json());

function isValidJobId(value) {
  return /^[a-zA-Z0-9_-]{8,80}$/.test(value || '');
}

function getStemJob(jobId) {
  if (!isValidJobId(jobId)) return null;
  return stemProgressJobs.get(jobId) || null;
}

function updateStemJob(jobId, patch) {
  if (!isValidJobId(jobId)) return;
  const existing = stemProgressJobs.get(jobId) || {
    jobId,
    percent: 0,
    status: 'Starting stem separation...',
    phase: 'queued',
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };

  const nextPercent = Number.isFinite(patch.percent)
    ? Math.max(existing.percent || 0, Math.min(100, Math.round(patch.percent)))
    : existing.percent;

  stemProgressJobs.set(jobId, {
    ...existing,
    ...patch,
    percent: nextPercent,
    updatedAt: Date.now(),
  });
}

function finishStemJobLater(jobId) {
  if (!isValidJobId(jobId)) return;
  setTimeout(() => {
    stemProgressJobs.delete(jobId);
  }, STEM_PROGRESS_TTL_MS).unref?.();
}

app.get('/api/stem-engines', (req, res) => {
  try {
    return res.json(getStemEngineStatus());
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Could not inspect stem engines.' });
  }
});

app.get('/api/stem-progress/:jobId', (req, res) => {
  const job = getStemJob(req.params.jobId);
  if (!job) {
    return res.status(404).json({
      ok: false,
      error: 'Progress is not available for this job yet.',
    });
  }

  return res.json({ ok: true, ...job });
});

function isSupportedAudio(file) {
  if (!file) return false;
  const ext = path.extname(file.originalname || '').toLowerCase();
  const extOk = allowedAudioExtensions.has(ext);
  const mimeOk = allowedAudioMimes.has((file.mimetype || '').toLowerCase());
  return extOk || mimeOk;
}

function cleanupFile(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

function resolvePythonExecutable() {
  if (process.env.VIBE_PYTHON_BIN) return process.env.VIBE_PYTHON_BIN;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function runVibeAnalysis(audioFilePath) {
  return new Promise((resolve, reject) => {
    const analyzerScript = path.join(__dirname, 'scripts', 'vibe_analyzer.py');
    const pythonBin = resolvePythonExecutable();

    const child = spawn(pythonBin, [analyzerScript, audioFilePath], {
      cwd: __dirname,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      reject(new Error(`Failed to run analyzer: ${error.message}`));
    });

    child.on('close', (code) => {
      if (!stdout.trim()) {
        reject(new Error(`Analyzer returned no output. stderr: ${stderr || 'n/a'}`));
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch (e) {
        reject(new Error(`Analyzer returned invalid JSON. stderr: ${stderr || 'n/a'}`));
        return;
      }

      if (code !== 0 || !parsed.ok) {
        const errorMsg = parsed.error || `Analysis failed with code ${code}`;
        const details = parsed.details ? ` | details: ${JSON.stringify(parsed.details)}` : '';
        reject(new Error(`${errorMsg}${details}${stderr ? ` | ${stderr}` : ''}`));
        return;
      }

      resolve(parsed);
    });
  });
}

function cleanupDirectory(dirPath) {
  if (!dirPath) return;
  fs.rm(dirPath, { recursive: true, force: true }, () => {});
}

function runStemSeparation(audioFilePath, { stems, format, engine, jobId, originalBaseName }) {
  return new Promise((resolve, reject) => {
    const separatorScript = path.join(__dirname, 'scripts', 'stem_separator.py');
    const pythonBin = resolvePythonExecutable();
    const jobDir = path.join(tmpUploadDir, `stem_job_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(jobDir, { recursive: true });
    const startedAt = Date.now();

    updateStemJob(jobId, {
      percent: 12,
      phase: 'preparing',
      status: 'Audio received. Preparing the stem engine...',
    });

    const child = spawn(pythonBin, [
      separatorScript,
      audioFilePath,
      '--out-dir',
      jobDir,
      '--stems',
      stems.join(','),
      '--format',
      format,
      '--engine',
      engine,
      '--display-name',
      originalBaseName,
    ], {
      cwd: __dirname,
      windowsHide: true,
    });
    const progressTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const estimatedSeparationMs = 10 * 60 * 1000;
      const estimatedPercent = 18 + (elapsed / estimatedSeparationMs) * 72;
      updateStemJob(jobId, {
        percent: Math.min(92, estimatedPercent),
        phase: 'separating',
        status: 'AI stem separation is running. Keep this page open...',
      });
    }, 4000);
    progressTimer.unref?.();

    updateStemJob(jobId, {
      percent: 18,
      phase: 'separating',
      status: 'AI stem separation started. Keep this page open...',
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      clearInterval(progressTimer);
      cleanupDirectory(jobDir);
      updateStemJob(jobId, {
        percent: 100,
        phase: 'failed',
        status: `Stem separation failed: ${error.message}`,
        error: error.message,
      });
      reject(new Error(`Failed to run stem separator: ${error.message}`));
    });

    child.on('close', (code) => {
      clearInterval(progressTimer);
      updateStemJob(jobId, {
        percent: 94,
        phase: 'packaging',
        status: 'Separation finished. Packaging stems into a ZIP...',
      });

      if (!stdout.trim()) {
        cleanupDirectory(jobDir);
        updateStemJob(jobId, {
          percent: 100,
          phase: 'failed',
          status: `Stem separator returned no output. stderr: ${stderr || 'n/a'}`,
          error: stderr || 'Stem separator returned no output.',
        });
        reject(new Error(`Stem separator returned no output. stderr: ${stderr || 'n/a'}`));
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch (e) {
        cleanupDirectory(jobDir);
        updateStemJob(jobId, {
          percent: 100,
          phase: 'failed',
          status: `Stem separator returned invalid JSON. stderr: ${stderr || 'n/a'}`,
          error: stderr || 'Stem separator returned invalid JSON.',
        });
        reject(new Error(`Stem separator returned invalid JSON. stderr: ${stderr || 'n/a'}`));
        return;
      }

      if (code !== 0 || !parsed.ok) {
        cleanupDirectory(jobDir);
        const hint = parsed.install_hint ? ` ${parsed.install_hint}` : '';
        const details = parsed.details ? ` ${JSON.stringify(parsed.details)}` : '';
        const detail = parsed.stderr ? ` ${parsed.stderr}` : '';
        const errorMessage = `${parsed.error || `Stem separation failed with code ${code}`}${hint}${details}${detail}`;
        updateStemJob(jobId, {
          percent: 100,
          phase: 'failed',
          status: `Stem separation failed: ${parsed.error || `exit code ${code}`}`,
          error: errorMessage,
        });
        reject(new Error(errorMessage));
        return;
      }

      updateStemJob(jobId, {
        percent: 98,
        phase: 'ready',
        status: 'ZIP is ready. Starting download...',
      });
      resolve({ ...parsed, jobDir });
    });
  });
}

function getStemEngineStatus() {
  const separatorScript = path.join(__dirname, 'scripts', 'stem_separator.py');
  const pythonBin = resolvePythonExecutable();
  const result = spawnSync(pythonBin, [separatorScript, '--status'], {
    cwd: __dirname,
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });

  if (result.error) {
    throw new Error(`Could not inspect stem engines: ${result.error.message}`);
  }

  try {
    return JSON.parse(result.stdout || '{}');
  } catch (error) {
    throw new Error(`Stem engine status returned invalid JSON: ${result.stderr || error.message}`);
  }
}

function buildAcrSignature({ accessKey, accessSecret, timestamp }) {
  const httpMethod = 'POST';
  const httpUri = '/v1/identify';
  const dataType = 'audio';
  const signatureVersion = '1';
  const stringToSign = [httpMethod, httpUri, accessKey, dataType, signatureVersion, timestamp].join('\n');
  return crypto.createHmac('sha1', accessSecret).update(Buffer.from(stringToSign, 'utf-8')).digest('base64');
}

function sanitizeFileName(name) {
  return (name || 'audio')
    .replace(/[^a-z0-9\-_ ]/gi, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'audio';
}

function convertToMp3(inputPath, outputPath, bitrateKbps = '320') {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .audioCodec('libmp3lame')
      .audioBitrate(`${bitrateKbps}k`)
      .format('mp3')
      .on('end', resolve)
      .on('error', reject)
      .save(outputPath);
  });
}

function getPythonCandidates() {
  const candidates = [];
  if (process.env.VIBE_PYTHON_BIN) {
    candidates.push(process.env.VIBE_PYTHON_BIN);
  }
  if (process.platform === 'win32') {
    candidates.push('python');
    candidates.push('py');
  } else {
    candidates.push('python3');
    candidates.push('python');
  }
  return candidates;
}

function getBundledYtDlpPath() {
  try {
    const pkgEntry = require.resolve('yt-dlp-exec');
    const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    return path.join(path.dirname(pkgEntry), '..', 'bin', binName);
  } catch (_) {
    return null;
  }
}

function getYtDlpCandidates() {
  const candidates = [];

  if (process.env.YT_DLP_BIN) {
    candidates.push({ command: process.env.YT_DLP_BIN, preArgs: [], label: 'YT_DLP_BIN' });
  }

  const bundledPath = getBundledYtDlpPath();
  if (bundledPath && fs.existsSync(bundledPath)) {
    candidates.push({ command: bundledPath, preArgs: [], label: 'bundled yt-dlp' });
  }

  candidates.push({ command: 'yt-dlp', preArgs: [], label: 'yt-dlp in PATH' });

  for (const pythonBin of getPythonCandidates()) {
    const preArgs = [];
    if (pythonBin === 'py') {
      preArgs.push('-3');
    }
    preArgs.push('-m', 'yt_dlp');
    candidates.push({ command: pythonBin, preArgs, label: `${pythonBin} -m yt_dlp` });
  }

  return candidates;
}

function formatYtDlpError(attempts) {
  const detail = (attempts || []).filter(Boolean).join(' | ');
  if (/No module named yt_dlp/i.test(detail)) {
    return `yt-dlp failed. Python module missing. ${detail}`;
  }
  if (/not recognized as the name|ENOENT/i.test(detail)) {
    return `yt-dlp failed. No usable yt-dlp executable found. ${detail}`;
  }
  return detail ? `yt-dlp failed. ${detail}` : 'yt-dlp failed.';
}

function runYtDlp(moduleArgs, cwd) {
  const candidates = getYtDlpCandidates();
  const attempts = [];
  const childEnv = process.platform === 'win32'
    ? { ...process.env, TEMP: tmpUploadDir, TMP: tmpUploadDir }
    : process.env;

  for (const candidate of candidates) {
    const run = spawnSync(candidate.command, [...candidate.preArgs, ...moduleArgs], {
      cwd,
      encoding: 'utf-8',
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
      timeout: 30 * 1000,
      env: childEnv,
    });

    if (run.error) {
      attempts.push(`${candidate.label}: ${run.error.message}`);
      continue;
    }

    if (run.status === 0) {
      return run;
    }

    const output = (run.stderr || run.stdout || '').toString().trim();
    attempts.push(`${candidate.label}: ${output || `exit code ${run.status}`}`);
  }

  throw new Error(formatYtDlpError(attempts));
}

function downloadViaYtDlp(url, outDir, titleBase) {
  const outputTemplate = path.join(outDir, `${titleBase}_%(id)s.%(ext)s`);
  const args = [
    '--extract-audio',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '0',
    '--no-playlist',
    '--ffmpeg-location',
    ffmpegPath || '',
    '-o',
    outputTemplate,
    url,
  ];

  runYtDlp(args, outDir);

  const files = fs.readdirSync(outDir)
    .filter((f) => f.startsWith(titleBase) && f.toLowerCase().endsWith('.mp3'))
    .map((f) => path.join(outDir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

  if (!files.length) {
    throw new Error('yt-dlp did not produce an MP3 output file.');
  }

  return files[0];
}

function getYtPreviewViaYtDlp(url) {
  const args = ['--dump-single-json', '--skip-download', '--no-playlist', url];
  const run = runYtDlp(args, __dirname);
  const info = JSON.parse(run.stdout);
  return {
    title: info.title || 'Unknown title',
    thumbnail: info.thumbnail || null,
    channel: info.uploader || info.channel || '',
    duration: info.duration || null,
    videoId: info.id || null,
  };
}

app.post('/api/ytmp3/preview', async (req, res) => {
  try {
    const url = (req.body?.url || '').trim();
    if (!url) {
      return res.status(400).json({ ok: false, error: 'Please provide a YouTube URL.' });
    }

    let preview = null;
    try {
      const info = await ytdl.getBasicInfo(url);
      preview = {
        title: info.videoDetails?.title || 'Unknown title',
        thumbnail: info.videoDetails?.thumbnails?.slice(-1)?.[0]?.url || null,
        channel: info.videoDetails?.author?.name || '',
        duration: Number(info.videoDetails?.lengthSeconds || 0) || null,
        videoId: info.videoDetails?.videoId || null,
      };
    } catch (_) {
      preview = getYtPreviewViaYtDlp(url);
    }

    return res.json({ ok: true, ...preview });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Could not fetch video info.' });
  }
});

app.post('/api/ytmp3', async (req, res) => {
  let sourcePath = null;
  let outputPath = null;
  try {
    const url = (req.body?.url || '').trim();
    const quality = (req.body?.quality || '320').toString();

    if (!url) {
      return res.status(400).json({ ok: false, error: 'Please provide a YouTube URL.' });
    }

    let videoId = 'youtube_audio';
    try {
      videoId = ytdl.getURLVideoID(url) || videoId;
    } catch (_) {}

    const title = sanitizeFileName(videoId);
    let downloadName = title;

    sourcePath = path.join(tmpUploadDir, `${Date.now()}_${title}.webm`);
    outputPath = path.join(tmpUploadDir, `${Date.now()}_${title}.mp3`);

    try {
      const info = await ytdl.getInfo(url);
      const titleFromInfo = sanitizeFileName(info.videoDetails?.title || title);
      downloadName = titleFromInfo;
      sourcePath = path.join(tmpUploadDir, `${Date.now()}_${titleFromInfo}.webm`);
      outputPath = path.join(tmpUploadDir, `${Date.now()}_${titleFromInfo}.mp3`);

      await new Promise((resolve, reject) => {
        const stream = ytdl.downloadFromInfo(info, { quality: 'highestaudio', filter: 'audioonly' });
        const file = fs.createWriteStream(sourcePath);
        stream.pipe(file);
        stream.on('error', reject);
        file.on('finish', resolve);
        file.on('error', reject);
      });

      await convertToMp3(sourcePath, outputPath, /^\d+$/.test(quality) ? quality : '320');
    } catch (primaryErr) {
      cleanupFile(sourcePath);
      cleanupFile(outputPath);
      // Fallback: yt-dlp path (more resilient to YouTube signature changes)
      const fallbackBase = `${Date.now()}_${title}`;
      try {
        outputPath = downloadViaYtDlp(url, tmpUploadDir, fallbackBase);
      } catch (fallbackErr) {
        throw new Error(`ytdl-core failed: ${primaryErr.message} | ${fallbackErr.message}`);
      }
      const finalName = path.basename(outputPath, path.extname(outputPath));
      downloadName = sanitizeFileName(finalName.replace(/^\d+_/, '')) || title;
    }

    res.download(outputPath, `${downloadName}.mp3`, (err) => {
      cleanupFile(sourcePath);
      cleanupFile(outputPath);
      if (err) {
        console.error('Download error:', err.message);
      }
    });
  } catch (err) {
    cleanupFile(sourcePath);
    cleanupFile(outputPath);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Failed to convert YouTube audio to MP3.',
      guidance: 'Try another YouTube URL or retry in a few seconds.',
    });
  }
});

app.post('/api/stem-separate', upload.single('file'), async (req, res) => {
  req.setTimeout(STEM_ROUTE_TIMEOUT_MS);
  res.setTimeout(STEM_ROUTE_TIMEOUT_MS);

  let jobDir = null;
  const jobId = isValidJobId(req.body?.stemJobId) ? req.body.stemJobId : null;
  try {
    updateStemJob(jobId, {
      percent: 6,
      phase: 'uploaded',
      status: 'Upload received. Checking the audio file...',
    });

    if (!req.file) {
      updateStemJob(jobId, {
        percent: 100,
        phase: 'failed',
        status: 'Please upload an audio file to separate.',
        error: 'Please upload an audio file to separate.',
      });
      return res.status(400).json({
        ok: false,
        error: 'Please upload an audio file to separate.',
        guidance: 'Supported formats: MP3, WAV, M4A, FLAC.',
      });
    }

    if (!isSupportedAudio(req.file)) {
      cleanupFile(req.file.path);
      updateStemJob(jobId, {
        percent: 100,
        phase: 'failed',
        status: 'Unsupported file type.',
        error: 'Unsupported file type.',
      });
      return res.status(400).json({
        ok: false,
        error: 'Unsupported file type.',
        guidance: 'Use one of: .mp3, .wav, .m4a, .flac',
      });
    }

    if (req.file.size > STEM_MAX_UPLOAD_BYTES) {
      cleanupFile(req.file.path);
      updateStemJob(jobId, {
        percent: 100,
        phase: 'failed',
        status: 'File too large for stem separation.',
        error: 'File too large for stem separation.',
      });
      return res.status(413).json({
        ok: false,
        error: 'File too large for stem separation.',
        guidance: 'Please export or trim your file to under 100MB and try again.',
      });
    }

    const requestedStems = (req.body?.stems || 'vocals,drums,bass,other')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => ['vocals', 'drums', 'bass', 'other', 'piano'].includes(s));

    if (!requestedStems.length) {
      cleanupFile(req.file.path);
      updateStemJob(jobId, {
        percent: 100,
        phase: 'failed',
        status: 'Select at least one stem.',
        error: 'Select at least one stem.',
      });
      return res.status(400).json({ ok: false, error: 'Select at least one stem.' });
    }

    const format = ['wav', 'mp3', 'flac'].includes((req.body?.format || '').toLowerCase())
      ? req.body.format.toLowerCase()
      : 'wav';

    const engine = ['htdemucs', 'spleeter', 'both'].includes((req.body?.engine || '').toLowerCase())
      ? req.body.engine.toLowerCase()
      : 'htdemucs';

    const originalBaseName = sanitizeFileName(path.basename(req.file.originalname, path.extname(req.file.originalname)));
    const result = await runStemSeparation(req.file.path, { stems: requestedStems, format, engine, jobId, originalBaseName });
    jobDir = result.jobDir;
    cleanupFile(req.file.path);

    const downloadName = `${originalBaseName}_stems.zip`;
    return res.download(result.zip_path, downloadName, (err) => {
      cleanupDirectory(jobDir);
      if (err) {
        console.error('Stem download error:', err.message);
        updateStemJob(jobId, {
          percent: 100,
          phase: 'download-aborted',
          status: 'The stems were created, but the browser download was interrupted.',
          error: err.message,
        });
      } else {
        updateStemJob(jobId, {
          percent: 100,
          phase: 'complete',
          status: 'Complete. ZIP download started.',
        });
      }
      finishStemJobLater(jobId);
    });
  } catch (err) {
    cleanupFile(req.file?.path);
    cleanupDirectory(jobDir);
    updateStemJob(jobId, {
      percent: 100,
      phase: 'failed',
      status: `Stem separation failed: ${err.message || 'unknown error'}`,
      error: err.message || 'Stem separation failed.',
    });
    finishStemJobLater(jobId);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Stem separation failed.',
      guidance: 'HT-Demucs works on this server. Spleeter 2025 requires TensorFlow + AVX CPU support; use an AVX-capable host or expose AVX to this VM for piano separation.',
    });
  }
});

app.post('/api/vibe-analyze', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: 'Please upload an audio file to analyze.',
        guidance: 'Supported formats: MP3, WAV, M4A, FLAC.',
      });
    }

    if (!isSupportedAudio(req.file)) {
      cleanupFile(req.file.path);
      return res.status(400).json({
        ok: false,
        error: 'Unsupported file type.',
        guidance: 'Use one of: .mp3, .wav, .m4a, .flac',
      });
    }

    if (req.file.size > VIBE_MAX_UPLOAD_BYTES) {
      cleanupFile(req.file.path);
      return res.status(413).json({
        ok: false,
        error: 'File too large for vibe analysis.',
        guidance: 'Please export or trim your file to under 40MB and try again.',
      });
    }

    const analysis = await runVibeAnalysis(req.file.path);
    cleanupFile(req.file.path);

    return res.json({
      ok: true,
      bpm: analysis.bpm,
      key: analysis.key,
      scale: analysis.scale,
      energy_score: analysis.energy_score,
      danceability: analysis.danceability,
      brightness: analysis.brightness,
      loudness: analysis.loudness,
      mood_tags: analysis.mood_tags,
      genre_hints: analysis.genre_hints,
      instrument_hints: analysis.instrument_hints,
      sync_metadata: analysis.sync_metadata,
      ai_tagger: analysis.ai_tagger,
      analysis_backend: analysis.analysis_backend,
      notes: analysis.notes,
      file: {
        name: req.file.originalname,
        size_bytes: req.file.size,
      },
    });
  } catch (err) {
    cleanupFile(req.file?.path);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Vibe analysis failed.',
      guidance: 'Verify Python env + dependencies, then retry with a short MP3/WAV sample.',
    });
  }
});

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
    const acrSampleCapBytes = 2 * 1024 * 1024;

    if (fileBuffer.length > hardCapBytes) {
      cleanupFile(filePath);
      return res.status(413).json({
        ok: false,
        error: 'File too large. Please upload an audio file under 40MB.',
      });
    }

    const usedBuffer = fileBuffer.length > acrSampleCapBytes ? fileBuffer.slice(0, acrSampleCapBytes) : fileBuffer;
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
      contentType: req.file.mimetype || 'application/octet-stream',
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

    cleanupFile(filePath);

    const payload = resp.data;
    const statusCode = payload?.status?.code;

    if (statusCode !== 0 || !payload?.metadata?.music?.length) {
      return res.status(404).json({
        ok: false,
        error: payload?.status?.msg || 'No match found',
        provider: 'acrcloud',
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
    cleanupFile(req.file?.path);
    return res.status(500).json({
      ok: false,
      error: err.response?.data?.status?.msg || err.message || 'Recognition failed',
      provider: 'acrcloud',
    });
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({
      ok: false,
      error: 'Uploaded file exceeds max size.',
      guidance: 'Please keep uploads under 40MB.',
    });
  }

  return next(err);
});

const server = app.listen(PORT, () => {
  console.log(`Wavecraft running on http://localhost:${PORT}`);
});

server.requestTimeout = STEM_ROUTE_TIMEOUT_MS;
server.headersTimeout = STEM_ROUTE_TIMEOUT_MS + 5000;
