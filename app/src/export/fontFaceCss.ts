// app/src/export/fontFaceCss.ts
//
// The face LIST and its serialisation, with no asset imports of any kind — which is the whole
// point of the file. The two embedders that use it obtain font bytes by incompatible means (Vite
// `?inline` in the browser build, Bun import attributes in the compiled cli binary) and neither
// can import the other's module. Keeping the shared half here means the two paths cannot drift in
// which weights they declare or how they are written out, only in how the bytes are fetched.
export interface DocFace {
    family: string
    style: 'normal' | 'italic'
    /** A single weight, or a variable font axis range like '400 700'. */
    weight: number | string
    /** The font file's name without its extension: what each embedder looks its bytes up by. */
    file: string
    /** The CSS `unicode-range` the file covers, for a family split into one file per script. */
    range?: string
    /** The `@font-face` metric overrides that give a face its cell width, x-height and line box. */
    sizeAdjust?: string
    ascentOverride?: string
    descentOverride?: string
    lineGapOverride?: string
    /** The `font-feature-settings` the face is declared with. */
    features?: string
    /** An already-inlined `data:` URI, never a path. */
    src: string
}

/** The `unicode-range` of each script file, as the @fontsource packages declare them (the two serifs
 *  agree; `fontFaceCss.test.ts` compares them). `math` and `symbols` are Lora's alone. */
const RANGES = {
    'cyrillic-ext': 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F',
    cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
    math: 'U+0302-0303,U+0305,U+0307-0308,U+0310,U+0312,U+0315,U+031A,U+0326-0327,U+032C,U+032F-0330,U+0332-0333,U+0338,U+033A,U+0346,U+034D,U+0391-03A1,U+03A3-03A9,U+03B1-03C9,U+03D1,U+03D5-03D6,U+03F0-03F1,U+03F4-03F5,U+2016-2017,U+2034-2038,U+203C,U+2040,U+2043,U+2047,U+2050,U+2057,U+205F,U+2070-2071,U+2074-208E,U+2090-209C,U+20D0-20DC,U+20E1,U+20E5-20EF,U+2100-2112,U+2114-2115,U+2117-2121,U+2123-214F,U+2190,U+2192,U+2194-21AE,U+21B0-21E5,U+21F1-21F2,U+21F4-2211,U+2213-2214,U+2216-22FF,U+2308-230B,U+2310,U+2319,U+231C-2321,U+2336-237A,U+237C,U+2395,U+239B-23B7,U+23D0,U+23DC-23E1,U+2474-2475,U+25AF,U+25B3,U+25B7,U+25BD,U+25C1,U+25CA,U+25CC,U+25FB,U+266D-266F,U+27C0-27FF,U+2900-2AFF,U+2B0E-2B11,U+2B30-2B4C,U+2BFE,U+3030,U+FF5B,U+FF5D,U+1D400-1D7FF,U+1EE00-1EEFF',
    symbols: 'U+0001-000C,U+000E-001F,U+007F-009F,U+20DD-20E0,U+20E2-20E4,U+2150-218F,U+2190,U+2192,U+2194-2199,U+21AF,U+21E6-21F0,U+21F3,U+2218-2219,U+2299,U+22C4-22C6,U+2300-243F,U+2440-244A,U+2460-24FF,U+25A0-27BF,U+2800-28FF,U+2921-2922,U+2981,U+29BF,U+29EB,U+2B00-2BFF,U+4DC0-4DFF,U+FFF9-FFFB,U+10140-1018E,U+10190-1019C,U+101A0,U+101D0-101FD,U+102E0-102FB,U+10E60-10E7E,U+1D2C0-1D2D3,U+1D2E0-1D37F,U+1F000-1F0FF,U+1F100-1F1AD,U+1F1E6-1F1FF,U+1F30D-1F30F,U+1F315,U+1F31C,U+1F31E,U+1F320-1F32C,U+1F336,U+1F378,U+1F37D,U+1F382,U+1F393-1F39F,U+1F3A7-1F3A8,U+1F3AC-1F3AF,U+1F3C2,U+1F3C4-1F3C6,U+1F3CA-1F3CE,U+1F3D4-1F3E0,U+1F3ED,U+1F3F1-1F3F3,U+1F3F5-1F3F7,U+1F408,U+1F415,U+1F41F,U+1F426,U+1F43F,U+1F441-1F442,U+1F444,U+1F446-1F449,U+1F44C-1F44E,U+1F453,U+1F46A,U+1F47D,U+1F4A3,U+1F4B0,U+1F4B3,U+1F4B9,U+1F4BB,U+1F4BF,U+1F4C8-1F4CB,U+1F4D6,U+1F4DA,U+1F4DF,U+1F4E3-1F4E6,U+1F4EA-1F4ED,U+1F4F7,U+1F4F9-1F4FB,U+1F4FD-1F4FE,U+1F503,U+1F507-1F50B,U+1F50D,U+1F512-1F513,U+1F53E-1F54A,U+1F54F-1F5FA,U+1F610,U+1F650-1F67F,U+1F687,U+1F68D,U+1F691,U+1F694,U+1F698,U+1F6AD,U+1F6B2,U+1F6B9-1F6BA,U+1F6BC,U+1F6C6-1F6CF,U+1F6D3-1F6D7,U+1F6E0-1F6EA,U+1F6F0-1F6F3,U+1F6F7-1F6FC,U+1F700-1F7FF,U+1F800-1F80B,U+1F810-1F847,U+1F850-1F859,U+1F860-1F887,U+1F890-1F8AD,U+1F8B0-1F8BB,U+1F8C0-1F8C1,U+1F900-1F90B,U+1F93B,U+1F946,U+1F984,U+1F996,U+1F9E9,U+1FA00-1FA6F,U+1FA70-1FA7C,U+1FA80-1FA89,U+1FA8F-1FAC6,U+1FACE-1FADC,U+1FADF-1FAE9,U+1FAF0-1FAF8,U+1FB00-1FBFF',
    vietnamese: 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
    latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
}
type Script = keyof typeof RANGES
const LORA_SCRIPTS = Object.keys(RANGES) as Script[]
const PLEX_SCRIPTS = LORA_SCRIPTS.filter(s => s !== 'math' && s !== 'symbols')

