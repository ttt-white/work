"""Run from the Work root on an unlocked Apple silicon Mac. Tests use a new HOME."""

import argparse
import json
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path(__file__).resolve().parent
BUILD = ROOT / "build" / "terminal-perf"
METER = BUILD / "measure-display"
HOST = BUILD / "terminal-perf.test"


def build():
    BUILD.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "xcrun",
            "swiftc",
            "-parse-as-library",
            "-O",
            "-swift-version",
            "5",
            SOURCE / "display.swift",
            "-o",
            METER,
        ],
        check=True,
    )
    subprocess.run(
        ["go", "test", "-tags=plugin_native", "-c", "-o", HOST, "./internal/backend"],
        cwd=ROOT,
        check=True,
    )


def standalone(binary, scratch, env):
    cmd = [
        binary,
        "--config-default-files=false",
        "--quit-after-last-window-closed=true",
        "--window-save-state=never",
        "--auto-update=off",
        "--window-width=96",
        "--window-height=30",
        "--font-family=Menlo",
        "--font-size=14",
        "--window-padding-x=0",
        "--window-padding-y=0",
        "--shell-integration=none",
        "--confirm-close-surface=false",
        "--wait-after-command=false",
        "-e",
        "/usr/bin/perl",
        scratch / "perf.pl",
        scratch,
    ]
    with subprocess.Popen(cmd, env=env, cwd=scratch) as proc:
        try:
            response = scratch / "response"
            for _ in range(600):
                if proc.poll() is not None:
                    raise RuntimeError("Reference closed before presenting")
                if response.exists() and len(response.read_text().splitlines()) == 14:
                    break
                time.sleep(0.05)
            else:
                raise TimeoutError("No cursor response from reference")
            output = subprocess.check_output([METER, str(proc.pid)], timeout=30)
            (scratch / "latency.json").write_bytes(output)
            if proc.wait(timeout=7) != 0:
                raise RuntimeError("Reference did not exit normally")
            if (scratch / "changes").read_text() != "01" * 55 + "0":
                raise RuntimeError("Reference PTY transitions do not match display samples")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    proc.kill()


def run(mode, args):
    with tempfile.TemporaryDirectory(prefix="work-terminal-perf-") as root:
        scratch = Path(root)
        (scratch / "perf.pl").write_bytes((SOURCE / "workload.pl").read_bytes())
        config = scratch / ".config/ghostty/config.ghostty"
        config.parent.mkdir(parents=True)
        config.write_text(
            "font-family = Menlo\nfont-size = 14\nshell-integration = none\nwindow-padding-x = 0\nwindow-padding-y = 0\n"
        )
        env = {
            "HOME": root,
            "XDG_CONFIG_HOME": root + "/.config",
            "CFFIXED_USER_HOME": root,
            "SHELL": "/bin/zsh",
            "LANG": "en_US.UTF-8",
            "TMPDIR": tempfile.gettempdir(),
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        }
        if mode == "standalone":
            standalone(args.standalone.resolve(), scratch, env)
        else:
            env.update(
                MYGO_NATIVE_NATIVEVIEW=str(args.native_library.resolve(strict=True)),
                WORK_NATIVE_BENCH=mode,
                WORK_PLUGIN_DIST=str(ROOT / "dist"),
                WORK_NATIVE_PLUGIN_DIST=str(args.plugin.resolve()),
                WORK_DISPLAY_PROBE=str(METER),
            )
            subprocess.run(
                [HOST, "-test.run=^TestTerminalPerformance$"],
                cwd=ROOT,
                env=env,
                timeout=125,
                check=True,
            )
        grid, *dsr = (scratch / "response").read_text().splitlines()
        latency = json.loads((scratch / "latency.json").read_text())
        if grid != "96 30" or len(dsr) != 13 or len(latency) != 100:
            raise RuntimeError(
                f"{mode}: incompatible sample (grid {grid}, DSR {len(dsr)}, display {len(latency)})"
            )
        stats = {
            "terminal": mode,
            "grid": grid,
            "dsrMs": list(map(float, dsr[2:])),
            "displayMs": latency,
        }
        if (scratch / "host.json").is_file():
            stats["host"] = json.loads((scratch / "host.json").read_text())
        return stats


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--standalone",
        type=Path,
        required=True,
        help="Official 1.4.0 Contents/MacOS/ghostty",
    )
    parser.add_argument("--plugin", type=Path, required=True, help="终端/dist")
    parser.add_argument(
        "--native-library",
        type=Path,
        default=ROOT / "build/native-view/darwin-arm64/Work.app/Contents/Frameworks/libNativeview.dylib",
        help="Use the signed release module instead of the development build",
    )
    parser.add_argument("--rounds", type=int, default=3, choices=range(1, 11))
    args = parser.parse_args()
    build()
    target = ROOT / "reports" / "terminal-performance.json"
    partial = target.with_suffix(".partial.json")
    target.parent.mkdir(exist_ok=True)
    results = []
    for i in range(args.rounds):
        pair = ["plugin", "standalone"] if i % 2 else ["standalone", "plugin"]
        for mode in [*pair, "builtin"]:
            test = run(mode, args)
            print(
                i + 1,
                mode,
                "10 MiB median",
                statistics.median(test["dsrMs"]),
                "ms, P95 display",
                sorted(test["displayMs"])[94],
                "ms",
                flush=True,
            )
            results.append(test)
            partial.write_text(json.dumps(results, indent=2) + "\n")
    partial.replace(target)
    print(target)


if __name__ == "__main__":
    main()
