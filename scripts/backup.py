"""Safe online SQLite backup & verification utility for CLAMS."""
from __future__ import annotations

import argparse
import os
import sqlite3
from datetime import datetime
from pathlib import Path


def backup_database(source_path: Path, backup_dir: Path) -> Path:
    if not source_path.is_file():
        raise FileNotFoundError(f"Database file not found: {source_path}")
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest_path = backup_dir / f"clams-backup-{stamp}.sqlite3"

    src = sqlite3.connect(source_path)
    dst = sqlite3.connect(dest_path)
    try:
        src.backup(dst)
        integrity = dst.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"Backup integrity check failed: {integrity}")
    finally:
        dst.close()
        src.close()
    return dest_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Back up the CLAMS SQLite database safely (WAL-aware).")
    parser.add_argument(
        "--db",
        type=Path,
        default=Path(os.environ.get("CLAMS_DB_PATH", "data/clams.sqlite3")),
        help="Path to source SQLite database (default: CLAMS_DB_PATH or data/clams.sqlite3)",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path("backups"),
        help="Directory to store timestamped backups (default: ./backups)",
    )
    args = parser.parse_args()
    created = backup_database(args.db, args.out_dir)
    print(f"Backup created and verified: {created}")


if __name__ == "__main__":
    main()
