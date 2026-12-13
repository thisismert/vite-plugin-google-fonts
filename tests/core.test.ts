import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleFontsPluginOptions } from '../src/types.js'

vi.mock('../src/fetch.js', async () => {
    const actual = await vi.importActual<typeof import('../src/fetch.js')>(
        '../src/fetch.js',
    )

    return {
        ...actual,
        fetchGoogleFontCSS: vi.fn(),
        downloadFontFile: vi.fn(),
    }
})

import * as fetchApi from '../src/fetch.js'
import {
    createLimit,
    generateFontCSS,
    getPreloadFiles,
    processAllFonts,
    validateGoogleFontsOptions,
} from '../src/core.js'

let root: string

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-fonts-core-'))
    vi.clearAllMocks()
})

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
})

describe('validateGoogleFontsOptions', () => {
    it('accepts valid variable and static configurations', () => {
        expect(() =>
            validateGoogleFontsOptions({
                fonts: {
                    Inter: { variable: '--font-sans' },
                },
            }),
        ).not.toThrow()

        expect(() =>
            validateGoogleFontsOptions({
                optimizeWeights: false,
                fonts: {
                    Agdasima: {
                        weights: [400, 700],
                        styles: ['normal'],
                        subsets: ['latin'],
                    },
                },
            }),
        ).not.toThrow()
    })

    it.each([
        ['unknown families', { fonts: { Does_Not_Exist: {} } }, 'Unknown Google font family'],
        ['invalid variables', { fonts: { Inter: { variable: 'font-sans' } } }, 'valid CSS custom property'],
        ['invalid display values', { fonts: { Inter: { display: 'sometimes' } } }, 'one of'],
        ['unsupported styles', { fonts: { Agdasima: { styles: ['italic'] } } }, 'does not support style'],
        ['unsupported subsets', { fonts: { Agdasima: { subsets: ['cyrillic'] } } }, 'does not support subset'],
        ['unsupported weights', { optimizeWeights: false, fonts: { Agdasima: { weights: [500] } } }, 'does not support weight'],
        ['non-boolean adjustFallback', { fonts: { Inter: { adjustFallback: 'yes' } } }, '"adjustFallback" to be a boolean'],
        ['non-css output paths', { output: 'src/fonts', fonts: { Inter: {} } }, '"output" must be a path'],
        ['non-boolean preload', { fonts: { Inter: { preload: 1 } } }, '"preload" to be a boolean'],
        ['includeWeights without optimization', { optimizeWeights: false, fonts: { Agdasima: { includeWeights: [700] } } }, 'cannot specify "includeWeights"'],
        ['unsupported includeWeights', { fonts: { Agdasima: { includeWeights: [500] } } }, 'does not support weight'],
        ['axes on a static family', { fonts: { Agdasima: { axes: ['wdth'] } } }, 'no variable axes besides weight'],
        ['unknown axes', { fonts: { Roboto_Flex: { axes: ['FAKE'] } } }, 'does not have the variable axis "FAKE"'],
        ['axes with static weights', { optimizeWeights: false, fonts: { Roboto_Flex: { weights: [400], axes: ['wdth'] } } }, 'only use "axes" with the variable font'],
        ['weights with optimization', { fonts: { Agdasima: { weights: [400] } } }, 'cannot specify "weights"'],
    ] as const)('rejects %s', (_case, options, message) => {
        expect(() =>
            validateGoogleFontsOptions(
                options as unknown as GoogleFontsPluginOptions,
            ),
        ).toThrow(message)
    })
})

