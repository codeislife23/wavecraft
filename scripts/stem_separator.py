#!/usr/bin/env python3
import json
import os
import sys
import traceback
import zipfile


ALLOWED_STEMS = {"vocals", "drums", "bass", "other"}
ALLOWED_FORMATS = {"wav", "mp3", "flac"}


def parse_stems(raw):
    stems = []
    for item in (raw or "").split(","):
        stem = (item or "").strip().lower()
        if stem in ALLOWED_STEMS and stem not in stems:
            stems.append(stem)
    return stems or ["vocals", "drums"]


def ensure_dir(path):
    os.makedirs(path, exist_ok=True)


def print_json(payload, ok=False):
    sys.stdout.write(json.dumps({"ok": ok, **payload}))
    sys.stdout.flush()


def main():
    if len(sys.argv) < 5:
        print_json({"error": "Usage: stem_separator.py <input> <output_dir> <stems_csv> <format>"})
        sys.exit(2)

    input_path = sys.argv[1]
    output_dir = sys.argv[2]
    selected_stems = parse_stems(sys.argv[3])
    requested_format = (sys.argv[4] or "wav").strip().lower()
    requested_format = requested_format if requested_format in ALLOWED_FORMATS else "wav"

    if not os.path.exists(input_path):
        print_json({"error": "Input audio file not found."})
        sys.exit(1)

    try:
        import torch
        import torchaudio
        from demucs.apply import apply_model
        from demucs.audio import convert_audio
        from demucs.pretrained import get_model
    except Exception as import_err:
        print_json(
            {
                "error": "Stem separation dependencies missing.",
                "details": str(import_err),
                "guidance": "Install: pip install torch torchaudio demucs",
            }
        )
        sys.exit(1)

    try:
        ensure_dir(output_dir)
        stems_dir = os.path.join(output_dir, "stems")
        ensure_dir(stems_dir)

        device = "cuda" if torch.cuda.is_available() else "cpu"
        model = get_model("htdemucs")
        model.to(device)
        model.eval()

        wav, sr = torchaudio.load(input_path)
        wav = convert_audio(wav, sr, model.samplerate, model.audio_channels)
        wav = wav.to(device)

        with torch.no_grad():
            estimated = apply_model(model, wav[None], device=device, progress=False, num_workers=0)[0].cpu()

        source_names = list(model.sources)
        source_map = {name: estimated[idx] for idx, name in enumerate(source_names)}

        written_files = []
        effective_format = requested_format
        for stem in selected_stems:
            if stem not in source_map:
                continue

            stem_tensor = source_map[stem]
            out_ext = requested_format
            out_name = f"{stem}.{out_ext}"
            out_path = os.path.join(stems_dir, out_name)

            try:
                if requested_format == "wav":
                    torchaudio.save(out_path, stem_tensor, model.samplerate)
                else:
                    torchaudio.save(out_path, stem_tensor, model.samplerate, format=requested_format.upper())
            except Exception:
                # Fallback to WAV if optional encoders are unavailable.
                out_ext = "wav"
                effective_format = "wav"
                out_name = f"{stem}.{out_ext}"
                out_path = os.path.join(stems_dir, out_name)
                torchaudio.save(out_path, stem_tensor, model.samplerate)

            written_files.append(out_path)

        if not written_files:
            print_json({"error": "No requested stems were produced."})
            sys.exit(1)

        zip_path = os.path.join(output_dir, "stems.zip")
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for file_path in written_files:
                archive.write(file_path, arcname=os.path.basename(file_path))

        print_json(
            {
                "analysis_backend": "htdemucs",
                "device": device,
                "zip_path": zip_path,
                "sample_rate": model.samplerate,
                "requested_stems": selected_stems,
                "written_files": [os.path.basename(p) for p in written_files],
                "output_format": effective_format,
            },
            ok=True,
        )
    except Exception as err:
        print_json(
            {
                "error": "Stem separation failed.",
                "details": str(err),
                "traceback": traceback.format_exc(limit=3),
            }
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