const STYLES = ['normal', 'italic'] as const

/** A mono's joined fi takes two cells and loses its dot: its face has ligatures off. */
const NO_LIGATURES = "'liga' 0, 'clig' 0, 'dlig' 0, 'calt' 0"

/** The `unicode-range` of each vendored file, the catch-all files first so a later file wins. */
const VENDORED_RANGES: Record<string, Record<string, string>> = {
    'chivo-mono': {
        extra: 'U+2CD-3C0,U+2010-2265,U+25CA,U+27E8-27E9,U+FB01-FB02',
        'latin-ext': 'U+D,U+20,U+A0,U+100-130,U+132-151,U+154-17F,U+18F,U+191-192,U+197,U+19D,U+1A0-1A1,U+1AF-1B0,U+1C4-1DC,U+1E4-1E7,U+1EA-1EB,U+1FA-21B,U+22A-22D,U+230-233,U+237,U+244,U+259,U+268,U+26A,U+272,U+289,U+2B9-2BA,U+2BC,U+2C7,U+2C9,U+2DD,U+300-301,U+303-304,U+308-309,U+323,U+1E24-1E25,U+1E62-1E63,U+1E6C-1E6D,U+1E80-1E85,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A3-20A4,U+20A6-20A7,U+20A9,U+20AB,U+20AD,U+20B1-20B2,U+20B5,U+20B9-20BA,U+20BC-20BD,U+2113',
        vietnamese: 'U+D,U+20,U+A0,U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+306,U+308-309,U+31B,U+323,U+1EA0-1EF9,U+20AB',
        latin: 'U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+1D5-1D8,U+1DB-1DC,U+1FA-1FB,U+22A-22D,U+2BC,U+2C6,U+2DA,U+2DC,U+300-304,U+308-30A,U+323,U+1EA0-1EA1,U+1EA4-1EAD,U+1EB8-1EB9,U+1EBE-1EC7,U+1ECC-1ECD,U+1ED0-1ED9,U+2009,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2212,U+2215,U+FEFF',
    },
    'anonymous-pro': {
        extra: 'U+2D8-2DB,U+2015-2713,U+E000-E007,U+F6C3,U+F8FF-F900,U+FB01-FB02',
        cyrillic: 'U+0,U+D,U+20,U+A0,U+401-40C,U+40E-44F,U+451-45C,U+45E-45F,U+490-491,U+2116',
        greek: 'U+0,U+D,U+20,U+A0,U+384-386,U+388-38A,U+38C,U+38E-3A1,U+3A3-3CE',
        'latin-ext': 'U+0,U+D,U+20,U+A0,U+100-130,U+132-151,U+154-17F,U+192,U+1FC-1FF,U+218-21B,U+2C7,U+2DD,U+1E02-1E03,U+1E0A-1E0B,U+1E1E-1E1F,U+1E40-1E41,U+1E56-1E57,U+1E60-1E61,U+1E6A-1E6B,U+1E80-1E85,U+1EF2-1EF3,U+2020',
        latin: 'U+0,U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+2C6,U+2DA,U+2DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2122,U+2212',
    },
    'ibm-plex-mono': {
        extra: 'U+2D8-3C0,U+E3F,U+2021-2265,U+25CA-274C,U+2B0E-2B11,U+F6D7-F6D8,U+FB01-FB02',
        symbols2: 'U+0-A0,U+2500-259F',
        'cyrillic-ext': 'U+0,U+D,U+20,U+A0,U+472-473,U+492-49D,U+4A0-4A5,U+4AA-4AB,U+4AE-4AF,U+4B2-4B3,U+4B6-4BB,U+4C0-4C2,U+4CF-4D9,U+4DC-4DF,U+4E2-4E9,U+4EE-4F5,U+4F8-4F9,U+20B4',
        cyrillic: 'U+0,U+D,U+20,U+A0,U+301,U+400-45F,U+490-491,U+4B0-4B1,U+2116',
        'latin-ext': 'U+0,U+D,U+20,U+A0,U+100-130,U+132-151,U+154-17F,U+18F,U+192,U+1A0-1A1,U+1AF-1B0,U+1CD-1DC,U+1FA-1FF,U+218-21B,U+237,U+259,U+2BC,U+2C7,U+2DD,U+300-301,U+303-304,U+308-309,U+323,U+1E80-1E85,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A4,U+20A6,U+20A8-20AB,U+20AD-20AE,U+20B1-20B2,U+20B4-20B5,U+20B8-20BA,U+20BD,U+20BF,U+2113',
        vietnamese: 'U+0,U+D,U+20,U+A0,U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+306,U+308-309,U+31B,U+323,U+1EA0-1EF9,U+20AB',
        latin: 'U+0,U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+1D5-1D8,U+1DB-1DC,U+1FA-1FB,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+300-304,U+308-30A,U+323,U+1EA0-1EA1,U+1EA4-1EAD,U+1EB8-1EB9,U+1EBE-1EC7,U+1ECC-1ECD,U+1ED0-1ED9,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215',
    },
    'azeret-mono': {
        extra: 'U+2D8-3C0,U+E3F,U+2011-2265,U+25CA-25CF,U+FB01-FB02',
        'latin-ext': 'U+0,U+D,U+20,U+A0,U+100-130,U+132-148,U+14A-151,U+154-17E,U+192,U+1FA-1FF,U+218-21B,U+237,U+2C7,U+2DD,U+300-301,U+303-304,U+308,U+1E80-1E85,U+1E9E,U+1EF2-1EF3,U+2020,U+20BF,U+2113',
        latin: 'U+0,U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+1FA-1FB,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308,U+30A,U+2009,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF',
    },
    'monaspace-krypton': {
        extra: 'U+100-4EF,U+E3F,U+1D2C-2E18,U+A7F2-A7F4,U+AB53,U+E0A0-E133,U+EE00-EE05,U+FE61-FF5D,U+107B2,U+1D538-1D55C,U+1D7D9,U+1F10D-1F86F,U+1FBF0-1FBF9',
        cyrillic: 'U+20,U+A0,U+301,U+400-45F,U+490-491,U+4B0-4B1,U+2116',
        greek: 'U+20,U+A0,U+374-375,U+37E,U+384-38A,U+38C,U+38E-3A1,U+3A3-3D0,U+3D5,U+3D7,U+3F4-3F5',
        latin: 'U+20-7E,U+A0-FF,U+131,U+152-153,U+2BC,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308-309,U+323,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212',
    },
    'monaspace-radon': {
        extra: 'U+100-4EF,U+E3F,U+1D2C-2E18,U+A7F2-A7F4,U+AB53,U+E0A0-E133,U+EE00-EE05,U+FE61-FF5D,U+107B2,U+1D538-1D55C,U+1D7D9,U+1F10D-1F86F,U+1FBF0-1FBF9',
        cyrillic: 'U+20,U+A0,U+301,U+400-45F,U+490-491,U+4B0-4B1,U+2116',
        greek: 'U+20,U+A0,U+374-375,U+37E,U+384-38A,U+38C,U+38E-3A1,U+3A3-3D0,U+3D5,U+3D7,U+3F4-3F5',
        latin: 'U+20-7E,U+A0-FF,U+131,U+152-153,U+2BC,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308-309,U+323,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212',
    },
    'brygada-1918': {
        extra: 'U+2D8-337,U+2007-2265,U+25CA-27E9,U+AB53,U+FB01-FB02,U+1D11E',
        'cyrillic-ext': 'U+D,U+20,U+A0,U+472-475,U+492-493,U+496-497,U+49A-49B,U+4A2-4A3,U+4AE-4AF,U+4B2-4B3,U+4B6-4B7,U+4BA-4BB,U+4C0,U+4CF,U+4D8-4D9,U+4E2-4E3,U+4E8-4E9,U+4EE-4EF',
        cyrillic: 'U+D,U+20,U+A0,U+301,U+400-45F,U+490-491,U+4B0-4B1,U+2116',
        greek: 'U+D,U+20,U+A0,U+37E,U+384-38A,U+38C,U+38E-3A1,U+3A3-3CE',
        'latin-ext': 'U+D,U+20,U+A0,U+100-130,U+134-148,U+14A-151,U+154-17E,U+188,U+18F,U+192,U+199,U+1A0-1A1,U+1A5,U+1AD,U+1AF-1B0,U+1C0-1DC,U+1E6-1E7,U+1EA-1EB,U+1FA-21B,U+22A-22D,U+230-233,U+237,U+250-268,U+26A-276,U+278-27B,U+27D-27E,U+280-284,U+288-292,U+294-295,U+298-299,U+29B-2AD,U+2B0,U+2B2,U+2B7,U+2B9-2BA,U+2BC,U+2BE-2BF,U+2C7-2CC,U+2DD,U+2E1,U+300-301,U+303-304,U+308-309,U+323,U+1D1B,U+1D6C-1D76,U+1E08-1E09,U+1E0C-1E0F,U+1E14-1E17,U+1E1C-1E1D,U+1E20-1E21,U+1E24-1E25,U+1E2A-1E2B,U+1E2E-1E2F,U+1E36-1E37,U+1E3A-1E3B,U+1E42-1E49,U+1E4C-1E53,U+1E5A-1E5B,U+1E5E-1E69,U+1E6C-1E6F,U+1E78-1E7B,U+1E80-1E85,U+1E8E-1E8F,U+1E92-1E93,U+1E97,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A3-20A4,U+20A6-20A7,U+20A9,U+20AB,U+20AD,U+20B1-20B2,U+20B5,U+20B9-20BA,U+20BC-20BD,U+2113',
        vietnamese: 'U+D,U+20,U+A0,U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+306,U+308-309,U+31B,U+323,U+1EA0-1EF9,U+20AB',
        latin: 'U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+1D5-1D8,U+1DB-1DC,U+1FA-1FB,U+22A-22D,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+300-304,U+308-30A,U+323,U+327,U+1E08-1E09,U+1E2E-1E2F,U+1E4C-1E4F,U+1EA0-1EA1,U+1EA4-1EAD,U+1EB8-1EB9,U+1EBE-1EC7,U+1ECC-1ECD,U+1ED0-1ED9,U+2009,U+200B,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215',
    },
    'besley': {
        extra: 'U+2D8-3C0,U+2000-2265,U+25CA,U+F8E8-F8EA,U+FB00-FB04,U+FF10-FF19',
        'latin-ext': 'U+0,U+D,U+20,U+A0,U+100-130,U+132-151,U+154-17F,U+212-213,U+218-21B,U+237,U+2DD,U+300-301,U+303-304,U+308,U+323,U+1E80-1E89,U+1E9E,U+1EF2-1EF3,U+2020',
        latin: 'U+0,U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308,U+323,U+2002,U+2009,U+200B,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2212,U+2215',
    },
    'shantell-sans': {
        extra: 'U+2D8-3C0,U+E3F,U+2010-27E9,U+E132-E133,U+FB00-FB04',
        'cyrillic-ext': 'U+20,U+A0,U+462-463,U+46A-46B,U+472-475,U+492-49D,U+4A0-4A5,U+4AA-4AB,U+4AE-4AF,U+4B2-4B3,U+4B6-4BB,U+4C0-4C2,U+4CB-4CC,U+4CF-4D9,U+4DC-4DF,U+4E2-4E9,U+4EE-4F9,U+51A-51D,U+20B4',
        cyrillic: 'U+20,U+A0,U+301,U+400-45F,U+490-491,U+4B0-4B1,U+2116',
        'latin-ext': 'U+20,U+A0,U+100-130,U+132-148,U+14A-151,U+154-17E,U+18F,U+192,U+1A0-1A1,U+1AF-1B0,U+1C4-1CE,U+1D3-1D4,U+1E6-1E7,U+1EA-1EB,U+1FA-21B,U+22A-22D,U+230-233,U+237,U+259,U+2B9-2BA,U+2BC,U+2C7,U+2DD,U+300-301,U+303-304,U+308-309,U+323,U+1E80-1E85,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A4,U+20A6,U+20A8-20AB,U+20AD-20AE,U+20B1-20B2,U+20B4-20B5,U+20B8-20BA,U+20BC-20BF,U+2113',
        vietnamese: 'U+20,U+A0,U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+306,U+308-309,U+31B,U+323,U+1EA0-1EF9,U+20AB',
        latin: 'U+20-7E,U+A0-FF,U+131,U+152-153,U+1FA-1FB,U+22A-22D,U+2BC,U+2C6,U+2DA,U+2DC,U+300-304,U+308-30A,U+323,U+1EA0-1EA1,U+1EA4-1EAD,U+1EB8-1EB9,U+1EBE-1EC7,U+1ECC-1ECD,U+1ED0-1ED9,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215',
    },
    'share-tech-mono': {
        extra: 'U+141-3C0,U+2020-22C5,U+25AF-266B,U+FB01-FB02',
        latin: 'U+0,U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+2C6,U+2DA,U+2DC,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+2044,U+20AC,U+2122,U+2212,U+2215',
    },
    'playpen-sans': {
        extra: 'U+2D8-35F,U+1DC4-1DC7,U+2021-2060,U+24B6-24D0,U+FB01-FB02',
        greek: 'U+D,U+20,U+A0,U+374-375,U+37E,U+384-38A,U+38C,U+38E-3A1,U+3A3-3CF,U+3D7',
        'latin-ext': 'U+D,U+20,U+A0,U+100-130,U+132-148,U+14A-151,U+154-17F,U+181-183,U+186-18A,U+18E-194,U+196-199,U+19C-19D,U+19F-1A1,U+1A4-1A5,U+1A9,U+1AC-1B4,U+1B7-1B9,U+1C0-1C3,U+1CD-1DD,U+1E2-1E3,U+1E6-1E7,U+1EA-1EB,U+1EE-1F0,U+1F8-1F9,U+1FC-201,U+204-205,U+208-209,U+20C-20D,U+212-215,U+218-21B,U+226-229,U+232-233,U+237,U+241-242,U+244-245,U+248-249,U+24C-24D,U+250-251,U+253-254,U+256-257,U+259,U+25B,U+260,U+263-266,U+268-26A,U+26C,U+26F,U+271-272,U+275,U+27D-27E,U+283,U+288-28C,U+28E,U+292,U+294,U+298,U+29D,U+2B0,U+2B7,U+2BC,U+2C0,U+2C7-2C9,U+2D7,U+2DD,U+2EE,U+300-301,U+303-304,U+308-309,U+323,U+329,U+1D43,U+1D49,U+1D4B,U+1D52-1D53,U+1D58,U+1D7D,U+1DA4,U+1DB6,U+1E04-1E07,U+1E0A-1E0F,U+1E12-1E15,U+1E1A-1E1D,U+1E22-1E25,U+1E2C-1E2F,U+1E32-1E37,U+1E3C-1E3F,U+1E42-1E4F,U+1E54-1E55,U+1E5A-1E5B,U+1E5E-1E63,U+1E6A-1E75,U+1E78-1E79,U+1E7C-1E85,U+1E8A-1E8B,U+1E90-1E95,U+1E9E,U+1EF2-1EF9,U+2020,U+20A6,U+20AA-20AB,U+20AE,U+20B4,U+20B8-20BA,U+20BD,U+20BF,U+2C63-2C64,U+2C6D-2C6F,U+2C72-2C73,U+A789-A78D,U+A7AA,U+A7AD-A7AE,U+A7B2,U+A7B4-A7B7,U+A7C7-A7C8,U+A7CB',
        math: 'U+D,U+20-7E,U+A0,U+A7,U+AC,U+B1,U+D7,U+F7,U+302-303,U+307-308,U+312,U+315,U+326-327,U+32F-330,U+332,U+338,U+391-3A1,U+3A3-3A9,U+3B1-3C9,U+2032-2033,U+2071,U+2074,U+2126,U+2202,U+2206,U+220F,U+2211-2212,U+2215,U+2219-221A,U+221E,U+222B,U+2248,U+2260,U+2264-2265,U+25CA,U+25CC',
        latin: 'U+D,U+20-7E,U+A0-FF,U+131,U+152-153,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308-309,U+323,U+329,U+2009,U+200B,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2212,U+2215',
    },
}