describe('generateFontCSS', () => {
    it('rewrites font paths and emits canonical, custom, and theme variables', () => {
        const css = generateFontCSS(
            [
                {
                    key: 'Inter',
                    category: 'sans-serif',
                    adjustFallback: false,
                    preload: false,
                    family: 'Inter',
                    slug: 'inter',
                    css: '@font-face { src: url(__FONT_PATH__inter.woff2); }',
                    variable: '--font-sans',
                    fallback: 'system-ui, sans-serif',
                },
                {
                    key: 'JetBrains_Mono',
                    category: 'monospace',
                    adjustFallback: false,
                    preload: false,
                    family: 'JetBrains Mono',
                    slug: 'jetbrains-mono',
                    css: '@font-face { src: url(__FONT_PATH__mono.woff2); }',
                    variable: '--font-mono',
                    fallback: 'ui-monospace, monospace',
                },
            ],
            '../.cache/fonts/',
            true,
        )

        expect(css).toContain('url(../.cache/fonts/inter.woff2)')
        expect(css).toContain("--font-sans: 'Inter', system-ui, sans-serif;")
        expect(css).toContain("--font-inter: 'Inter', system-ui, sans-serif;")
        expect(css).toContain(
            "--font-mono: 'JetBrains Mono', ui-monospace, monospace;",
        )
        expect(css).toContain("--font-jetbrains-mono: 'JetBrains Mono'")
        expect(css).toContain('@theme inline')
        expect(css).toContain('  --font-sans: var(--font-sans);')
        expect(css).toContain('  --font-mono: var(--font-mono);')
    })

    it('does not emit the Tailwind theme without Tailwind', () => {
        const css = generateFontCSS(
            [
                {
                    key: 'Inter',
                    category: 'sans-serif',
                    adjustFallback: false,
                    preload: false,
                    family: 'Inter',
                    slug: 'inter',
                    css: '',
                    variable: '--font-sans',
                    fallback: 'system-ui, sans-serif',
                },
            ],
            'fonts/',
        )

        expect(css).not.toContain('@theme inline')
        expect(css).toContain("--font-sans: 'Inter', system-ui, sans-serif;")
    })
})

describe('size-adjusted fallbacks', () => {
    const family = {
        key: 'Inter',
        family: 'Inter',
        slug: 'inter',
        css: '',
        variable: '--font-sans',
        fallback: 'system-ui, sans-serif',
        category: 'sans-serif',
        adjustFallback: true,
        preload: false,
    }

    it('adds a fallback face matching the font metrics to the stack', () => {
        const css = generateFontCSS([family], 'fonts/')

        // Inter: ascent 1984, descent -494, unitsPerEm 2048, xWidthAvg 978; Arial: xWidthAvg 913.
        const sizeAdjust = 978 / 2048 / (913 / 2048)
        expect(css).toContain("font-family: 'Inter Fallback';")
        expect(css).toContain("src: local('Arial'), local('Liberation Sans'), local('Arimo');")
        expect(css).toContain(`size-adjust: ${(sizeAdjust * 100).toFixed(2)}%;`)
        expect(css).toContain(
            `ascent-override: ${((1984 / (2048 * sizeAdjust)) * 100).toFixed(2)}%;`,
        )
        expect(css).toContain(
            "--font-sans: 'Inter', 'Inter Fallback', system-ui, sans-serif;",
        )
    })

    it('uses a fallback font of the same category', () => {
        const serif = generateFontCSS(
            [{ ...family, key: 'Lora', family: 'Lora', slug: 'lora', category: 'serif' }],
            'fonts/',
        )
        const mono = generateFontCSS(
            [{ ...family, key: 'JetBrains_Mono', family: 'JetBrains Mono', slug: 'jetbrains-mono', category: 'monospace' }],
            'fonts/',
        )

        expect(serif).toContain("local('Times New Roman')")
        expect(mono).toContain("local('Courier New')")
    })

    it('can be turned off', () => {
        const css = generateFontCSS([{ ...family, adjustFallback: false }], 'fonts/')

        expect(css).not.toContain('Fallback')
    })
})

