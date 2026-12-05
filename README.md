# Business Records Desk

A desktop tool for small businesses to organize invoicing, expenses and supporting records and prepare exports for their accountant or tax adviser. India is the initial focus; US and UK invoicing and tax support are planned.

The app is a local, single-user project under development. It helps prepare records for an adviser, and does not submit tax returns. Review tax treatment and exports with a qualified adviser. The current build is a release candidate and has not yet completed its security and distribution checks.

## First steps

1. Open Settings and enter your business name, invoice prefix and the details you want to include on invoices. New workspaces start empty.
2. Add a client or upload a proposal and confirm the customer. Record expenses and attach supporting documents as needed.
3. Prepare an invoice draft, review its details and issue it only after checking it. Use Reports to prepare an accountant export and Settings to make a backup.
4. Optionally connect Google services from the desktop app. Each user creates and supplies their own Google Cloud OAuth desktop credentials. Read [Google setup](GOOGLE_SETUP.md) before connecting.

India is the first invoicing jurisdiction. The US calendar-year report is an export period, while US and UK tax and invoicing rules remain planned work.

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

Run the application through Electron, which protects its local service with a per-launch token. To build a macOS installer use `npm run desktop:dist`. Python must currently be installed separately. macOS signing, notarization and clean-install verification are pending. Windows and Linux releases will follow platform-specific testing.

Google access is optional. Gmail, Drive and Calendar require the corresponding APIs and a user-supplied Google OAuth desktop client. Source-based development can configure optional AI extraction with a provider key and model in a private `.env` file. Packaged-app AI key setup has not yet been verified. Never commit credentials. Local entry works without these services.

## Implemented workflow

Tests exercise financial-year invoice numbering, review and issue, supplied template validation, preserved issued PDFs and JSON, configurable tax and withholding information, partial payments, recurring drafts, proposal milestone review, expense entry, and accountant workpapers. Settings offers a local backup; the backup and restore scripts preserve database and referenced documents. Gmail draft and Drive functions have automated mocked integration tests; an actual account setup and end-to-end check are still required. Real-world results require human review.

## Data and backups

Desktop data is in the OS application-data folder under `Business Records Desk/data` (on macOS, `~/Library/Application Support/Business Records Desk/data`). Backups contain private information. To restore a backup into a new directory: `python3 scripts/restore_local.py BACKUP.zip NEW_DATA_DIRECTORY`. Do not overwrite existing data. Credentials are separate from the records backup and must be reconnected on a new device.

## Limitations and roadmap

See [release notes](RELEASE_NOTES.md) and [roadmap](ROADMAP.md). Confirm invoice and tax requirements with a qualified adviser. Run a security review before production use or public distribution.

For support, contact mumbaicatalyst@gmail.com. Please send security reports privately as described in [SECURITY.md](SECURITY.md).

## Contributing and license

See [contribution guidance](CONTRIBUTING.md), [third-party notices](THIRD_PARTY_NOTICES.md), and [MIT license](LICENSE). The candidate needs an owner review of third-party and template rights before publication.
