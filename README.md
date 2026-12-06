# Business Records Desk

A desktop tool for small businesses to organize invoicing, expenses and supporting records and prepare exports for their accountant or tax adviser. India is the initial focus; US and UK invoicing and tax support are planned.

The app is a local, single-user project under development. It helps prepare records for an adviser, and does not submit tax returns. Review tax treatment and exports with a qualified adviser. This is an early preview with known limitations described in the release notes.

## See how it works

The screenshots use fictional businesses and transactions. They show the current interface with an example dataset.

### Overview

See invoiced revenue, operating expenses and outstanding amounts for a selected period. The attention list highlights drafts and unpaid bills that need review.

![Overview with example revenue, expenses and items needing attention](docs/screenshots/overview.png)

### Invoices and collections

Create and review drafts, record payments and withholding, and see the remaining balance. The example shows a draft and a partially paid invoice.

![Invoice list showing a draft and a partially paid invoice](docs/screenshots/invoices.png)

### Reports and accountant handoff

Review revenue and expenses, then export transaction, ledger and client-allocation CSVs or accountant workpapers for an Indian financial year or a US calendar year. Exports should be reviewed with your adviser.

![Reports showing financial summaries and accountant export options](docs/screenshots/reports.png)

## Download the macOS preview

Download the Apple Silicon disk image from the [preview release](https://github.com/mumbaicatalyst/business-records-desk/releases/tag/v0.3.0-preview.1). Open the disk image and copy Business Records Desk to Applications. Python 3 is required separately for extraction and backup functions. The preview is unsigned and not notarized, so macOS may warn or prevent it from opening. Windows, Linux and Intel Mac builds have not been verified.

## First steps

1. Open Settings and enter your business name, invoice prefix and the details you want to include on invoices. New workspaces start empty.
2. Add a client or upload a proposal and confirm the customer. Record expenses and attach supporting documents as needed.
3. Prepare an invoice draft, review its details and issue it only after checking it. Use Reports to prepare an accountant export and Settings to make a backup.
4. Optionally connect Google services from the desktop app. Each user creates and supplies their own Google Cloud OAuth desktop credentials. Read [Google setup](GOOGLE_SETUP.md) before connecting.

India is the first invoicing jurisdiction. The US calendar-year report is an export period, while US and UK tax and invoicing rules remain planned work.

## What you need

For local use, install the desktop app and Python 3, then enter your business details in Settings. You can add clients, invoices, expenses and documents and prepare accountant exports without connecting Google or adding an AI API key. Python supports local document extraction and backups. Optional PDF text extraction also uses the separately installed `pypdf` package.

| Optional connection | What it enables | What you provide |
| --- | --- | --- |
| Gmail drafts | Prepare an invoice email with the PDF attached for your review. | A Google Cloud desktop OAuth client and Gmail permission. |
| Gmail invoice collection | Retrieve supported vendor attachments for review in Documents. | The same OAuth setup, Gmail read permission and a Gmail label. |
| Google Drive | Save invoice and contract files, or create a Drive backup. | The same OAuth setup and Drive permission. |
| Google Calendar | Add invoice due-date reminders. | The same OAuth setup and Calendar permission. |
| AI extraction in source development | Request an optional extraction from a supported AI provider. | Your own provider key and model in a private `.env` file. Packaged-app configuration remains unverified. |

Connect only the services you want to use. The [Google setup guide](GOOGLE_SETUP.md) explains how to create a desktop OAuth client, select permissions and connect an account. Live Google behavior still requires end-to-end verification.

## Setup and development

Install Node.js 24 or newer and Python 3.9 or newer. From the project directory:

```sh
npm ci
python3 -m pip install -r scripts/requirements.txt # optional PDF text extraction
npm test
python3 -m unittest discover -s tests -p 'test_*.py'
npm run desktop
```

Optional offline proposal-import security checks use a separately installed Promptfoo CLI. From the project directory run `promptfoo eval -c security-tests/promptfooconfig.yaml --no-progress-bar --no-write`. The cases use synthetic HTML and run the local parser without contacting an AI provider.

Run the application through Electron, which protects its local service with a per-launch token. To build a macOS installer use `npm run desktop:dist`. Python must currently be installed separately. The unsigned Apple Silicon build was opened from a copied disk-image app with an empty test profile on one Mac. Signing, notarization and broader clean-system testing remain open. Windows and Linux releases will follow platform-specific testing.

Google access is optional. Gmail, Drive and Calendar require the corresponding APIs and a user-supplied Google OAuth desktop client. Source-based development can configure optional AI extraction with a provider key and model in a private `.env` file. Packaged-app AI key setup has not yet been verified. Never commit credentials. Local entry works without these services.

## Implemented workflow

Tests exercise financial-year invoice numbering, review and issue, supplied template validation, preserved issued PDFs and JSON, configurable tax and withholding information, partial payments, recurring drafts, proposal milestone review, expense entry, and accountant workpapers. Settings offers a local backup; the backup and restore scripts preserve database and referenced documents. Gmail draft and Drive functions have automated mocked integration tests; an actual account setup and end-to-end check are still required. Real-world results require human review.

## Data and backups

Desktop data is in the OS application-data folder under `Business Records Desk/data` (on macOS, `~/Library/Application Support/Business Records Desk/data`). Backups contain private information. To restore a backup into a new directory: `python3 scripts/restore_local.py BACKUP.zip NEW_DATA_DIRECTORY`. Do not overwrite existing data. Credentials are separate from the records backup and must be reconnected on a new device.

## Limitations and roadmap

See [release notes](RELEASE_NOTES.md) and [roadmap](ROADMAP.md). Confirm invoice and tax requirements with a qualified adviser. Run a security review before production use or public distribution.

For support, contact mumbaicatalyst@gmail.com. Please send security reports privately as described in [SECURITY.md](SECURITY.md).

Found a bug or have an idea? [Open an issue](https://github.com/mumbaicatalyst/business-records-desk/issues/new/choose). Code contributions and documentation improvements are welcome. Start with the [contribution guide](CONTRIBUTING.md) and the [open issues](https://github.com/mumbaicatalyst/business-records-desk/issues).

## Contributing and license

See [contribution guidance](CONTRIBUTING.md), [third-party notices](THIRD_PARTY_NOTICES.md), and [MIT license](LICENSE). The public preview includes a supplied invoice template whose redistribution rights are still being reviewed.