describe('processAllFonts', () => {
    const staticOptions: GoogleFontsPluginOptions = {
        optimizeWeights: false,
        fonts: {
            Agdasima: {
                weights: [400],
                styles: ['normal'],
                subsets: ['latin'],
            },
        },
    }

    it('downloads selected subsets, writes a manifest, and reuses a complete cache', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(`
/* cyrillic */
@font-face { src: url(https://example.com/cyrillic.woff2); }
/* latin */
@font-face { src: url(https://example.com/latin.woff2); }
`)
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(
            Buffer.from('font bytes'),
        )

        const log = vi.fn()
        const first = await processAllFonts(staticOptions, root, log)
        const fontsDir = path.join(root, 'fonts')
        const cachedFiles = fs.readdirSync(fontsDir)
        const expectedHash = crypto
            .createHash('sha256')
            .update(Buffer.from('font bytes'))
            .digest('hex')
            .slice(0, 8)

        expect(first).toHaveLength(1)
        expect(first[0].css).toContain(
            `__FONT_PATH__agdasima-latin-${expectedHash}.woff2`,
        )
        expect(first[0].css).not.toContain('cyrillic')
        expect(cachedFiles).toEqual([
            `agdasima-latin-${expectedHash}.woff2`,
        ])
        const manifest = JSON.parse(fs.readFileSync(path.join(root, 'meta.json'), 'utf8'))
        expect(manifest.version).toBe(2)
        expect(Object.keys(manifest.entries)).toEqual([
            expect.stringMatching(/^agdasima-[a-f0-9]{12}$/),
        ])
        expect(Object.values(manifest.entries)).toEqual([
            { slug: 'agdasima', lastUsed: expect.any(Number) },
        ])
        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenCalledWith(
            expect.stringContaining('family=Agdasima%3Awght%40400'),
        )

        vi.clearAllMocks()
        const second = await processAllFonts(staticOptions, root, log)

        expect(second[0].css).toBe(first[0].css)
        expect(fetchApi.fetchGoogleFontCSS).not.toHaveBeenCalled()
        expect(fetchApi.downloadFontFile).not.toHaveBeenCalled()
    })

    it('uses detected static weights when optimization is enabled', async () => {
        const options: GoogleFontsPluginOptions = {
            fonts: { Agdasima: {} },
        }
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/agdasima.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(
            Buffer.from('font bytes'),
        )

        await processAllFonts(options, root, vi.fn(), {
            usedStaticWeights: ['700', '900'],
        })

        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenCalledWith(
            expect.stringContaining('family=Agdasima%3Awght%40700'),
        )
        expect(fetchApi.fetchGoogleFontCSS).not.toHaveBeenCalledWith(
            expect.stringContaining('900'),
        )
    })

    it('adds includeWeights to the detected weights', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/poppins.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(Buffer.from('font'))

        await processAllFonts(
            { fonts: { Poppins: { includeWeights: [800, 300] } } },
            root,
            vi.fn(),
            { usedStaticWeights: ['400', '700'] },
        )

        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenCalledWith(
            expect.stringContaining(`family=${encodeURIComponent('Poppins:wght@300;400;700;800')}`),
        )
    })

    it('does not prune cached files for families with a shared slug prefix', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockImplementation(
            async (url) => {
                const family = new URL(url).searchParams.get('family') ?? ''
                const slug = family.startsWith('Inter Tight')
                    ? 'inter-tight'
                    : 'inter'

                return `/* latin */\n@font-face { src: url(https://example.com/${slug}.woff2); }`
            },
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(
            Buffer.from('font bytes'),
        )

        const firstOptions: GoogleFontsPluginOptions = {
            optimizeWeights: false,
            fonts: {
                Inter: { subsets: ['latin'] },
                Inter_Tight: { subsets: ['latin'] },
            },
        }

        await processAllFonts(firstOptions, root, vi.fn())
        vi.clearAllMocks()

        const updatedOptions: GoogleFontsPluginOptions = {
            ...firstOptions,
            fonts: {
                Inter: {
                    subsets: ['latin'],
                    display: 'block',
                },
                Inter_Tight: { subsets: ['latin'] },
            },
        }

        await processAllFonts(updatedOptions, root, vi.fn())

        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenCalledTimes(1)
        expect(fetchApi.downloadFontFile).toHaveBeenCalledTimes(1)
        expect(fs.readdirSync(path.join(root, 'fonts'))).toEqual([
            expect.stringMatching(/^inter-latin-[a-f0-9]+\.woff2$/),
            expect.stringMatching(/^inter-tight-latin-[a-f0-9]+\.woff2$/),
        ])
    })

    it('keeps the dev and build configurations cached side by side', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockImplementation(async (url) =>
            `/* latin */\n@font-face { src: url(https://example.com/${encodeURIComponent(url)}.woff2); }`,
        )
        vi.mocked(fetchApi.downloadFontFile).mockImplementation(async (url) =>
            Buffer.from(url),
        )
        const options: GoogleFontsPluginOptions = { fonts: { Agdasima: {} } }

        // Dev requests every weight, build only the detected ones.
        await processAllFonts(options, root, vi.fn())
        await processAllFonts(options, root, vi.fn(), { usedStaticWeights: ['700'] })
        vi.clearAllMocks()

        await processAllFonts(options, root, vi.fn())
        await processAllFonts(options, root, vi.fn(), { usedStaticWeights: ['700'] })

        expect(fetchApi.fetchGoogleFontCSS).not.toHaveBeenCalled()
        expect(fetchApi.downloadFontFile).not.toHaveBeenCalled()
        expect(fs.readdirSync(path.join(root, 'families'))).toHaveLength(2)
    })

    it('keeps only the newest configurations of a family', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockImplementation(async (url) =>
            `/* latin */\n@font-face { src: url(https://example.com/${encodeURIComponent(url)}.woff2); }`,
        )
        vi.mocked(fetchApi.downloadFontFile).mockImplementation(async (url) =>
            Buffer.from(url),
        )

        for (const display of ['auto', 'block', 'swap', 'fallback', 'optional'] as const) {
            await processAllFonts(
                { fonts: { Inter: { display } } },
                root,
                vi.fn(),
            )
        }

        expect(fs.readdirSync(path.join(root, 'families'))).toHaveLength(3)
        // Font files of dropped configurations are kept for a grace period, in case another process is using them.
        expect(fs.readdirSync(path.join(root, 'fonts'))).toHaveLength(5)
    })
})

