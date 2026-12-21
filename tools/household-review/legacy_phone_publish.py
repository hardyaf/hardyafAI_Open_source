"""Publish the verified Hardy Home 0.12.0 APK through Hardybot's LAN service."""

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


TESTS = Path("/home/codex/hardybot_testing/tests")
STAGE = TESTS / "family-jarvis-20261206"
SIGNING = STAGE / "signing"
APK = SIGNING / "HardyHome-0.12.0-alpha-update.apk"
UNIT = "hardy-home-apk-0120-download.service"
OLD_SIGNING = TESTS / "household-memory-defaults-20261202/signing"
OLD_APK = OLD_SIGNING / "HardyHome-0.11.0-alpha-update.apk"
OLD_UNIT = "hardy-home-apk-0110-download.service"
OLD_APK_SHA = "f0984fe3b4b2fd44b97d96660d88b854e22f4438edac0c2b09bbb78261941f8f"
CERTIFICATE = "140e3f017b48ddec5959350bf6004efa8bed63ad514e446d001a5beea78267fa"
DELIVER = TESTS / "android-connections-parity-20261126/deliver.py"
DELIVER_SHA = "b358b9e2d030f60ce509a56e659ab2096d79b20602e9129ffee291fef373ac98"
LAN_ORIGIN = "http://192.168.1.127:4318"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def active(unit):
    return subprocess.run(["systemctl", "--user", "is-active", "--quiet", unit]).returncode == 0


def verify_unit(unit, signing, apk):
    command = subprocess.check_output(["systemctl", "--user", "show", "-p", "ExecStart", "--value", unit],
                                      text=True)
    if str(signing / "deliver.py") not in command or str(apk) not in command:
        raise ValueError(f"Existing installer unit differs from the reviewed publication: {unit}")


def start(unit, signing, apk):
    subprocess.run(["systemd-run", "--user", "--unit=" + unit, "--collect", "--property=Type=exec",
                    "--description=Hardy Home original-signer Android update",
                    "--working-directory=" + str(signing), "/usr/bin/python3", signing / "deliver.py", apk],
                   check=True, capture_output=True)


def stop(unit):
    subprocess.run(["systemctl", "--user", "stop", unit], check=True)


def verify_download(url, proof):
    request = build_opener(ProxyHandler({})).open
    for attempt in range(30):
        try:
            with request(Request(url, method="HEAD"), timeout=2) as response:
                if (response.status != 200 or int(response.headers["Content-Length"]) != proof["apkBytes"] or
                        response.headers["Content-Type"] != "application/vnd.android.package-archive"):
                    raise ValueError("Unexpected response headers for Android installer")
            break
        except URLError:
            if attempt == 29:
                raise
            time.sleep(0.1)
    with request(url, timeout=30) as response:
        if response.status != 200 or hashlib.file_digest(response, "sha256").hexdigest() != proof["apkSha256"]:
            raise ValueError("Full Android installer download failed verification")
    with APK.open("rb") as stream:
        prefix = stream.read(16)
    with request(Request(url, headers={"Range": "bytes=0-15"}), timeout=10) as response:
        if response.status != 206 or response.read() != prefix:
            raise ValueError("Android installer range verification failed")
    try:
        request(LAN_ORIGIN + "/" + APK.name, timeout=2).close()
    except HTTPError as error:
        if error.code != 404:
            raise
    else:
        raise ValueError("Download route answered without its private link")


