#!/usr/bin/env python3
"""
Convert Workday payroll journal CSV exports into NetSuite-ready Journal Entry CSVs
and optionally upload the result to a NetSuite SFTP landing zone.

High-level flow
---------------
1. Parse the Workday CSV (one row per journal line) into dictionaries.
2. Apply a configurable mapping (default provided) to produce the column layout
   NetSuite expects for CSV imports.
3. Emit the transformed file locally for audit and troubleshooting.
4. (Optional) Upload the generated CSV to an SFTP folder that NetSuite monitors
   for scheduled CSV imports.

The script keeps dependencies to the standard library except when SFTP upload is
requested, which requires the ``paramiko`` package.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, MutableMapping, Optional


DEFAULT_MAPPING: Dict[str, Any] = {
    "header": {
        "External ID": {"column": "journal_id", "required": True},
        "Subsidiary": {"column": "subsidiary", "default": "Parent Company"},
        "Currency": {"column": "currency", "default": "USD"},
        "Tran Date": {
            "column": "posting_date",
            "date_format_in": "%Y-%m-%d",
            "date_format_out": "%m/%d/%Y",
        },
        "Memo": {"column": "journal_memo", "default": "Payroll journal"},
    },
    "line": {
        "Line ID": {"column": "line_number"},
        "Account": {"column": "gl_account", "required": True},
        "Debit": {"column": "debit", "default": "0"},
        "Credit": {"column": "credit", "default": "0"},
        "Department": {"column": "department", "fallback_column": "cost_center"},
        "Class": {"column": "class"},
        "Location": {"column": "location"},
        "Entity": {"column": "worker_id"},
        "Line Memo": {
            "template": "{pay_component} - {worker_name}",
            "fallback_column": "line_memo",
        },
        "Worktag": {"column": "worktag"},
        "Project": {"column": "project"},
    },
}


def _load_mapping(mapping_path: Optional[Path]) -> Dict[str, Any]:
    """Load mapping definition from JSON or YAML; fall back to defaults."""
    if mapping_path is None:
        return DEFAULT_MAPPING

    if not mapping_path.exists():
        raise FileNotFoundError(f"Mapping file not found: {mapping_path}")

    suffix = mapping_path.suffix.lower()
    text = mapping_path.read_text(encoding="utf-8")

    if suffix in {".yml", ".yaml"}:
        try:
            import yaml  # type: ignore
        except ImportError as exc:  # pragma: no cover - clarity for operators
            raise RuntimeError(
                "PyYAML is required to read .yml/.yaml mapping files. "
                "Install it with `pip install pyyaml`."
            ) from exc

        return yaml.safe_load(text)

    if suffix == ".json":
        return json.loads(text)

    raise ValueError(
        f"Unsupported mapping format '{suffix}'. Use .json, .yml, or .yaml."
    )


def _resolve_value(
    mapping_rule: Any,
    source_row: Mapping[str, Any],
) -> str:
    """
    Resolve a single target column value given a mapping rule and source row.

    Mapping rule options:
    - string: treated as a column name.
    - dict: supports keys:
        * column: source column to read.
        * default: fallback string.
        * value: constant literal override.
        * template: Python format string, fed with the source row.
        * fallback_column: secondary column name when template is missing data.
        * date_format_in/out: strftime patterns applied to parsed date strings.
        * required (bool): if True, raise when value cannot be resolved.
    """
    if isinstance(mapping_rule, str):
        value = source_row.get(mapping_rule, "")
        return "" if value is None else str(value)

    if not isinstance(mapping_rule, MutableMapping):
        return str(mapping_rule)

    if "value" in mapping_rule:
        return str(mapping_rule["value"])

    if "template" in mapping_rule:
        tmpl = mapping_rule["template"]
        try:
            tmpl_value = tmpl.format(**source_row)
            if tmpl_value.strip():
                return tmpl_value
        except KeyError:
            pass

        fallback_col = mapping_rule.get("fallback_column")
        if fallback_col:
            value = source_row.get(fallback_col, "")
            if value:
                return str(value)

    column = mapping_rule.get("column")
    value = source_row.get(column, "") if column else ""

    fallback_column = mapping_rule.get("fallback_column")
    if (value is None or value == "") and fallback_column:
        value = source_row.get(fallback_column, "")

    if not value:
        value = mapping_rule.get("default", "")

    if mapping_rule.get("date_format_in") and value:
        date_in = mapping_rule["date_format_in"]
        date_out = mapping_rule.get("date_format_out", "%m/%d/%Y")
        try:
            parsed = dt.datetime.strptime(str(value), date_in)
            value = parsed.strftime(date_out)
        except ValueError:
            raise ValueError(
                f"Unable to parse date '{value}' using format '{date_in}'"
            ) from None

    if mapping_rule.get("required") and not value:
        raise ValueError(
            f"Missing required value for column '{column or mapping_rule}'"
        )

    return "" if value is None else str(value)


def transform_rows(
    workday_rows: Iterable[Mapping[str, Any]],
    mapping: Mapping[str, Any],
) -> List[Dict[str, str]]:
    """Apply the header+line mapping to each Workday row."""
    header_rules = mapping.get("header", {})
    line_rules = mapping.get("line", {})
    transformed: List[Dict[str, str]] = []

    for row in workday_rows:
        new_row: Dict[str, str] = {}
        for target_col, rule in header_rules.items():
            new_row[target_col] = _resolve_value(rule, row)
        for target_col, rule in line_rules.items():
            new_row[target_col] = _resolve_value(rule, row)
        transformed.append(new_row)

    return transformed


def read_workday_csv(csv_path: Path) -> List[Dict[str, str]]:
    """Load a Workday-exported CSV into memory as dictionaries."""
    with csv_path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError("Input CSV is missing a header row.")
        return [dict(row) for row in reader]


def write_netsuite_csv(
    rows: Iterable[Mapping[str, Any]],
    output_path: Path,
) -> None:
    """Persist transformed rows to disk using the column order in the first row."""
    rows = list(rows)
    if not rows:
        raise ValueError("No rows to write. Check your input file or filters.")

    fieldnames = list(rows[0].keys())
    with output_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def upload_via_sftp(
    local_path: Path,
    host: str,
    port: int,
    username: str,
    remote_dir: str,
    private_key: Optional[Path] = None,
    passphrase: Optional[str] = None,
    password: Optional[str] = None,
) -> str:
    """Upload ``local_path`` to the remote SFTP directory."""
    try:
        import paramiko
    except ImportError as exc:  # pragma: no cover - runtime dependency notice
        raise RuntimeError(
            "Paramiko is required for SFTP uploads. Install it with "
            "`pip install paramiko`."
        ) from exc

    transport = paramiko.Transport((host, port))

    if private_key:
        key = paramiko.RSAKey.from_private_key_file(
            str(private_key),
            password=passphrase,
        )
        transport.connect(username=username, pkey=key)
    else:
        if password is None:
            raise ValueError("Password or private key required for SFTP.")
        transport.connect(username=username, password=password)

    sftp = paramiko.SFTPClient.from_transport(transport)
    remote_dir = remote_dir.rstrip("/") or "."
    remote_path = f"{remote_dir}/{local_path.name}"
    sftp.put(str(local_path), remote_path)
    sftp.close()
    transport.close()
    return remote_path


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Convert Workday payroll CSVs to NetSuite Journal Entry CSVs.",
    )
    parser.add_argument("--input", "-i", required=True, help="Path to Workday CSV.")
    parser.add_argument(
        "--output",
        "-o",
        default=None,
        help="Path for NetSuite CSV (defaults to ./netsuite_journal.csv).",
    )
    parser.add_argument(
        "--mapping",
        "-m",
        default=None,
        help="Optional JSON or YAML mapping file for column customization.",
    )
    parser.add_argument(
        "--sftp-host",
        help="NetSuite SFTP host for optional upload.",
    )
    parser.add_argument("--sftp-port", type=int, default=22)
    parser.add_argument("--sftp-username")
    parser.add_argument("--sftp-password")
    parser.add_argument("--sftp-private-key", help="Path to private key for SFTP.")
    parser.add_argument("--sftp-passphrase", help="Passphrase for the private key.")
    parser.add_argument(
        "--sftp-remote-dir",
        default="/incoming",
        help="Remote directory to drop the CSV file into.",
    )
    parser.add_argument(
        "--skip-upload",
        action="store_true",
        help="Generate the CSV without attempting an SFTP upload.",
    )

    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)

    input_path = Path(args.input)
    output_path = (
        Path(args.output)
        if args.output
        else input_path.with_name(
            f"{input_path.stem}_netsuite_{dt.datetime.now():%Y%m%d%H%M%S}.csv"
        )
    )
    mapping_path = Path(args.mapping) if args.mapping else None

    workday_rows = read_workday_csv(input_path)
    mapping = _load_mapping(mapping_path)
    netsuite_rows = transform_rows(workday_rows, mapping)
    write_netsuite_csv(netsuite_rows, output_path)
    print(f"Wrote NetSuite CSV to {output_path}")

    should_upload = (
        bool(args.sftp_host and args.sftp_username) and not args.skip_upload
    )

    if should_upload:
        remote_path = upload_via_sftp(
            local_path=output_path,
            host=args.sftp_host,
            port=args.sftp_port,
            username=args.sftp_username,
            remote_dir=args.sftp_remote_dir,
            private_key=Path(args.sftp_private_key)
            if args.sftp_private_key
            else None,
            passphrase=args.sftp_passphrase,
            password=args.sftp_password,
        )
        print(f"Uploaded CSV to {remote_path} via SFTP.")
    elif args.sftp_host and not args.skip_upload:
        print(
            "Skipping upload because --sftp-username was not provided. "
            "Add --skip-upload to suppress this message."
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