describe('getPreloadFiles', () => {
    const base = {
        key: 'Inter',
        family: 'Inter',
        slug: 'inter',
        fallback: 'sans-serif',
        category: 'sans-serif',
        adjustFallback: true,
        preload: true,
    }

    it('returns the files of upright faces', () => {
        const css = `
/* latin */
@font-face { font-style: italic; src: url(__FONT_PATH__inter-latin-i.woff2); }
/* latin */
@font-face { font-style: normal; font-weight: 400; src: url(__FONT_PATH__inter-latin-400.woff2); }
@font-face { font-style: normal; font-weight: 700; src: url(__FONT_PATH__inter-latin-700.woff2); }
`
        expect(getPreloadFiles({ ...base, css })).toEqual([
            'inter-latin-400.woff2',
            'inter-latin-700.woff2',
        ])
    })

    it('falls back to italic faces for italic-only families', () => {
        const css = '@font-face { font-style: italic; src: url(__FONT_PATH__a.woff2); }'
        expect(getPreloadFiles({ ...base, css })).toEqual(['a.woff2'])
    })
})

describe('cache keys', () => {
    it('does not download again when only non-download options change', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/inter.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(Buffer.from('font'))

        await processAllFonts({ fonts: { Inter: {} } }, root, vi.fn())
        vi.clearAllMocks()
        await processAllFonts(
            { fonts: { Inter: { preload: true, adjustFallback: false, variable: '--font-sans', fallback: 'serif' } } },
            root,
            vi.fn(),
        )

        expect(fetchApi.fetchGoogleFontCSS).not.toHaveBeenCalled()
    })
})

describe('parallel downloads', () => {
    it('limits how many tasks run at once and keeps their results in order', async () => {
        const limit = createLimit(2)
        let active = 0
        let maxActive = 0
        const results = await Promise.all(
            [30, 10, 20, 5, 15].map((delay, index) =>
                limit(async () => {
                    active++
                    maxActive = Math.max(maxActive, active)
                    await new Promise((resolve) => setTimeout(resolve, delay))
                    active--
                    return index
                }),
            ),
        )

        expect(maxActive).toBe(2)
        expect(results).toEqual([0, 1, 2, 3, 4])
    })

    it('downloads files and families concurrently, up to 8 requests', async () => {
        let active = 0
        let maxActive = 0
        const track = async <T>(value: T): Promise<T> => {
            active++
            maxActive = Math.max(maxActive, active)
            await new Promise((resolve) => setTimeout(resolve, 10))
            active--
            return value
        }
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockImplementation((url) => {
            const family = new URL(url).searchParams.get('family')?.split(':')[0] ?? ''
            const faces = Array.from({ length: 6 }, (_, index) =>
                `/* latin */\n@font-face { src: url(https://example.com/${encodeURIComponent(family)}-${index}.woff2); }`,
            )
            return track(faces.join('\n'))
        })
        vi.mocked(fetchApi.downloadFontFile).mockImplementation((url) => track(Buffer.from(url)))

        const families = await processAllFonts(
            { fonts: { Inter: {}, Roboto: {}, Lora: {} } },
            root,
            vi.fn(),
        )

        expect(maxActive).toBe(8)
        expect(families.map((family) => family.family)).toEqual(['Inter', 'Roboto', 'Lora'])
        expect(fs.readdirSync(path.join(root, 'fonts'))).toHaveLength(18)
    })

    it('removes the files it wrote when any download of a family fails', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            Array.from({ length: 4 }, (_, index) =>
                `/* latin */\n@font-face { src: url(https://example.com/${index}.woff2); }`,
            ).join('\n'),
        )
        vi.mocked(fetchApi.downloadFontFile).mockImplementation(async (url) => {
            if (url.endsWith('/2.woff2')) {
                throw new Error('network down')
            }
            await new Promise((resolve) => setTimeout(resolve, 10))
            return Buffer.from(url)
        })
        const log = vi.fn()

        await expect(processAllFonts({ fonts: { Inter: {} } }, root, log)).rejects.toThrow(
            'https://example.com/2.woff2 - network down',
        )
        expect(fs.readdirSync(path.join(root, 'fonts'))).toEqual([])
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Failed to download font file for Inter'))
    })
})