type Cut = [file: string, weight: number | string, style: 'normal' | 'italic']
type Metrics = Pick<DocFace, 'sizeAdjust' | 'ascentOverride' | 'descentOverride' | 'lineGapOverride' | 'features'>

const MONO_CUTS: Cut[] = [['400', 400, 'normal'], ['700', '500 700', 'normal'], ['400', 400, 'italic']]
const SERIF_CUTS: Cut[] = [['400', 400, 'normal'], ['600', 600, 'normal'], ['700', 700, 'normal'], ['400', 400, 'italic']]
const MONASPACE_CUTS: Cut[] = [['400', 400, 'normal'], ['500', 500, 'normal'], ['700', 700, 'normal']]

const lineBox = (ascentOverride: string, descentOverride: string): Metrics => ({ ascentOverride, descentOverride, lineGapOverride: '0%' })
const mono = (sizeAdjust: string, ascent: string, descent: string): Metrics => ({ sizeAdjust, ...lineBox(ascent, descent), features: NO_LIGATURES })
const serif = (sizeAdjust: string, ascent: string, descent: string): Metrics => ({ sizeAdjust, ...lineBox(ascent, descent) })

/** One face per cut and script file of a family vendored in app/src/assets/fonts/<slug>/. */
const vendored = (family: string, slug: string, cuts: Cut[], metrics: Metrics = {}): Omit<DocFace, 'src'>[] =>
    cuts.flatMap(([cut, weight, style]) =>
        Object.entries(VENDORED_RANGES[slug]!).map(([script, range]) => ({
            family,
            style,
            weight,
            file: `${slug}-${script}-${cut}-${style}`,
            range,
            ...metrics,
        })),
    )

