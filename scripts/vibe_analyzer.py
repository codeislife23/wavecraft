#!/usr/bin/env python3
import json
import math
import os
import sys

# Avoid numba cache/JIT issues in restricted runtime environments.
os.environ.setdefault("NUMBA_DISABLE_JIT", "1")

SUPPORTED_EXTENSIONS = {".mp3", ".wav", ".m4a", ".flac"}


def clamp(value, min_value, max_value):
    return max(min_value, min(max_value, value))


def norm(value, lo, hi):
    if hi <= lo:
        return 0.0
    return clamp((value - lo) / (hi - lo), 0.0, 1.0)


def detect_mood_tags(tempo, energy_score, brightness, danceability):
    tags = []

    chill = clamp((1 - norm(tempo, 70, 140)) * 0.4 + (1 - energy_score / 100.0) * 0.4 + (1 - brightness) * 0.2, 0, 1)
    tags.append(("chill", chill))

    upbeat = clamp(norm(tempo, 95, 150) * 0.45 + (energy_score / 100.0) * 0.35 + danceability * 0.2, 0, 1)
    tags.append(("upbeat", upbeat))

    dark = clamp((1 - brightness) * 0.5 + (energy_score / 100.0) * 0.25 + (1 - danceability) * 0.25, 0, 1)
    tags.append(("dark", dark))

    bright = clamp(brightness * 0.6 + norm(tempo, 90, 150) * 0.25 + danceability * 0.15, 0, 1)
    tags.append(("bright", bright))

    energetic = clamp((energy_score / 100.0) * 0.55 + norm(tempo, 100, 170) * 0.25 + danceability * 0.2, 0, 1)
    tags.append(("energetic", energetic))

    mellow = clamp((1 - energy_score / 100.0) * 0.55 + (1 - norm(tempo, 80, 140)) * 0.25 + (1 - brightness) * 0.2, 0, 1)
    tags.append(("mellow", mellow))

    dance = clamp(danceability * 0.55 + norm(tempo, 105, 135) * 0.25 + (energy_score / 100.0) * 0.2, 0, 1)
    tags.append(("dance", dance))

    emotional = clamp((1 - danceability) * 0.4 + (1 - brightness) * 0.3 + (1 - norm(tempo, 70, 150)) * 0.3, 0, 1)
    tags.append(("emotional", emotional))

    tags.sort(key=lambda x: x[1], reverse=True)
    return [{"tag": t, "confidence": round(c, 3)} for t, c in tags[:5]]


def genre_hints(tempo, energy_score, brightness, danceability):
    hints = [
        ("lofi/chillhop", clamp((1 - norm(tempo, 70, 120)) * 0.4 + (1 - energy_score / 100.0) * 0.4 + (1 - brightness) * 0.2, 0, 1)),
        ("hip-hop/trap", clamp(norm(tempo, 70, 150) * 0.35 + (1 - brightness) * 0.3 + (energy_score / 100.0) * 0.35, 0, 1)),
        ("pop", clamp(norm(tempo, 90, 140) * 0.35 + brightness * 0.3 + danceability * 0.35, 0, 1)),
        ("edm/house", clamp(norm(tempo, 115, 135) * 0.45 + (energy_score / 100.0) * 0.35 + danceability * 0.2, 0, 1)),
        ("rnb/soul", clamp((1 - norm(tempo, 70, 140)) * 0.25 + (1 - brightness) * 0.4 + (1 - danceability) * 0.35, 0, 1)),
        ("rock/alt", clamp((energy_score / 100.0) * 0.5 + brightness * 0.35 + norm(tempo, 95, 160) * 0.15, 0, 1)),
    ]
    hints.sort(key=lambda x: x[1], reverse=True)
    return [{"genre": g, "confidence": round(c, 3)} for g, c in hints[:3]]


