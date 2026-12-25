# PDF Unlock

Remove the password/encryption from a PDF, or reduce its file size, entirely in the browser. Nothing is uploaded; there is no backend.

- Engine: [qpdf](https://github.com/qpdf/qpdf) 12.2 compiled to WebAssembly ([@neslinesli93/qpdf-wasm](https://www.npmjs.com/package/@neslinesli93/qpdf-wasm) 0.3.1, vendored in `vendor/`), run in a Web Worker that is terminated after every attempt.
- Owner-password-only PDFs (print/copy/edit restrictions) unlock without a password.
- If the PDF needs an open password and none or a wrong one is given, it stops immediately with a message. No retries.
- **Reduce PDF size**: the user picks 5–50% (limits in `REDUCE`, top of `app.js`). qpdf first repacks the file losslessly; if that is not enough, `reduce-worker.js` recompresses and downsizes images, searching for the quality that lands on the target. Vendored [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 swaps the images in. Text, fonts and vectors are never rasterised, so mostly-text PDFs may fall short of the target; the app then says how far it got. CMYK, 1-bit, indexed, JPEG 2000 and mask images are left as they are. Locked PDFs must be unlocked first.
- Appearance (colours, fonts incl. any Google Font, text size, weight, spacing, radius, borders, width) is set from **Customise**, which only an admin sees. Changes stay in that browser, including after logout. **Save for everyone** commits them to `look.js`, which every visitor loads.
- **Admin**: press **Log in** at the top right (or add `#admin` to the address) and enter `ADMIN_PASSWORD` (top of `app.js`). The password is in public code, so this hides the panel but is not real security.
- **GitHub key**: what actually protects the site's look. Use a fine-grained token limited to this repository with Contents: Read and write. It is kept in the admin's browser until **Log out**, and never belongs in the code.

Static site: serve the folder as-is (GitHub Pages, Netlify, Vercel). Local: `python3 -m http.server` then open http://localhost:8000.
