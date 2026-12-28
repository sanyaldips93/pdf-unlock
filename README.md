# pdfops

Remove the password/encryption from a PDF, reduce its file size, merge several PDFs into one, or turn images into a PDF, entirely in the browser. Nothing is uploaded; there is no backend.

- The home page lists every action; each opens on its own page (`#/unlock`, `#/reduce`, `#/merge`, `#/images`). All pages live in `index.html`, and the router is in `app.js`.
- Engine: [qpdf](https://github.com/qpdf/qpdf) 12.2 compiled to WebAssembly ([@neslinesli93/qpdf-wasm](https://www.npmjs.com/package/@neslinesli93/qpdf-wasm) 0.3.1, vendored in `vendor/`), run in a Web Worker that is terminated after every attempt.
- Limits, because all the work happens in the visitor's memory: files up to 50 MB (`MAX_FILE_MB`, top of `app.js`; for a merge or images, all the files together), one job at a time, and a Cancel button that stops the running job. Reduce leaves images over 100 megapixels as they are (`MAX_IMAGE_PIXELS` in `reduce-worker.js`).
- Owner-password-only PDFs (print/copy/edit restrictions) unlock without a password.
- If the PDF needs an open password and none or a wrong one is given, it stops immediately with a message. No retries.
- **Reduce PDF size**: the user picks 5–50% (limits in `REDUCE`, top of `app.js`). qpdf first repacks the file losslessly; if that is not enough, `reduce-worker.js` recompresses and downsizes images, searching for the quality that lands on the target. Vendored [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 swaps the images in. Text, fonts and vectors are never rasterised, so mostly-text PDFs may fall short of the target; the app then says how far it got. CMYK, 1-bit, indexed, JPEG 2000 and mask images are left as they are. Locked PDFs must be unlocked first.
- **Merge PDFs**: qpdf joins two or more files in the listed order (`merge-worker.js`). Form fields and links to pages are kept; bookmarks are not. Files that need a password must be unlocked first; printing and editing restrictions are dropped.
- **Images to PDF**: JPG, JPEG and PNG images, one per page in the listed order (`images-worker.js`, using pdf-lib). Picture data is copied in without re-encoding, so no quality is lost. Each page has its image's shape, at 96 pixels an inch, with the short side at most A4 width. Photos are turned upright from their EXIF data, colour profiles are kept, and other metadata (such as location) is left out. PNGs with transparency are limited to 100 megapixels.
- Appearance (colours, fonts incl. any Google Font, text size, weight, spacing, radius, borders, width) is set from **Customise**, which only an admin sees. Visitors always get the default look.
- **Admin**: press **Log in** at the top right (or add `#admin` to the address) and enter `ADMIN_PASSWORD` (top of `app.js`). The look is saved in that browser's `localStorage` and shows there until **Log out**. The password is in public code, so this hides the panel but is not real security.

Static site: serve the folder as-is (GitHub Pages, Netlify, Vercel). Local: `python3 -m http.server` then open http://localhost:8000.
