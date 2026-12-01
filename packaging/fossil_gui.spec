from pathlib import Path

root = Path(SPECPATH).parent

a = Analysis(
    [str(root / "run.py")],
    pathex=[str(root)],
    binaries=[(str(root / "tools" / "fossil.exe"), "tools")],
    datas=[
        (str(root / "web"), "web"),
        (str(root / "tools" / "COPYRIGHT.fossil.txt"), "tools"),
        (str(root / "LICENSE"), "."),
        (str(root / "CHANGELOG.md"), "."),
        (str(root / "packaging" / "licenses"), "licenses"),
    ],
    hiddenimports=["webview.platforms.winforms"],
    hookspath=[],
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="FossilGUI",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(root / "packaging" / "fossil-gui.ico"),
)
