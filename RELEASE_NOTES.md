# Preview release notes

This candidate provides a local desktop workspace for invoice review and financial-year numbering, payment and withholding recording, supporting documents and accountant exports. Automated tests exercise these flows, backup creation and mocked Google integrations.

An unsigned Apple Silicon macOS test image has been built and opened using an isolated empty profile. macOS signing and notarization are not available for this preview, so macOS may block or warn about opening it. Python 3 must be installed separately for extraction and backup functions.

Google integration is optional and has automated mocked tests. Live Gmail and Drive verification is pending. The full automated attack/defender workflow did not complete because its runner needs a compatible Promptfoo configuration, although focused local adversarial checks were run. The cleanup tool reports existing lint findings. Review invoice and tax treatment with your adviser. Windows and Linux packages are planned after platform testing.