/** One file drawn at another size, for the big signs of equations. */
const enlarged = (family: string, file: string, sizeAdjust: string): Omit<DocFace, 'src'> => ({
    family,
    style: 'normal',
    weight: 400,
    file,
    sizeAdjust,
})

const THEME_FACES: Omit<DocFace, 'src'>[] = [
    ...vendored('Chivo Mono', 'chivo-mono', MONO_CUTS, mono('103.3%', '75.8%', '21.1%')),
    ...vendored('Anonymous Pro', 'anonymous-pro', MONO_CUTS, mono('113.6%', '68.9%', '19.2%')),
    // Anonymous Pro's own # reads as an asterisk: Overpass Mono draws it
    ...(['400', '700'] as const).map(cut => ({
        family: 'Anonymous Pro',
        style: 'normal' as const,
        weight: cut === '400' ? 400 : '500 700',
        file: `overpass-mono-latin-${cut}-normal`,
        range: 'U+23',
        ...mono('100.6%', '77.8%', '21.7%'),
    })),
    ...vendored('IBM Plex Mono', 'ibm-plex-mono', MONO_CUTS, mono('103.3%', '75.8%', '21.1%')),
    ...vendored('Azeret Mono', 'azeret-mono', MONO_CUTS, mono('95.4%', '82.1%', '22.9%')),
    ...['Krypton', 'Radon'].flatMap(cut =>
        vendored(`Monaspace ${cut}`, `monaspace-${cut.toLowerCase()}`, MONASPACE_CUTS, { ...lineBox('96%', '30%'), features: NO_LIGATURES }),
    ),
    ...vendored('Brygada 1918', 'brygada-1918', SERIF_CUTS, serif('115.4%', '90.1%', '22.5%')),
    ...vendored('Besley', 'besley', SERIF_CUTS, serif('102.1%', '101.8%', '25.5%')),
    ...vendored('Shantell Sans', 'shantell-sans', [['400', 400, 'normal'], ['700', '600 700', 'normal']], lineBox('96%', '34%')),
    ...vendored('Share Tech Mono', 'share-tech-mono', [['400', 400, 'normal']], { features: NO_LIGATURES }),
    ...vendored('Playpen Sans', 'playpen-sans', [['300', 400, 'normal'], ['600', '600 700', 'normal']]),
    enlarged('Playpen Sum', 'playpen-sans-math-300-normal', '160%'),
    enlarged('Playpen Big 1', 'playpen-sans-latin-300-normal', '120%'),
    enlarged('Playpen Big 2', 'playpen-sans-latin-300-normal', '175%'),
    enlarged('Krypton Sum', 'monaspace-krypton-extra-200-normal', '150%'),
    enlarged('Krypton Bracket 1', 'monaspace-krypton-latin-200-normal', '120%'),
    enlarged('Krypton Bracket 2', 'monaspace-krypton-latin-200-normal', '180%'),
]

