# Third-party notices

HTML 3D CAD itself is distributed under the MIT License (see [`LICENSE`](LICENSE)).
The following third-party components are used by, or bundled into, the application.
They remain under their own licenses; the MIT License of this project does not
override those terms.

## Runtime / bundled components

| Component | Version | License | Copyright / License text |
| --- | --- | --- | --- |
| [three.js](https://github.com/mrdoob/three.js) | 0.188.0 | MIT | © 2010-2026 three.js authors — [`licenses/three-LICENSE.txt`](licenses/three-LICENSE.txt) |
| [dxf-parser](https://github.com/gdsestimating/dxf-parser) | 1.1.2 | MIT | GDS Storefront Estimating / contributors — [`licenses/dxf-parser-LICENSE.txt`](licenses/dxf-parser-LICENSE.txt) |
| [opencascade.js](https://github.com/donalffons/opencascade.js) | 1.1.1 | LGPL-2.1-only | opencascade.js and Open CASCADE Technology (OCCT) — full LGPL 2.1 text in [`THIRD_PARTY_NOTICES-opencascade.js.txt`](THIRD_PARTY_NOTICES-opencascade.js.txt) |

### Open CASCADE Technology (OCCT) / opencascade.js

The optional B-rep features (boolean operations, fillet, chamfer, STEP export)
use the WebAssembly build of Open CASCADE Technology provided by
`opencascade.js` 1.1.1. OCCT is licensed under **LGPL 2.1 with the Open CASCADE
exception**; `opencascade.js` is LGPL-2.1-only. The complete LGPL 2.1 license
text shipped with `opencascade.js` is included in
[`THIRD_PARTY_NOTICES-opencascade.js.txt`](THIRD_PARTY_NOTICES-opencascade.js.txt).

The single-file HTML build embeds the unmodified `opencascade.wasm.wasm`
distributed by the `opencascade.js` npm package. The external-WASM build ships
the same unmodified file as `opencascade.wasm`. OCCT/opencascade.js source is
available at:

- <https://github.com/Open-Cascade-SAS/OCCT>
- <https://github.com/donalffons/opencascade.js>

## Build / development tooling (not bundled in the browser app)

| Component | Version | License | License text |
| --- | --- | --- | --- |
| [esbuild](https://github.com/evanw/esbuild) | 0.28.2 | MIT | [`licenses/esbuild-LICENSE.txt`](licenses/esbuild-LICENSE.txt) |
| [TypeScript](https://github.com/microsoft/TypeScript) | 5.9.3 | Apache-2.0 | [`licenses/typescript-LICENSE.txt`](licenses/typescript-LICENSE.txt) |

## Generated distribution notes

- `html3dcad-single-<tag>.html` includes a license comment with the MIT notice
  for this project and the third-party summary above.
- `html3dcad-external-<tag>.zip` includes `LICENSE`, `THIRD_PARTY_NOTICES.md`,
  `THIRD_PARTY_NOTICES-opencascade.js.txt`, and the `licenses/` directory.
