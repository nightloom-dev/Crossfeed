"""The third-party toolchains this repository builds and checks with: downloaded once, checked.

- `sbf` is Solana's, to build the program for SBF (ADR 0004), which the fork runs:
  - Agave's release: `cargo-build-sbf`, `solana`, `solana-test-validator`;
  - the platform tools `cargo-build-sbf` compiles with: Solana's fork of Rust and LLVM.
- `kani` is the Kani model checker, for the proofs of `ballast-math` (ADR 0016):
  - its driver, `kani-verifier`, at the pinned version from crates.io, which cargo checks;
  - its bundle: CBMC and Kani's compiler. Kani's setup then installs the Rust nightly it
    names, through rustup, which checks it.

Each archive goes into .cache/<toolchain>/, which is never committed. Each is checked against
the size and SHA-256 pinned below before anything in it is extracted or installed. When a pin
was set, its hash was compared between two sources:
- Agave's: release.anza.xyz and GitHub's release;
- the platform tools' and Kani's: the downloaded archive and GitHub's release page.

Run from the repository's root:

    make sbf    # the tools, then target/deploy/ballast_program.so
    make kani   # the tools, then every proof of ballast-math
    python3 -I scripts/toolchains.py install sbf|kani   # the tools only
    eval "$(python3 -I scripts/toolchains.py env sbf|kani)"   # for this shell

The SBF build passes `--locked`, the platform tools' version and the SBPF version explicitly, so
none of them changes with a default. Kani runs with KANI_HOME set to .cache/kani: a bare
`cargo kani` elsewhere installs an unchecked bundle into ~/.kani on first use.

Exit status: 0 on success; 1 if a download, a check, an installation, the build or a proof failed.
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import os
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"

USER_AGENT = "ballast-toolchains"
CHUNK = 1 << 20
ATTEMPTS = 3


@dataclass(frozen=True)
class Archive:
    """One pinned archive: where it comes from and what it must hash to."""

    name: str
    urls: tuple[str, ...]
    size: int
    sha256: str


# Solana's tools -----------------------------------------------------------------------------

SBF = CACHE / "sbf"
AGAVE_VERSION = "v4.4.1"
# The platform tools Agave's `cargo-build-sbf` of that release defaults to: Rust 1.95.0, which
# the program's `rust-version` follows (programs/ballast/Cargo.toml).
PLATFORM_TOOLS_VERSION = "v1.57"
# Mainnet runs SBPF v3 programs since slot 428,976,000: the feature
# `enable_sbpf_v3_deployment_and_execution` in the fork snapshot's manifest.
SBPF_VERSION = "v3"
# `cargo-build-sbf` finds the platform tools at <this>/<version>/platform-tools.
PLATFORM_TOOLS_ROOT = SBF / "platform-tools"
AGAVE_BIN = SBF / f"agave-{AGAVE_VERSION}" / "solana-release" / "bin"
MANIFEST = ROOT / "programs" / "ballast" / "Cargo.toml"
PROGRAM = ROOT / "target" / "deploy" / "ballast_program.so"

AGAVE = Archive(
    name=f"agave-{AGAVE_VERSION}",
    urls=(
        f"https://release.anza.xyz/{AGAVE_VERSION}/solana-release-x86_64-unknown-linux-gnu.tar.bz2",
        f"https://github.com/anza-xyz/agave/releases/download/{AGAVE_VERSION}/"
        "solana-release-x86_64-unknown-linux-gnu.tar.bz2",
    ),
    size=82_900_972,
    sha256="5b0f0fc7e4eedace05f6455de00aa1f2f3d1642068f1e8d50760ba49112c3941",
)
PLATFORM_TOOLS = Archive(
    name=f"platform-tools-{PLATFORM_TOOLS_VERSION}",
    urls=(
        f"https://github.com/anza-xyz/platform-tools/releases/download/{PLATFORM_TOOLS_VERSION}/"
        "platform-tools-linux-x86_64.tar.bz2",
    ),
    size=531_380_716,
    sha256="b0f7af104adf726fff2a6a09ea2eb2f2d2965c92295f4d7388c08d140e0c2b00",
)
# Each archive, and the directory its contents end up in once all of them are there.
SBF_ARCHIVES = (
    (AGAVE, SBF / f"agave-{AGAVE_VERSION}"),
    (PLATFORM_TOOLS, PLATFORM_TOOLS_ROOT / PLATFORM_TOOLS_VERSION / "platform-tools"),
)

# Kani ---------------------------------------------------------------------------------------

KANI_HOME = CACHE / "kani"
KANI_VERSION = "0.68.0"
KANI_INSTALLED = KANI_HOME / f"kani-{KANI_VERSION}"
KANI_BUNDLE = Archive(
    name=f"kani-{KANI_VERSION}",
    urls=(
        f"https://github.com/model-checking/kani/releases/download/kani-{KANI_VERSION}/"
        f"kani-{KANI_VERSION}-x86_64-unknown-linux-gnu.tar.gz",
    ),
    size=140_315_343,
    sha256="32e2b484d73ede0bbf64a2cf0879c4259422497d8aec4ee67d448de9ae7843d3",
)
# The crate whose proofs `make kani` runs.
KANI_PACKAGE = "ballast-math"


class ToolsError(Exception):
    pass


def say(message: str) -> None:
    print(f"toolchains: {message}", file=sys.stderr, flush=True)


def check_platform() -> None:
    if platform.system() != "Linux" or platform.machine() not in ("x86_64", "AMD64"):
        raise ToolsError(
            f"the archives are pinned for Linux on x86-64, not {platform.system()} on "
            f"{platform.machine()}: add this platform's archives, with their sizes and SHA-256 "
            "from two sources, to scripts/toolchains.py"
        )


def run(command: list[str], env: dict[str, str] | None = None) -> None:
    say(" ".join(shlex.quote(part) for part in command))
    if subprocess.run(command, cwd=ROOT, env=env, check=False).returncode != 0:
        raise ToolsError(f"{Path(command[0]).name} failed")


# Downloads ----------------------------------------------------------------------------------


def fetch(url: str, archive: Archive, to: Path) -> None:
    """Downloads `url` into `to`, hashing as it goes; raises unless size and hash match.

    A mismatch is a `ToolsError`, which no retry or other source may paper over."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    digest = hashlib.sha256()
    size = 0
    with urllib.request.urlopen(request, timeout=60) as response, to.open("wb") as out:
        while chunk := response.read(CHUNK):
            digest.update(chunk)
            size += len(chunk)
            if size > archive.size:
                raise ToolsError(f"{url} is larger than the {archive.size} bytes pinned")
            out.write(chunk)
    if size != archive.size:
        raise ToolsError(f"{url} is {size} bytes, not the {archive.size} pinned")
    if digest.hexdigest() != archive.sha256:
        raise ToolsError(
            f"{url} hashes to {digest.hexdigest()}, not the {archive.sha256} pinned: do not use it"
        )


