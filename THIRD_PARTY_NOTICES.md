# Third-party license review

The Electron macOS app bundle includes `Contents/Resources/LICENSE.electron.txt` and `Contents/Resources/LICENSES.chromium.html`, which contain notices for Electron, Chromium and their bundled components. The project's MIT license does not change third-party licenses.

The npm development dependency metadata declares MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, Python-2.0, BlueOak-1.0.0, WTFPL, 0BSD and dual-license expressions. Development dependencies are used for building and testing, and are not included in the application archive. Optional Python PDF extraction uses pypdf, installed separately. Users may also install Tesseract or other OCR tools separately. Consult those projects for their licenses and notices.

The invoice template was supplied with the project. Its publication rights should be confirmed before a public release.
