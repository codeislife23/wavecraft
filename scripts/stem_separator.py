#!/usr/bin/env python3
"""Wavecraft stem separation wrapper.

Uses Demucs when available and packages selected stems into a ZIP for download.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

DEMUCS_STEMS = {"vocals", "drums", "bass", "other"}
SPLEETER_STEMS = {"vocals", "drums", "bass", "other", "piano"}


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def demucs_available():
    if shutil.which("demucs"):
        return ["demucs"]
    try:
        run = subprocess.run(
            [sys.executable, "-m", "demucs", "--help"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
        if run.returncode == 0:
            return [sys.executable, "-m", "demucs"]
        return None
    except Exception:
        return None


def cpu_flags():
    flags = set()
    try:
        with open("/proc/cpuinfo", "r", encoding="utf-8", errors="ignore") as handle:
            for line in handle:
                if line.startswith("flags"):
                    _, values = line.split(":", 1)
                    flags.update(values.strip().split())
                    break
    except Exception:
        pass
    return flags


def cpu_supports_avx():
    return "avx" in cpu_flags()


def spleeter_available():
    env_python = os.getenv("SPLEETER_PYTHON_BIN")
    project_python = Path(__file__).resolve().parent.parent / ".venv-spleeter" / "bin" / "python"
    for python_bin in [env_python, str(project_python) if project_python.exists() else None]:
        if not python_bin:
            continue
        try:
            run = subprocess.run(
                [python_bin, "-m", "spleeter", "separate", "--help"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
            )
            if run.returncode == 0:
                return [python_bin, "-m", "spleeter"]
        except Exception:
            pass

    if shutil.which("spleeter"):
        return ["spleeter"]
    try:
        run = subprocess.run(
            [sys.executable, "-m", "spleeter", "separate", "--help"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
        if run.returncode == 0:
            return [sys.executable, "-m", "spleeter"]
        return None
    except Exception:
        return None


def status_report():
    demucs_cmd = demucs_available()
    spleeter_cmd = spleeter_available()
    flags = cpu_flags()
    spleeter_reason = None
    if not spleeter_cmd:
        spleeter_reason = "Spleeter 5-stem runtime is not installed."
    elif "avx" not in flags:
        spleeter_reason = "Spleeter uses TensorFlow builds that require AVX, but this KVM/QEMU CPU exposes only SSE4.1/SSE4.2."

    return {
        "ok": True,
        "engines": {
            "htdemucs": {
                "available": bool(demucs_cmd),
                "stems": sorted(DEMUCS_STEMS),
                "reason": None if demucs_cmd else "HT-Demucs is not installed.",
            },
            "spleeter": {
                "available": bool(spleeter_cmd and not spleeter_reason),
                "runtime_installed": bool(spleeter_cmd),
                "cpu_avx": "avx" in flags,
                "stems": sorted(SPLEETER_STEMS),
                "reason": spleeter_reason,
            },
        },
    }


def safe_name(value):
    return "".join(ch if ch.isalnum() or ch in "._- " else "_" for ch in value).strip() or "audio"


def find_track_output(root, model_name, input_path):
    demucs_root = Path(root) / model_name
    expected = demucs_root / Path(input_path).stem
    if expected.exists():
        return expected

    matches = [p for p in demucs_root.glob("*") if p.is_dir()]
    if matches:
        matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return matches[0]
    return None


def run_demucs(input_path, out_dir, requested, output_format, model_name, display_name):
    demucs_cmd = demucs_available()
    if not demucs_cmd:
        return {
            "ok": False,
            "engine": "htdemucs",
            "error": "HT-Demucs is not installed, so real AI stem separation cannot run yet.",
            "install_hint": "Install with: python3 -m pip install --user --break-system-packages demucs",
        }

    work_dir = out_dir / "demucs"
    package_dir = out_dir / "selected"
    work_dir.mkdir(parents=True, exist_ok=True)
    package_dir.mkdir(parents=True, exist_ok=True)

    cmd = [*demucs_cmd, "-n", model_name, "--out", str(work_dir)]
    if output_format == "mp3":
        cmd.extend(["--mp3", "--mp3-bitrate", "320"])
    elif output_format == "flac":
        cmd.append("--flac")
    cmd.append(str(input_path))

    try:
        run = subprocess.run(cmd, text=True, capture_output=True, timeout=int(os.getenv("STEM_TIMEOUT_SECONDS", "1800")))
    except subprocess.TimeoutExpired:
        return {"ok": False, "engine": "htdemucs", "error": "HT-Demucs separation timed out. Try a shorter audio file."}

    if run.returncode != 0:
        return {
            "ok": False,
            "engine": "htdemucs",
            "error": "HT-Demucs failed while separating stems.",
            "stderr": (run.stderr or run.stdout or "").strip()[-4000:],
        }

    track_dir = find_track_output(work_dir, model_name, input_path)
    if not track_dir:
        return {"ok": False, "engine": "htdemucs", "error": "HT-Demucs finished but no output stems were found."}

    copied = []
    ext = ".mp3" if output_format == "mp3" else ".flac" if output_format == "flac" else ".wav"
    base = safe_name(display_name or input_path.stem)
    for stem in requested:
        if stem not in DEMUCS_STEMS:
            continue
        source = track_dir / f"{stem}{ext}"
        if not source.exists() and output_format != "wav":
            source = track_dir / f"{stem}.wav"
        if source.exists():
            dest = package_dir / f"{base}_{stem}{source.suffix}"
            shutil.copy2(source, dest)
            copied.append((stem, dest))

    return {"ok": bool(copied), "engine": "htdemucs", "files": copied, "error": "Selected HT-Demucs stems were not produced." if not copied else None}


def run_spleeter(input_path, out_dir, requested, display_name):
    spleeter_cmd = spleeter_available()
    if not spleeter_cmd:
        return {
            "ok": False,
            "engine": "spleeter-5stems",
            "error": "Spleeter 5-stem is not available in this Python runtime.",
            "install_hint": "The referenced repo pins Spleeter/TensorFlow versions that generally need Python 3.8-3.10. This server is Python 3.12, so HT-Demucs remains active unless a separate Spleeter runtime is added.",
        }

    if not cpu_supports_avx():
        return {
            "ok": False,
            "engine": "spleeter-5stems",
            "error": "Spleeter cannot run on this server CPU because TensorFlow requires AVX instructions.",
            "install_hint": "Run Spleeter on an AVX-capable host, expose AVX to this KVM/QEMU VM, or use HT-Demucs here.",
        }

    work_dir = out_dir / "spleeter"
    package_dir = out_dir / "selected"
    work_dir.mkdir(parents=True, exist_ok=True)
    package_dir.mkdir(parents=True, exist_ok=True)

    cmd = [*spleeter_cmd, "separate", "-p", "spleeter:5stems", "-o", str(work_dir), str(input_path)]
    try:
        run = subprocess.run(cmd, text=True, capture_output=True, timeout=int(os.getenv("STEM_TIMEOUT_SECONDS", "1800")))
    except subprocess.TimeoutExpired:
        return {"ok": False, "engine": "spleeter-5stems", "error": "Spleeter separation timed out. Try a shorter audio file."}

    if run.returncode != 0:
        return {
            "ok": False,
            "engine": "spleeter-5stems",
            "error": "Spleeter failed while separating stems.",
            "stderr": (run.stderr or run.stdout or "").strip()[-4000:],
        }

    track_dir = work_dir / input_path.stem
    if not track_dir.exists():
        matches = [p for p in work_dir.glob("*") if p.is_dir()]
        matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        track_dir = matches[0] if matches else None
    if not track_dir:
        return {"ok": False, "engine": "spleeter-5stems", "error": "Spleeter finished but no output stems were found."}

    copied = []
    base = safe_name(display_name or input_path.stem)
    for stem in requested:
        if stem not in SPLEETER_STEMS:
            continue
        source = track_dir / f"{stem}.wav"
        if source.exists():
            dest = package_dir / f"{base}_{stem}.wav"
            shutil.copy2(source, dest)
            copied.append((stem, dest))

    return {"ok": bool(copied), "engine": "spleeter-5stems", "files": copied, "error": "Selected Spleeter stems were not produced." if not copied else None}


def main():
    if "--status" in sys.argv:
        emit(status_report())

    parser = argparse.ArgumentParser()
    parser.add_argument("input")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--stems", default="vocals,drums,bass,other")
    parser.add_argument("--format", choices=["wav", "mp3", "flac"], default="wav")
    parser.add_argument("--model", default=os.getenv("DEMUCS_MODEL", "htdemucs"))
    parser.add_argument("--engine", choices=["htdemucs", "spleeter", "both"], default=os.getenv("STEM_ENGINE", "htdemucs"))
    parser.add_argument("--display-name", default="")
    args = parser.parse_args()

    input_path = Path(args.input).resolve()
    if not input_path.exists():
        emit({"ok": False, "error": "Input audio file not found."}, 2)

    requested = [s.strip().lower() for s in args.stems.split(",") if s.strip()]
    allowed = SPLEETER_STEMS if args.engine in {"spleeter", "both"} else DEMUCS_STEMS
    requested = [s for s in requested if s in allowed]
    if not requested:
        emit({"ok": False, "error": "Select at least one valid stem."}, 2)

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    display_name = safe_name(args.display_name or input_path.stem)

    results = []
    if args.engine in {"htdemucs", "both"}:
        demucs_requested = [s for s in requested if s in DEMUCS_STEMS]
        if demucs_requested:
            results.append(run_demucs(input_path, out_dir, demucs_requested, args.format, args.model, display_name))
    if args.engine in {"spleeter", "both"}:
        spleeter_requested = [s for s in requested if s in SPLEETER_STEMS]
        if spleeter_requested:
            results.append(run_spleeter(input_path, out_dir, spleeter_requested, display_name))

    copied = []
    errors = []
    engines = []
    for result in results:
        engines.append(result.get("engine"))
        if result.get("ok"):
            copied.extend(result.get("files", []))
        else:
            errors.append({k: v for k, v in result.items() if k not in {"files"}})

    if not copied:
        emit({"ok": False, "error": "No selected stems were produced.", "engines": engines, "details": errors}, 7)

    base = display_name
    zip_path = out_dir / f"{base}_stems.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for _, file_path in copied:
            zf.write(file_path, arcname=file_path.name)

    emit(
        {
            "ok": True,
            "zip_path": str(zip_path),
            "stems": [stem for stem, _ in copied],
            "format": args.format,
            "engine": args.engine,
            "engines_used": list(dict.fromkeys(engines)),
            "model": args.model if args.engine in {"htdemucs", "both"} else "spleeter:5stems",
            "warnings": errors,
        }
    )


if __name__ == "__main__":
    main()