def download(archive: Archive, to: Path) -> None:
    """Downloads `archive` into `to` from its first source that answers, retrying a source
    whose connection failed; a source that refuses the file is not retried."""
    failures = []
    for url in archive.urls:
        for attempt in range(1, ATTEMPTS + 1):
            say(f"downloading {archive.name} from {url}")
            try:
                fetch(url, archive, to)
                return
            except urllib.error.HTTPError as error:
                failures.append(f"{url}: {error}")
                if error.code < 500:
                    break
            except (OSError, http.client.HTTPException) as error:
                failures.append(f"{url}: {error}")
            if attempt < ATTEMPTS:
                time.sleep(2 * attempt)
    raise ToolsError(f"{archive.name} could not be downloaded: " + "; ".join(failures))


def stamp(into: Path) -> Path:
    """The file that says `into` holds the whole of an archive, with the archive's hash."""
    return into.with_name(into.name + ".sha256")


def installed(archive: Archive, into: Path) -> bool:
    try:
        return into.is_dir() and stamp(into).read_text().strip() == archive.sha256
    except OSError:
        return False


def install(archive: Archive, into: Path, place) -> None:
    """Downloads and checks `archive`, then lets `place(tarball, into)` put it in `into`,
    unless that was done already.

    The stamp is written last, so an interrupted install is never taken for a whole one."""
    if installed(archive, into):
        say(f"{archive.name} is installed at {into.relative_to(ROOT)}")
        return
    into.parent.mkdir(parents=True, exist_ok=True)
    stamp(into).unlink(missing_ok=True)
    if into.exists():
        shutil.rmtree(into)
    with tempfile.TemporaryDirectory(dir=into.parent, prefix=f".{archive.name}-") as work:
        tarball = Path(work) / Path(archive.urls[0]).name
        download(archive, tarball)
        place(tarball, into)
    stamp(into).write_text(archive.sha256 + "\n")
    say(f"{archive.name} is installed at {into.relative_to(ROOT)}")


