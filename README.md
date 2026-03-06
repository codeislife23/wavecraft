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

## 💡 Potential AI Feature Additions

> **Note:** These are brainstormed ideas that need team review and feasibility assessment before implementation.

### High Priority (Recommended)
- [ ] **AI Sample Generator**
  - Generate drum loops, basslines, melodies from text prompts
  - Example: "Give me a dark trap 808 bass loop at 140 BPM"
  - Tech stack: MusicGen, AudioCraft, or Stable Audio
  
- [ ] **AI Mastering Assistant**
  - Analyze track vs reference tracks
  - Suggest EQ, compression, limiting settings
  - "Make it sound like [artist name]'s album"
  - Tech stack: LANDR-style ML mastering

- [ ] **Chord/Scale Detector**
  - Upload track → get full chord progression
  - Detect key changes and modulations
  - Export as MIDI file
  - Perfect for remixers and cover artists

### Advanced Features
- [ ] **AI Vocal Remover/Enhancer**
  - Remove background noise, reverb, room echo
  - Pitch correction and auto-tune suggestions
  - Tech stack: DeepFilterNet, vocal RVC models

- [ ] **AI Cover Art Generator**
  - Generate album art from song mood/genre
  - Match vibe from audio analysis
  - Tech stack: Stable Diffusion, DALL-E

- [ ] **AI Remix Suggester**
  - Analyze track and suggest remix ideas
  - Detect remix-friendly sections (drops, hooks)

- [ ] **Lyrics Generator**
  - Generate lyrics from mood/genre/theme
  - Rhyme scheme detection and suggestions

- [ ] **AI Mix Assistant**
  - Detect clashing frequencies between stems
  - Suggest panning and stereo width
  - Identify muddy sections

- [ ] **MIDI Transcription**
  - Convert audio to MIDI automatically
  - Extract drum patterns, melodies, basslines
  - Tech stack: Basic Pitch (Spotify), Omnizart

- [ ] **Voice Cloning for Demos**
  - Generate scratch vocals for demos
  - Text-to-speech in custom vocal style
  - Tech stack: RVC, So-VITS-SVC

### Creative/Experimental
- [ ] **Daily Inspiration Feed**
  - AI generates daily beat ideas based on user's style
  - Personalized to past uploads

- [ ] **AI A&R Assistant**
  - Analyze if track is "playlist-ready"
  - Compare to top Spotify charts
  - Predict streaming potential score

- [ ] **Acapella Extractor Pro**
  - Extract clean acapellas from compressed MP3s
  - Enhanced stem separation

- [ ] **Genre Morph**
  - Style transfer: "Turn this pop song into trap"
  - Cross-genre transformations

- [ ] **Collaboration Matcher**
  - Upload beat → find producers with similar styles
  - AI-powered producer network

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