describe('offline fallback', () => {
    it('uses another cached configuration of a family when downloading fails', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/agdasima.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(Buffer.from('font'))
        const options: GoogleFontsPluginOptions = { fonts: { Agdasima: {} } }

        // A dev start caches every weight; the build then asks for detected weights while offline.
        const online = await processAllFonts(options, root, vi.fn())
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockRejectedValue(new Error('getaddrinfo ENOTFOUND fonts.googleapis.com'))
        const log = vi.fn()
        const warn = vi.fn()

        const offline = await processAllFonts(options, root, log, {
            usedStaticWeights: ['700'],
            warn,
        })

        expect(offline[0].css).toBe(online[0].css)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('ENOTFOUND'))
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Using Agdasima from an earlier configuration'))
        expect(log).not.toHaveBeenCalled()

        // The fallback isn't saved as the new configuration, so going online again downloads it.
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/agdasima-700.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(Buffer.from('font 700'))
        await processAllFonts(options, root, vi.fn(), { usedStaticWeights: ['700'] })
        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenLastCalledWith(
            expect.stringContaining(encodeURIComponent('Agdasima:wght@700')),
        )
    })

    it('still fails for a family that was never cached', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockRejectedValue(new Error('offline'))
        const log = vi.fn()

        await expect(processAllFonts({ fonts: { Inter: {} } }, root, log)).rejects.toThrow(
            'Failed to fetch CSS for Inter: offline',
        )
        expect(log).toHaveBeenCalledWith('Failed to fetch CSS for Inter: offline')
    })
})

describe('variable axes', () => {
    it('requests the chosen axes over their full ranges', async () => {
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { src: url(https://example.com/flex.woff2); }',
        )
        vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(Buffer.from('font'))

        expect(() =>
            validateGoogleFontsOptions({ fonts: { Roboto_Flex: { axes: ['wdth', 'opsz', 'GRAD'] } } }),
        ).not.toThrow()
        await processAllFonts({ fonts: { Roboto_Flex: { axes: ['wdth', 'opsz', 'GRAD'] } } }, root, vi.fn())

        expect(fetchApi.fetchGoogleFontCSS).toHaveBeenCalledWith(
            expect.stringContaining(
                `family=${encodeURIComponent('Roboto Flex:opsz,wdth,wght,GRAD@8..144,25..151,100..1000,-200..150').replaceAll('%20', '+')}`,
            ),
        )
    })

    it('types axes per family', () => {
        // Only checked by the type checker.
        const check = () => {
            validateGoogleFontsOptions({ fonts: { Roboto_Flex: { axes: ['wdth', 'XTRA'] } } })
            // @ts-expect-error Roboto Flex has no "FAKE" axis.
            validateGoogleFontsOptions({ fonts: { Roboto_Flex: { axes: ['FAKE'] } } })
            // @ts-expect-error weight is always included.
            validateGoogleFontsOptions({ fonts: { Roboto_Flex: { axes: ['wght'] } } })
            // @ts-expect-error static families have no axes.
            validateGoogleFontsOptions({ fonts: { Agdasima: { axes: ['wdth'] } } })
        }
        expect(check).toBeTypeOf('function')
    })
})