/** Which faces an exported note document CAN ship, mirroring the app's own declarations:
 *  global.css's vendored @font-face for Libron (ink's prose face, four static
 *  cuts: 400/700 × normal/italic) and for the themes' faces (THEME_FACES), and index.tsx's @fontsource
 *  imports for IBM Plex Serif, Lora and three Monaspace cuts. IBM Plex Serif ships as static cuts, one file per weight × style ×
 *  script, matching the weights the app loads. Lora ships as VARIABLE files, one per style × script,
 *  each covering the whole 400-700 weight axis. Libron is one file for every script it has, and
 *  Xenon, Neon and Argon ship a latin file each. A document embeds the few it uses: see facesFor. */
export const DOC_FACES: Omit<DocFace, 'src'>[] = [
    { family: 'Libron', style: 'normal', weight: 400, file: 'Libron-Regular' },
    { family: 'Libron', style: 'italic', weight: 400, file: 'Libron-Italic' },
    { family: 'Libron', style: 'normal', weight: 700, file: 'Libron-Bold' },
    { family: 'Libron', style: 'italic', weight: 700, file: 'Libron-BoldItalic' },
    ...[400, 500, 600, 700].flatMap(weight =>
        STYLES.flatMap(style =>
            PLEX_SCRIPTS.map(script => ({
                family: 'IBM Plex Serif',
                style,
                weight,
                file: `ibm-plex-serif-${script}-${weight}-${style}`,
                range: RANGES[script],
            })),
        ),
    ),
    ...STYLES.flatMap(style =>
        LORA_SCRIPTS.map(script => ({
            family: 'Lora Variable',
            style,
            weight: '400 700',
            file: `lora-${script}-wght-${style}`,
            range: RANGES[script],
        })),
    ),
    ...['Xenon', 'Neon', 'Argon'].flatMap(cut =>
        (['400-normal', '400-italic', '500-normal', '700-normal'] as const).map(face => {
            const [weight, style] = face.split('-') as [string, 'normal' | 'italic']
            return {
                family: `Monaspace ${cut}`,
                style,
                weight: Number(weight),
                file: `monaspace-${cut.toLowerCase()}-latin-${face}`,
            }
        }),
    ),
    // the vendored Krypton and Radon have no italic: an export takes the package's
    ...['Krypton', 'Radon'].map(cut => ({
        family: `Monaspace ${cut}`,
        style: 'italic' as const,
        weight: 400,
        file: `monaspace-${cut.toLowerCase()}-latin-400-italic`,
        ...lineBox('96%', '30%'),
        features: NO_LIGATURES,
    })),
    ...THEME_FACES,
]