def extract(tarball: Path, into: Path) -> None:
    """Extracts next to `into`, and moves the contents there only once complete."""
    say(f"extracting {tarball.name}")
    contents = tarball.parent / "contents"
    contents.mkdir()
    with tarfile.open(tarball) as tar:
        # The `data` filter refuses absolute paths, links out of `contents` and device files,
        # and drops set-uid bits.
        tar.extractall(contents, filter="data")
    contents.rename(into)


# Solana's tools: the SBF build --------------------------------------------------------------


def sbf_env() -> dict[str, str]:
    env = dict(os.environ)
    env["PATH"] = f"{AGAVE_BIN}{os.pathsep}{env.get('PATH', '')}"
    env["SOLANA_PLATFORM_TOOLS_DIR"] = str(PLATFORM_TOOLS_ROOT)
    return env


def install_sbf() -> None:
    for archive, into in SBF_ARCHIVES:
        install(archive, into, extract)


def build_sbf() -> None:
    run(
        [
            str(AGAVE_BIN / "cargo-build-sbf"),
            "--manifest-path",
            str(MANIFEST),
            "--tools-version",
            PLATFORM_TOOLS_VERSION,
            "--arch",
            SBPF_VERSION,
            "--",
            "--locked",
        ],
        sbf_env(),
    )
    data = PROGRAM.read_bytes()
    print(f"{PROGRAM.relative_to(ROOT)}: {len(data)} bytes, SHA-256 {hashlib.sha256(data).hexdigest()}")


# Kani: the proofs ---------------------------------------------------------------------------


def kani_env() -> dict[str, str]:
    env = dict(os.environ)
    env["KANI_HOME"] = str(KANI_HOME)
    return env


def kani_driver_version() -> str | None:
    """The installed `kani-verifier`'s version, read from cargo's list: asking `cargo kani`
    itself would set Kani up, with an unchecked bundle, if it was not set up yet."""
    listing = subprocess.run(
        ["cargo", "install", "--list"], cwd=ROOT, capture_output=True, text=True, check=False
    ).stdout
    found = re.search(r"^kani-verifier v(\S+):$", listing, re.MULTILINE)
    return found.group(1) if found else None


def set_up_kani(tarball: Path, into: Path) -> None:
    run(["cargo", "kani", "setup", "--use-local-bundle", str(tarball)], kani_env())
    if not into.is_dir():
        raise ToolsError(f"Kani's setup did not create {into.relative_to(ROOT)}")


def install_kani() -> None:
    if kani_driver_version() != KANI_VERSION:
        run(["cargo", "install", "--locked", "kani-verifier", "--version", KANI_VERSION])
    # Kani's setup links the bundle's `toolchain` to a nightly Rust that rustup keeps outside
    # .cache/: a bundle left without it (the toolchain removed, .cache/ restored alone) is set
    # up again, not taken for whole.
    if not (KANI_INSTALLED / "toolchain").is_dir():
        stamp(KANI_INSTALLED).unlink(missing_ok=True)
    install(KANI_BUNDLE, KANI_INSTALLED, set_up_kani)


def prove(extra: list[str]) -> None:
    run(["cargo", "kani", "--package", KANI_PACKAGE, *extra], kani_env())


# --------------------------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("sbf", help="install Solana's tools, then build the program for SBF")
    kani = commands.add_parser(
        "kani", help=f"install Kani, then run {KANI_PACKAGE}'s proofs; more flags after --"
    )
    kani.add_argument("extra", nargs=argparse.REMAINDER, help="`cargo kani` flags, after --")
    for name, what in (("install", "install a toolchain"), ("env", "print a toolchain's exports")):
        commands.add_parser(name, help=what).add_argument("toolchain", choices=("sbf", "kani"))
    args = parser.parse_args()
    extra = getattr(args, "extra", [])
    extra = extra[1:] if extra[:1] == ["--"] else extra
    try:
        check_platform()
        if args.command == "env":
            env, names = (
                (sbf_env(), ("PATH", "SOLANA_PLATFORM_TOOLS_DIR"))
                if args.toolchain == "sbf"
                else (kani_env(), ("KANI_HOME",))
            )
            for name in names:
                print(f"export {name}={shlex.quote(env[name])}")
        elif args.command == "install":
            install_sbf() if args.toolchain == "sbf" else install_kani()
        elif args.command == "sbf":
            install_sbf()
            build_sbf()
        else:
            install_kani()
            prove(extra)
    except (ToolsError, OSError, tarfile.TarError) as error:
        say(f"error: {error}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
