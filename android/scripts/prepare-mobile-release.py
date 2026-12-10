"""Sign public Reader 2 and Stream 2 APKs and stage their in-app update manifests."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

ANDROID = Path(__file__).resolve().parents[1]
EXPECTED_SIGNER = "dc25667b09a5502f10cd60553e711e7dec02d504c7f5e8eac6f49023a155b817"


def stage(module, product, app_id, tools, keystore, target):
    folder = ANDROID / module / "build/outputs/apk/release"
    metadata = json.loads((folder / "output-metadata.json").read_text("utf-8"))
    entry, = metadata["elements"]
    version, code = entry["versionName"], entry["versionCode"]
    if (metadata["variantName"] != "release" or metadata["applicationId"] != app_id or code < 1 or
            not re.fullmatch(r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}", version)):
        raise ValueError(f"Unexpected release metadata for {product}")
    unsigned = folder / entry["outputFile"]
    with ZipFile(unsigned) as apk:
        if any(n == "assets/alerts/profile.json" or n.startswith("assets/alerts/media/") for n in apk.namelist()):
            raise ValueError("Personal alert assets found in public build")
    apk_dir = target / "versions" / version
    apk_dir.mkdir(parents=True, exist_ok=True)
    signed = apk_dir / f"TChat-{product}-{version}.apk"
    java = Path(os.environ["JAVA_HOME"]) / "bin/java" if "JAVA_HOME" in os.environ else "java"
    signer = [str(java), "-jar", str(tools / "lib/apksigner.jar")]
    subprocess.run(signer + ["sign", "--ks", str(keystore), "--ks-key-alias", "tchat-v2",
        "--ks-pass", "env:TCHAT_V2_STORE_PASSWORD", "--key-pass", "env:TCHAT_V2_STORE_PASSWORD",
        "--v4-signing-enabled", "false", "--out", str(signed), str(unsigned)], check=True)
    certs = subprocess.check_output(signer + ["verify", "--print-certs", str(signed)], text=True)
    if re.findall(r"certificate SHA-256 digest: ([0-9a-f]+)", certs) != [EXPECTED_SIGNER]:
        raise ValueError(f"Unexpected signing certificate for {product}")
    aapt = tools / ("aapt.exe" if os.name == "nt" else "aapt")
    badging = subprocess.check_output([str(aapt), "dump", "badging", str(signed)], encoding="utf-8")
    if f"package: name='{app_id}' versionCode='{code}' versionName='{version}'" not in badging or "application-debuggable" in badging:
        raise ValueError(f"Unexpected binary manifest for {product}")
    manifest = dict(applicationId=app_id, versionCode=code, versionName=version, size=signed.stat().st_size,
                    sha256=hashlib.sha256(signed.read_bytes()).hexdigest())
    (target / f"{product.lower()}.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def main():
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools/36.0.0"
    keystore = Path(os.environ["TCHAT_V2_KEYSTORE"])
    output = ANDROID / "build/distribution"
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        target = Path(temp)
        for module, product, app_id in [("reader", "Reader", "com.tchat.reader.v2"), ("app", "Stream", "com.tchat.stream.v2")]:
            stage(module, product, app_id, tools, keystore, target)
        shutil.copytree(target, output, dirs_exist_ok=True)
    print(f"Ready for distribution: {output}")


if __name__ == "__main__":
    main()
