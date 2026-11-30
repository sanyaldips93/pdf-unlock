# PDF Unlock

Remove the password/encryption from a PDF entirely in the browser. Nothing is uploaded; there is no backend.

- Engine: [qpdf](https://github.com/qpdf/qpdf) 12.2 compiled to WebAssembly ([@neslinesli93/qpdf-wasm](https://www.npmjs.com/package/@neslinesli93/qpdf-wasm) 0.3.1, vendored in `vendor/`), run in a Web Worker that is terminated after every attempt.
- Owner-password-only PDFs (print/copy/edit restrictions) unlock without a password.
- If the PDF needs an open password and none or a wrong one is given, it stops immediately with a message. No retries.
- Appearance (colours, fonts incl. any Google Font, text size, weight, spacing, radius, borders, width) is set from **Customise** and saved in `localStorage`.

Static site: serve the folder as-is (GitHub Pages, Netlify, Vercel). Local: `python3 -m http.server` then open http://localhost:8000.
