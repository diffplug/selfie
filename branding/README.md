# Selfie branding

Brand marks for Selfie (`selfie.dev`, `app.selfie.dev`, and `selfie ui`).

| Asset | Use |
|---|---|
| [favicon.svg](favicon.svg) | Monochrome tilted-phone mark, 64 × 64 (adapts between Primer Ink `#1f2328` and `#f0f6fc`). Used as the browser tab favicon. |
| [logo-icon.svg](logo-icon.svg) | Elaborated robot-selfie phone mark, 64 × 64 (sky `#bfd9f0`, warm ceramic robot, blue forehead plate, yellow optical eyes). Used in the review header, site lockups, and touch icon. |
| [logo-icon-512.png](logo-icon-512.png) | 512 × 512 PNG export of `logo-icon.svg` on a white background, for social and account profile avatars. |

<img src="favicon.svg" alt="Selfie favicon" width="64" />
<img src="logo-icon.svg" alt="Selfie UI mark" width="120" />

Keep the SVGs as the editable originals and preserve each asset's aspect ratio.
The review UI imports `logo-icon.svg` for its header and links `favicon.svg` for
the browser tab; Vite emits the favicon under a hashed URL and inlines the mark,
which is under its 4 KiB limit, as a `data:` URI.