def verify_inputs(source_sha, signed_sha):
    proof = json.loads((SIGNING / "signing-verification.json").read_text(encoding="utf-8"))
    expected = {
        "apk": str(APK),
        "sourceApkSha256": source_sha,
        "apkSha256": signed_sha,
        "signerSha256": CERTIFICATE,
        "versionName": "0.12.0-alpha",
        "versionCode": 23,
        "verified": True,
        "originalPhoneSignerMatched": True,
        "payloadUnchanged": True,
        "zipIntegrityPassed": True,
        "alignmentPassed": True,
        "keystorePersistedOnServer": False,
    }
    if any(proof.get(key) != value for key, value in expected.items()):
        raise ValueError("Signing receipt differs from the accepted installer")
    if (APK.resolve(strict=True) != APK or digest(APK) != signed_sha or APK.stat().st_size != proof["apkBytes"] or
            OLD_APK.resolve(strict=True) != OLD_APK or digest(OLD_APK) != OLD_APK_SHA or digest(DELIVER) != DELIVER_SHA):
        raise ValueError("Installer, retained baseline, or delivery helper differs")
    return proof


def prepare_route():
    marker = b"HardyHome-0.6.2-alpha.apk"
    original = DELIVER.read_bytes()
    if original.count(marker) != 1:
        raise ValueError("Unexpected delivery filename declaration")
    body = original.replace(marker, APK.name.encode())
    launcher = SIGNING / "deliver.py"
    if launcher.exists():
        if launcher.resolve(strict=True) != launcher or launcher.read_bytes() != body:
            raise ValueError("Staged installer delivery script differs")
    else:
        with launcher.open("xb") as stream:
            stream.write(body)
    token_file = SIGNING / "token"
    if token_file.exists():
        if token_file.resolve(strict=True) != token_file or token_file.stat().st_mode & 0o077:
            raise ValueError("Staged installer link must stay private")
        token = token_file.read_text(encoding="ascii").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{32}", token):
            raise ValueError("Unexpected installer link token format")
    else:
        token = secrets.token_urlsafe(24)
        with token_file.open("x", encoding="ascii") as stream:
            stream.write(token + "\n")
    return f"{LAN_ORIGIN}/{token}/{APK.name}"


def publish(source_sha, signed_sha):
    os.umask(0o077)
    if not all(re.fullmatch(r"[0-9a-f]{64}", value) for value in (source_sha, signed_sha)):
        raise ValueError("Expected the accepted unsigned and signed APK SHA-256 values")
    proof = verify_inputs(source_sha, signed_sha)
    receipt = STAGE / "published-update.json"
    if active(UNIT):
        verify_unit(UNIT, SIGNING, APK)
        result = json.loads(receipt.read_text(encoding="utf-8"))
        if not all(result.get(key) == value for key, value in proof.items()):
            raise ValueError("Existing publication receipt differs from the accepted APK")
        url = f"{re.escape(LAN_ORIGIN)}/[A-Za-z0-9_-]{{32}}/{re.escape(APK.name)}"
        if not re.fullmatch(url, result.get("url", "")):
            raise ValueError("Existing publication receipt points outside the reviewed download route")
        verify_download(result["url"], proof)
        print(json.dumps(result))
        return
    replacing = active(OLD_UNIT)
    if replacing:
        verify_unit(OLD_UNIT, OLD_SIGNING, OLD_APK)
    url = prepare_route()
    if replacing:
        stop(OLD_UNIT)
    try:
        start(UNIT, SIGNING, APK)
        verify_download(url, proof)
        result = {**proof, "url": url, "downloadVerified": True, "unit": UNIT,
                  "previousSignedApkRetained": str(OLD_APK), "replacedPreviousDownloadService": replacing,
                  "applicationServicesChanged": False}
        with tempfile.NamedTemporaryFile(mode="w", dir=STAGE, encoding="utf-8", delete=False) as stream:
            stream.write(json.dumps(result, indent=2) + "\n")
            temporary_receipt = Path(stream.name)
        os.replace(temporary_receipt, receipt)
    except BaseException:
        if active(UNIT):
            stop(UNIT)
        if replacing:
            start(OLD_UNIT, OLD_SIGNING, OLD_APK)
        raise
    print(json.dumps(result))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: publish-update.py <accepted unsigned APK SHA-256> <accepted signed APK SHA-256>")
    publish(*sys.argv[1:])
