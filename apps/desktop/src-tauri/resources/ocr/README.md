# OCR resources

The release build stages Tesseract 5.5.6 as a separate executable, together with the English, Portuguese and French models from the pinned tessdata_fast revision in `third-party/ocr-models.json`. The models and licence notices are verified before packaging. PDFium supplies rendered page pixels to the executable.
