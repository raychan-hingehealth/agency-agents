# Workday ➜ NetSuite Payroll Journal SFTP Flow

This mini-integration turns a Workday payroll journal export into a NetSuite-ready Journal Entry CSV and can push it to NetSuite's SFTP landing zone for scheduled CSV imports.

## Repo Assets

- `integrations/workday_to_netsuite_sftp.py` – converter + optional SFTP uploader
- `integrations/workday_to_netsuite_mapping.yml` – opinionated field mapping (extend as needed)
- `integrations/examples/` – sample Workday input & the resulting NetSuite CSV

## Expected Workday CSV

Produce a custom Payroll Journal report where every row is a single journal line. At minimum, map the following Workday columns (feel free to rename them in the YAML mapping):

| Purpose | Suggested Workday Field |
|---------|-------------------------|
| Journal unique ID | `journal_id` |
| Payroll period (for memo) | `payroll_period` |
| Subsidiary / Company | `subsidiary` |
| Currency | `currency` |
| Accounting date | `posting_date` |
| Journal memo | `journal_memo` |
| Line number | `line_number` |
| Ledger account | `gl_account` |
| Debit & credit amounts | `debit`, `credit` |
| Cost center or department | `cost_center` |
| Worktags / class codes | `worktag`, `project_code` |
| Worker info | `worker_id`, `worker_name`, `pay_component`, `line_memo` |

## Running the Converter

1. Install Python dependencies (only needed when using SFTP or YAML mapping):
   ```bash
   pip install paramiko pyyaml
   ```
2. Run a dry conversion to verify formatting:
   ```bash
   python3 integrations/workday_to_netsuite_sftp.py \
     --input integrations/examples/sample_workday_journal.csv \
     --mapping integrations/workday_to_netsuite_mapping.yml \
     --output /tmp/netsuite_journal.csv \
     --skip-upload
   ```
3. Review `/tmp/netsuite_journal.csv` to confirm that:
   - Debits and credits net to zero
   - Subsidiary, date, currency, memo look correct
   - Line-level classifications (Dept/Class/Location) landed in the right columns

## Uploading to NetSuite SFTP

Once the CSV looks good, rerun without `--skip-upload` and pass your NetSuite Secure File Transfer credentials:

```bash
python3 integrations/workday_to_netsuite_sftp.py \
  --input payroll_journal.csv \
  --mapping integrations/workday_to_netsuite_mapping.yml \
  --output payroll_journal_netsuite.csv \
  --sftp-host sftp.netsuite.com \
  --sftp-username <integration_user> \
  --sftp-private-key ~/.ssh/netsuite.pem \
  --sftp-passphrase "<optional>" \
  --sftp-remote-dir /Inbound/Payroll
```

NetSuite's CSV Import task (Setup → Import/Export → Saved CSV Imports) should point to the same `/Inbound/Payroll` folder and run on a schedule right after the Workday payroll cycle.

## Customizing the Mapping

- Edit `integrations/workday_to_netsuite_mapping.yml` or supply your own JSON/YAML file via `--mapping`.
- Each entry supports:
  - `column`: Workday column name to pull from
  - `default`: fallback when empty
  - `value`: constant literal
  - `template`: format string (uses Python `{column}` placeholders)
  - `fallback_column`: secondary column when the first is blank
  - `date_format_in` / `date_format_out`: convert date formats inline
  - `required: true`: raise an error if nothing is produced

If you need separate debit/credit tabs per ledger, add any additional NetSuite columns under the `line:` section and map them the same way.

## Scheduling & Monitoring

1. Drop this script on an integration server (or AWS Lambda with a wrapper).
2. Schedule via cron/Systemd every payroll run (e.g., every Tue/Thu at 3AM).
3. Log stdout/stderr to centralized logging (CloudWatch, Splunk, etc.).
4. Enable NetSuite CSV Import emails for success/failure to keep payroll + accounting in the loop.

## Troubleshooting Tips

- **Mapping errors** – the script tells you which column is missing; fix the YAML or Workday output.
- **Imbalanced journal** – add a quick reconciliation step (sum debit/credit) before uploading.
- **SFTP auth failures** – confirm the NetSuite integration role has the `Web Services only` box unchecked and that the SSH key fingerprint matches.
- **NetSuite import stuck in Pending** – confirm your CSV import task is scheduled and that the file landed in the correct SFTP folder.

With this pipeline in place, running payroll becomes a repeatable: run Workday report → execute script → NetSuite picks up the journal automatically.