/** The one family every document ships: the default mono, which a stylesheet may name. */
const ALWAYS = 'Chivo Mono'

/** The subset of `faces` a document set in `fontStack` (its CSS font stacks, as
 *  ThemePalette.proseFont and .monoFont carry them) needs: the default mono, plus every
 *  family the stack names. Shipping each serif in every export would double the
 *  prose payload for a face the document never paints. Matched on the QUOTED family, the form
 *  FONT_STACKS writes, so 'Lora' cannot match 'Lora Variable' by prefix. */
export function facesNamed<F extends { family: string }>(
    faces: F[],
    fontStack: string,
): F[] {
    // A stack read back off the DOM may come quoted either way.
    const stack = fontStack.replace(/"/g, "'")
    return faces.filter(
        f =>
            f.family === ALWAYS ||
            stack.includes(`'${f.family}'`),
    )
}

/** Every code point `html` shows, numeric entities (`&#322;`) read as the letters they stand for. */
function codePoints(html: string): Set<number> {
    const out = new Set<number>()
    // a control character (a line break) paints nothing, though the symbols file claims most of them
    for (const c of html) if (c >= ' ') out.add(c.codePointAt(0)!)
    for (const [, hex, dec] of html.matchAll(/&#(?:x([\da-f]+)|(\d+));/gi))
        out.add(hex ? parseInt(hex, 16) : Number(dec))
    return out
}

/** Entities every document may hold, all in the latin file. */
const LATIN_ENTITY = /^(?:amp|lt|gt|quot|apos|nbsp|shy|copy|reg|trade|deg|middot|times|divide|sect|para|bull|hellip|euro|pound|[lr][sd]quo|[lr]aquo|[mn]dash|(?:en|em|thin)sp|zwn?j)$/

/** Whether `html` writes a letter by a name this module does not look up (`&alpha;`, `&Zcaron;`). */
const namesOtherLetters = (html: string) =>
    [...html.matchAll(/&([a-z][a-z\d]*);/gi)].some(([, name]) => !LATIN_ENTITY.test(name!))

function covers(range: string, points: Set<number>): boolean {
    const spans = range.split(',').map(r => {
        const [from, to = from] = r.trim().slice(2).split('-')
        return [parseInt(from!, 16), parseInt(to!, 16)] as const
    })
    for (const p of points) if (spans.some(([from, to]) => p >= from && p <= to)) return true
    return false
}

/** The faces a document holding `html`, set in `fontStack`, embeds: facesNamed, less
 *  the files of scripts it has no letter of. The latin file always ships: it also draws what the
 *  stylesheet writes (list numbers, quote marks). Another file ships for a letter of its range that the
 *  family's latin file lacks (every file claims the space). A letter written by name could be in any file, so
 *  then every file ships. */
export function facesFor<F extends { family: string; file: string; range?: string; style?: string }>(
    faces: F[],
    fontStack: string,
    html: string,
): F[] {
    const family = facesNamed(faces, fontStack)
    if (namesOtherLetters(html)) return family
    const points = codePoints(html)
    const isLatin = (f: F) => /-latin-\d/.test(f.file)
    // what no latin file of the family already draws
    const beyond = new Map<string, Set<number>>()
    const rest = (name: string) => {
        let left = beyond.get(name)
        if (!left) {
            const latin = family.filter(f => f.family === name && f.range && isLatin(f)).map(f => f.range!)
            left = new Set([...points].filter(p => !latin.some(r => covers(r, new Set([p])))))
            beyond.set(name, left)
        }
        return left
    }
    // A package's italic of a vendored family draws latin alone, and sends an italic letter beyond it
    // (a Greek one in an equation) to the next family: a document holding one slants the upright cuts,
    // which have it, as the app does.
    const shortItalic = (f: F) =>
        f.style === 'italic' && !f.range && isLatin(f) && family.some(g => g.family === f.family && g.range) && rest(f.family).size > 0
    return family.filter(f => !shortItalic(f) && (!f.range || isLatin(f) || covers(f.range, rest(f.family))))
}

function overrides(f: DocFace): string {
    const declared = [
        ['size-adjust', f.sizeAdjust],
        ['ascent-override', f.ascentOverride],
        ['descent-override', f.descentOverride],
        ['line-gap-override', f.lineGapOverride],
        ['font-feature-settings', f.features],
    ]
    return declared.filter(([, value]) => value).map(([name, value]) => `${name}:${value};`).join('')
}

export function faceCss(faces: DocFace[]): string {
    return faces
        .map(
            f =>
                `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};font-display:swap;${overrides(f)}src:url(${f.src}) format('woff2')${f.range ? `;unicode-range:${f.range}` : ''}}`,
        )
        .join('\n')
}
