/**
 * fontCatalog.ts
 * Curated on-demand font catalog (single source of truth per AGENTS.md Section 3).
 *
 * Design mirrors the donor renderer's font architecture, scaled to a legally clean set:
 * every entry is an SIL Open Font License 1.1 or Apache-2.0 face with a pinned, immutable URL
 * and a pinned SHA-256 so downloads are verified before registration. Fonts are downloaded
 * on demand (like OCR/translation models) — nothing here bloats the extension package.
 *
 * Latin entries are gstatic woff2 subsets (400 weight, latin subset). CJK entries are full
 * TTFs pinned to a google/fonts commit because Google Fonts serves CJK as 93–124
 * unicode-range slices; the picker shows the real download size before fetching.
 */

/** One downloadable font entry in the catalog. */
export interface FontCatalogEntry {
  /** Stable identifier used in persisted selections (`font:<family>` values key off family). */
  readonly id: string;
  /** CSS family name the face registers under (also the persisted selection key). */
  readonly family: string;
  /** Display label for pickers. */
  readonly label: string;
  /** Versioned CDN URL (Google Fonts gstatic — immutable per version; CJK pinned to a google/fonts commit). */
  readonly url: string;
  /** Pinned SHA-256 of the served bytes; downloads are rejected on mismatch. */
  readonly sha256: string;
  /** Byte size shown in pickers before download. */
  readonly sizeBytes: number;
  /** License SPDX identifier; only clearly redistributable faces are admitted. `OFL` is SIL OFL 1.1. */
  readonly license: 'OFL' | 'Apache-2.0';
  /** UI grouping hint. */
  readonly category: 'dialogue' | 'handwriting' | 'display';
  /** Script coverage of the pinned file; CJK faces take priority for CJK text fit and paint. */
  readonly script: 'latin' | 'cjk';
}

/**
 * Curated comic-dialogue, handwriting, display, and CJK faces. Latin subsets are served by
 * gstatic; CJK faces are pinned full TTFs from google/fonts. Hashes are pinned from the served
 * bytes so a CDN change cannot silently alter typeset metrics (line breaks derive from font
 * metrics — see the font determinism devlog).
 */
