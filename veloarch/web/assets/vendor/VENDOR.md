# Third-party front-end files

The web UI has no build step and loads nothing from a CDN: the libraries below are served from this folder.
They are unmodified upstream release files. To upgrade one, replace the file with the new upstream release,
update its row (version, URL, SHA-256) and check the UI in both themes.

| File | Package | Version | Licence | Upstream source | SHA-256 |
|---|---|---|---|---|---|
| `preact-htm-standalone.module.js` | htm, standalone build with Preact 10 and its hooks bundled (ES module) | htm 3.1.1 | Apache-2.0 (htm), MIT (Preact) | https://cdn.jsdelivr.net/npm/htm@3.1.1/preact/standalone.module.js | `72284e8e9079c87817145df1110f74e8a2aa040b2fc384922e18dfcb46fc1fd7` |
| `echarts.min.js` | Apache ECharts (bundles ZRender 5.6.0) | 5.5.1 | Apache-2.0 | https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js | `e84270bd0cd5bdf60fefc26d00c2a391cb2e81f4d26a7a9ee16185a54773a3cf` |
| `LICENSE-htm` | licence of htm | 3.1.1 | Apache-2.0 | https://cdn.jsdelivr.net/npm/htm@3.1.1/LICENSE | `740725f7252e750af735d0028cc534970772f513331e9f68150fede8fb3ce00f` |
| `LICENSE-preact` | licence of Preact | 10.x | MIT | https://github.com/preactjs/preact/blob/main/LICENSE | `1fe6958409c8c257a70c587a18b6f7f412b179b456630790d30b2ec9a8e4b7d4` |
| `LICENSE-echarts` | licence of Apache ECharts | 5.5.1 | Apache-2.0 | https://cdn.jsdelivr.net/npm/echarts@5.5.1/LICENSE | `634293835b43a6dd2094fa39182a3d9a6b9ca43b7fdb9ac354e8037af2a3093a` |
| `NOTICE-echarts` | notice of Apache ECharts | 5.5.1 | Apache-2.0 | https://cdn.jsdelivr.net/npm/echarts@5.5.1/NOTICE | `fa99ac3af859d0e13166906dc53a73ad34a08898da7e8ae83407275496e9e30c` |

## Icons

`../icons/icons.svg` is generated, not downloaded: `python scripts/build_icons.py` copies the Lucide icons the
JavaScript uses from the full sprite in `third_party/lucide/` (lucide-static 1.79.0, `sprite.svg`, SHA-256
`2ce8887935d42189158f1cf2498f02c60a05181b2d3e1a3189f290ace06b8503`, ISC licence with the MIT notice for icons
derived from Feather, both in `third_party/lucide/LICENSE`). The generated file carries the licence text.

## Verifying

    cd veloarch/web/assets/vendor && shasum -a 256 *.js LICENSE-* NOTICE-*
