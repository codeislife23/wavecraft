# WAVECRAFT — Music Production Suite

A sleek, all-in-one web toolkit for music producers, DJs, and creators.

![WAVECRAFT](https://img.shields.io/badge/Status-Beta%20v0.3-00e5a0?style=for-the-badge)

## 🎵 Features

- **Stem Separator** (UI prototype)
- **YouTube → MP3** (UI prototype)
- **Music Vibe Checker** (**real backend integration**)
- **Song Recognition** (ACRCloud-backed)

## 🚀 Tech Stack

- Frontend: HTML/CSS/Vanilla JS (`index.html`)
- Backend: Node.js + Express (`server.js`)
- Audio analysis: Python (`scripts/vibe_analyzer.py`)
  - Primary: **Essentia**
  - Fallback: **librosa**

> **⚠️ Note:** This project is built to be run on a **Linux server**. While some components may work on other platforms, the backend infrastructure and audio processing tools are optimized for Linux environments.

---

## 📝 TODO List

### Core Features Integration
- [ ] **Stem Separator Backend Integration**
  - Research AI models (Spleeter, Demucs, Open-Unmix)
  - Implement processing pipeline
  - Add queue system for batch processing
  - Wire frontend to backend API
  
- [ ] **YouTube → MP3 Backend Integration**
  - Implement yt-dlp or youtube-dl wrapper
  - Add format conversion (MP3, WAV, AAC)
  - Handle metadata extraction
  - Wire frontend to backend API

- [ ] **Music Vibe Checker Backend Integration** 🚧 *in progress*
  - Integrate audio analysis library (Essentia/librosa)
  - BPM, key, scale detection
  - Mood tags and energy scoring
  - Wire frontend to backend API

- [ ] **Song Recognition Backend Integration** 🚧 *in progress*
  - Choose API (Shazam, ACRCloud, AudD)
  - Implement recognition endpoint
  - Handle audio upload and URL input
  - Wire frontend to backend API

### Infrastructure & Hosting
- [ ] **Find Server Requirements for Stem Separator**
  - CPU/GPU requirements for AI models
  - RAM and storage needs
  - Estimated processing time per track
  - Cost analysis (AWS/GCP/Azure/DigitalOcean)
  - Docker containerization strategy

### Authentication & Payments
- [ ] **Add OAuth with Supabase**
  - User registration and login
  - Social auth (Google, GitHub, etc.)
  - Session management
  - User profile storage

- [ ] **Payment Processor (Stripe)**
  - Subscription tiers (Free, Pro, Enterprise)
  - One-time credits system
  - Payment history and invoices
  - Usage tracking and limits

### Future Enhancements
- [ ] Rate limiting and abuse prevention
- [ ] Cloud storage integration (S3/Supabase Storage)
- [ ] Batch processing UI
- [ ] API key management for developers
- [ ] Analytics dashboard
- [ ] Email notifications
- [ ] Mobile-responsive improvements
- [ ] Progressive Web App (PWA) conversion

---

## ✅ Real Vibe Checker API

### Endpoint

`POST /api/vibe-analyze`

### Request

- `multipart/form-data`
- field: `file` (required)
- supported formats: `mp3`, `wav`, `m4a`, `flac`
- max size: `40MB`

### Response JSON

```json
{
  "ok": true,
  "bpm": 124.37,
  "key": "A",
  "scale": "minor",
  "energy_score": 76,
  "mood_tags": [
    { "tag": "energetic", "confidence": 0.92 },
    { "tag": "upbeat", "confidence": 0.88 }
  ],
  "genre_hints": [
    { "genre": "edm/house", "confidence": 0.85 },
    { "genre": "pop", "confidence": 0.63 }
  ],
  "analysis_backend": "essentia",
  "notes": "Essentia analysis: ...",
  "file": {
    "name": "my-track.wav",
    "size_bytes": 5234001
  }
}
```

`analysis_backend` is always either:
- `essentia` (preferred)
- `fallback` (librosa path used)

---

## 🛠 Local Setup (Essentia + Fallback)

### 1) Node dependencies

```powershell
npm install
```

### 2) Python virtual environment

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
```

### 3) Install analysis dependencies

Try Essentia first:

```powershell
pip install essentia librosa numpy
```

If Essentia install fails on your machine, keep fallback working:

```powershell
pip install librosa numpy
```

> The API will still run via fallback and explicitly return `analysis_backend: "fallback"`.

### 4) Configure Python binary (optional)

If your default `python` command is not the venv/python you want, set:

```powershell
$env:VIBE_PYTHON_BIN = "C:\full\path\to\python.exe"
```

### 5) Start backend

```powershell
npm start
```

App runs at: `http://localhost:8090`

---

## 🧪 Test the vibe API locally

PowerShell:

```powershell
curl.exe -X POST "http://localhost:8090/api/vibe-analyze" -F "file=@C:\path\to\sample.wav"
```

You should get metrics including `bpm`, `key`, `scale`, `energy_score`, `mood_tags`, `genre_hints`, and `analysis_backend`.

---

## Input Validation Rules

- Rejects missing file uploads (`400`)
- Rejects unsupported formats (`400`)
- Rejects oversized files >40MB (`413`) with actionable guidance

---

## Project Structure

```text
wavecraft/
├── index.html
├── server.js
├── scripts/
│   └── vibe_analyzer.py
└── README.md
```

## Known limitations

- `energy_score`, `mood_tags`, and `genre_hints` are heuristic proxies (not ground-truth classifiers).
- Key estimation can be unstable for short/ambient/percussive-only clips.
- Essentia installation can vary by OS/Python build; fallback is provided for reliability.

---

All Rights Reserved © WAVECRAFT