export const FONT_CATALOG: readonly FontCatalogEntry[] = [
  {
    id: 'comic-neue', family: 'Comic Neue', label: 'Comic Neue', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/comicneue/v9/4UaHrEJDsxBrF37olUeD96rp5w.woff2',
    sha256: 'b7753f30f8bd4925cf48a2ffe936c52ff1f16fe441f8c0245acf046296ac590f', sizeBytes: 19572,
  },
  {
    id: 'bangers', family: 'Bangers', label: 'Bangers', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/bangers/v25/FeVQS0BTqb0h60ACH55Q2A.woff2',
    sha256: '04f54ff42ea2b8fc50b4259c29c60b1e05e606b769c2fb541c98624346c9767c', sizeBytes: 23528,
  },
  {
    id: 'luckiest-guy', family: 'Luckiest Guy', label: 'Luckiest Guy', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/luckiestguy/v25/_gP_1RrxsjcxVyin9l9n_j2hTd52.woff2',
    sha256: '3877b522181765adf66ba89bd68d288ecb9f2483b441baab3424646b0c7aaa0a', sizeBytes: 17360,
  },
  {
    id: 'shantell-sans', family: 'Shantell Sans', label: 'Shantell Sans', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/shantellsans/v13/FeUaS0pCoLIo-lcdY7kjvNoQqWVWB0qWpl29ajppTuUTu_kJKmHesPOL-maYi4xZeHCNQ09eBlmv2QcUzJ39-rAISYR8S1ixwv0.woff2',
    sha256: 'a8c243d16aee38b5d106791343c95e5e77d9ae7f5761d7d432de88e2904fa11f', sizeBytes: 47168,
  },
  {
    id: 'gochi-hand', family: 'Gochi Hand', label: 'Gochi Hand', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/gochihand/v27/hES06XlsOjtJsgCkx1Pkfon_-w.woff2',
    sha256: '8851738d8167bd0384db9dee1df6e5b5e2f9221e613e3466cdea19587a81d7b6', sizeBytes: 19908,
  },
  {
    id: 'schoolbell', family: 'Schoolbell', label: 'Schoolbell', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/schoolbell/v18/92zQtBZWOrcgoe-fgnJIZxUa6w.woff2',
    sha256: '9b308506b890f3b49de775d414f639dfd0a9c88dcc7944451292be56b57a4e77', sizeBytes: 21408,
  },
  {
    id: 'indie-flower', family: 'Indie Flower', label: 'Indie Flower', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/indieflower/v24/m8JVjfNVeKWVnh3QMuKkFcZVaUuH.woff2',
    sha256: 'cb57752edc96294323252e8d84fa25f975943b2ef3e87b2c984b15ca935d7657', sizeBytes: 19508,
  },
  {
    id: 'architects-daughter', family: 'Architects Daughter', label: 'Architects Daughter', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/architectsdaughter/v20/KtkxAKiDZI_td1Lkx62xHZHDtgO_Y-bvTYlg4w.woff2',
    sha256: '284a3c1856b253a681c180bf5328cae3b94d4aaab702f6385490ec4e1b449df3', sizeBytes: 13156,
  },
  {
    id: 'kalam', family: 'Kalam', label: 'Kalam', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/kalam/v18/YA9dr0Wd4kDdMthROCc.woff2',
    sha256: '954410601a823f37e219f7930b7446f86afa15621326a7078d56fb9c910135cb', sizeBytes: 22336,
  },
  {
    id: 'permanent-marker', family: 'Permanent Marker', label: 'Permanent Marker', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/permanentmarker/v16/Fh4uPib9Iyv2ucM6pGQMWimMp004La2Cfw.woff2',
    sha256: '4884fec2c73aa52a2461073c1b87d1ceb80f400520391b43f97ca7d3c39eeb24', sizeBytes: 29564,
  },
  {
    id: 'coming-soon', family: 'Coming Soon', label: 'Coming Soon', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/comingsoon/v20/qWcuB6mzpYL7AJ2VfdQR1t-VWDk.woff2',
    sha256: 'e975a6b393c298075c7b0a262fe46b0f1cb1a9f408cc3a48360a12d897364500', sizeBytes: 21432,
  },
  {
    id: 'caveat', family: 'Caveat', label: 'Caveat', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/caveat/v23/WnznHAc5bAfYB2QRah7pcpNvOx-pjfJ9eIWpYQ.woff2',
    sha256: 'd0b7b931b8980049327e8f8f9ac264617c8200b8422d62e886473d3d9527bad3', sizeBytes: 48836,
  },

  {
    id: 'comic-relief', family: 'Comic Relief', label: 'Comic Relief', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/comicrelief/v2/BCauqZkHrvL55SZ8uaEhHMYGWxhgLAguKw.woff2',
    sha256: 'ed9df0a2789a50a0575a563ca5b25800bb7424e1d593d98be3e0b3a13636c1fb', sizeBytes: 12212,
  },
  {
    id: 'balsamiq-sans', family: 'Balsamiq Sans', label: 'Balsamiq Sans', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/balsamiqsans/v15/P5sEzZiAbNrN8SB3lQQX7Pncwd4XIKVODzo.woff2',
    sha256: 'b56e29d52f7eedc8652a3f4169f73200dd5a5bc57d096a5e9e14b202a4db6a49', sizeBytes: 24868,
  },
  {
    id: 'patrick-hand', family: 'Patrick Hand', label: 'Patrick Hand', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/patrickhand/v25/LDI1apSQOAYtSuYWp8ZhfYe8XsLLubg58w.woff2',
    sha256: '42156e008dd5fc3000679ff4e9ba9cbd3f417b6317c6dcbe11a12e9c87a09b28', sizeBytes: 14224,
  },
  {
    id: 'pangolin', family: 'Pangolin', label: 'Pangolin', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/pangolin/v12/cY9GfjGcW0FPpi-tWMfN79z4i6BH.woff2',
    sha256: 'd46813126f01478ffce3c1eae2d2af07610eb5b16c14d234e032cf0dfb5cdcd7', sizeBytes: 38700,
  },
  {
    id: 'nunito', family: 'Nunito', label: 'Nunito', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/nunito/v32/XRXI3I6Li01BKofiOc5wtlZ2di8HDLshdTQ3j6zbXWjgeg.woff2',
    sha256: 'f13006d8d98974499a90d13e567600ab3fd9f6f9a65d34ef715516025ac3837d', sizeBytes: 16368,
  },
  {
    id: 'fredoka', family: 'Fredoka', label: 'Fredoka', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/fredoka/v17/X7nP4b87HvSqjb_WIi2yDCRwoQ_k7367_B-i2yQag0-mac3O8SL8EemKttxNbikt.woff2',
    sha256: '110ced7187e7f7dc6e73668f3271716ec1802e5ac77cd1fae5b074fc9d8007f9', sizeBytes: 16140,
  },
  {
    id: 'chewy', family: 'Chewy', label: 'Chewy', category: 'display', license: 'Apache-2.0', script: 'latin',
    url: 'https://fonts.gstatic.com/s/chewy/v18/uK_94ruUb-k-wn52KjI9OPec.woff2',
    sha256: 'cc67b3104c8098976c6a9e4275c54864e0628505086b5f01c8f231b9bdd4b0b2', sizeBytes: 17292,
  },
  {
    id: 'itim', family: 'Itim', label: 'Itim', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/itim/v16/0nknC9ziJOYe8ANAkOzaZwQ.woff2',
    sha256: '3f987d550902ca5e70efe1919a346e84b2dd870dfd47d2f81fd6c443b5d26094', sizeBytes: 30524,
  },
  {
    id: 'mali', family: 'Mali', label: 'Mali', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/mali/v13/N0ba2SRONuN4SC3ED35yKd4.woff2',
    sha256: '18a1427c60b2b0a137b9878292576dd27bc4e67544558805b56a5b2f14a6b5b2', sizeBytes: 18200,
  },
  {
    id: 'varela-round', family: 'Varela Round', label: 'Varela Round', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/varelaround/v21/w8gdH283Tvk__Lua32TysjIfp8uPLdshZg.woff2',
    sha256: '2051818aecd1dbbecbee6f2d8c029dbb6c94c22b0026c76b1170c63f932d3181', sizeBytes: 15884,
  },
  {
    id: 'quicksand', family: 'Quicksand', label: 'Quicksand', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/quicksand/v37/6xK-dSZaM9iE8KbpRA_LJ3z8mH9BOJvgkP8o58a-wjwxUD2GFw.woff2',
    sha256: 'efe3312147466e8433b9f538bc90fee49f3610559b2b2e71a525b294d7162604', sizeBytes: 15852,
  },
  {
    id: 'sniglet', family: 'Sniglet', label: 'Sniglet', category: 'dialogue', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/sniglet/v18/cIf9MaFLtkE3UjaJ9C6hYUsEkIo.woff2',
    sha256: '0838df2f63c97133d5cdfce8bef48054550bd74cc37ad47352ee50ffca8e1d4f', sizeBytes: 15900,
  },
  {
    id: 'amatic-sc', family: 'Amatic SC', label: 'Amatic SC', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/amaticsc/v28/TUZyzwprpvBS1izr_vOECuSfU5cP1Q.woff2',
    sha256: '1e70c7a210bb4237203578da9653fe49f74232fe59c22c3c4ec1ed6647b2bacc', sizeBytes: 19808,
  },
  {
    id: 'handlee', family: 'Handlee', label: 'Handlee', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/handlee/v20/-F6xfjBsISg9aMakPm3wowtKzig.woff2',
    sha256: '20aa0157bbf75c62bf2d864969e2632f87eb4630651ac8d720e8bc723019be63', sizeBytes: 16084,
  },
  {
    id: 'covered-by-your-grace', family: 'Covered By Your Grace', label: 'Covered By Your Grace', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/coveredbyyourgrace/v17/QGYwz-AZahWOJJI9kykWW9mD6opopoqXSOSEEQgsiaXVIw.woff2',
    sha256: '32de560386ab92ccaf8b89af4c80fab592ce5ed5c8234532d78febe97d790845', sizeBytes: 15708,
  },
  {
    id: 'neucha', family: 'Neucha', label: 'Neucha', category: 'handwriting', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/neucha/v18/q5uGsou0JOdh94bfvQltKRZUgQ.woff2',
    sha256: '02a1dbb6327c2600459b1769bac979d5644300645746b9021a2fcfb361cba577', sizeBytes: 11888,
  },
  {
    id: 'lilita-one', family: 'Lilita One', label: 'Lilita One', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/lilitaone/v17/i7dPIFZ9Zz-WBtRtedDbYEF8RXi4EwQ.woff2',
    sha256: '8d6cd0f298738a92ca9bf6e13f54a9191afd06ce04ea00ebbf24499c017191b7', sizeBytes: 10676,
  },
  {
    id: 'titan-one', family: 'Titan One', label: 'Titan One', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/titanone/v17/mFTzWbsGxbbS_J5cQcjClDgm-khykw.woff2',
    sha256: 'f5f3f60e9246f7e78242697ef18f1fa78467dc4135312208b693e33678e78c4c', sizeBytes: 10732,
  },
  {
    id: 'passion-one', family: 'Passion One', label: 'Passion One', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/passionone/v20/PbynFmL8HhTPqbjUzux3JEuR9lvC6poU.woff2',
    sha256: 'd55386bec0cc8d5dde65b4bae6a8b04cccbd3a4ebbe094bcb230cfb62d4b20b6', sizeBytes: 7516,
  },
  {
    id: 'righteous', family: 'Righteous', label: 'Righteous', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/righteous/v18/1cXxaUPXBpj2rGoU7C9WiHGFq8Kk1Q.woff2',
    sha256: '17bb3e21ead29ad20cb4e9ffbfa6eac5dbed184836ae13e5c14cbd6e85ddcce6', sizeBytes: 12136,
  },
  {
    id: 'gabarito', family: 'Gabarito', label: 'Gabarito', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/gabarito/v9/QGYwz_0dZAGKJJ4t3FFkc3Q8AkNP9Pj248KEEQgsiaPVIzHL.woff2',
    sha256: '1c3fb93b441bfdf51c26dbc8fee803b2df4aa845e3e7f35a3a284e9c41f75599', sizeBytes: 18128,
  },
  {
    id: 'caprasimo', family: 'Caprasimo', label: 'Caprasimo', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/caprasimo/v6/esDT31JQOPuXIUGBp72Ukp8DOJKuGA.woff2',
    sha256: '8be0594f223844d398b066640ab4303555978a8a72c6558ff769251007bd431a', sizeBytes: 20772,
  },
  {
    id: 'special-elite', family: 'Special Elite', label: 'Special Elite', category: 'display', license: 'Apache-2.0', script: 'latin',
    url: 'https://fonts.gstatic.com/s/specialelite/v20/XLYgIZbkc4JPUL5CVArUVL0ntnAOSFNuQsI.woff2',
    sha256: '3cf06771841c778db94dfc003a9239338613c07a9e8c8125d0641a1ba6e7977a', sizeBytes: 53040,
  },
  {
    id: 'creepster', family: 'Creepster', label: 'Creepster', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/creepster/v13/AlZy_zVUqJz4yMrniH4Rcn35fh4Dog.woff2',
    sha256: '6afd8405a83ad5351f23dd72e18491353acde2caf91b5aac0023942deb6cbe3a', sizeBytes: 28132,
  },
  {
    id: 'metal-mania', family: 'Metal Mania', label: 'Metal Mania', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/metalmania/v23/RWmMoKWb4e8kqMfBUdPFJdXFiaQoDmlr.woff2',
    sha256: '592d21a7056129a33beb14005b0a76f20ab14c4b42949ecf741720a58c7683a6', sizeBytes: 68844,
  },
  {
    id: 'pirata-one', family: 'Pirata One', label: 'Pirata One', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/pirataone/v23/I_urMpiDvgLdLh0fAtofhi-Orr3CZZ4.woff2',
    sha256: '37d289e4600f084545a6def9ca145a547fff4ce7ceca7847a08d598a23c8d6cb', sizeBytes: 8824,
  },
  {
    id: 'londrina-solid', family: 'Londrina Solid', label: 'Londrina Solid', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/londrinasolid/v19/flUhRq6sw40kQEJxWNgkLuudGfNeKBMet5Hg.woff2',
    sha256: '7c616d9a18c8f58930d0037cf9ac9228c0078adf02518f3cd99c40902214f5a1', sizeBytes: 21220,
  },
  {
    id: 'pixelify-sans', family: 'Pixelify Sans', label: 'Pixelify Sans', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/pixelifysans/v3/CHy2V-3HFUT7aC4iv1TxGDR9DHEserHN25py2TTp0E1fZZN4h1mWruk.woff2',
    sha256: 'e0abf68489dbb71bd83272f766d37ce71174a33110bb3b7323bb97292d4acff5', sizeBytes: 7604,
  },
  {
    id: 'vt323', family: 'VT323', label: 'VT323', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/vt323/v18/pxiKyp0ihIEF2isfFJXUdVNF.woff2',
    sha256: '043a60145af2ddbcd0a6452625cb0bfc4e18b222c76dcd1d4a0106715472faba', sizeBytes: 7192,
  },
  {
    id: 'share-tech-mono', family: 'Share Tech Mono', label: 'Share Tech Mono', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/sharetechmono/v16/J7aHnp1uDWRBEqV98dVQztYldFcLowEFA87Heg.woff2',
    sha256: '73b87eb7b02dfec4cb1ddfabad6e625d9c77b3c81015064420de88d8dd04816c', sizeBytes: 7408,
  },
  {
    id: 'orbitron', family: 'Orbitron', label: 'Orbitron', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/orbitron/v35/yMJMMIlzdpvBhQQL_SC3X9yhF25-T1nyGy6BoWgzfDAlp7lk.woff2',
    sha256: '67fe7ba5a64ba2463f080e38c054d6a6c02b41518ba700c29cd32ed766d2e658', sizeBytes: 6408,
  },
  {
    id: 'audiowide', family: 'Audiowide', label: 'Audiowide', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/audiowide/v22/l7gdbjpo0cum0ckerWCdlg_OMRlABg.woff2',
    sha256: '2da113c9964a66eeab098d816dd4c13af85d902a733a4df30493f454151b9180', sizeBytes: 13744,
  },
  {
    id: 'oxanium', family: 'Oxanium', label: 'Oxanium', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/oxanium/v21/RrQPboN_4yJ0JmiMUW7sIGjd1IA9G81JfkiLD3UZcr7wZYw.woff2',
    sha256: 'bcb84ab6db45aa2d4b00e63dd12a1f87e4de6f676424e56db225adc81cd7433e', sizeBytes: 7152,
  },
  {
    id: 'tektur', family: 'Tektur', label: 'Tektur', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/tektur/v6/XoHN2YHtS7q969kXCjzlV0aSkS_o8OacmTe0TYlYFot8TrwuVbtJacLZSHd1DqU.woff2',
    sha256: '7f0332f391da931fbc05853ab6fe529aeb4281b3c8cf0e3ee5de8c1afe6b8f9b', sizeBytes: 7376,
  },
  {
    id: 'goldman', family: 'Goldman', label: 'Goldman', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/goldman/v21/pe0uMIWbN4JFplR2HDVyB_24C94.woff2',
    sha256: '6810da31093e16b94b5de74e200d585dcef34040faa391b1e78b461f5a95ab4a', sizeBytes: 11456,
  },
  {
    id: 'unica-one', family: 'Unica One', label: 'Unica One', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/unicaone/v20/DPEuYwWHyAYGVTSmalsRcd3emkUrFQ.woff2',
    sha256: 'ea8212a6bdf71490553a8d58cfe122c28704648875179c07a07409541c17828f', sizeBytes: 8824,
  },
  {
    id: 'staatliches', family: 'Staatliches', label: 'Staatliches', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/staatliches/v15/HI_OiY8KO6hCsQSoAPmtMYebvpCfOMPT.woff2',
    sha256: '51f65317ecb30dafbf214a555e6bdeb0c80090f93f2ca000ada469952a903359', sizeBytes: 10752,
  },
  {
    id: 'bebas-neue', family: 'Bebas Neue', label: 'Bebas Neue', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/bebasneue/v16/JTUSjIg69CK48gW7PXoo9WlhyyTh89Y.woff2',
    sha256: '441b026df205d28954f61b6989c7bbd228c0adff42f746a266c6a5d89134bc34', sizeBytes: 8596,
  },
  {
    id: 'oswald', family: 'Oswald', label: 'Oswald', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/oswald/v57/TK3_WkUHHAIjg75cFRf3bXL8LICs1_FvsUZiZSSUhiCXAA.woff2',
    sha256: '093d83e32a9a866c91943ef373c72d6121095cfca29303f9fe665748c0d28753', sizeBytes: 12340,
  },
  {
    id: 'archivo-black', family: 'Archivo Black', label: 'Archivo Black', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/archivoblack/v23/HTxqL289NzCGg4MzN6KJ7eW6CYyF_jzx13E.woff2',
    sha256: '4eca2abdbbc1998c3a286e2e83a2256be5263ccb801aa93b00c64fea891efd3a', sizeBytes: 9792,
  },
  {
    id: 'comfortaa', family: 'Comfortaa', label: 'Comfortaa', category: 'display', license: 'OFL', script: 'latin',
    url: 'https://fonts.gstatic.com/s/comfortaa/v47/1Pt_g8LJRfWJmhDAuUsSQamb1W0lwk4S4WjMDrMfIB1Zyc61YA.woff2',
    sha256: 'b81f674a6522c434e46f22bd662494a46bed21271c75689f525839603b46812b', sizeBytes: 13632,
  },
  {
    id: 'klee-one', family: 'Klee One', label: 'Klee One', category: 'handwriting', license: 'OFL', script: 'cjk',
    url: 'https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/kleeone/KleeOne-Regular.ttf',
    sha256: 'bf4063f030cc2ae6adf0a11424a1888e5c0eb4438f1f6d02f52294af868e9b3a', sizeBytes: 8724204,
  },
  {
    id: 'zcool-kuaile', family: 'ZCOOL KuaiLe', label: 'ZCOOL KuaiLe', category: 'display', license: 'OFL', script: 'cjk',
    url: 'https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/zcoolkuaile/ZCOOLKuaiLe-Regular.ttf',
    sha256: '812a6fc1fe54b6d73a419245c32dfeba8aa33104d5be90d1cf6af082007cb71d', sizeBytes: 1514968,
  },
  {
    id: 'nanum-pen-script', family: 'Nanum Pen Script', label: 'Nanum Pen Script', category: 'handwriting', license: 'OFL', script: 'cjk',
    url: 'https://raw.githubusercontent.com/google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/nanumpenscript/NanumPenScript-Regular.ttf',
    sha256: '6f0d1ab29c7894010dc88831fb7a0a51edb79136e450344183de5b1a8b52bd43', sizeBytes: 3201664,
  },
];

/** @param family - CSS family name. @returns The catalog entry, or undefined when absent. */
export function findCatalogEntryByFamily(family: string): FontCatalogEntry | undefined {
  return FONT_CATALOG.find((entry) => entry.family === family);
}

/**
 * Reports whether a CSS family stack selects a CJK catalog face as its primary family.
 * Used by `fontSpec()` and `wrapTextContour()` so a selected CJK catalog family is measured
 * and painted with the same face instead of the system CJK stack.
 *
 * @param family - CSS font-family name or comma-separated stack.
 * @returns True when the first family token matches a CJK catalog entry.
 */
export function isCjkCatalogFamily(family: string): boolean {
  const first = family.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
  return FONT_CATALOG.some((entry) => entry.script === 'cjk' && entry.family === first);
}
