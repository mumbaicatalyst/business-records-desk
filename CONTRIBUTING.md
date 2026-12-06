# Contributing

Thanks for helping improve Business Records Desk. Bug reports, documentation, accessibility improvements and code are welcome. The project is an early preview, and India is the first implemented invoicing workflow.

## Before you begin

- Search the [open issues](https://github.com/mumbaicatalyst/business-records-desk/issues) before opening a new one. For substantial changes, open an issue first so the approach can be discussed.
- Use fictional data in issues, screenshots, tests and examples. Do not upload financial records, invoices, backups, credentials, account identifiers or private configuration.
- Report security problems privately using the contact in [SECURITY.md](SECURITY.md).

## Make a change

1. Fork the repository, clone your fork and create a branch for your change.
2. Install Node.js 24 or newer and Python 3.9 or newer, then run `npm ci`.
3. Make a focused change. For financial behavior, test rounding, posting and preservation of issued records where relevant.
4. Run `npm test` and `python3 -m unittest discover -s tests -p 'test_*.py'`. Run `npm run desktop` for an interface change.
5. Push your branch and open a pull request. Describe the problem, the change, how you tested it and any remaining limitations. Add synthetic screenshots for visible interface changes.

The automated tests also run on pull requests. Google integration tests use mocks and do not require credentials. Optional live integration testing must use a test account and controlled records.

Please follow the [code of conduct](CODE_OF_CONDUCT.md) in project spaces.