def analyze_with_essentia(path):
    import numpy as np
    import essentia.standard as es

    loader = es.MonoLoader(filename=path)
    audio = loader()
    if audio.size == 0:
        raise ValueError("Audio file appears empty.")

    rhythm = es.RhythmExtractor2013(method="multifeature")
    bpm, _, _, _, _ = rhythm(audio)

    key_extractor = es.KeyExtractor()
    key, scale, key_strength = key_extractor(audio)

    frame_size = 2048
    hop_size = 1024
    window = es.Windowing(type="hann")
    spectrum_alg = es.Spectrum()
    centroid_alg = es.Centroid(range=22050)

    centroids = []
    for frame in es.FrameGenerator(audio, frameSize=frame_size, hopSize=hop_size, startFromZero=True):
        spec = spectrum_alg(window(frame))
        centroids.append(float(centroid_alg(spec)))

    rms = float(math.sqrt(float(np.mean(np.square(audio)))))
    loudness = float(es.Loudness()(audio))
    centroid_mean = float(np.mean(centroids)) if centroids else 0.0
    brightness = norm(centroid_mean, 1200, 5500)

    danceability = clamp(norm(bpm, 85, 130) * 0.45 + brightness * 0.2 + clamp(rms / 0.25, 0, 1) * 0.35, 0, 1)
    energy = clamp(clamp(rms / 0.25, 0, 1) * 0.55 + brightness * 0.2 + norm(bpm, 70, 170) * 0.25, 0, 1)

    energy_score = int(round(energy * 100))
    moods = detect_mood_tags(bpm, energy_score, brightness, danceability)
    genres = genre_hints(bpm, energy_score, brightness, danceability)

    notes = (
        f"Essentia analysis: key confidence {key_strength:.2f}, "
        f"RMS {rms:.4f}, spectral centroid {centroid_mean:.0f}Hz, danceability proxy {danceability:.2f}."
    )

    return {
        "bpm": round(float(bpm), 2),
        "key": key,
        "scale": scale,
        "energy_score": energy_score,
        "mood_tags": moods,
        "genre_hints": genres,
        "analysis_backend": "essentia",
        "notes": notes,
    }


def analyze_with_librosa(path):
    import numpy as np
    import librosa

    y, sr = librosa.load(path, sr=22050, mono=True)
    if y.size == 0:
        raise ValueError("Audio file appears empty.")

    tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
    tempo = float(np.atleast_1d(tempo)[0])
    rms = float(np.mean(librosa.feature.rms(y=y)))
    centroid = float(np.mean(librosa.feature.spectral_centroid(y=y, sr=sr)))
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
    chroma_mean = np.mean(chroma, axis=1)
    key_idx = int(np.argmax(chroma_mean))
    note_names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    key = note_names[key_idx]

    major_profile = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor_profile = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    major_conf = float(np.corrcoef(chroma_mean, major_profile)[0, 1])
    minor_conf = float(np.corrcoef(chroma_mean, minor_profile)[0, 1])
    scale = "major" if major_conf >= minor_conf else "minor"

    brightness = norm(centroid, 1000, 5000)
    danceability = clamp(norm(tempo, 85, 130) * 0.5 + brightness * 0.2 + clamp(rms / 0.2, 0, 1) * 0.3, 0, 1)
    energy = clamp(clamp(rms / 0.2, 0, 1) * 0.6 + brightness * 0.15 + norm(tempo, 70, 170) * 0.25, 0, 1)
    energy_score = int(round(energy * 100))

    moods = detect_mood_tags(tempo, energy_score, brightness, danceability)
    genres = genre_hints(tempo, energy_score, brightness, danceability)
    confidence = max(major_conf, minor_conf)

    notes = (
        f"Fallback analysis via librosa. Key-mode confidence {confidence:.2f}, "
        f"RMS {rms:.4f}, spectral centroid {centroid:.0f}Hz."
    )

    return {
        "bpm": round(float(tempo), 2),
        "key": key,
        "scale": scale,
        "energy_score": energy_score,
        "mood_tags": moods,
        "genre_hints": genres,
        "analysis_backend": "fallback",
        "notes": notes,
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "No audio path provided"}))
        sys.exit(2)

    audio_path = sys.argv[1]

    try:
        result = analyze_with_essentia(audio_path)
        print(json.dumps({"ok": True, **result}))
        return
    except Exception as ess_err:
        try:
            result = analyze_with_librosa(audio_path)
            result["notes"] = f"{result['notes']} Essentia unavailable/error: {ess_err}"
            print(json.dumps({"ok": True, **result}))
            return
        except Exception as fallback_err:
            print(
                json.dumps(
                    {
                        "ok": False,
                        "error": "Audio analysis failed in both Essentia and fallback backends.",
                        "analysis_backend": "fallback",
                        "details": {
                            "essentia_error": str(ess_err),
                            "fallback_error": str(fallback_err),
                        },
                    }
                )
            )
            sys.exit(1)


if __name__ == "__main__":
    main()
